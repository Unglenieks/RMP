// RMP (Panel FT3 R1, Sol): the drive chip compares real minutes. 08:00 Chicago to 09:20 Detroit leaves 20 minutes.
import { describe, expect, it } from 'vitest'
import { rmpLegSlack, rmpTowSeg } from './tow'

const chicago = { id: 1, lat: 41.88, lng: -87.63 }, detroit = { id: 2, lat: 42.33, lng: -83.05 }
const day = { id: 10, date: '2026-11-01' }
const a = (id: number, t: string, place: object, order: number) => ({ id, assignment_time: t, place, order_index: order })

describe('RMP leg slack', () => {
  it('counts the zone change', () => {
    const slack = rmpLegSlack([day], { '10': [a(1, '08:00', chicago, 0), a(2, '09:20', detroit, 1)] })
    expect(slack.get(1)).toBe(20)
  })
  it('warns on a 40 min drive with 20 min left, and on an overlap', () => {
    const seg = { duration: 2400, mode: 'driving', durationText: '40 min', drivingText: '40 min' } as never
    expect((rmpTowSeg(seg, false, 20) as { noteText?: string }).noteText).toContain('short')
    expect((rmpTowSeg(seg, false, -10) as { noteText?: string }).noteText).toContain('50 min short')
    // Any shortfall shows, as fill and check report it: 49 min with 45 left is 4 min short (P5 R3, Fable F7).
    const seg49 = { duration: 2940, mode: 'driving', durationText: '49 min', drivingText: '49 min' } as never
    expect((rmpTowSeg(seg49, false, 45) as { noteText?: string }).noteText).toContain('4 min short')
    expect((rmpTowSeg(seg49, false, 49) as { noteText?: string }).noteText).toBeUndefined()
  })
})

describe('RMP leg slack across the clock change', () => {
  it('counts a fall-back night at its real length', () => {
    const lm = { id: 3, lat: 47.65, lng: -70.15 }
    const slack = rmpLegSlack([{ id: 11, date: '2026-10-31' }], { '11': [a(5, '23:30', lm, 0), a(6, '02:30', lm, 1)] })
    expect(slack.get(5)).toBe(240)
  })
})

describe('RMP leg slack between different people', () => {
  it('leaves rows of different crews alone', () => {
    const p = { id: 4, lat: 47.6, lng: -70.1 }
    const slack = rmpLegSlack([{ id: 12, date: '2026-10-30' }], { '12': [
      { ...a(7, '19:15', p, 0), participants: [{ user_id: 2 }] }, { ...a(8, '19:30', p, 1), participants: [{ user_id: 1 }] }] })
    // Two crews with nobody in common have their own paths (rmpRouteGroups): no drive between them (field test 5, B8).
    expect(slack.has(7)).toBe(false)
  })
  it('shows no drive between two groups\' rows', async () => {
    const { rmpTowSeg } = await import('./tow')
    const seg = rmpTowSeg({ duration: 114600, distance: 2806000, durationText: '31 h 50 min', drivingText: '31 h 50 min', distanceText: '1743.9 mi' } as never, false, NaN)
    expect([seg.durationText, seg.distanceText, seg.distance, seg.noteText]).toEqual(['', '', 0, 'another group: not one drive'])
  })
})

describe('RMP leg slack with a written zone', () => {
  it('reads "(ET)" on a Chicago row as Eastern, like the feed', () => {
    const slack = rmpLegSlack([day], { '10': [{ ...a(1, '08:00', chicago, 0), notes: 'Call from the shop 08:00 (ET)' }, a(2, '09:20', detroit, 1)] })
    expect(slack.get(1)).toBe(80)
  })
})

describe('RMP towing chips', () => {
  it('reads the tow state just before arrival', async () => {
    const { rmpTowingStops } = await import('./tow')
    const p = { id: 9, lat: 47.6, lng: -70.1 }
    const out = rmpTowingStops([{ id: 13, day_number: 1 }], { '13': [
      { ...a(20, '08:00', p, 0), notes: 'Depart towing' }, { ...a(21, '19:30', p, 1), notes: 'Ceremonial start' }, { ...a(22, '21:00', p, 2), notes: 'Riviera' }] },
      { '13': [{ text: 'Crew truck only; the trailer stays at service', time: '20:40' }] })
    expect(out.has(20)).toBe(true)
    expect(out.has(21)).toBe(false)
  })
})

