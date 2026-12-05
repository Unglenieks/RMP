// RMP print module: the trip re-framed as a Radix movement plan, US Letter,
// black-and-white safe. Sections follow the Sno*Drift 2026 REV 02-01 plan.
// Reads existing endpoints only (bundle, collab notes, weather) plus public OSRM
// routing for ETAs, which the app's own route lines already use. No server changes.
import { useEffect, useMemo, useState } from 'react'
import { useParams, useSearchParams } from 'react-router'
import { apiClient, tripsApi } from '../api/client'
import { useAuthStore } from '../store/authStore'
import {
  type Any, VENUE_TYPES, RESOURCE_TYPES, carNumber, cToF, dayRows, fmtDate, fmtDuration, hhmm,
  isNextDay, keyValues, nameResolver, num, placeHours, placeNotes, placeType,
} from './printModel'
import { fuelInputs, parseFuelSchedule, planFuel } from './fuel'
import FuelTable, { FuelSummary } from './FuelTable'
import { useMemoState } from './memoState'
import './print.css'

const OSRM = 'https://routing.openstreetmap.de/routed-car/route/v1/driving'

type Eta = { s: number; m: number } | 'none' | null

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** Driving time/distance a → b from public OSRM. null = unavailable after retries (the
 *  public router refuses bursts now and then); 'none' = no route exists. */
async function drive(a: Any, b: Any): Promise<Eta> {
  if (a?.lat == null || b?.lat == null) return null
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(`${OSRM}/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false`)
      const j = await r.json()
      if (j?.code === 'NoRoute') return 'none'
      const route = j?.routes?.[0]
      if (route) return { s: route.duration, m: route.distance }
    } catch { /* retry */ }
    await sleep(1200 * (attempt + 1))
  }
  return null
}

function Header({ trip, rev, section }: { trip: Any; rev: string; section: string }) {
  return (
    <div className="rmp-runhead">
      <img src="/text-dark.svg" alt="RMP" />
      <span>{trip.title}</span>
      <span className="rmp-runhead-right">{section}{rev ? ` · ${rev}` : ''}</span>
    </div>
  )
}

