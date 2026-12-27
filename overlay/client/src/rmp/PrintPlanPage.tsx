import { rmpCarConflicts } from './fuelFields'
import { rmpBookNote } from './crewRoles'
// RMP print module: the trip re-framed as a Radix movement plan, US Letter,
// black-and-white safe. Sections follow the Sno*Drift 2026 REV 02-01 plan.
// Reads existing endpoints only (bundle, collab notes, weather) plus public OSRM
// routing for ETAs, which the app's own route lines already use. No server changes.
import { useEffect, useMemo, useState } from 'react'
import { rmpDayHasBothTags, rmpIsFallBackNight } from '@trek/shared' // RMP
import { rmpTimeCell } from './printClock'
import { useParams, useSearchParams } from 'react-router'
import { apiClient, tripsApi } from '../api/client'
import { useAuthStore } from '../store/authStore'
import { useTranslation } from '../i18n'
import {
  type Any, VENUE_TYPES, RESOURCE_TYPES, appendixBooking, carNumber, cToF, dayHeadZone, dayRows, fmtDate, fmtDuration,
  keyValues, nameResolver, num, placeHours, placeNotes, placeType, placeZone, zoneChange, zoneShort,
} from './printModel'
import { rmpTrackKm } from './stageTrack'
import { rmpNotePeopleIds } from './notePeople'
import { KM_PER_MI, L_PER_GAL, crossCheck, fuelInputs, parseFuelSchedule, planFuel, rmpPlanMetric } from './fuel'
import FuelTable, { FuelSummary } from './FuelTable'
import { useMemoState } from './memoState'
import { RMP_TRAVEL_RADIUS_KM, eventCentre, isTravelDay, km, pt } from './overviewDays'
import { rmpGatedFetch } from './routeGate'
import './print.css'
import { rmpRouterBase } from './routerClient' // RMP (P7 R1)
import { rmpTransportWhere } from './transportText' // RMP (P7 R1)

const OSRM = 'https://routing.openstreetmap.de/routed-car/route/v1/driving'

// One decimal for figures on paper (a converted 26 L/100km is 9.046714… mpg).
const r1 = (n: number) => Math.round(n * 10) / 10

type Eta = { s: number; m: number } | 'none' | null

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** Driving time/distance a → b from public OSRM. null = unavailable after retries (the
 *  public router refuses bursts now and then); 'none' = no route exists. */
