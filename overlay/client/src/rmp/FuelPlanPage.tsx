// RMP fuel planner page (/trips/:id/fuel): reads the Car and Fuel collab notes, lets the
// crew try other figures without saving, and writes them back on request.
import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router'
import { apiClient } from '../api/client'
import { keyValues } from './printModel'
import { DEFAULT_RESERVE_PCT, L_PER_GAL, crossCheck, fuelInputs, parseFuelSchedule, planFuel, setNoteValues, type FuelInputs } from './fuel'
import FuelTable, { FuelSummary } from './FuelTable'
import { rmpPrintPath } from './PrintPlanButton'
import { useMemoState } from './memoState'
import './print.css'

type Any = Record<string, any>
type Fields = Record<Exclude<keyof FuelInputs, 'jugGal'>, string> & { jugL: string }

const FIELDS: { key: keyof Fields; label: string; note: string; hint: string; aliases: string[] }[] = [
  { key: 'tank', label: 'Tank (gal)', note: 'Tank (gal)', hint: 'required', aliases: ['Tank (L)', 'Tank'] },
  { key: 'reservePct', label: 'Reserve %', note: 'Reserve %', hint: `default ${DEFAULT_RESERVE_PCT}`, aliases: ['Reserve (%)', 'Reserve'] },
  { key: 'stageMpg', label: 'Stage MPG', note: 'Stage MPG', hint: 'on stages', aliases: ['Stage L/100km', 'Stage L/100 km', 'MPG', 'Fuel economy', 'L/100km', 'L/100 km'] },
  { key: 'transitMpg', label: 'Transit MPG', note: 'Transit MPG', hint: 'on road sections', aliases: ['Transit L/100km', 'Transit L/100 km', 'MPG', 'Fuel economy', 'L/100km', 'L/100 km'] },
  { key: 'startGal', label: 'Start fuel (gal)', note: 'Start fuel (gal)', hint: 'default full tank', aliases: ['Start fuel (L)', 'Start fuel'] },
  { key: 'jugL', label: 'Jug (L)', note: 'Jug (L)', hint: 'for jug count', aliases: ['Jug (gal)', 'Jug', 'Jugs (L)', 'Jugs (gal)'] },
]

const EXAMPLE = `Transit: Service A → SS1, 14.2
Stage: SS1 Rocky Ridge, 11.8
Stage: SS2 Long Lake, 9.6
Transit: SS2 → Service A, 18.0
Fuel: Service A
Stage: SS3 …, 12.0
Fuel: Remote refuel, splash 5`

const r2 = (v: number | null | undefined) => (v == null ? '' : String(Math.round(v * 100) / 100))
const toFields = (i: FuelInputs): Fields => ({
  tank: r2(i.tank), reservePct: r2(i.reservePct), stageMpg: r2(i.stageMpg), transitMpg: r2(i.transitMpg), startGal: r2(i.startGal),
  jugL: i.jugGal ? String(Math.round(i.jugGal * L_PER_GAL)) : '',
})
const fromFields = (f: Fields): FuelInputs => {
  const n = (s: string) => { const v = Number(String(s).trim()); return String(s).trim() !== '' && Number.isFinite(v) && v >= 0 ? v : null }
  const jug = n(f.jugL)
  return { tank: n(f.tank), reservePct: n(f.reservePct), stageMpg: n(f.stageMpg), transitMpg: n(f.transitMpg), startGal: n(f.startGal), jugGal: jug ? jug / L_PER_GAL : null }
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
  const saved = useMemo(() => ({
    fields: toFields(fuelInputs(keyValues(carNote?.content || ''))),
    schedule: String(fuelNote?.content || ''),
  }), [carNote?.content, fuelNote?.content])

  // First load (and after a save) the editors take the notes' values.
  useEffect(() => {
    if (notes == null) return
    setFields(f => f ?? saved.fields)
    setSchedule(s => (s === '' ? saved.schedule : s))
  }, [notes, saved])

  const parsed = useMemo(() => parseFuelSchedule(schedule), [schedule])
  const plan = useMemo(() => planFuel(parsed, fromFields(fields || saved.fields)), [parsed, fields, saved.fields])
  // Compare numbers, not text: "15.0" typed and "15" saved are the same figure.
  const changedFigures = fields != null && JSON.stringify(fromFields(fields)) !== JSON.stringify(fromFields(saved.fields))
  const changedSchedule = schedule !== saved.schedule

  async function saveFigures() {
    if (!fields) return
    setStatus('Saving…')
    const values: [string, string | null, string[]][] = FIELDS.map(f => [f.note, fields[f.key].trim() || null, f.aliases])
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
              <input inputMode="decimal" value={fields[f.key]} placeholder={f.hint}
                onChange={e => setFields({ ...fields, [f.key]: e.target.value })} />
            </label>
          ))}
        </div>
        <div className="rmp-fuel-actions no-print">
          <button disabled={!changedFigures} onClick={saveFigures}>Save figures to Car note</button>
          <button className="rmp-secondary" disabled={!changedFigures} onClick={() => setFields(saved.fields)}>Reset figures</button>
        </div>

        <h3>Schedule</h3>
        <p className="rmp-sub no-print">
          One line per item in running order: <code>Stage: SS1 name, miles</code>, <code>Transit: from → to, miles</code>,{' '}
          <code>Fuel: place</code> (adds what the next stretch needs plus the reserve), <code>Fuel: place, full</code> or <code>Fuel: place, splash 5</code>.
          Distances come from the supps itinerary.
        </p>
        <textarea className="rmp-fuel-schedule no-print" rows={Math.min(24, Math.max(8, schedule.split('\n').length + 1))}
          value={schedule} placeholder={EXAMPLE} spellCheck={false} onChange={e => setSchedule(e.target.value)} />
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
                <FuelSummary plan={plan} jugGal={fromFields(fields).jugGal} notes={crossCheck(keyValues(carNote?.content || ''), plan)} />
                <FuelTable plan={plan} />
              </>}
      </section>
    </div>
  )
}
