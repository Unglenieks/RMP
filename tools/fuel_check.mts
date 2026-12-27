// Fuel plan of a car plan's notes, as the Fuel page and printout compute it (overlay fuel.ts).
// stdin: the collab notes JSON ({"notes": [...]}); stdout: a JSON summary. Used by smoke.sh.
//   node --experimental-strip-types tools/fuel_check.mts < notes.json
import { readFileSync } from 'node:fs'
import { fuelInputs, parseFuelSchedule, planFuel, rmpCarConflicts, rmpPlanMetric } from '../overlay/client/src/rmp/fuel.ts'
import { rmpBookNote } from '../overlay/shared/src/rmp/crewBrief.ts'

const notes: { id?: number; title: string; content: string }[] = JSON.parse(readFileSync(0, 'utf8')).notes || []
// The same Car and Fuel notes the app's Crew Book uses (Panel v1 R2 Astra 3).
const carNote = rmpBookNote(notes, 'car'), fuelNote = rmpBookNote(notes, 'fuel')
const kv: Record<string, string> = {}
for (const line of (carNote?.content || '').split('\n')) {
  const m = /^\s*[-*]?\s*([^:]{1,40}):\s*(.+?)\s*$/.exec(line)
  if (m) kv[m[1].trim().toLowerCase()] = m[2]
}
const sched = parseFuelSchedule(fuelNote?.content || '')
const carText = carNote?.content || '', fuelText = fuelNote?.content || ''
const metric = rmpPlanMetric(carText, fuelText)
const conflicts = rmpCarConflicts(carText, metric)
if (conflicts.length) {
  // Figures written twice that disagree: no plan, and say which (R4 Astra 3).
  console.log(JSON.stringify({ items: sched.items.length, skipped: sched.skipped.length, conflict: conflicts.map(c => c.label), missing: [], stops: 0 }))
  process.exit(0)
}
const p = planFuel(sched, fuelInputs(kv, metric))
const r1 = (n: number) => Math.round(n * 10) / 10
console.log(JSON.stringify({ items: sched.items.length, skipped: sched.skipped.length, missing: p.missing, stage: r1(p.stageMiles), transit: r1(p.transitMiles),
  burn: r1(p.burnGal), add: r1(p.addGal), stops: p.stops, warnings: p.warnings, finish: r1(p.finishGal) }))
