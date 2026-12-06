// RMP (Panel FT3 R1, Opus R1-1): a stage venue with its own line stays a routed stop on the day's route, even when
// the venue is used twice that day; its line is drawn by the place-track layer.
import { describe, expect, it } from 'vitest'
import { projectDayItinerary } from '../components/Map/dayTourProjection'
import { buildDayRouteRuns } from '../components/Map/dayRoutePlan'

const track = JSON.stringify([[47.60, -70.20], [47.61, -70.21], [47.65, -70.25]])
const place = (id: number, lat: number, lng: number, route_geometry: string | null = null) => ({ id, name: `P${id}`, lat, lng, route_geometry })
const places = [place(1, 47.64, -70.15), place(2, 47.60, -70.20, track), place(3, 47.70, -70.30)]
const a = (id: number, placeId: number) => ({ id, day_id: 1, order_index: id, place: places.find(p => p.id === placeId), place_id: placeId })

describe('RMP stage tracks on the day route', () => {
  it('keeps every stop routed, a twice-used track venue included', () => {
    const items = projectDayItinerary([a(1, 1), a(2, 2), a(3, 3), a(4, 2), a(5, 1)] as never, false, places as never)
    expect(items.map(i => i.kind)).toEqual(['stop', 'stop', 'stop', 'stop', 'stop'])
  })
  it('routes every stop on the road, into the twice-used stage at its start and out of it at its finish', () => {
    // P5 R3 (Fable F4): the run breaks at the stage (its line is the stage itself); every other leg stays a road leg.
    const list = [a(1, 1), a(2, 2), a(3, 3), a(4, 2), a(5, 1)]
    const runs = buildDayRouteRuns(1, { days: [{ id: 1, day_number: 1, date: '2026-10-31' }], assignments: { '1': list }, reservations: [],
      accommodations: [], optimizeFromAccommodation: false, toursEnabled: false, places } as never)
    expect(runs.map(r => r.map(p => [p.lat, p.lng]))).toEqual([
      [[47.64, -70.15], [47.60, -70.20]],
      [[47.65, -70.25], [47.70, -70.30], [47.60, -70.20]],
      [[47.65, -70.25], [47.64, -70.15]],
    ])
    // Each moved point keeps its venue pin and row, so the chips land under the same rows.
    expect(runs[1][0]).toMatchObject({ rmpPin: [47.60, -70.20], assignmentId: 2 })
    expect(runs[1][2]).toMatchObject({ rmpPin: [47.60, -70.20], assignmentId: 4 })
  })
})

// Field test 5 (B8) / Panel FT3 R10 (Astra): the crew fly from Marquette while the client tows from Boise. Each group's
// rows make their own line; the evening hotel row for everyone ends both. Not one line from Marquette to Boise.
describe('RMP one line per group', () => {
  const P = (id: number, lat: number, lng: number) => ({ id, name: `P${id}`, lat, lng, route_geometry: null })
  const ps = [P(11, 46.35, -87.40) /* MQT */, P(12, 43.60, -116.20) /* Boise */, P(13, 44.78, -117.83) /* Baker City */,
    P(14, 45.59, -122.60) /* PDX */, P(15, 45.75, -122.88) /* Scappoose */, P(16, 45.86, -122.82) /* hotel */]
  const row = (id: number, placeId: number, who: number[]) => ({ id, day_id: 2, order_index: id, place: ps.find(p => p.id === placeId), place_id: placeId, participants: who.map(user_id => ({ user_id })) })
  const fly = [7, 9], tow = [11, 12]
  const runsOf = (list: unknown[]) => buildDayRouteRuns(2, { days: [{ id: 2, day_number: 2, date: '2026-11-06' }], assignments: { '2': list }, reservations: [],
    accommodations: [], optimizeFromAccommodation: false, toursEnabled: false, places: ps } as never)
  it('draws the flyers and the tow crew apart, both ending at the hotel', () => {
    const runs = runsOf([row(1, 11, fly), row(2, 12, tow), row(3, 13, tow), row(4, 14, fly), row(5, 15, fly), row(6, 16, [...fly, ...tow])])
    const ids = runs.map(r => r.map(p => ps.find(x => x.lat === p.lat)!.id))
    // Marquette to Portland is no drive (over 1,300 km): the flyers' line starts at PDX (P5 R1, Neon).
    expect(ids).toEqual([[14, 15, 16], [12, 13, 16]])
  })
  it('keeps one line on a day where neighbouring rows share someone', () => {
    const runs = runsOf([row(1, 14, fly), row(2, 15, [7]), row(3, 16, [...fly, ...tow])])
    expect(runs.length).toBe(1)
  })
})

// P5 R1 (Sol): a flight filed as "Other" (no airports located) ends the flyers' road line.
describe('RMP a flight breaks the road line', () => {
  const P = (id: number, lat: number, lng: number) => ({ id, name: `P${id}`, lat, lng, route_geometry: null })
  const ps = [P(21, 46.35, -87.40) /* MQT */, P(22, 46.55, -87.39) /* shop */, P(23, 45.59, -122.60) /* PDX */, P(24, 45.75, -122.88)]
  const row = (id: number, placeId: number, time: string) => ({ id, day_id: 3, order_index: id, place: { ...ps.find(p => p.id === placeId), place_time: time }, place_id: placeId, participants: [{ user_id: 7 }] })
  it('draws no road from Marquette to Portland across DL 4150', () => {
    const flight = { id: 31, type: 'other', day_id: 3, end_day_id: 3, title: 'DL 4150 MQT → MSP', location: '', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T10:05', travelers: [{ user_id: 7 }] }
    const runs = buildDayRouteRuns(3, { days: [{ id: 3, day_number: 1, date: '2026-11-06' }], assignments: { '3': [row(1, 22, '04:30'), row(2, 21, '05:00'), row(3, 23, '10:30'), row(4, 24, '11:30')] },
      reservations: [flight], accommodations: [], optimizeFromAccommodation: false, toursEnabled: false, places: ps } as never)
    expect(runs.map(r => r.map(p => ps.find(x => x.lat === p.lat)!.id))).toEqual([[22, 21], [23, 24]])
  })
})