async function drive(a: Any, b: Any): Promise<Eta> {
  if (a?.lat == null || b?.lat == null) return null
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await rmpGatedFetch(`${rmpRouterBase('driving') ?? OSRM}/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false`) // RMP: the server's own router when it has one (P7 R1, Neon 8)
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
  // The revision is remembered per plan on this device, so a reprint keeps its REV mark (field test 2, F9).
  const revKey = `rmp:print-rev:${id}`
  const rev = params.get('rev') ?? (() => { try { return localStorage.getItem(revKey) || '' } catch { return '' } })()
  const { t } = useTranslation()
  useEffect(() => { const r = params.get('rev'); if (r != null) try { localStorage.setItem(revKey, r) } catch { /* private window */ } }, [params, revKey])
  // Booking types in the app's words ("Entry, permits & tickets", "Accommodation"), not TREK's ids (B7).
  const typeLabel = (type: string) => { const k = `reservations.type.${type}`; const v = t(k); return v && v !== k ? v : type }
  const me = useAuthStore(s => s.user)
  // Kept across remounts (see memoState): a print preview can remount the page.
  const [b, setB] = useMemoState<Any | null>(`print:${id}:bundle`, null)
  const [notes, setNotes] = useMemoState<Any[]>(`print:${id}:notes`, [])
  const [notesState, setNotesState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [err, setErr] = useState<string | null>(null)
  const [weather, setWeather] = useMemoState<Record<string, Any>>(`print:${id}:weather`, {})
  const [etas, setEtas] = useMemoState<Record<string, { svc?: Eta; lodge?: Eta }>>(`print:${id}:etas`, {})

  useEffect(() => {
    tripsApi.bundle(id!).then(setB).catch(e => setErr(String(e?.message || e)))
    // Contacts, Car and Fuel come from these notes: Print waits for them (Panel FT2 R1, Sol 9).
    setNotesState('loading')
    apiClient.get(`/trips/${id}/collab/notes`).then(r => { setNotes(r.data?.notes || []); setNotesState('ready') }).catch(() => setNotesState('error'))
  }, [id])

  const model = useMemo(() => {
    if (!b) return null
    const places: Any[] = b.places || []
    const placeById = new Map<number, Any>(places.map(p => [p.id, p]))
    const typed: Any[] = places.map((p: Any) => ({ ...p, rmpType: placeType(p) }))
    const allResources = typed.filter(p => p.rmpType && RESOURCE_TYPES.includes(p.rmpType))
    const venues = typed.filter(p => !allResources.includes(p))
      .sort((x, y) => (VENUE_TYPES.indexOf(x.rmpType) + 1 || 99) - (VENUE_TYPES.indexOf(y.rmpType) + 1 || 99))
    // The event's own places: a plan also holds the shop, hotels on the tow and airports, so "the lodging"
    // is the one nearest the event, not the first one entered.
    const centre = eventCentre(places)
    const dist = (p: Any, to: [number, number] | null) => { const a = pt(p); return a && to ? km(a, to) : Infinity }
    const nearAll = (p: Any) => dist(p, centre) <= RMP_TRAVEL_RADIUS_KM
    const findType = (t: string, re: RegExp, to: [number, number] | null) => {
      const of = typed.filter(p => p.rmpType === t)
      const list = of.length ? of : typed.filter(p => re.test(p.name))
      return list.slice().sort((x, y) => dist(x, to) - dist(y, to))[0]
    }
    const hq = findType('Rally HQ', /\bHQ\b|headquarters/i, centre)
    const service = findType('Service park', /service/i, centre)
    const lodging = findType('Lodging', /lodging|hotel|inn\b|airbnb|vrbo/i, pt(service) || pt(hq) || centre)
    // Resources near the event get drive times; the ones on the way there (fuel on the tow) get their own table.
    const resources = allResources.filter(p => !centre || nearAll(p))
    const enRoute = allResources.filter(p => !resources.includes(p))
    const days: Any[] = (b.days || []).slice().sort((a: Any, c: Any) => a.day_number - c.day_number)
    const dayById = new Map<number, Any>(days.map(d => [d.id, d]))
    // The event's zone: times in another zone (the drive from Marquette, ET) are marked on paper (field test 3, M6).
    const zone = placeZone(service) || placeZone(hq) || placeZone(centre)
    return { places, placeById, venues, resources, enRoute, service, lodging, hq, days, dayById, centre, zone }
  }, [b])

  // ETAs from each local resource to service and to lodging.
  useEffect(() => {
    if (!model) return
    let stop = false
    ;(async () => {
      const out: Record<string, { svc?: Eta; lodge?: Eta }> = {}
      for (const p of model.resources) {
        // Already worked out for this place where it stands now (a remount, or the page reopened).
        // Keyed by both ends: moving the lodging or the service park must not reuse an old drive time.
        const at = `${p.lat},${p.lng}>${model.service?.lat},${model.service?.lng}|${model.lodging?.lat},${model.lodging?.lng}`
        const had = etas[p.id]
        if (had && (had as Any).at === at && had.svc !== null && had.lodge !== null) { out[p.id] = had; continue }
        // From the resource TO service / lodging, as the column headings say.
        out[p.id] = {
          svc: model.service ? await drive(p, model.service) : undefined,
          lodge: model.lodging ? await drive(p, model.lodging) : undefined,
          at,
        } as { svc?: Eta; lodge?: Eta }
        await sleep(300)
        if (stop) return
        setEtas(prev => ({ ...prev, ...out }))
      }
      setEtas(prev => ({ ...prev, ...out }))
    })()
    return () => { stop = true }
  }, [model])

  // Weather per day: at the rally HQ (else service) on event days; on a travel day, where the day ends.
  useEffect(() => {
    if (!model) return
    const eventAt = model.hq || model.service || model.venues[0]
    const today = new Date(); today.setHours(0, 0, 0, 0)
    for (const d of model.days) {
      if (!d.date) continue
      const stops: Any[] = (d.assignments || []).map((a: Any) => a.place || model.placeById.get(a.place_id)).filter((p: Any) => p?.lat != null)
      const at = isTravelDay(d, d.assignments || [], model.placeById, model.centre) && stops.length ? stops[stops.length - 1] : eventAt
      if (!at) continue
      const ahead = (new Date(d.date + 'T12:00:00').getTime() - today.getTime()) / 864e5
      if (ahead < -1) { setWeather(w => ({ ...w, [d.date]: { state: 'past', where: at.name } })); continue }
      if (ahead > 15) { setWeather(w => ({ ...w, [d.date]: { state: 'later', where: at.name } })); continue }
      apiClient.get('/weather', { params: { lat: at.lat, lng: at.lng, date: d.date, lang: 'en' } })
        .then(r => setWeather(w => ({ ...w, [d.date]: { ...r.data, where: at.name } })))
        .catch(() => setWeather(w => ({ ...w, [d.date]: { state: 'failed', where: at.name } })))
    }
  }, [model])

  if (err) return <div className="rmp-print rmp-print-page"><p>Could not load the plan: {err}</p></div>
  if (!b || !model) return <div className="rmp-print rmp-print-page"><p>Loading…</p></div>

  const trip: Any = b.trip || {}
  const members: Any[] = b.members || []
  const reservations: Any[] = b.reservations || []
  const todos: Any[] = b.todoItems || []
  const packing: Any[] = b.packingItems || []
  const car = carNumber(trip.title)
  const contacts = rmpBookNote(notes,'contacts')
  const carNote = rmpBookNote(notes,'car')
  const kv = keyValues(carNote?.content || '')
  const fuelNote = rmpBookNote(notes,'fuel')
  const schedule = parseFuelSchedule(fuelNote?.content || '')
  const metric = rmpPlanMetric(carNote?.content || '', fuelNote?.content || '')
  const carConflicts = rmpCarConflicts(carNote?.content || '', metric)
  const fuelIn = fuelInputs(kv, metric)
  // The car summary in the plan's units, the other in brackets (Panel FT3 R1, Astra: page 4 led with gallons on a
  // metric plan while the fuel table led with litres).
  const vol = (g: number) => metric ? `${r1(g * L_PER_GAL)} L (${r1(g)} gal)` : `${r1(g)} gal (${r1(g * L_PER_GAL)} L)`
  const dist = (mi: number) => metric ? `${(mi * KM_PER_MI).toFixed(1)} km` : `${mi.toFixed(1)} mi`
  // A stage with the organiser's line attached says so on paper, with its length (Panel FT3 R1, Astra).
  // Beside it, the itinerary's figure for one run from the Fuel note, so a wrong or partial file shows (P5 R1, Fable F-12).
  const itineraryMiles = (name: string): number | null => {
    const key = (s: string) => s.toLowerCase().replace(/^\s*ss\s*\d+(\s*\/\s*\d+)*\s*/, '').replace(/\s*\([^)]*\)\s*$/, '').replace(/\s+(i{1,3}|iv|\d|run\s*\d)\s*$/, '').replace(/\s*·.*$/, '').trim()
    const want = key(name)
    const hit = schedule.items.find(i => i.kind === 'stage' && key(i.label) === want)
    return hit && 'miles' in hit ? hit.miles : null
  }
  const trackNote = (p: { route_geometry?: string | null; name?: string }) => {
    if (!p.route_geometry) return ''
    const len = (km: number) => (metric ? `${km.toFixed(2)} km` : `${(km / KM_PER_MI).toFixed(2)} mi (${km.toFixed(2)} km)`)
    const it = itineraryMiles(String(p.name || ''))
    try { const km = rmpTrackKm(JSON.parse(p.route_geometry)); return `Stage line attached · ${len(km)}${it != null ? ` · itinerary ${len(it * KM_PER_MI)}` : ''}` } catch { return 'Stage line attached' }
  }
  const cons = (mpg: number) => mpg > 0 ? (metric ? `${r1(235.215 / mpg)} L/100 km (${r1(mpg)} mpg)` : `${r1(mpg)} mpg (${r1(235.215 / mpg)} L/100 km)`) : '—'
  // No stop-by-stop plan from figures that disagree: the Car section says which, beside the figures (R3/R4 Astra 2-3).
  const fuelPlan = schedule.items.length && !carConflicts.length ? planFuel(schedule, fuelIn) : null
  // What the paper must say about the fuel plan: disagreeing totals, and Fuel-note lines it had to leave out.
  const fuelNotes = fuelPlan ? [
    ...crossCheck(kv, fuelPlan),
    ...(schedule.skipped.length ? [`Fuel plan incomplete: ${schedule.skipped.length} Fuel note line(s) not understood and left out (${schedule.skipped.map(x => `line ${x.line}`).join(', ')})`] : []),
  ] : []
  // The tank in the plan's units, read as the Car fields read it ("Tank (gal): 54 L" is 54 L, R4 Astra 2).
  const stageMi = num(kv['stage miles']), transitMi = num(kv['transit miles']), mpg = num(kv['mpg']), tank = carConflicts.some(c => c.key === 'tank') ? null : fuelIn.tank
  const totalMi = stageMi != null || transitMi != null ? (stageMi || 0) + (transitMi || 0) : null
  const fuelGal = totalMi != null && mpg ? totalMi / mpg : null
  const myId = me?.id
  const myName = me?.username || ''
  // Rows that name their people by id are filtered by id; only an older text tag falls back to the name.
  // Explicit ids decide first, even when the label reads "All Team" (Panel FT3 R2, Sol).
  const keepRow = (r: { whoIds: number[]; who: string }) =>
    !mine || (r.whoIds.length ? r.whoIds.includes(myId as number) : (!r.who || /all team/i.test(r.who) || !!(myName && r.who.includes(myName))))
  const dayDate = (dayId?: number | null) => (dayId != null ? model.dayById.get(dayId)?.date : null)
  // The crew: the plan's owner (the chief, even before they are on a row), the guests, and anyone on a row.
  const assignedIds = new Set<number>(trip?.user_id != null ? [Number(trip.user_id)] : [])
  for (const d of (b?.days || []) as Any[]) {
    for (const a of d.assignments || []) for (const p of a.participants || []) assignedIds.add(p.user_id)
    for (const n of d.notes_items || []) for (const id of rmpNotePeopleIds(n)) assignedIds.add(id)
  }
  const who = nameResolver(members, assignedIds)
  // Each booking's resolved start/end zones, from the daily sheets' rows.
  const bookingZoneById = new Map<number, { start?: string; end?: string; endUnknown?: boolean }>()
  for (const d of model.days) for (const r of dayRows(d, model.placeById, who, reservations, model.days)) {
    if (!r.booking || r.resId == null) continue
    const e = bookingZoneById.get(r.resId) ?? {}
    if (r.resEnd) { if (r.zone) e.end = r.zone } else { if (r.zone) e.start = r.zone; if (r.endZone) e.end = r.endZone }
    if (r.endUnknown) e.endUnknown = true // the arrival's zone is unknown: "?" as on the day page (P5 R4, Astra)
    bookingZoneById.set(r.resId, e)
  }
  const W = (s: Any) => s?.temp_max != null
    ? `${cToF(s.temp_max)}° / ${cToF(s.temp_min)}°F`
    : s?.temp != null ? `${cToF(s.temp)}°F` : ''

  return (
    <div className="rmp-print rmp-print-page">
      <div className="rmp-toolbar no-print">
        <button onClick={printWhenReady} disabled={notesState !== 'ready'}>{notesState === 'ready' ? 'Print / Save as PDF' : notesState === 'loading' ? 'Loading contacts and fuel…' : 'Contacts and fuel did not load: reload to print'}</button>
        <label>Revision <input value={rev} placeholder="REV 01-01"
          onChange={e => { const p = new URLSearchParams(params); p.set('rev', e.target.value); try { localStorage.setItem(revKey, e.target.value) } catch { /* private window */ } setParams(p, { replace: true }) }} /></label>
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
        <p className="rmp-dates">{fmtDate(trip.start_date)} – {fmtDate(trip.end_date)}</p>
        {publicDescription(trip.description) && <p className="rmp-lede">{publicDescription(trip.description)}</p>}
        <p className="rmp-rev">{rev ? <b>{rev}</b> : 'Movement Plan'}{mine && myName ? ` · ${myName}'s rows` : ''} · printed {new Date().toLocaleDateString('en-US')}</p>
      </section>

      {/* Venues, contacts, car */}
      <section className="rmp-page">
        <Header trip={trip} rev={rev} section="Venues & contacts" />
        <h2>Venues</h2>
        <table className="rmp-table">
          <thead><tr><th>Type</th><th>Place</th><th>Address</th><th>Phone</th><th>Notes</th></tr></thead>
          <tbody>{model.venues.map(p => (
            <tr key={p.id}><td>{p.rmpType || ''}</td><td><b>{p.name}</b></td><td>{p.address}</td><td>{p.phone}</td><td>{placeNotes(p)}{trackNote(p) && <div className="rmp-sub">{trackNote(p)}</div>}</td></tr>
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
              {carConflicts.map(c => <tr key={c.key}><td>{c.label}</td><td className="rmp-warn">Conflict: {c.lines.join(' / ')}. Keep one line in the Car note; there is no stop-by-stop fuel plan until then.</td></tr>)}
                <tr><td>Tank</td><td>{fuelIn.tank != null ? vol(fuelIn.tank) : confirm(kv['tank (gal)'] ?? kv['tank'])}</td></tr>
                <tr><td>Reserve</td><td>{fuelIn.reservePct ?? 15} %{fuelIn.reservePct == null ? ' (default)' : ''}</td></tr>
                <tr><td>{metric ? 'Stage consumption' : 'Stage MPG'}</td><td>{fuelIn.stageMpg != null ? cons(fuelIn.stageMpg) : confirm(kv['stage mpg'] ?? kv['mpg'])}</td></tr>
                <tr><td>{metric ? 'Transit consumption' : 'Transit MPG'}</td><td>{fuelIn.transitMpg != null ? cons(fuelIn.transitMpg) : confirm(kv['transit mpg'] ?? kv['mpg'])}</td></tr>
                {fuelIn.startGal != null && <tr><td>Start fuel</td><td>{vol(fuelIn.startGal)}</td></tr>}
                {Object.entries(kv).filter(([k]) => !FUEL_KEYS.includes(k)).map(([k, v]) => <tr key={k}><td>{keyLabel(k)}</td><td>{v}</td></tr>)}
              </tbody></table>
              {fuelPlan.missing.length > 0
                ? <>
                    <table className="rmp-table rmp-kv"><tbody>
                      <tr><td>Stage miles</td><td>{fuelPlan.stageMiles.toFixed(1)}</td></tr>
                      <tr><td>Transit miles</td><td>{fuelPlan.transitMiles.toFixed(1)}</td></tr>
                      <tr><td>Total competitive + transit</td><td><b>{(fuelPlan.stageMiles + fuelPlan.transitMiles).toFixed(1)} mi</b></td></tr>
                    </tbody></table>
                    <p className="rmp-sub">{carConflicts.length ? carConflicts.map(c => `${c.label} is written twice and the figures disagree (${c.lines.join(', ')}). Keep one line in the Car note; there is no stop-by-stop plan until then.`).join(' ') : `The stop-by-stop fuel plan needs ${fuelPlan.missing.join(', ')} in the Car note.`}</p>
                  </>
                : <p className="rmp-lede"><b>{dist(fuelPlan.stageMiles + fuelPlan.transitMiles)}</b> ({dist(fuelPlan.stageMiles)} stage, {dist(fuelPlan.transitMiles)} transit) · <b>{vol(fuelPlan.burnGal)}</b> burned · add <b>{vol(fuelPlan.addGal)}</b> at {fuelPlan.adding} stop{fuelPlan.adding === 1 ? '' : 's'}{fuelPlan.warnings + fuelNotes.length ? <span className="rmp-warn"> · {fuelPlan.warnings + fuelNotes.length} warning{fuelPlan.warnings + fuelNotes.length === 1 ? '' : 's'}</span> : null}. Stop by stop: the Fuel plan page of this printout.</p>}
            </>
          : carNote
          ? <table className="rmp-table rmp-kv"><tbody>
              {kv['car'] && <tr><td>Car</td><td>{kv['car']}</td></tr>}
              {/* A conflict makes fuelPlan null, so the paper says so here, beside the figures (R5 Opus F1, Astra 2). */}
              {carConflicts.map(c => <tr key={'conflict-' + c.key}><td>{c.label}</td><td className="rmp-warn">Conflict: {c.lines.join(' / ')}. Keep one line in the Car note; there is no fuel plan or estimate until then.</td></tr>)}
              {stageMi != null && <tr><td>Stage miles</td><td>{stageMi}</td></tr>}
              {transitMi != null && <tr><td>Transit miles</td><td>{transitMi}</td></tr>}
              {totalMi != null && <tr><td>Total competitive + transit</td><td><b>{totalMi.toFixed(1)} mi</b></td></tr>}
              {!carConflicts.some(c => c.key === 'tank') && (tank != null || kv['tank (gal)'] || kv['tank (l)'] || kv['tank']) && <tr><td>Tank</td><td>{tank != null ? vol(tank) : (kv['tank (gal)'] ?? kv['tank (l)'] ?? kv['tank'])}</td></tr>}
              {(mpg != null || kv['mpg']) && <tr><td>Fuel economy</td><td>{mpg != null ? `${mpg} mpg` : kv['mpg']}</td></tr>}
              {!carConflicts.length && fuelGal == null && totalMi != null && <tr><td>Estimated fuel</td><td className="rmp-sub">needs this car's MPG (and tank) in the Car note</td></tr>}
              {!carConflicts.length && fuelGal != null && <tr><td>Estimated fuel</td><td><b>{fuelGal.toFixed(1)} gal</b>{tank ? ` (${(fuelGal / tank).toFixed(1)} tanks)` : ''}</td></tr>}
              {Object.entries(kv).filter(([k]) => !['car', 'stage miles', 'transit miles', 'mpg', 'tank', 'tank (gal)', 'tank (l)'].includes(k) && !carConflicts.some(c => (c.key === 'startGal' && k.startsWith('start fuel')) || (c.key === 'stageMpg' && k.startsWith('stage ') && k !== 'stage miles') || (c.key === 'transitMpg' && k.startsWith('transit ') && k !== 'transit miles'))).map(([k, v]) => <tr key={k}><td>{k[0].toUpperCase() + k.slice(1)}</td><td>{v}</td></tr>)}
              {!schedule.items.length && <tr className="no-print"><td>Fuel plan</td><td className="rmp-sub">add a “Fuel” note with the stage and transit schedule for stop-by-stop fuel</td></tr>}
            </tbody></table>
          : <p className="rmp-sub">No collab note titled “Car” yet (lines like “Stage miles: 98.4”, “Transit miles: 152”, “MPG: 14”, “Tank (gal): 15”).</p>}
      </section>

      {/* Stop-by-stop fuel plan */}
      {fuelPlan && fuelPlan.missing.length === 0 && (
        <section className="rmp-page">
          <Header trip={trip} rev={rev} section="Fuel plan" />
          <h2>Fuel plan</h2>
          <div className="rmp-keep"><FuelSummary plan={fuelPlan} jugGal={fuelIn.jugGal} notes={fuelNotes} sources={schedule.sources} metric={metric} /></div>
          {/* Above the table, so it never spills onto a page of its own (Panel FT2 R2, Sol 6). */}
          <p className="rmp-sub">Burn at {cons(fuelIn.stageMpg ?? 0)} on stages and {cons(fuelIn.transitMpg ?? 0)} on transits; each fuel stop adds what the next stretch needs plus the {vol(fuelPlan.reserveGal)} reserve, unless it says full or splash.</p>
          <FuelTable plan={fuelPlan} metric={metric} />
        </section>
      )}

      {/* Local resources + weather */}
      <section className="rmp-page">
        <Header trip={trip} rev={rev} section="Local resources & weather" />
        <h2>Local resources</h2>
        {/* Printed while drive times are still coming in: say so on paper, not only on screen (P5 R2, Sol). */}
        {model.resources.length > 0 && Object.keys(etas).length < model.resources.length &&
          <p className="rmp-sub rmp-warn">Drive times still being worked out when printed ({Object.keys(etas).length} of {model.resources.length}); a blank is not a "no".</p>}
        {model.resources.length === 0 && <p className="rmp-sub">No fuel, parts, tire, grocery, hardware, medical or food places in this plan yet.</p>}
        {RESOURCE_TYPES.filter(t => model.resources.some(p => p.rmpType === t)).map(t => (
          <div key={t} className="rmp-keep">
            <h3>{t}</h3>
            <table className="rmp-table">
              <thead><tr><th>Place</th><th>Address / phone</th><th>Hours</th><th>To service</th><th>To {model.lodging ? String(model.lodging.name).split(' · ').pop() : 'lodging'}</th></tr></thead>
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
        {(model.service || model.lodging) && model.resources.length > 0 &&
          <p className="rmp-sub">Drive times to service: {model.service?.name || '—'} · to lodging: {model.lodging?.name || '—'}.</p>}
        {model.enRoute.length > 0 && <div className="rmp-keep">
          <h3>On the way</h3>
          <table className="rmp-table">
            <thead><tr><th>Type</th><th>Place</th><th>Address / phone</th><th>Hours</th></tr></thead>
            <tbody>{model.enRoute.map(p => (
              <tr key={p.id}><td>{p.rmpType}</td><td><b>{p.name}</b>{placeNotes(p) && <div className="rmp-sub">{placeNotes(p)}</div>}</td>
                <td>{p.address}{p.phone && <div>{p.phone}</div>}</td><td>{placeHours(p)}</td></tr>
            ))}</tbody>
          </table>
        </div>}
        <h2>Weather</h2>
        <table className="rmp-table">
          <thead><tr><th>Day</th><th>Where</th><th>High / low</th><th>Conditions</th><th>Sunrise / sunset</th></tr></thead>
          <tbody>{model.days.map(d => {
            const w = weather[d.date]
            const msg = !w ? '…' : w.state === 'past' ? 'Past day' : w.state === 'later' ? 'Forecast opens 16 days ahead' : w.state === 'failed' ? 'Forecast unavailable (try again)' : null
            return <tr key={d.id}><td>{fmtDate(d.date)}</td><td>{w?.where || ''}</td>
              {msg ? <td colSpan={3} className="rmp-sub">{msg}</td>
                : <><td>{W(w)}</td><td>{w.main}{w.precipitation_sum ? ` · ${(w.precipitation_sum / 25.4).toFixed(2)} in` : ''}</td><td>{[w.sunrise, w.sunset].filter(Boolean).join(' / ')}</td></>}
            </tr>
          })}</tbody>
        </table>
      </section>

      {/* One schedule page per day */}
      {model.days.map(d => {
        const rows = dayRows(d, model.placeById, who, reservations, model.days).filter(keepRow) // RMP: with the day's flights and other timed bookings
        // On the fall-back night written out, a tagged row shows its own CDT or CST in the time cell (Panel FT3 R7, Sol).
        // Each row's own zone decides, not only the event's (a plan with no HQ typed has none; Panel FT3 R9, Astra).
        const bothTags = rmpDayHasBothTags(rows.map(r => r.zoneText ?? r.what)) || rmpIsFallBackNight(model.zone, d.date) || rows.some(r => rmpIsFallBackNight(r.zone, d.date))
        // The header names the day's own zone (most rows); rows in another zone are tagged (P5 R5, Opus R4-7).
        const headZone = dayHeadZone(rows, model.zone, d.date)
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
                <tr><th>Time{headZone ? ` (${zoneShort(headZone, d.date)})` : ''}{headZone && zoneChange(headZone, d.date) ? <div className="rmp-tz">{zoneChange(headZone, d.date)}</div> : null}</th><th>Location</th><th>Description</th><th>Personnel</th></tr>
              </thead>
              <tbody>{rows.map((r, i) => (
                <tr key={i} className={r.auto ? 'rmp-auto' : undefined}>
                  <td className="rmp-time">{rmpTimeCell(r, d.date, bothTags, headZone).map((p, i) => (p.tz ? <span key={i} className="rmp-tz">{p.text}</span> : <span key={i}>{p.text}</span>))}</td>
                  <td>{r.where}</td><td>{r.what}{r.conflict ? <span className="rmp-sub"> ⚠ Clock conflict: {r.conflict}. Fix the time or the text; the calendar carries no alarm time until they agree.</span> : null}</td><td>{r.who}</td>
                </tr>
              ))}</tbody>
              {/* In the table's foot, so it prints with the day's last rows, never alone on a page (Panel FT3 R1, Astra). */}
              {rows.some(r => r.auto) && <tfoot><tr><td colSpan={4} className="rmp-sub">Grey rows are planning assumptions (⚙) added by RMP; confirm on the day.</td></tr></tfoot>}
            </table>
          </section>
        )
      })}

      {/* Bookings */}
      <section className="rmp-page">
        <Header trip={trip} rev={rev} section="Bookings" />
        <h2>Bookings</h2>
        <table className="rmp-table">
          <thead><tr><th>Booking</th><th>From / check-in</th><th>To / check-out</th><th>Where</th><th>Conf.</th><th>Who</th></tr></thead>
          <tbody>{reservations.map(r => {
            const acc = r.accommodation_id != null
            const inDate = acc ? `${fmtDate(dayDate(r.accommodation_start_day_id), { weekday: 'short', month: 'short', day: 'numeric' })} ${r.accommodation_check_in || ''}`
              : `${fmtWhen(r.reservation_time)}`
            const outDate0 = acc ? `${fmtDate(dayDate(r.accommodation_end_day_id), { weekday: 'short', month: 'short', day: 'numeric' })} ${r.accommodation_check_out || ''}`
              : fmtWhen(r.reservation_end_time)
            // Each end's zone as the day sheets read it, else by the same rule for a booking on no sheet; the title, tags and
            // codes from the print model (appendixBooking; P7 R2, Sol 4 / Opus 3 / Neon 3).
            const ap = acc ? null : appendixBooking(r, bookingZoneById.get(Number(r.id)), model.placeById, trip?.start_date ?? null, model.days)
            const outDate = `${outDate0}${ap?.toTag ?? ''}`
            return (
              <tr key={r.id}>
                <td><b>{ap?.title || r.title || r.accommodation_name}</b><div className="rmp-sub">{typeLabel(r.type)}{r.status ? ` · ${r.status}` : ''}</div>{ap?.legs.map((l, i) => <div key={i} className="rmp-sub" data-rmp-leg>{`Leg ${i + 1}: ${l}`}</div>) /* RMP (P8 R1, Sol 5 / Opus 3) */}{r.notes && <div className="rmp-sub">{r.notes}</div>}</td>
                <td>{inDate}{ap?.fromTag ?? ''}</td><td>{outDate}</td>
                <td>{r.accommodation_name || r.location || r.place_name || rmpTransportWhere(r)}</td>
                <td>{ap ? ap.conf : r.confirmation_number}</td>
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

/** The trip description without the internal line older `rmp branch` runs added ("Car 901 plan, branched from trip #7 (…)."). */
export function publicDescription(d?: string | null): string {
  return String(d || '').replace(/\n*\s*Car \S+ plan, branched from trip #\d+[^\n]*/g, '').trim()
}

const FUEL_KEYS = ['car', 'tank', 'tank (gal)', 'tank (l)', 'reserve', 'reserve %', 'reserve (%)', 'mpg', 'fuel economy', 'stage mpg', 'transit mpg',
  'stage l/100km', 'stage l/100 km', 'transit l/100km', 'transit l/100 km', 'l/100km', 'l/100 km', 'start fuel', 'start fuel (gal)', 'start fuel (l)', 'stage miles', 'transit miles']
/** A Car-note key as written on a car sheet: "jug (l)" → "Jug (L)", "stage km" → "Stage km". */
const keyLabel = (k: string) => (k[0].toUpperCase() + k.slice(1)).replace(/\(l\)/g, '(L)').replace(/\bl\/100 ?km\b/g, 'L/100km')

/** A Car-note value that is not a number yet ("(confirm for car 262)") prints as written, or "confirm". */
function confirm(v?: string): string {
  return v && v.trim() ? v : 'confirm'
}

/** Print once the logos have loaded: a logo still loading when the print preview snapshots the page
 *  prints as an empty box (seen at phone width). */
async function printWhenReady() {
  const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('.rmp-print img'))
  await Promise.all(imgs.map(i => (i.complete ? Promise.resolve() : i.decode().catch(() => undefined))))
  window.print()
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
