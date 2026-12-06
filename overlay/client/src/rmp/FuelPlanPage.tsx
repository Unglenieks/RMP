// RMP fuel planner page (/trips/:id/fuel): reads the Car and Fuel collab notes, lets the
// crew try other figures without saving, and writes them back on request.
import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router'
import { apiClient } from '../api/client'
import { keyValues } from './printModel'
import { DEFAULT_RESERVE_PCT, consumptionMpg, crossCheck, fuelInputs, parseFuelSchedule, planFuel, rmpPlanMetric, setNoteValues, volumeGal, type FuelInputs } from './fuel'
import FuelTable, { FuelSummary } from './FuelTable'
import { rmpPrintPath } from './PrintPlanButton'
import { useMemoState } from './memoState'
import './print.css'

type Any = Record<string, any>
type Fields = Record<Exclude<keyof FuelInputs, 'jugGal'>, string> & { jugL: string }

// Each field takes the value as the car sheet gives it: "10.6" or "40 L" for the tank, "9" or "26 L/100km" for
// consumption. What is typed is saved as typed (the unit included) under the field's key, and read back with
// its unit; a value that isn't understood blocks Save instead of being saved as something else (field test 2, B4).
type Parse = (s: string) => number | null
export const FIELDS_US: { key: keyof Fields; label: string; note: string; hint: string; aliases: [string, string][]; parse: Parse }[] = [
  { key: 'tank', label: 'Tank (gal, or L)', note: 'Tank (gal)', hint: 'e.g. 10.6 or 40 L', aliases: [['Tank (L)', 'L'], ['Tank', '']], parse: s => volumeGal(s, 'gal') },
  { key: 'reservePct', label: 'Reserve %', note: 'Reserve %', hint: `default ${DEFAULT_RESERVE_PCT}`, aliases: [['Reserve (%)', ''], ['Reserve', '']], parse: s => (/^\s*\d+(\.\d+)?\s*%?\s*$/.test(s) ? parseFloat(s) : null) },
  { key: 'stageMpg', label: 'Stage MPG (or L/100km)', note: 'Stage MPG', hint: 'e.g. 9 or 26 L/100km', aliases: [['Stage L/100km', 'L/100km'], ['Stage L/100 km', 'L/100km'], ['MPG', ''], ['Fuel economy', ''], ['L/100km', 'L/100km'], ['L/100 km', 'L/100km']], parse: s => consumptionMpg(s, 'mpg') },
  { key: 'transitMpg', label: 'Transit MPG (or L/100km)', note: 'Transit MPG', hint: 'e.g. 21 or 11 L/100km', aliases: [['Transit L/100km', 'L/100km'], ['Transit L/100 km', 'L/100km'], ['MPG', ''], ['Fuel economy', ''], ['L/100km', 'L/100km'], ['L/100 km', 'L/100km']], parse: s => consumptionMpg(s, 'mpg') },
  { key: 'startGal', label: 'Start fuel (gal, or L)', note: 'Start fuel (gal)', hint: 'default full tank', aliases: [['Start fuel (L)', 'L'], ['Start fuel', '']], parse: s => volumeGal(s, 'gal') },
  { key: 'jugL', label: 'Jug (L, or gal)', note: 'Jug (L)', hint: 'for jug count', aliases: [['Jug (gal)', 'gal'], ['Jug', 'gal'], ['Jugs (L)', 'L'], ['Jugs (gal)', 'gal']], parse: s => volumeGal(s, 'l') },
]
// A metric plan's figures lead with L and L/100 km, and a bare number is read in them (Panel FT3 R2, Opus R2-6).
export const FIELDS_METRIC: typeof FIELDS_US = [
  { key: 'tank', label: 'Tank (L, or gal)', note: 'Tank (L)', hint: 'e.g. 60 or 15.9 gal', aliases: [['Tank (gal)', 'gal'], ['Tank', 'L']], parse: s => volumeGal(s, 'l') },
  { key: 'reservePct', label: 'Reserve %', note: 'Reserve %', hint: `default ${DEFAULT_RESERVE_PCT}`, aliases: [['Reserve (%)', ''], ['Reserve', '']], parse: s => (/^\s*\d+(\.\d+)?\s*%?\s*$/.test(s) ? parseFloat(s) : null) },
  { key: 'stageMpg', label: 'Stage L/100km (or MPG)', note: 'Stage L/100km', hint: 'e.g. 45 or 5 mpg', aliases: [['Stage L/100 km', 'L/100km'], ['Stage MPG', 'mpg'], ['L/100km', 'L/100km'], ['L/100 km', 'L/100km'], ['MPG', 'mpg']], parse: s => consumptionMpg(s, 'l100') },
  { key: 'transitMpg', label: 'Transit L/100km (or MPG)', note: 'Transit L/100km', hint: 'e.g. 15 or 16 mpg', aliases: [['Transit L/100 km', 'L/100km'], ['Transit MPG', 'mpg'], ['L/100km', 'L/100km'], ['L/100 km', 'L/100km'], ['MPG', 'mpg']], parse: s => consumptionMpg(s, 'l100') },
  { key: 'startGal', label: 'Start fuel (L, or gal)', note: 'Start fuel (L)', hint: 'default full tank', aliases: [['Start fuel (gal)', 'gal'], ['Start fuel', 'L']], parse: s => volumeGal(s, 'l') },
  { key: 'jugL', label: 'Jug (L, or gal)', note: 'Jug (L)', hint: 'for jug count', aliases: [['Jug (gal)', 'gal'], ['Jug', 'gal'], ['Jugs (L)', 'L'], ['Jugs (gal)', 'gal']], parse: s => volumeGal(s, 'l') },
]
// The set in use: US by default, metric on a metric plan (set at each render, before any field is read).
let FIELDS = FIELDS_US

