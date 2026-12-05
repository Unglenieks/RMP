// Unit checks for the fuel planner (overlay/client/src/rmp/fuel.ts). No dependencies:
//   node --experimental-strip-types tools/test_fuel.mts
import assert from 'node:assert/strict'
import { L_PER_GAL, crossCheck, fuelInputs, parseFuelSchedule, planFuel, setNoteValues } from '../overlay/client/src/rmp/fuel.ts'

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
assert.deepEqual(fuelInputs(kv), { tank: 15, reservePct: 20, stageMpg: 12, transitMpg: 12, startGal: null, jugGal: null })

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

// Metric notice boards: km and litres convert; an unreadable amount or unit is never guessed at
const m = parseFuelSchedule(`Stage: SS1, 16.09 km
Transit: A → B, 10 kms
Fuel: RZ 1, splash 20 L
Fuel: RZ 2, splash 5 jerrycans
Transit: B, -10
Stage: SS9, 10 furlongs`)
assert.equal(m.items.length, 3)
near((m.items[0] as any).miles, 10, '16.09 km'); near((m.items[1] as any).miles, 6.21, '10 km')
assert.equal((m.items[2] as any).mode, 'splash'); near((m.items[2] as any).gal, 20 / L_PER_GAL, 'splash 20 L')
assert.deepEqual(m.skipped.map(x => x.line), [4, 5, 6])
const mk = fuelInputs({ 'tank (l)': '60', 'stage l/100km': '47', 'transit mpg': '14', 'jug (l)': '20' })
near(mk.tank!, 60 / L_PER_GAL, 'tank 60 L'); near(mk.stageMpg!, 5.0, '47 L/100km'); near(mk.jugGal!, 5.28, 'jug 20 L')
near(fuelInputs({ tank: '60 L' }).tank!, 15.85, 'tank "60 L"')

// The Car note's totals are checked against the schedule
assert.equal(crossCheck({ 'stage miles': '103.51', 'transit miles': '105.33' }, { stageMiles: 105.3, transitMiles: 103.5 }).length, 2)  // the field test's swapped columns
assert.equal(crossCheck({ 'stage miles': '90', 'transit miles': '105.33' }, { stageMiles: 105.3, transitMiles: 105.3 }).length, 1)
assert.equal(crossCheck({ 'stage miles': '98.4' }, { stageMiles: 98.4, transitMiles: 0 }).length, 0)

// A cleared figure is removed (it must not come back on reload), and so are its other spellings
assert.equal(setNoteValues('Car: 262\nStart fuel (gal): 4\nTank (L): 60', [['Start fuel (gal)', null], ['Tank (gal)', '15.85', ['Tank (L)', 'Tank']]]),
  'Car: 262\nTank (gal): 15.85')

// Ambiguous input is never read as a figure (Panel FT round 2)
assert.equal(fuelInputs({ tank: '60 qt' }).tank, null)
assert.equal(fuelInputs({ tank: '15.9 gal stock' }).tank, 15.9)
assert.equal(fuelInputs({ tank: '15.9 (stock)' }).tank, 15.9)
const amb = parseFuelSchedule('Stage: SS12\nStage: SS12, 10,5 km\nStage: SS12 Bullet, 10.5 km\nTransit: Service A to SS1 12.4')
assert.deepEqual(amb.skipped.map(x => x.line), [1, 2])
near((amb.items[0] as any).miles, 6.52, 'SS12 10.5 km'); assert.equal(amb.items[0].label, 'SS12 Bullet')
near((amb.items[1] as any).miles, 12.4, 'space-separated miles')

assert.equal(setNoteValues('Start fuel (gal): 4\nCar: 1\nStart fuel (gal): 6', [['Start fuel (gal)', null]]), 'Car: 1')
assert.equal(setNoteValues('Tank (gal): 4\nTank (gal): 6', [['Tank (gal)', '15']]), 'Tank (gal): 15')

// Formats production already accepts keep working (Panel FT round 3)
const old = parseFuelSchedule('Stage: 12\nTransit: 8 mi\nStage: SS3 Bullet, 6')
assert.equal(old.skipped.length, 0); near(old.items.reduce((s, i) => s + ((i as any).miles || 0), 0), 26, 'old formats')
assert.equal(parseFuelSchedule('Stage: SS12').skipped.length, 1)

// Control numbers and decimal commas are not figures (Panel FT round 3)
assert.deepEqual(parseFuelSchedule('Stage: SS 12\nTransit: TC 4\nStage: SS 12, 10.4\nStage: SS 12 10.4 km').items.map(i => (i as any).miles?.toFixed(2)), ['10.40', '6.46'])
assert.equal(fuelInputs({ 'stage l/100km': '12,5' }).stageMpg, null)
assert.equal(fuelInputs({ 'mpg': '1,234' }).stageMpg, null)

assert.equal(fuelInputs({ tank: '60 gal Imperial' }).tank, null)

console.log('fuel: all checks passed')