describe('RMP leg slack on the fall-back night (Sol R8)', () => {
  const chi = { id: 31, lat: 41.88, lng: -87.63 }
  it('00:40 to 01:10 (CST) is 90 minutes', () => {
    const slack = rmpLegSlack([{ id: 14, date: '2026-10-31' }], { '14': [a(40, '00:40', chi, 0), { ...a(41, '01:10', chi, 1), notes: 'Release 01:10 (CST)' }] })
    expect(slack.get(40)).toBe(90)
  })
  it('01:30 (CST) to 02:10 is 40 minutes', () => {
    const slack = rmpLegSlack([{ id: 15, date: '2026-10-31' }], { '15': [{ ...a(42, '01:30', chi, 0), notes: 'Leave 01:30 (CST)' }, a(43, '02:10', chi, 1)] })
    expect(slack.get(42)).toBe(40)
  })
})

describe('RMP leg slack from a service that ends in the repeated hour (Sol R9)', () => {
  const chi = { id: 32, lat: 41.88, lng: -87.63 }
  it('01:50 CDT to 01:35 CST, then 02:10: 35 minutes from the real end', () => {
    const svc = { ...a(50, '01:50', chi, 0), assignment_end_time: '01:35', notes: 'Trailer service 01:50 CDT to 01:35 CST' }
    const slack = rmpLegSlack([{ id: 16, date: '2026-10-31' }], { '16': [svc, a(51, '02:10', chi, 1)] })
    expect(slack.get(50)).toBe(35)
  })
  it('an ordinary end still counts from the end', () => {
    const svc = { ...a(52, '10:00', chi, 0), assignment_end_time: '10:30' }
    const slack = rmpLegSlack([{ id: 17, date: '2026-10-24' }], { '17': [svc, a(53, '11:00', chi, 1)] })
    expect(slack.get(52)).toBe(30)
  })
})

describe('RMP leg slack with a single end tag (Astra R10)', () => {
  const chi = { id: 33, lat: 41.88, lng: -87.63 }
  it('00:50 to 01:10 (CST), then 01:30 (CST): 20 minutes', () => {
    const watch = { ...a(60, '00:50', chi, 0), assignment_end_time: '01:10', notes: 'Radio watch 00:50 to 01:10 (CST)' }
    const slack = rmpLegSlack([{ id: 18, date: '2026-10-31' }], { '18': [watch, { ...a(61, '01:30', chi, 1), notes: 'Pickup 01:30 (CST)' }] })
    expect(slack.get(60)).toBe(20)
  })
})

describe('RMP leg slack follows the order the day shows (Sol R10)', () => {
  const chi = { id: 34, lat: 41.88, lng: -87.63 }, mke = { id: 35, lat: 43.04, lng: -87.91 }
  it('a save that stores 01:45 (CST) before 01:50 CDT still pairs the service with the handoff after it', async () => {
    const { useTripStore } = await import('../store/tripStore')
    useTripStore.setState({ days: [{ id: 19, date: '2026-10-31' }] } as never)
    const svc = { ...a(70, '01:50', { ...chi, place_time: '01:50' }, 1), assignment_end_time: '01:35', notes: 'Trailer service 01:50 CDT to 01:35 CST' }
    const handoff = { ...a(71, '01:45', { ...mke, place_time: '01:45' }, 0), notes: 'Handoff 01:45 (CST)' }
    const slack = rmpLegSlack([{ id: 19, date: '2026-10-31' }], { '19': [handoff, svc] })
    expect(slack.get(70)).toBe(10)
    expect(slack.has(71)).toBe(false)
  })
})

