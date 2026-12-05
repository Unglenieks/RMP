// Unit checks for the fuel planner (overlay/client/src/rmp/fuel.ts). No dependencies:
//   node --experimental-strip-types tools/test_fuel.mts
import assert from 'node:assert/strict'
import { fuelInputs, parseFuelSchedule, planFuel, setNoteValues } from '../overlay/client/src/rmp/fuel.ts'

const near = (a: number, b: number, msg: string) => assert.ok(Math.abs(a - b) < 0.05, `${msg}: ${a} ≠ ${b}`)

// Parsing
const s = parseFuelSchedule(`# Leg 1
Transit: Service A → SS1, 20
Stage: SS1 Rocky Ridge, 10
- SS: SS2 Long, 12.5 mi
Fuel: Service A
Fuel: Remote refuel, splash 5
Fuel: Service B, full
Liaison: back to HQ 30
Random note line`)
assert.equal(s.items.length, 7)
assert.deepEqual(s.skipped.map(x => x.text), ['Random note line'])
assert.equal(s.items[0].kind, 'transit'); assert.equal((s.items[0] as any).miles, 20); assert.equal(s.items[0].label, 'Service A → SS1')
assert.equal(s.items[2].kind, 'stage'); assert.equal((s.items[2] as any).miles, 12.5)
assert.equal((s.items[4] as any).mode, 'splash'); assert.equal((s.items[4] as any).gal, 5); assert.equal(s.items[4].label, 'Remote refuel')
assert.equal((s.items[5] as any).mode, 'full'); assert.equal(s.items[5].label, 'Service B')
assert.equal(s.items[6].kind, 'transit'); assert.equal((s.items[6] as any).miles, 30)

// Inputs: "MPG" stands in for missing stage/transit MPG; "(confirm…)" is not a number
const kv = { 'tank (gal)': '15', 'reserve %': '20', 'mpg': '12', 'stage mpg': '(confirm for car 262)' }
assert.deepEqual(fuelInputs(kv), { tank: 15, reservePct: 20, stageMpg: 12, transitMpg: 12, startGal: null })

// Missing figures → no rows, names what is missing
const miss = planFuel(parseFuelSchedule('Stage: SS1, 10'), { tank: null, reservePct: null, stageMpg: null, transitMpg: null, startGal: null })
assert.deepEqual(miss.missing, ['Tank (gal)', 'Stage MPG'])
assert.equal(miss.rows.length, 0)

// Walk: tank 15, reserve 20 % (3 gal), stage 5 mpg, transit 20 mpg, start full
const inp = { tank: 15, reservePct: 20, stageMpg: 5, transitMpg: 20, startGal: null }
const p = planFuel(parseFuelSchedule(`Transit: to SS1, 20
Stage: SS1, 25
Fuel: Service A
Stage: SS2, 30
Transit: to service, 40
Fuel: Service B
Stage: SS3, 10`), inp)
near(p.rows[0].after, 14, 'after transit 20 mi @20')
near(p.rows[1].after, 9, 'after SS1 25 mi @5')
// Next stretch: SS2 30/5 = 6 + 40/20 = 2 → 8 gal + 3 reserve = 11; on board 9 → add 2
near(p.rows[2].add!, 2, 'auto add at Service A'); near(p.rows[2].nextGal!, 8, 'next gal'); near(p.rows[2].nextMiles!, 70, 'next miles')
near(p.rows[4].after, 3, 'arrives at B with the reserve')
assert.equal(p.rows[4].warn, undefined)
near(p.rows[5].add!, 2, 'add at B: SS3 2 gal + 3 reserve − 3')
near(p.finishGal, 3, 'finish on reserve')
near(p.stageMiles, 65, 'stage miles'); near(p.transitMiles, 60, 'transit miles')
near(p.burnGal, 16, 'total burn'); near(p.addGal, 4, 'total add'); assert.equal(p.stops, 2); assert.equal(p.warnings, 0)

// A stretch longer than the usable tank is flagged at the stop and where the reserve goes
const long = planFuel(parseFuelSchedule('Fuel: Service\nStage: SS long, 70'), inp)
assert.match(long.rows[0].warn!, /usable tank is 12\.0? gal|usable tank is 12 gal/)
assert.match(long.rows[1].warn!, /into reserve/)
assert.ok(long.warnings >= 2)

// Start fuel too low before the first stop
const low = planFuel(parseFuelSchedule('Transit: out, 140\nFuel: A'), { ...inp, startGal: 6 })
assert.match(low.rows[0].warn!, /out of fuel/)

// Splash adds at most what fits
const sp = planFuel(parseFuelSchedule('Transit: x, 20\nFuel: Remote, splash 5'), inp)
near(sp.rows[1].add!, 1, 'splash capped by tank'); assert.match(sp.rows[1].warn!, /only 1(\.0)? gal fits/)

// Writing values back keeps other lines and adds new keys at the end
assert.equal(
  setNoteValues('Car: 262\nTank (gal): (confirm for car 262)\nStage miles: 98.4', [['Tank (gal)', '15'], ['Stage MPG', '6.5'], ['Reserve %', null]]),
  'Car: 262\nTank (gal): 15\nStage miles: 98.4\nStage MPG: 6.5')

console.log('fuel: all checks passed')