export default function PrintPlanPage() {
  const { id } = useParams()
  const [params, setParams] = useSearchParams()
  const mine = params.get('mine') === '1'
  const rev = params.get('rev') || ''
  const me = useAuthStore(s => s.user)
  // Kept across remounts (see memoState): a print preview can remount the page.
  const [b, setB] = useMemoState<Any | null>(`print:${id}:bundle`, null)
  const [notes, setNotes] = useMemoState<Any[]>(`print:${id}:notes`, [])
  const [err, setErr] = useState<string | null>(null)
  const [weather, setWeather] = useMemoState<Record<string, Any>>(`print:${id}:weather`, {})
  const [etas, setEtas] = useMemoState<Record<string, { svc?: Eta; lodge?: Eta }>>(`print:${id}:etas`, {})

  useEffect(() => {
    tripsApi.bundle(id!).then(setB).catch(e => setErr(String(e?.message || e)))
    apiClient.get(`/trips/${id}/collab/notes`).then(r => setNotes(r.data?.notes || [])).catch(() => setNotes([]))
  }, [id])

  const model = useMemo(() => {
    if (!b) return null
    const places: Any[] = b.places || []
    const placeById = new Map<number, Any>(places.map(p => [p.id, p]))
    const typed: Any[] = places.map((p: Any) => ({ ...p, rmpType: placeType(p) }))
    const resources = typed.filter(p => p.rmpType && RESOURCE_TYPES.includes(p.rmpType))
    const venues = typed.filter(p => !resources.includes(p))
      .sort((x, y) => (VENUE_TYPES.indexOf(x.rmpType) + 1 || 99) - (VENUE_TYPES.indexOf(y.rmpType) + 1 || 99))
    const findType = (t: string, re: RegExp) => typed.find(p => p.rmpType === t) || typed.find(p => re.test(p.name))
    const service = findType('Service park', /service/i)
    const lodging = findType('Lodging', /lodging|hotel|airbnb|vrbo/i)
    const hq = findType('Rally HQ', /\bHQ\b|headquarters/i)
    const days: Any[] = (b.days || []).slice().sort((a: Any, c: Any) => a.day_number - c.day_number)
    const dayById = new Map<number, Any>(days.map(d => [d.id, d]))
    return { places, placeById, venues, resources, service, lodging, hq, days, dayById }
  }, [b])

  // ETAs from each local resource to service and to lodging.
  useEffect(() => {
    if (!model) return
    let stop = false
    ;(async () => {
      const out: Record<string, { svc?: Eta; lodge?: Eta }> = {}
      for (const p of model.resources) {
        // Already worked out for this place where it stands now (a remount, or the page reopened).
        const had = etas[p.id]
        if (had && (had as Any).at === `${p.lat},${p.lng}` && had.svc !== null && had.lodge !== null) { out[p.id] = had; continue }
        // From the resource TO service / lodging, as the column headings say.
        out[p.id] = {
          svc: model.service ? await drive(p, model.service) : undefined,
          lodge: model.lodging ? await drive(p, model.lodging) : undefined,
          at: `${p.lat},${p.lng}`,
        } as { svc?: Eta; lodge?: Eta }
        await sleep(300)
        if (stop) return
        setEtas(prev => ({ ...prev, ...out }))
      }
      setEtas(prev => ({ ...prev, ...out }))
    })()
    return () => { stop = true }
  }, [model])

  // Weather at the rally HQ (else service, else first venue) for each day of the plan.
  useEffect(() => {
    if (!model) return
    const at = model.hq || model.service || model.venues[0]
    if (!at) return
    const today = new Date(); today.setHours(0, 0, 0, 0)
    for (const d of model.days) {
      if (!d.date) continue
      const ahead = (new Date(d.date + 'T12:00:00').getTime() - today.getTime()) / 864e5
      if (ahead < -1 || ahead > 15) { setWeather(w => ({ ...w, [d.date]: { unavailable: true } })); continue }
      apiClient.get('/weather', { params: { lat: at.lat, lng: at.lng, date: d.date, lang: 'en' } })
        .then(r => setWeather(w => ({ ...w, [d.date]: r.data })))
        .catch(() => setWeather(w => ({ ...w, [d.date]: { unavailable: true } })))
    }
  }, [model])

  if (err) return <div className="rmp-print"><p>Could not load the plan: {err}</p></div>
  if (!b || !model) return <div className="rmp-print"><p>Loading…</p></div>

  const trip: Any = b.trip || {}
  const members: Any[] = b.members || []
  const reservations: Any[] = b.reservations || []
  const todos: Any[] = b.todoItems || []
  const packing: Any[] = b.packingItems || []
  const car = carNumber(trip.title)
  const noteTitled = (re: RegExp) => notes.find(n => re.test(String(n.title || '')))
  const contacts = noteTitled(/^contacts?\b/i)
  const carNote = noteTitled(/^car\b/i)
  const kv = keyValues(carNote?.content || '')
  const fuelNote = noteTitled(/^fuel\b/i)
  const schedule = parseFuelSchedule(fuelNote?.content || '')
  const fuelIn = fuelInputs(kv)
  const fuelPlan = schedule.items.length ? planFuel(schedule, fuelIn) : null
  const stageMi = num(kv['stage miles']), transitMi = num(kv['transit miles']), mpg = num(kv['mpg']), tank = num(kv['tank (gal)'] ?? kv['tank'])
  const totalMi = stageMi != null || transitMi != null ? (stageMi || 0) + (transitMi || 0) : null
  const fuelGal = totalMi != null && mpg ? totalMi / mpg : null
  const myId = me?.id
  const myName = me?.username || ''
  const keepRow = (r: { whoIds: number[]; who: string }) =>
    !mine || r.whoIds.includes(myId as number) || !r.who || /all team/i.test(r.who) || (myName && r.who.includes(myName))
  const dayDate = (dayId?: number | null) => (dayId != null ? model.dayById.get(dayId)?.date : null)
  const who = nameResolver(members)
  const W = (s: Any) => s?.temp_max != null
    ? `${cToF(s.temp_max)}° / ${cToF(s.temp_min)}°F`
    : s?.temp != null ? `${cToF(s.temp)}°F` : ''

  return (
    <div className="rmp-print">
      <div className="rmp-toolbar no-print">
        <button onClick={() => window.print()}>Print / Save as PDF</button>
        <label>Revision <input value={rev} placeholder="REV 01-01"
          onChange={e => { const p = new URLSearchParams(params); if (e.target.value) p.set('rev', e.target.value); else p.delete('rev'); setParams(p, { replace: true }) }} /></label>
        <label><input type="checkbox" checked={mine}
          onChange={e => { const p = new URLSearchParams(params); if (e.target.checked) p.set('mine', '1'); else p.delete('mine'); setParams(p, { replace: true }) }} /> Only my rows</label>
        <a href={`/trips/${id}`}>Back to plan</a>
        {model.resources.length > 0 && Object.keys(etas).length < model.resources.length &&
          <span className="rmp-sub">Working out drive times ({Object.keys(etas).length}/{model.resources.length})… print after they finish.</span>}
      </div>

      {/* Cover */}
      <section className="rmp-page rmp-cover">
        <img src="/logo-dark.svg" alt="Radix Movement Plan" className="rmp-cover-logo" />
        <h1>{trip.title}</h1>
        {car && <p className="rmp-car">Car {car}</p>}
        <p className="rmp-dates">{fmtDate(trip.start_date)} – {fmtDate(trip.end_date)}</p>
        {trip.description && <p className="rmp-lede">{trip.description}</p>}
        <p className="rmp-rev">{rev ? <b>{rev}</b> : 'Movement Plan'}{mine && myName ? ` · ${myName}'s rows` : ''} · printed {new Date().toLocaleDateString('en-US')}</p>
      </section>

      {/* Venues, contacts, car */}
      <section className="rmp-page">
        <Header trip={trip} rev={rev} section="Venues & contacts" />
        <h2>Venues</h2>
        <table className="rmp-table">
          <thead><tr><th>Type</th><th>Place</th><th>Address</th><th>Phone</th><th>Notes</th></tr></thead>
          <tbody>{model.venues.map(p => (
            <tr key={p.id}><td>{p.rmpType || ''}</td><td><b>{p.name}</b></td><td>{p.address}</td><td>{p.phone}</td><td>{placeNotes(p)}</td></tr>
          ))}</tbody>
        </table>

        <h2>Contacts</h2>
        {contacts?.content
          ? <table className="rmp-table"><tbody>{String(contacts.content).split('\n').filter(l => l.trim()).map((l, i) => {
              const k = l.indexOf(':')
              return <tr key={i}>{k > 0 ? <><td><b>{l.slice(0, k).replace(/^[-*]\s*/, '')}</b></td><td>{l.slice(k + 1).trim()}</td></> : <td colSpan={2}>{l}</td>}</tr>
            })}</tbody></table>
          : <p className="rmp-sub">No collab note titled “Contacts” yet. Team: {members.filter(m => m.is_guest).map(m => m.username).join(' · ')}</p>}

        <h2>Car, route &amp; fuel</h2>
        {fuelPlan
          ? <>
              <table className="rmp-table rmp-kv"><tbody>
                {kv['car'] && <tr><td>Car</td><td>{kv['car']}</td></tr>}
                <tr><td>Tank</td><td>{fuelIn.tank != null ? `${fuelIn.tank} gal` : confirm(kv['tank (gal)'] ?? kv['tank'])}</td></tr>
                <tr><td>Reserve</td><td>{fuelIn.reservePct ?? 15} %{fuelIn.reservePct == null ? ' (default)' : ''}</td></tr>
                <tr><td>Stage MPG</td><td>{fuelIn.stageMpg ?? confirm(kv['stage mpg'] ?? kv['mpg'])}</td></tr>
                <tr><td>Transit MPG</td><td>{fuelIn.transitMpg ?? confirm(kv['transit mpg'] ?? kv['mpg'])}</td></tr>
                {fuelIn.startGal != null && <tr><td>Start fuel</td><td>{fuelIn.startGal} gal</td></tr>}
                {Object.entries(kv).filter(([k]) => !FUEL_KEYS.includes(k)).map(([k, v]) => <tr key={k}><td>{k[0].toUpperCase() + k.slice(1)}</td><td>{v}</td></tr>)}
              </tbody></table>
              {fuelPlan.missing.length > 0
                ? <>
                    <table className="rmp-table rmp-kv"><tbody>
                      <tr><td>Stage miles</td><td>{fuelPlan.stageMiles.toFixed(1)}</td></tr>
                      <tr><td>Transit miles</td><td>{fuelPlan.transitMiles.toFixed(1)}</td></tr>
                      <tr><td>Total competitive + transit</td><td><b>{(fuelPlan.stageMiles + fuelPlan.transitMiles).toFixed(1)} mi</b></td></tr>
                    </tbody></table>
                    <p className="rmp-sub">The stop-by-stop fuel plan needs {fuelPlan.missing.join(', ')} in the Car note.</p>
                  </>
                : <p className="rmp-lede"><b>{(fuelPlan.stageMiles + fuelPlan.transitMiles).toFixed(1)} mi</b> ({fuelPlan.stageMiles.toFixed(1)} stage, {fuelPlan.transitMiles.toFixed(1)} transit) · <b>{fuelPlan.burnGal.toFixed(1)} gal</b> burned · add <b>{fuelPlan.addGal.toFixed(1)} gal</b> over {fuelPlan.stops} stops{fuelPlan.warnings ? <span className="rmp-warn"> · {fuelPlan.warnings} warning{fuelPlan.warnings === 1 ? '' : 's'}</span> : null}. Stop by stop: Fuel plan page.</p>}
            </>
          : carNote
          ? <table className="rmp-table rmp-kv"><tbody>
              {kv['car'] && <tr><td>Car</td><td>{kv['car']}</td></tr>}
              {stageMi != null && <tr><td>Stage miles</td><td>{stageMi}</td></tr>}
              {transitMi != null && <tr><td>Transit miles</td><td>{transitMi}</td></tr>}
              {totalMi != null && <tr><td>Total competitive + transit</td><td><b>{totalMi.toFixed(1)} mi</b></td></tr>}
              {(tank != null || kv['tank (gal)'] || kv['tank']) && <tr><td>Tank</td><td>{tank != null ? `${tank} gal` : (kv['tank (gal)'] ?? kv['tank'])}</td></tr>}
              {(mpg != null || kv['mpg']) && <tr><td>Fuel economy</td><td>{mpg != null ? `${mpg} mpg` : kv['mpg']}</td></tr>}
              {fuelGal == null && totalMi != null && <tr><td>Estimated fuel</td><td className="rmp-sub">needs this car's MPG (and tank) in the Car note</td></tr>}
              {fuelGal != null && <tr><td>Estimated fuel</td><td><b>{fuelGal.toFixed(1)} gal</b>{tank ? ` (${(fuelGal / tank).toFixed(1)} tanks)` : ''}</td></tr>}
              {Object.entries(kv).filter(([k]) => !['car', 'stage miles', 'transit miles', 'mpg', 'tank', 'tank (gal)'].includes(k)).map(([k, v]) => <tr key={k}><td>{k[0].toUpperCase() + k.slice(1)}</td><td>{v}</td></tr>)}
              <tr className="no-print"><td>Fuel plan</td><td className="rmp-sub">add a “Fuel” note with the stage and transit schedule (or use the Fuel page) for stop-by-stop fuel</td></tr>
            </tbody></table>
          : <p className="rmp-sub">No collab note titled “Car” yet (lines like “Stage miles: 98.4”, “Transit miles: 152”, “MPG: 14”, “Tank (gal): 15”).</p>}
      </section>

      {/* Stop-by-stop fuel plan */}
      {fuelPlan && fuelPlan.missing.length === 0 && (
        <section className="rmp-page">
          <Header trip={trip} rev={rev} section="Fuel plan" />
          <h2>Fuel plan</h2>
          <div className="rmp-keep"><FuelSummary plan={fuelPlan} /></div>
          <FuelTable plan={fuelPlan} />
          <p className="rmp-sub">Burn at {fuelIn.stageMpg} mpg on stages and {fuelIn.transitMpg} mpg on transits; each fuel stop adds what the next stretch needs plus the {fuelPlan.reserveGal.toFixed(1)} gal reserve, unless it says full or splash.</p>
        </section>
      )}

      {/* Local resources + weather */}
      <section className="rmp-page">
        <Header trip={trip} rev={rev} section="Local resources & weather" />
        <h2>Local resources</h2>
        {model.resources.length === 0 && <p className="rmp-sub">No fuel, parts, tire, grocery, hardware, medical or food places in this plan yet.</p>}
        {RESOURCE_TYPES.filter(t => model.resources.some(p => p.rmpType === t)).map(t => (
          <div key={t} className="rmp-keep">
            <h3>{t}</h3>
            <table className="rmp-table">
              <thead><tr><th>Place</th><th>Address / phone</th><th>Hours</th><th>To service</th><th>To lodging</th></tr></thead>
              <tbody>{model.resources.filter(p => p.rmpType === t).map(p => (
                <tr key={p.id}>
                  <td><b>{p.name}</b>{placeNotes(p) && <div className="rmp-sub">{placeNotes(p)}</div>}</td>
                  <td>{p.address}{p.phone && <div>{p.phone}</div>}</td>
                  <td>{placeHours(p)}</td>
                  <td>{eta(etas[p.id], 'svc', !!model.service)}</td>
                  <td>{eta(etas[p.id], 'lodge', !!model.lodging)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ))}
        <h2>Weather{model.hq || model.service ? <span className="rmp-sub"> at {(model.hq || model.service).name}</span> : null}</h2>
        <table className="rmp-table">
          <thead><tr><th>Day</th><th>High / low</th><th>Conditions</th><th>Sunrise / sunset</th></tr></thead>
          <tbody>{model.days.map(d => {
            const w = weather[d.date]
            return <tr key={d.id}><td>{fmtDate(d.date)}</td>
              {w?.unavailable || !w ? <td colSpan={3} className="rmp-sub">{w ? 'Forecast not available yet (16-day window)' : '…'}</td>
                : <><td>{W(w)}</td><td>{w.main}{w.precipitation_sum ? ` · ${(w.precipitation_sum / 25.4).toFixed(2)} in` : ''}</td><td>{[w.sunrise, w.sunset].filter(Boolean).join(' / ')}</td></>}
            </tr>
          })}</tbody>
        </table>
      </section>

      {/* One schedule page per day */}
      {model.days.map(d => {
        const rows = dayRows(d, model.placeById, who).filter(keepRow)
        return (
          <section className="rmp-page" key={d.id}>
            <Header trip={trip} rev={rev} section={fmtDate(d.date, { weekday: 'long' })} />
            {d.notes && <p className="rmp-lede">{d.notes}</p>}
            <table className="rmp-table rmp-schedule">
              {/* The day heading lives in the table head so it repeats on every printed sheet of a long day. */}
              <thead>
                <tr className="rmp-dayhead"><th colSpan={4}>
                  {d.title || `Day ${d.day_number}`} <span>{fmtDate(d.date)}{car ? ` · Car ${car}` : ''}{rev ? ` · ${rev}` : ''}</span>
                </th></tr>
                <tr><th>Time</th><th>Location</th><th>Description</th><th>Personnel</th></tr>
              </thead>
              <tbody>{rows.map((r, i) => (
                <tr key={i} className={r.auto ? 'rmp-auto' : undefined}>
                  <td className="rmp-time">{hhmm(r.time)}{isNextDay(r.time) ? ' +1' : ''}{r.end ? `–${hhmm(r.end)}` : ''}</td>
                  <td>{r.where}</td><td>{r.what}</td><td>{r.who}</td>
                </tr>
              ))}</tbody>
            </table>
            {rows.some(r => r.auto) && <p className="rmp-sub">Grey rows are planning assumptions (⚙) added by RMP; confirm on the day.</p>}
          </section>
        )
      })}

      {/* Bookings */}
      <section className="rmp-page">
        <Header trip={trip} rev={rev} section="Bookings" />
        <h2>Bookings: who stays where</h2>
        <table className="rmp-table">
          <thead><tr><th>Booking</th><th>Check-in</th><th>Check-out</th><th>Where</th><th>Conf.</th><th>Who</th></tr></thead>
          <tbody>{reservations.map(r => {
            const acc = r.accommodation_id != null
            const inDate = acc ? `${fmtDate(dayDate(r.accommodation_start_day_id), { weekday: 'short', month: 'short', day: 'numeric' })} ${r.accommodation_check_in || ''}`
              : fmtWhen(r.reservation_time)
            const outDate = acc ? `${fmtDate(dayDate(r.accommodation_end_day_id), { weekday: 'short', month: 'short', day: 'numeric' })} ${r.accommodation_check_out || ''}`
              : fmtWhen(r.reservation_end_time)
            return (
              <tr key={r.id}>
                <td><b>{r.title || r.accommodation_name}</b><div className="rmp-sub">{r.type}{r.status ? ` · ${r.status}` : ''}</div>{r.notes && <div className="rmp-sub">{r.notes}</div>}</td>
                <td>{inDate}</td><td>{outDate}</td>
                <td>{r.accommodation_name || r.location || r.place_name}</td>
                <td>{r.confirmation_number}</td>
                <td>{who(r.travelers)}</td>
              </tr>
            )
          })}</tbody>
        </table>
      </section>

      {/* Checklists */}
      {(todos.length > 0 || packing.length > 0) && (
        <section className="rmp-page">
          <Header trip={trip} rev={rev} section="Checklists" />
          <h2>Checklists</h2>
          {[...groupBy(todos), ...groupBy(packing)].map(([cat, items]) => (
            <div key={cat} className="rmp-check rmp-keep">
              <h3>{cat}</h3>
              <ul>{items.map(t => <li key={`${cat}-${t.id}`}><span className="rmp-box">{t.checked ? '☒' : '☐'}</span> {t.name}</li>)}</ul>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}

const FUEL_KEYS = ['car', 'tank', 'tank (gal)', 'reserve', 'reserve %', 'reserve (%)', 'mpg', 'fuel economy', 'stage mpg', 'transit mpg', 'start fuel', 'start fuel (gal)', 'stage miles', 'transit miles']

/** A Car-note value that is not a number yet ("(confirm for car 262)") prints as written, or "confirm". */
function confirm(v?: string): string {
  return v && v.trim() ? v : 'confirm'
}

function eta(e: { svc?: Eta; lodge?: Eta } | undefined, k: 'svc' | 'lodge', hasTarget: boolean): string {
  if (!hasTarget) return '—'
  if (!e || !(k in e)) return '…'
  const v = e[k]
  if (v === 'none') return 'no route'
  if (!v) return 'n/a (routing unavailable)'
  return `${fmtDuration(v.s)} · ${(v.m / 1609.34).toFixed(1)} mi`
}

function fmtWhen(v?: string | null): string {
  if (!v) return ''
  const [d, t] = String(v).split('T')
  return `${fmtDate(d, { weekday: 'short', month: 'short', day: 'numeric' })}${t ? ' ' + t.slice(0, 5) : ''}`
}

function groupBy(items: Any[]): [string, Any[]][] {
  const m = new Map<string, Any[]>()
  for (const t of items) {
    const k = t.category || 'General'
    if (!m.has(k)) m.set(k, [])
    m.get(k)!.push(t)
  }
  return [...m.entries()]
}
