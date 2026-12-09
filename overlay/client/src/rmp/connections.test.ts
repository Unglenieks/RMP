// RMP (P8 R1): a connection's legs in the day plan, on the cards, on the share page and in the zone anchors, and a typed
// booking nobody is on.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RMP_NOBODY, rmpDayAnchors, rmpRouteGroups, rmpRowZones, rmpWithLegs } from '@trek/shared'
import { publicReservationMetadata } from '../../../server/src/nest/share/share.service'
import { useTripStore } from '../store/tripStore'
import { expandFlightLegsForDay, getMergedItems } from '../utils/dayMerge'
import { buildDay } from '../../tests/helpers/factories'
import { linkedDayDate } from '../components/Planner/bookings/bookingFacts'
import { rmpRouteWhoOf } from './routeGroups'
import { placeZone } from './printModel'

const SUN = 8
const days = [{ id: 7, date: '2026-11-07' }, { id: SUN, date: '2026-11-08' }, { id: 9, date: '2026-11-09' }]
const order = (id: number) => days.findIndex(d => d.id === id)
/** Sol's legacy connection (no leg dates) and Neon's red-eye (leg dates), both filed on Sunday. */
const legacy = { id: 21, type: 'flight', title: 'Legacy', day_id: SUN, end_day_id: SUN, reservation_time: '2026-11-08T19:30', reservation_end_time: '2026-11-09T03:15', travelers: [{ user_id: 7 }],
  metadata: { legs: [{ from: 'PDX', to: 'MSP', dep_day_id: SUN, dep_time: '19:30', arr_day_id: SUN, arr_time: '01:05' }, { from: 'MSP', to: 'MQT', dep_day_id: SUN, dep_time: '01:45', arr_day_id: SUN, arr_time: '03:15' }] },
  endpoints: [{ role: 'from', sequence: 0, code: 'PDX', timezone: 'America/Los_Angeles', local_date: '2026-11-08', local_time: '19:30' }, { role: 'stop', sequence: 1, code: 'MSP', timezone: 'America/Chicago', local_date: '2026-11-09', local_time: '01:45' }, { role: 'to', sequence: 2, code: 'MQT', timezone: 'America/Detroit', local_date: '2026-11-09', local_time: '03:15' }] }
const redEye = { ...legacy, id: 13, metadata: { legs: [{ from: 'PDX', to: 'MSP', dep_day_id: SUN, dep_time: '19:30', arr_day_id: SUN, arr_time: '01:05', dep_date: '2026-11-08', arr_date: '2026-11-09' }, { from: 'MSP', to: 'MQT', dep_day_id: SUN, dep_time: '01:55', arr_day_id: SUN, arr_time: '03:15', dep_date: '2026-11-09', arr_date: '2026-11-09' }] }, endpoints: [] }

beforeEach(() => { useTripStore.setState({ days, assignments: {}, reservations: [], places: [] } as never) })
afterEach(() => { useTripStore.setState({ days: [], assignments: {}, reservations: [], places: [] } as never) })

describe('a red-eye connection in the day plan (Neon 1, Sol 1)', () => {
  for (const [name, r] of [['legacy record, no leg dates', legacy], ['leg dates', redEye]] as const) {
    it(`${name}: the legs sort in the order they fly, the connection after the evening rows`, () => {
      const rows = expandFlightLegsForDay(r, SUN, order, days)
      expect(rows.map(x => x.reservation_time)).toEqual(['2026-11-08T19:30', `2026-11-09T${r === legacy ? '01:45' : '01:55'}`])
      const evening = { id: 1, order_index: 0, place: { id: 1, name: 'Hotel', lat: 45.86, lng: -122.82, place_time: '21:00' }, participants: [] }
      const m = getMergedItems({ dayAssignments: [evening], dayNotes: [], dayTransports: rows, dayId: SUN })
      expect(m.map(i => (i.type === 'transport' ? `leg${i.data.__leg.index + 1}` : 'hotel'))).toEqual(['leg1', 'hotel', 'leg2'])
    })
  }
})

describe('the share page keeps each leg\'s civil dates (Neon 3)', () => {
  it('publicReservationMetadata passes dep_date and arr_date through', () => {
    const out = JSON.parse(publicReservationMetadata(JSON.stringify(redEye.metadata)) as string)
    expect(out.legs.map((l: Record<string, unknown>) => [l.dep_date, l.arr_date])).toEqual([['2026-11-08', '2026-11-09'], ['2026-11-09', '2026-11-09']])
  })
})

describe('booking cards name both civil dates (Sol 4)', () => {
  it('a booking filed on one rally day that lands the next civil day shows both dates', () => {
    const sun = buildDay({ id: SUN, date: '2026-11-08', day_number: 4 })
    expect(linkedDayDate(sun, sun, { start: '2026-11-08', end: '2026-11-09' }, 'en-US')).toBe('Nov 8 → Nov 9')
    expect(linkedDayDate(sun, sun, { start: '2026-11-08', end: '2026-11-08' }, 'en-US')).toBe('Sun, Nov 8')
  })
})

describe('a connection anchors its people at each leg (Opus 5)', () => {
  it('a row of the traveler during the MSP connection reads Central on the server as on the planner', () => {
    const b = rmpWithLegs({ id: 21, type: 'flight', title: 'Legacy', reservation_time: legacy.reservation_time, reservation_end_time: legacy.reservation_end_time, fromZone: 'America/Los_Angeles', toZone: 'America/Detroit', metadata: legacy.metadata, endpoints: legacy.endpoints } as never, (id) => days.find(d => d.id === id)?.date ?? null, (la, ln) => placeZone({ lat: la, lng: ln }))
    const anchors = rmpDayAnchors([b], '2026-11-08', () => [7])
    const row = { minutes: 25 * 60 + 30, text: '', placeZone: null, hasPlace: false, who: [7] } // 01:30 +1, during the connection
    expect(rmpRowZones([row, ...anchors], '2026-11-08')[0]).toBe('America/Chicago')
  })
})

describe('a typed booking nobody is on is nobody\'s (Opus 7)', () => {
  it('a Rental car with no people joins no group\'s drive, and anchors nobody', () => {
    expect(rmpRouteWhoOf({ type: 'car', travelers: [] })).toEqual([RMP_NOBODY])
    expect(rmpRouteWhoOf({ type: 'other', travelers: [] })).toEqual([])
    const entries = [{ kind: 'place', who: [1], n: 'flyers' }, { kind: 'place', who: [2], n: 'tow' }, { kind: 'transport', who: [RMP_NOBODY], n: 'rental' }, { kind: 'place', who: [2], n: 'tow 2' }]
    const groups = rmpRouteGroups(entries)
    expect(groups.some(g => g.some(e => e.n === 'rental'))).toBe(false)
    const anchors = rmpDayAnchors([{ id: 5, type: 'car', title: 'Hertz', reservation_time: '2026-11-08T10:00', reservation_end_time: '2026-11-08T12:00', fromZone: 'America/Boise', toZone: 'America/Boise' }], '2026-11-08', () => [])
    expect(anchors.every(a => a.who?.[0] === RMP_NOBODY)).toBe(true)
  })
})
