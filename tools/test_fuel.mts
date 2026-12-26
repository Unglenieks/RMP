// Unit checks for the fuel planner (overlay/client/src/rmp/fuel.ts). No dependencies:
//   node --experimental-strip-types tools/test_fuel.mts
import assert from 'node:assert/strict'
import { L_PER_GAL, rmpPlanMetric, consumptionMpg, crossCheck, fuelInputs, volumeGal, parseFuelSchedule, planFuel, setNoteValues } from '../overlay/client/src/rmp/fuel.ts'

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
assert.deepEqual(fuelInputs(kv), { tank: 15, reservePct: 20, stageMpg: 12, transitMpg: 12, startGal: null, jugGal: null, maxStageMi: null })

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

// Units written in the value win over the key; a value with a unit never reads as the bare number (field test 2, B4)
near(consumptionMpg('26 L/100km')!, 9.05, '26 L/100km'); near(consumptionMpg('11 l / 100 km')!, 21.38, '11 L/100km')
assert.equal(consumptionMpg('9 mpg'), 9); assert.equal(consumptionMpg('26 L100'), null); assert.equal(consumptionMpg('about 9'), null)
near(fuelInputs({ 'stage mpg': '26 L/100km', 'transit mpg': '11 L/100km', 'tank (gal)': '40 L' }).stageMpg!, 9.05, 'stage mpg key, L/100km value')
near(fuelInputs({ 'transit mpg': '11 L/100km' }).transitMpg!, 21.38, 'transit mpg key, L/100km value')
near(fuelInputs({ 'tank (gal)': '40 L' }).tank!, 10.57, 'tank (gal) key, L value')
near(fuelInputs({ 'stage l/100km': '26' }).stageMpg!, 9.05, 'metric key')
near(volumeGal('40 L')!, 10.57, '40 L'); assert.equal(volumeGal('20', 'l')! * L_PER_GAL, 20); assert.equal(volumeGal('40 qt'), null)

// Estimated distances and refuels whose place isn't known (field test 2, M1, M3)
const e = parseFuelSchedule('# Source: transits measured on the map\nTransit: HQ → SS1, ~14.2 km\nStage: SS1, 10 est\nStage: SS2, 8\nFuel: Leg B refuel, unknown\nStage: SS3, 12')
assert.deepEqual(e.skipped, []); assert.deepEqual(e.sources, ['Source: transits measured on the map'])
assert.deepEqual(e.items.map(i => (i as any).est ?? false), [true, true, false, false, false])
const ep = planFuel(e, { tank: 10, reservePct: 15, stageMpg: 5, transitMpg: 20, startGal: null })
assert.equal(ep.estimated, 2); assert.equal(ep.stops, 0); assert.equal(ep.addGal, 0)
assert.ok(ep.rows.find(r => (r.item as any).mode === 'unknown')?.warn)
// the stretch from an automatic stop runs past an unknown refuel
const ep2 = planFuel(parseFuelSchedule('Fuel: Service\nStage: A, 10\nFuel: mid-leg, TBC\nStage: B, 10'), { tank: 10, reservePct: 0, stageMpg: 5, transitMpg: 5, startGal: 0 })
near(ep2.rows[0].add!, 4, 'auto stop fuels for both stages')

// Supps refuel rule: max stage km between refuels (Panel FT2 R2, Opus; Tall Pines §18)
const lim = planFuel(parseFuelSchedule('Fuel: Service, full\nStage: B1, 25 km\nStage: B2, 23.8 km\nFuel: Service 2, full\nStage: C1, 20 km'),
  fuelInputs({ 'tank (gal)': '15', 'stage mpg': '6', 'max stage km between refuels': '45' }))
assert.ok(lim.rows[0].warn?.includes('48.8 stage km'), String(lim.rows[0].warn)); assert.ok(!lim.rows[3].warn, String(lim.rows[3].warn))

// A plan's units (field test 4, F4): metric when its notes are written in L and km.
assert.equal(rmpPlanMetric('Car: 141\nTank (L): 60\nStage L/100km: 45', 'Stage: SS1 Bataram, 34.88 km'), true)
assert.equal(rmpPlanMetric('Car: 990\nTank (gal): 15.9\nStage MPG: 6', 'Stage: SS1 Rocky Ridge, 10.4'), false)
assert.equal(rmpPlanMetric('Units: metric\nTank (gal): 15', ''), true)
console.log('fuel: all checks passed')

// Panel v1 R1 Astra 2: in a metric plan a bare "Tank:" / "Start fuel:" is litres, as the Car fields read it.
{
  const m = fuelInputs({ tank: '60', 'start fuel': '10' }, true)
  near(m.tank!, 15.85, 'metric bare tank')
  near(m.startGal!, 2.64, 'metric bare start fuel')
  near(fuelInputs({ tank: '15.9', 'start fuel': '10' }).startGal!, 10, 'US bare start fuel stays gal')
  near(fuelInputs({ 'tank (gal)': '15.9' }, true).tank!, 15.9, 'explicit gal key wins in a metric plan')
  console.log('fuel: metric bare figures OK')
}