describe('RMP departures written as notes (P5 R4, Fable F1)', () => {
  const pdx = { id: 31, lat: 45.59, lng: -122.6 }, fm = { id: 32, lat: 45.86, lng: -122.82 }, hotel = { id: 33, lat: 45.85, lng: -122.81 }
  it('starts the drive at a "Leave …" note between the rows', async () => {
    const { rmpLegSlack } = await import('./tow')
    const fri = { id: 40, date: '2026-11-06' }
    const rows = { '40': [a(1, '10:30', pdx, 0), a(2, '11:30', fm, 1)] }
    expect(rmpLegSlack([fri], rows).get(1)).toBe(60)
    expect(rmpLegSlack([fri], rows, { '40': [{ id: 9, time: '10:45', text: 'Leave PDX in the rental pickup' }] }).get(1)).toBe(45)
    expect(rmpLegSlack([fri], rows, { '40': [{ id: 9, time: '10:45', text: 'Coffee' }] }).get(1)).toBe(60)
  })
  it('gives the morning hotel leg the night before\'s +1 departure', async () => {
    const { rmpMorningSlack } = await import('./tow')
    const sun = { id: 50, date: '2026-11-08' }, mon = { id: 51, date: '2026-11-09' }
    const notes = { '50': [{ id: 7, time: '03:15', text: 'Leave the hotel for PDX' }] }
    const rows = { '50': [a(3, '21:00', hotel, 0)], '51': [a(4, '04:00', pdx, 0)] }
    expect(rmpMorningSlack([sun, mon], rows, notes).get(51)).toBe(45)
    expect(rmpMorningSlack([sun, mon], rows, {}).has(51)).toBe(false)
  })
})

