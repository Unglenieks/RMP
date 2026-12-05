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
  it('routes the day through every stop in one run, the track venue included', () => {
    const list = [a(1, 1), a(2, 2), a(3, 3), a(4, 2), a(5, 1)]
    const runs = buildDayRouteRuns(1, { days: [{ id: 1, day_number: 1, date: '2026-10-31' }], assignments: { '1': list }, reservations: [],
      accommodations: [], optimizeFromAccommodation: false, toursEnabled: false, places } as never)
    expect(runs.length).toBe(1)
    expect(runs[0].map(p => [p.lat, p.lng])).toEqual(list.map(x => [x.place!.lat, x.place!.lng]))
  })
})