const EXAMPLE = `Transit: Service A → SS1, 14.2
Stage: SS1 Rocky Ridge, 11.8
Stage: SS2 Long Lake, 9.6
Transit: SS2 → Service A, 18.0
Fuel: Service A
Stage: SS3 …, 12.0
Fuel: Remote refuel, splash 5`
// A metric plan's example in km (Panel FT3 R3, Sol).
const EXAMPLE_METRIC = `Transit: Service A → SS1, 22.9 km
Stage: SS1 Rocky Ridge, 19.0 km
Stage: SS2 Long Lake, 15.4 km
Transit: SS2 → Service A, 29.0 km
Fuel: Service A
Stage: SS3 …, 19.3 km
Fuel: Remote refuel, splash 20 L`

/** The Car note's values as written, with the unit a key names carried into the value ("Tank (L): 40" → "40 L"). */
const toFields = (kv: Record<string, string>): Fields => {
  const out = {} as Fields
  for (const f of FIELDS) {
    const hit = [[f.note, ''] as [string, string], ...f.aliases].find(([k]) => (kv[k.toLowerCase()] ?? '').trim() !== '')
    const v = hit ? kv[hit[0].toLowerCase()].trim() : ''
    // The key's unit goes after the number, also when a note follows it ("40 (nominal)" under Tank (L) is
    // "40 L (nominal)"); a unit already written in the value stays (Panel FT2 R2, Sol 1).
    const m = /^(\s*\d+(?:\.\d+)?)(\s*(?:[(#].*)?)$/.exec(v)
    out[f.key] = hit && hit[1] && m ? `${m[1].trim()} ${hit[1]}${m[2] ? ' ' + m[2].trim() : ''}` : v
  }
  return out
}
const parseField = (f: (typeof FIELDS)[number], v: string) => (v.trim() === '' ? null : f.parse(v))
const badFields = (fs: Fields) => FIELDS.filter(f => fs[f.key].trim() !== '' && f.parse(fs[f.key]) == null)
const fromFields = (fs: Fields): FuelInputs => {
  const v = (k: keyof Fields) => parseField(FIELDS.find(f => f.key === k)!, fs[k])
  return { tank: v('tank'), reservePct: v('reservePct'), stageMpg: v('stageMpg'), transitMpg: v('transitMpg'), startGal: v('startGal'), jugGal: v('jugL') }
}

/** The Car-note lines a figures save writes: [key, value, keys it replaces]. Exported for its round-trip test. */
export function rmpCarNoteValues(fields_: typeof FIELDS_US, fields: Fields, savedFields: Fields): [string, string | null, string[]][] {
  const saved = { fields: savedFields }
  const unitOf = (v: string) => (/l\s*\/\s*100/i.test(v) ? 'L/100km' : /\d\s*(l|litres?|liters?)\s*$/i.test(v) ? 'L' : /\d\s*gal(lons?)?\s*$/i.test(v) ? 'gal' : /\d\s*mpg\s*$/i.test(v) ? 'mpg' : '')
  // Only the figures changed here are rewritten; the others keep their key and text as written.
  // Stage and transit can share one "MPG:" line; saving either replaces it, so the other is written out under
  // its own key too, or it would lose its figure (Panel FT2 R3, Astra).
  const changed = new Set(fields_.filter(f => fields[f.key].trim() !== saved.fields[f.key].trim()).map(f => f.key))
  for (const [a, b] of [['stageMpg', 'transitMpg'], ['transitMpg', 'stageMpg']] as const) {
    if (changed.has(a) && fields[b].trim()) changed.add(b)
  }
  return fields_.filter(f => changed.has(f.key)).map(f => {
    const v = fields[f.key].trim()
    const keys: [string, string][] = [[f.note, ''], ...f.aliases]
    const u = unitOf(v)
    // A value in another unit goes under that unit's own key ("5 mpg" in a metric plan's stage field is "Stage MPG: 5",
    // never "Stage L/100km: 5"; Panel FT3 R3, Astra). The shared bare "MPG" key isn't one: it starts with no field name.
    const own = u ? keys.find(([k, ku]) => ku.toLowerCase() === u.toLowerCase() && k.toLowerCase().startsWith(f.note.split(' ')[0].toLowerCase())) : undefined
    const key = own ? own[0] : f.note
    const value = own || u === 'mpg' || (u === 'gal' && /\(gal\)/.test(key)) ? v.replace(/\s*(gal(lons?)?|l|litres?|liters?|mpg|(l|litres?|liters?)\s*\/\s*100\s*km)\s*$/i, '') : v
    return [key, value || null, keys.map(k => k[0]).filter(k => k !== key)]
  })
}

export default function FuelPlanPage() {
  const { id } = useParams()
  // Kept across remounts (see memoState), including figures typed but not saved.
  const [trip, setTrip] = useMemoState<Any | null>(`fuel:${id}:trip`, null)
  const [notes, setNotes] = useMemoState<Any[] | null>(`fuel:${id}:notes`, null)
  const [err, setErr] = useState<string | null>(null)
  const [fields, setFields] = useMemoState<Fields | null>(`fuel:${id}:fields`, null)
  const [schedule, setSchedule] = useMemoState<string>(`fuel:${id}:schedule`, '')
  const [status, setStatus] = useState<string>('')

  const load = () => apiClient.get(`/trips/${id}/collab/notes`).then(r => setNotes(r.data?.notes || [])).catch(e => setErr(String(e?.message || e)))
  useEffect(() => {
    apiClient.get(`/trips/${id}`).then(r => setTrip(r.data?.trip || r.data)).catch(() => setTrip({}))
    load()
  }, [id])

  const carNote = notes?.find(n => /^car\b/i.test(String(n.title || '')))
  const fuelNote = notes?.find(n => /^fuel\b/i.test(String(n.title || '')))
  FIELDS = rmpPlanMetric(carNote?.content || '', fuelNote?.content || '') ? FIELDS_METRIC : FIELDS_US // RMP: the plan's units
  const saved = useMemo(() => ({
    fields: toFields(keyValues(carNote?.content || '')),
    schedule: String(fuelNote?.content || ''),
  }), [carNote?.content, fuelNote?.content])

  // First load (and after a save) the editors take the notes' values.
  useEffect(() => {
    if (notes == null) return
    setFields(f => f ?? saved.fields)
    setSchedule(s => (s === '' ? saved.schedule : s))
  }, [notes, saved])

  const parsed = useMemo(() => parseFuelSchedule(schedule), [schedule])
  // The Car note's other rules (the supps' max stage km between refuels) apply here as on paper (Panel FT2 R4, Opus N1).
  const noteRules = useMemo(() => fuelInputs(keyValues(carNote?.content || '')), [carNote?.content])
  const plan = useMemo(() => planFuel(parsed, { ...fromFields(fields || saved.fields), maxStageMi: noteRules.maxStageMi }), [parsed, fields, saved.fields, noteRules])
  // Compare numbers, not text: "15.0" typed and "15" saved are the same figure.
  const changedFigures = fields != null && JSON.stringify(fromFields(fields)) !== JSON.stringify(fromFields(saved.fields))
  const changedSchedule = schedule !== saved.schedule

  async function saveFigures() {
    if (!fields) return
    setStatus('Saving…')
    if (badFields(fields).length) return
    // Saved under the key that names the unit typed, as a plain number ("40 L" → "Tank (L): 40"), so the Car note
    // and the printout read the way the car sheet does; the other spellings of that figure are removed.
    const values = rmpCarNoteValues(FIELDS, fields, saved.fields)
    try {
      if (carNote) await apiClient.put(`/trips/${id}/collab/notes/${carNote.id}`, { content: setNoteValues(carNote.content || '', values) })
      else await apiClient.post(`/trips/${id}/collab/notes`, { title: 'Car', content: setNoteValues('', values) })
      await load(); setStatus('Saved to the Car note.')
    } catch (e: any) { setStatus(`Could not save: ${e?.response?.data?.error || e?.message || e}`) }
  }
  async function saveSchedule() {
    setStatus('Saving…')
    try {
      if (fuelNote) await apiClient.put(`/trips/${id}/collab/notes/${fuelNote.id}`, { content: schedule })
      else await apiClient.post(`/trips/${id}/collab/notes`, { title: 'Fuel', content: schedule })
      await load(); setStatus('Saved to the Fuel note.')
    } catch (e: any) { setStatus(`Could not save: ${e?.response?.data?.error || e?.message || e}`) }
  }

  if (err) return <div className="rmp-print"><p>Could not load the plan: {err}</p></div>
  if (notes == null || fields == null) return <div className="rmp-print"><p>Loading…</p></div>

  return (
    <div className="rmp-print rmp-fuelpage">
      <div className="rmp-toolbar no-print">
        <a href={`/trips/${id}`}>Back to plan</a>
        <a href={rmpPrintPath(id!)}>Print plan</a>
        <button onClick={() => window.print()}>Print this page</button>
        {status && <span className="rmp-sub" role="status">{status}</span>}
      </div>
      <section className="rmp-page">
        <div className="rmp-runhead"><img src="/text-dark.svg" alt="RMP" /><span>{trip?.title || ''}</span><span className="rmp-runhead-right">Fuel plan</span></div>
        <h2>Fuel plan</h2>
        <p className="rmp-sub no-print">
          Figures come from the <b>Car</b> note, the schedule from the <b>Fuel</b> note. Change anything here to try it out; nothing is saved until you press a Save button.
        </p>
        <div className="rmp-fuel-inputs">
          {FIELDS.map(f => (
            <label key={f.key}>
              <span>{f.label}</span>
              <input value={fields[f.key]} placeholder={f.hint} aria-invalid={badFields(fields).includes(f) || undefined}
                onChange={e => setFields({ ...fields, [f.key]: e.target.value })} />
            </label>
          ))}
        </div>
        {badFields(fields).length > 0 && <p className="rmp-warn" role="alert">Not understood: {badFields(fields).map(f => `${f.label} “${fields[f.key]}”`).join(' · ')}. Write a number, with gal, L, mpg or L/100km where it isn't the field's unit. Nothing is saved until it reads.</p>}
        <div className="rmp-fuel-actions no-print">
          <button disabled={!changedFigures || badFields(fields).length > 0} onClick={saveFigures}>Save figures to Car note</button>
          <button className="rmp-secondary" disabled={!changedFigures} onClick={() => setFields(saved.fields)}>Reset figures</button>
        </div>

        <h3>Schedule</h3>
        <p className="rmp-sub no-print">
          One line per item in running order: <code>Stage: SS1 name, {FIELDS === FIELDS_METRIC ? '19.0 km' : 'miles'}</code>, <code>Transit: from → to, {FIELDS === FIELDS_METRIC ? '22.9 km' : 'miles'}</code>,{' '}
          <code>Fuel: place</code> (adds what the next stretch needs plus the reserve), <code>Fuel: place, full</code> or <code>Fuel: place, splash {FIELDS === FIELDS_METRIC ? '20 L' : '5 gal'}</code>.
          Copy distances from the supps itinerary. Mark one you had to estimate with <code>~</code> (<code>Transit: HQ → SS1, ~14 km</code>) and say where they come from in a <code># Source: …</code> line; both print. A refuel the supps require at a place you don't know yet: <code>Fuel: Leg B refuel, unknown</code> (counted as no fuel).
        </p>
        <textarea className="rmp-fuel-schedule no-print" rows={Math.min(24, Math.max(8, schedule.split('\n').length + 1))}
          value={schedule} placeholder={FIELDS === FIELDS_METRIC ? EXAMPLE_METRIC : EXAMPLE} spellCheck={false} onChange={e => setSchedule(e.target.value)} />
        <div className="rmp-fuel-actions no-print">
          <button disabled={!changedSchedule} onClick={saveSchedule}>Save schedule to Fuel note</button>
          <button className="rmp-secondary" disabled={!changedSchedule} onClick={() => setSchedule(saved.schedule)}>Reset schedule</button>
        </div>
        {parsed.skipped.length > 0 && <p className="rmp-warn">Not understood (ignored): {parsed.skipped.map(s => `line ${s.line} “${s.text}”`).join(' · ')}</p>}

        {plan.missing.length > 0
          ? <p className="rmp-warn">Needs {plan.missing.join(', ')} to work out the plan.</p>
          : parsed.items.length === 0
            ? <p className="rmp-sub">No schedule yet.</p>
            : <>
                <FuelSummary plan={plan} jugGal={fromFields(fields).jugGal} notes={crossCheck(keyValues(carNote?.content || ''), plan)} sources={parsed.sources} metric={rmpPlanMetric(carNote?.content || '', fuelNote?.content || '')} />
                <FuelTable plan={plan} metric={rmpPlanMetric(carNote?.content || '', fuelNote?.content || '')} />
              </>}
      </section>
    </div>
  )
}
