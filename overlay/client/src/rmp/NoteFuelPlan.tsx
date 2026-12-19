// RMP (P9, Daniel 2026-12-19): the fuel plan works itself out in the notes. The Fuel and Car collab notes show the
// computed stop-by-stop plan directly under their text, in the note's view and while it is edited, recalculated live
// from what is written (the same fuel.ts calculator and table the printout and share brief use). Problems are said
// inline in plain words: lines it can't read, figures in a unit it doesn't know, `~` estimates, a breach of the supps
// refuel rule, and Car-note totals that disagree with the schedule. Editing the note is how figures change: there is no
// separate calculator page (the old /trips/:id/fuel link opens the Fuel note).
import { useMemo } from 'react'
import { crossCheck, fuelInputs, parseFuelSchedule, planFuel, rmpPlanMetric, type FuelPlan, type FuelSchedule } from './fuel'
import { rmpCarFigureProblems } from './fuelFields'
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
}

/** The plan from a Car note's and a Fuel note's text, with its problems; what the notes show under their text. */
export function rmpNoteFuel(carText: string, fuelText: string, hasCar = true): RmpNoteFuel {
  const kv = keyValues(carText)
  const schedule = parseFuelSchedule(fuelText)
  const metric = rmpPlanMetric(carText, fuelText)
  const inputs = fuelInputs(kv)
  const plan = schedule.items.length ? planFuel(schedule, inputs) : null
  const problems: string[] = []
  if (!hasCar) problems.push('No Car note yet: add a note titled “Car” with the tank, reserve and consumption figures.')
  problems.push(...rmpCarFigureProblems(kv, metric))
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
  return { schedule, plan, metric, jugGal: inputs.jugGal ?? null, problems }
}

/** The one-line format hint shown in the Fuel and Car notes (it replaced the retired Fuel page's help). */
export function rmpFuelNoteHint(kind: 'fuel' | 'car', metric: boolean): string {
  return kind === 'fuel'
    ? `One line per item, in running order: “Stage: SS1 Rocky Ridge, ${metric ? '19.0 km' : '11.8'}”, “Transit: Service A → SS1, ${metric ? '22.9 km' : '14.2'}”, “Fuel: Service A” (or “, full”, “, splash ${metric ? '20 L' : '5 gal'}”, “, unknown”). Mark an estimate “~${metric ? '14 km' : '14'}”; a “# Source: …” line prints.`
    : `One figure per line: “${metric ? 'Tank (L): 60' : 'Tank (gal): 15.9'}”, “Reserve %: 15”, “${metric ? 'Stage L/100km: 47' : 'Stage MPG: 9'}”, “${metric ? 'Transit L/100km: 15' : 'Transit MPG: 21'}”, optional “Jug (L): 20”, “Max stage km between refuels: 45”, “Stage miles: …” and “Transit miles: …” to check the schedule.`
}

/** Under a Fuel or Car note's text: the live plan, its problems and the format hint. `content` is the note's text as
 *  shown (or as typed in the editor); `notes` the trip's notes, to find the other one. Nothing for any other note. */
export default function RmpNoteFuelPlan({ title, content, notes, noteId, variant = 'desktop' }: { title: string | null | undefined; content: string | null | undefined; notes: readonly NoteLike[]; noteId?: number | null; variant?: 'desktop' | 'phone' }) {
  const kind = rmpFuelNoteKind(title)
  const other = useMemo(() => notes.find(n => n.id !== noteId && rmpFuelNoteKind(n.title) === (kind === 'fuel' ? 'car' : 'fuel')), [notes, noteId, kind])
  const car = kind === 'car' ? String(content ?? '') : String(other?.content ?? '')
  const fuel = kind === 'fuel' ? String(content ?? '') : String(other?.content ?? '')
  const r = useMemo(() => rmpNoteFuel(car, fuel, kind === 'car' || !!other), [car, fuel, kind, other])
  if (!kind) return null
  const small = variant === 'phone'
  return (
    <section data-rmp-note-fuel className={`rmp-notefuel ${small ? 'rmp-notefuel-phone' : ''}`} aria-label="Fuel plan">
      <div className="rmp-notefuel-head">Fuel plan <span className="rmp-sub">worked out from the {kind === 'fuel' ? 'text above and the Car note' : 'figures above and the Fuel note'}</span></div>
      {r.problems.length > 0 && (
        <ul data-rmp-fuel-problems className="rmp-notefuel-problems" role="status">
          {r.problems.map((p, i) => <li key={i} className="rmp-warn">{p}</li>)}
        </ul>
      )}
      {!r.plan
        ? <p className="rmp-sub">{kind === 'fuel' ? 'No schedule lines yet.' : other ? 'The Fuel note has no schedule lines yet.' : 'No Fuel note yet: add a note titled “Fuel” with the schedule.'}</p>
        : r.plan.missing.length ? null
          : <div className="rmp-print rmp-notefuel-plan">
              <FuelSummary plan={r.plan} jugGal={r.jugGal} sources={r.schedule.sources} metric={r.metric} />
              <FuelTable plan={r.plan} metric={r.metric} />
            </div>}
      <p data-rmp-fuel-hint className="rmp-sub rmp-notefuel-hint">How this works: {rmpFuelNoteHint(kind, r.metric)}</p>
    </section>
  )
}
