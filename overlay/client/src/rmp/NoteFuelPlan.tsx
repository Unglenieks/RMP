import { rmpBookNote } from './crewRoles'
// Car owns the figures, Fuel owns the schedule and its live calculation. Existing notes remain the source for print and crew links.
import { useMemo } from 'react'
import { crossCheck, fuelInputs, parseFuelSchedule, planFuel, rmpPlanMetric, type FuelPlan, type FuelSchedule } from './fuel'
import { rmpCarConflicts, rmpCarFigureProblems } from './fuelFields'
import FuelTable, { FuelSummary } from './FuelTable'
import { keyValues } from './printModel'
import './print.css'

type NoteLike = { id?: number; title?: string | null; content?: string | null }

/** Which fuel note a note is: the Fuel note (the schedule) or the Car note (the figures); null for any other. */
export function rmpFuelNoteKind(title: string | null | undefined): 'fuel' | 'car' | null {
  const t = String(title ?? '').trim()
  return /^fuel\b/i.test(t) ? 'fuel' : /^car\b/i.test(t) ? 'car' : null
}

export interface RmpNoteFuel {
  schedule: FuelSchedule
  plan: FuelPlan | null
  metric: boolean
  jugGal: number | null
  /** Everything the crew should fix or know, each in plain words. */
  problems: string[]
  /** Car figures written twice that disagree: no plan is worked out until one line goes. */
  conflicts: string[]
}

/** The plan from a Car note's and a Fuel note's text, with its problems; what the notes show under their text. */
export function rmpNoteFuel(carText: string, fuelText: string, hasCar = true): RmpNoteFuel {
  const kv = keyValues(carText)
  const schedule = parseFuelSchedule(fuelText)
  const metric = rmpPlanMetric(carText, fuelText)
  // A figure written twice that disagrees gives no plan anywhere until one line goes (R3 Astra 2, R4 Astra 1/3).
  const conflicts = rmpCarConflicts(carText, metric).map(c => c.label)
  const inputs = fuelInputs(kv, metric)
  const plan = schedule.items.length && !conflicts.length ? planFuel(schedule, inputs) : null
  const problems: string[] = []
  if (!hasCar) problems.push('No Car note yet: add a note titled “Car” with the tank, reserve and consumption figures.')
  problems.push(...rmpCarFigureProblems(kv, metric, carText))
  for (const s of schedule.skipped) problems.push(`Fuel note line ${s.line} “${s.text}” isn't read: start it with Stage:, Transit: or Fuel:, and end a stage or transit with its distance (${metric ? '22.9 km' : '14.2'}).`)
  if (plan?.missing.length) problems.push(`The plan needs ${plan.missing.join(', ')} in the Car note to work out.`)
  for (const it of schedule.items) if (it.kind !== 'fuel' && it.est) problems.push(`Fuel note line ${it.line} “${it.label}” is an estimate (~), not a distance from the itinerary.`)
  if (plan && !plan.missing.length) {
    for (const r of plan.rows) {
      if (!r.warn) continue
      const where = `${r.item.kind === 'fuel' ? 'Fuel stop' : r.item.kind === 'stage' ? 'Stage' : 'Transit'} “${r.item.label}”`
      // The supps' max stage distance between refuels, counted from this row (planFuel marks the stretch's first row).
      const supps = /([\d.]+ stage km \([\d.]+ mi\)) before the next refuel; (the supps allow [\d.]+ km)/.exec(r.warn)
      const rest = (supps ? r.warn.replace(supps[0], '') : r.warn).split('; ').map(x => x.trim()).filter(Boolean)
      for (const part of rest) problems.push(`${where}: ${part}.`)
      if (supps) problems.push(`The supps refuel rule is broken: ${supps[1]} from “${r.item.label}” before the next refuel; ${supps[2]}.`)
    }
    problems.push(...crossCheck(kv, plan).map(s => `${s}: one of them is wrong.`))
  }
  return { schedule, plan, metric, jugGal: inputs.jugGal ?? null, problems, conflicts }
}

/** The one-line format hint shown in the Fuel and Car notes (it replaced the retired Fuel page's help). */
export function rmpFuelNoteHint(kind: 'fuel' | 'car', metric: boolean): string {
  return kind === 'fuel'
    ? `One line per item, in running order: “Stage: SS1 Rocky Ridge, ${metric ? '19.0 km' : '11.8'}”, “Transit: Service A → SS1, ${metric ? '22.9 km' : '14.2'}”, “Fuel: Service A” (or “, full”, “, splash ${metric ? '20 L' : '5 gal'}”, “, unknown”). Mark an estimate “~${metric ? '14 km' : '14'}”; a “# Source: …” line prints.`
    : `One figure per line: “${metric ? 'Tank (L): 60' : 'Tank (gal): 15.9'}”, “Reserve %: 15”, “${metric ? 'Stage L/100km: 47' : 'Stage MPG: 9'}”, “${metric ? 'Transit L/100km: 15' : 'Transit MPG: 21'}”, optional “Jug (L): 20”, “Max stage km between refuels: 45”, “Stage miles: …” and “Transit miles: …” to check the schedule.`
}