describe('RMP stage legs to the track ends (Fable P5 R3 F4; was the stage-pin estimate, Sol P5 R1)', () => {
  const places = [{ id: 5, lat: 45.9, lng: -123.1, route_geometry: '[[45.92,-123.15],[45.95,-123.2],[45.97,-123.3]]' }, { id: 6, lat: 45.86, lng: -122.82 }]
  const pin = { lat: 45.9, lng: -123.1 }, shop = { lat: 45.86, lng: -122.82 }, parc = { lat: 46.0, lng: -123.4 }
  it('routes into a stage to its start and out of it from its finish', async () => {
    const { rmpStageLeg } = await import('./routeGroups')
    expect(rmpStageLeg(shop, pin, places)[1]).toMatchObject({ lat: 45.92, lng: -123.15 })
    expect(rmpStageLeg(pin, parc, places)[0]).toMatchObject({ lat: 45.97, lng: -123.3 })
    expect(rmpStageLeg(pin, pin, places)).toEqual([pin, pin])
    expect(rmpStageLeg(shop, parc, places)).toEqual([shop, parc])
  })
  it('splits a run at the stage and keeps the pin on its legs', async () => {
    const { rmpSplitAtStages, rmpPinLeg } = await import('./routeGroups')
    const runs = rmpSplitAtStages([[shop, pin, pin, parc]], places)
    expect(runs).toHaveLength(2)
    expect(runs[0].map(p => [p.lat, p.lng])).toEqual([[45.86, -122.82], [45.92, -123.15]])
    expect(runs[1].map(p => [p.lat, p.lng])).toEqual([[45.97, -123.3], [45.97, -123.3], [46.0, -123.4]])
    const leg = rmpPinLeg({ from: [45.97, -123.3] as [number, number], to: [46.0, -123.4] as [number, number] }, runs[1][1], runs[1][2])
    expect(leg.from).toEqual([45.9, -123.1])
    expect(leg.to).toEqual([46.0, -123.4])
    // A day with a stage first: the part before it has one point and goes.
    expect(rmpSplitAtStages([[pin, parc]], places)).toHaveLength(1)
    expect(rmpSplitAtStages([[shop, parc]], places)).toEqual([[shop, parc]])
  })
  it('adds each stage run once to the day total', async () => {
    const { rmpDayStageMeters } = await import('./routeGroups')
    const row = (p: { lat: number; lng: number }) => ({ place: p })
    const one = rmpDayStageMeters([row(shop), row(pin), row(parc)], places)
    expect(one).toBeGreaterThan(5000)
    expect(rmpDayStageMeters([row(pin), row(pin), row(parc), row(pin)], places)).toBeCloseTo(2 * one)
    expect(rmpDayStageMeters([row(shop), row(parc)], places)).toBe(0)
  })
  it('treats SS1 and SS2 at one venue as two passes joined by the transit back to the start (P5 R4, Astra)', async () => {
    const { rmpSplitAtStages, rmpStageLeg, rmpDayStageMeters, rmpStagePass } = await import('./routeGroups')
    expect(rmpStagePass('TC2 · SS2 Nehalem Divide Reverse II ATC (transit 11.34 mi)')).toBe('2')
    expect(rmpStagePass('TC2A Regroup In')).toBeNull()
    const notes = ['TC1 · SS1 ATC', 'SS1 · 9.68 mi', 'TC2 · SS2 ATC', 'SS2 · 9.68 mi']
    const pts = [shop, ...notes.map((n, i) => ({ ...pin, n, id: i })), parc]
    const passOf = (p: object) => ({ pass: rmpStagePass((p as { n?: string }).n) })
    const runs = rmpSplitAtStages([pts], places, passOf)
    // shop → start | finish, finish → start (SS2's transit) | finish, finish → parc
    expect(runs.map(r => r.map(p => [p.lat, p.lng]))).toEqual([
      [[45.86, -122.82], [45.92, -123.15]],
      [[45.97, -123.3], [45.97, -123.3], [45.92, -123.15]],
      [[45.97, -123.3], [45.97, -123.3], [46.0, -123.4]],
    ])
    const [a, b] = rmpStageLeg({ ...pin, n: 'SS1' }, { ...pin, n: 'TC2 · SS2' }, places, passOf)
    expect([a.lat, b.lat]).toEqual([45.97, 45.92])
    expect(rmpStageLeg({ ...pin, n: 'TC1 · SS1' }, { ...pin, n: 'SS1' }, places, passOf)[1].lat).toBe(45.9)
    const one = rmpDayStageMeters([{ place: pin }], places)
    expect(rmpDayStageMeters([{ place: shop }, ...notes.map(n => ({ place: pin, notes: n })), { place: parc }], places)).toBeCloseTo(2 * one)
  })
  it('uses each venue own line where pins are shared, and the pin for a reversed line (P5 R4, Opus R4-1, Sol 3)', async () => {
    const { rmpStageEndsAt, rmpStageUnresolved, rmpDayStageMeters } = await import('./routeGroups')
    const shared = [{ id: 1, lat: 45.9, lng: -123.1, route_geometry: '[[45.9,-123.1],[45.95,-123.2]]' },
      { id: 2, lat: 45.9, lng: -123.1, route_geometry: '[[45.9,-123.1],[46.1,-123.6]]' }, { id: 3, lat: 45.9, lng: -123.1 }]
    expect(rmpStageEndsAt(pin, shared, 1)?.end).toEqual({ lat: 45.95, lng: -123.2 })
    expect(rmpStageEndsAt(pin, shared, 2)?.end).toEqual({ lat: 46.1, lng: -123.6 })
    expect(rmpStageEndsAt(pin, shared, 3)).toBeNull() // a venue with no line of its own borrows none of TWO at the pin
    expect(rmpStageEndsAt(pin, shared)).toBeNull() // no venue id: ambiguous, the pin
    expect(rmpStageUnresolved(pin, shared)).toBe(true)
    // P5 R5 (Opus M-1): the row's own venue settles it: its leg is routed by its line, so not an estimate.
    expect(rmpStageUnresolved(pin, shared, 1)).toBe(false)
    expect(rmpStageUnresolved(pin, shared, 2)).toBe(false)
    expect(rmpStageUnresolved(pin, shared, 3)).toBe(true) // its venue has no line and two others share the pin
    // P5 R5 (Opus M-2): a line left on ONE separate imported venue at the stage's pin is used for the stage's drives.
    const lone = [{ id: 4, lat: 45.9, lng: -123.1 }, { id: 5, lat: 45.9, lng: -123.1, route_geometry: '[[45.9,-123.1],[45.95,-123.2]]' }]
    expect(rmpStageEndsAt(pin, lone, 4)?.end).toEqual({ lat: 45.95, lng: -123.2 })
    expect(rmpStageUnresolved(pin, lone, 4)).toBe(false)
    expect(rmpDayStageMeters([{ place: { ...pin, id: 1 } }], shared)).toBeLessThan(rmpDayStageMeters([{ place: { ...pin, id: 2 } }], shared))
    const reversed = [{ id: 9, lat: 45.9, lng: -123.1, route_geometry: '[[45.97,-123.3],[45.95,-123.2],[45.9,-123.1]]' }]
    expect(rmpStageEndsAt(pin, reversed, 9)).toBeNull()
    expect(rmpStageUnresolved(pin, reversed)).toBe(true)
    expect(rmpStageUnresolved(pin, places)).toBe(false)
  })
  it('marks a leg via a stage pin as an estimate only when the line is unusable', async () => {
    const { rmpTowSeg } = await import('./tow')
    const seg = { from: [45.86, -122.82], to: [45.9, -123.1], duration: 2820, distance: 39400, durationText: '47 min', drivingText: '47 min', distanceText: '24.5 mi' }
    const { useTripStore } = await import('../store/tripStore')
    useTripStore.setState({ places } as never)
    expect(rmpTowSeg(seg as never, false).noteText).toBeUndefined()
    useTripStore.setState({ places: [{ id: 5, lat: 45.9, lng: -123.1, route_geometry: '[[45.97,-123.3],[45.9,-123.1]]' }] } as never)
    expect(rmpTowSeg(seg as never, false).noteText).toBe('est. via stage pin')
    // P5 R5 (Opus M-1): at a pin two tracked venues share, the leg's own row says which line routed it: no "est." then.
    const shared = [{ id: 1, lat: 45.9, lng: -123.1, route_geometry: '[[45.9,-123.1],[45.95,-123.2]]' }, { id: 2, lat: 45.9, lng: -123.1, route_geometry: '[[45.9,-123.1],[46.1,-123.6]]' }]
    useTripStore.setState({ places: shared, assignments: { 9: [{ id: 901, place_id: 1 }, { id: 902, place_id: 2 }, { id: 903, place_id: 7 }] } } as never)
    expect(rmpTowSeg(seg as never, false).noteText).toBe('est. via stage pin')
    expect(rmpTowSeg(seg as never, false, undefined, { to: 901 }).noteText).toBeUndefined()
    expect(rmpTowSeg(seg as never, false, undefined, { to: 903 }).noteText).toBe('est. via stage pin')
  })
  it('keys a shared row\'s slack by edge, one per group (P6 R2, Opus M1)', async () => {
    const { rmpLegSlack } = await import('./tow')
    // Sunday: service out (everyone, 13:47) → the drivers' TC3 (14:37, 24 mi) and the crew's walk to the park (13:50).
    const days = [{ id: 8, date: '2026-11-08' }]
    const svc = { id: 801, assignment_time: '13:47', assignment_end_time: '13:47', participants: [], place: { lat: 45.86, lng: -122.82 } }
    const tc3 = { id: 802, assignment_time: '14:37', participants: [{ user_id: 1 }, { user_id: 2 }], place: { lat: 45.9, lng: -123.1 } }
    const park = { id: 803, assignment_time: '13:50', participants: [{ user_id: 3 }, { user_id: 4 }], place: { lat: 45.861, lng: -122.821 } }
    // The service row comes first; the two groups' rows follow it (the planner's order).
    const slack = rmpLegSlack(days as never, { 8: [svc, park, tc3] } as never, {} as never)
    expect(slack.get('801>803')).toBe(3)
    expect(slack.get('801>802')).toBe(50)
    expect(slack.get(801)).toBe(3) // the first leg out, as before
  })
  it('pairs a night departure with the first stop of its own people (P5 R5, Fable F5)', async () => {
    const { rmpMorningSlack } = await import('./tow')
    const days = [{ id: 1, date: '2026-11-08' }, { id: 2, date: '2026-11-09' }]
    const notes = { 1: [{ time: '03:15', text: 'Leave for PDX', rmp_people: '[7,9]' }, { time: '01:00', text: 'Leave for the shop', rmp_people: '[11]' }] }
    const assignments = { 2: [{ id: 21, assignment_time: '04:00', participants: [{ user_id: 7 }, { user_id: 9 }], place: { lat: 45.59, lng: -122.6 } }, { id: 22, assignment_time: '02:30', participants: [{ user_id: 11 }], place: { lat: 45.86, lng: -122.82 } }] }
    // The flyers: 03:15 → 04:00 is 45 min; the tow crew: 01:00 → 02:30 is 90. The day's chip takes the tightest real pair, not
    // the latest departure against the earliest stop (which would be 03:15 → 02:30, no slack at all).
    expect(rmpMorningSlack(days as never, assignments as never, notes as never).get(2)).toBe(45)
  })
})