/** Under a Fuel or Car note's text: the live plan, its problems and the format hint. `content` is the note's text as
 *  shown (or as typed in the editor); `notes` the trip's notes, to find the other one. Nothing for any other note. */
export default function RmpNoteFuelPlan({ title, content, notes, noteId, variant = 'desktop', selectedLine }: { title: string | null | undefined; content: string | null | undefined; notes: readonly NoteLike[]; noteId?: number | null; variant?: 'desktop' | 'phone'; selectedLine?: number }) {
  const kind = rmpFuelNoteKind(title)
  const other = useMemo(() => rmpBookNote(notes.filter(n => n.id !== noteId),kind === 'fuel' ? 'car' : 'fuel'), [notes, noteId, kind])
  const car = kind === 'car' ? String(content ?? '') : String(other?.content ?? '')
  const fuel = kind === 'fuel' ? String(content ?? '') : String(other?.content ?? '')
  const r = useMemo(() => rmpNoteFuel(car, fuel, kind === 'car' || !!other), [car, fuel, kind, other])
  const used = kind ? rmpBookNote(notes, kind) : undefined
  // A note being created is judged by the same rule as the book, as the newest note (R5 Astra 3): an exact "Car" over an
  // older "Car #901" takes over, so say that instead of claiming it will be ignored.
  const NEW = Number.MAX_SAFE_INTEGER
  const takesOver = !!kind && noteId == null && !!used && (rmpBookNote([...notes, { id: NEW, title } as NoteLike], kind) as { id?: unknown } | undefined)?.id === NEW
  if (!kind) return null
  const takeover = takesOver && used ? <p className="rmp-warn" role="status">Once created, the Crew Book uses this note for the {kind === 'car' ? 'car figures' : 'fuel schedule'} instead of “{String(used.title ?? '').trim()}”.</p> : null
  // Another note holds this role (a second "Car", or "Car repairs"): say so instead of claiming the plan uses it (Panel v1 R1 Astra 3).
  // A new note that would lose to an existing one says so while it is written (R4 Astra 5).
  if (used && !takesOver && (noteId == null ? true : used.id !== noteId)) return <section data-rmp-note-fuel className="rmp-notefuel" aria-label="Not the Crew Book note">
    <p className="rmp-sub">The Crew Book uses the note “{String(used.title ?? '').trim()}” for the {kind === 'car' ? 'car figures' : 'fuel schedule'}, not this one.</p>
  </section>
  const carProblems = r.problems.filter(p => !p.startsWith('Fuel note line'))
  if (kind === 'car') return <section data-rmp-note-fuel className="rmp-notefuel" aria-label="Car figures">
    {takeover}
    <strong>{other ? 'The Fuel card uses these figures for the full plan.' : 'No Fuel note yet. Add a schedule in Fuel.'}</strong>
    {carProblems.length > 0 && <div data-rmp-fuel-problems className="rmp-notefuel-problems" role="status">{carProblems.map((p,i) => <p className="rmp-warn" key={i}>{p}</p>)}</div>}
    <p className="rmp-sub">{rmpFuelNoteHint(kind, r.metric)}</p>
  </section>
  const small = variant === 'phone'
  return (
    <section data-rmp-note-fuel className={`rmp-notefuel ${small ? 'rmp-notefuel-phone' : ''}`} aria-label="Fuel plan">
      {takeover}
      <div className="rmp-notefuel-head">Fuel plan <span className="rmp-sub">worked out from the saved car figures and this schedule</span></div>
      {r.problems.length > 0 && (
        <ul data-rmp-fuel-problems className="rmp-notefuel-problems" role="status">
          {r.problems.map((p, i) => <li key={i} className="rmp-warn">{p}</li>)}
        </ul>
      )}
      {!r.plan
        ? <p className="rmp-sub">{r.conflicts.length ? `No stop-by-stop plan until the Car note's ${r.conflicts.join(' and ').toLowerCase()} figures agree.` : 'No schedule lines yet.'}</p>
        : r.plan.missing.length ? null
          : <div className="rmp-print rmp-notefuel-plan">
              <FuelSummary plan={r.plan} jugGal={r.jugGal} sources={r.schedule.sources} metric={r.metric} />
              <FuelTable selectedLine={selectedLine} plan={r.plan} metric={r.metric} />
            </div>}
      <p data-rmp-fuel-hint className="rmp-sub rmp-notefuel-hint">How this works: {rmpFuelNoteHint(kind, r.metric)}</p>
    </section>
  )
}
