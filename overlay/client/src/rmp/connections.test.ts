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

// ---- P8 R2 (Sol 2): a 01:30 Monday booking for the traveler who landed at MSP at 01:05 reads Central on the chief's card,
// as on the share page, paper and feed.
import { rmpBookingCardTags, rmpBookingZonesInPlan } from './bookingClock'
import { rmpBookingFeedZones } from '../../../server/src/rmp/feed'
import { dayRows } from './printModel'
describe('a booking during the layover (P8 R2, Sol 2)', () => {
  const conn = { ...legacy, travelers: [{ user_id: 9 }] }
  const pickup = { id: 40, type: 'other', title: 'P8 Pick up team passes', location: '', day_id: SUN, end_day_id: null, reservation_time: '2026-11-09T01:30', reservation_end_time: null, travelers: [{ user_id: 9 }] }
  it('chief card, print and feed all read Central', () => {
    useTripStore.setState({ days, assignments: {}, reservations: [conn, pickup], places: [] } as never)
    expect(rmpBookingZonesInPlan(pickup)?.start).toBe('America/Chicago')
    expect(rmpBookingCardTags(pickup)[0]).toBe('CT')
    const feed = rmpBookingFeedZones(pickup as never, { days, bookings: [conn, pickup] as never, bookingIds: new Map([[21, [9]], [40, [9]]]), stopRowsOfDay: () => [], ownPlace: null, endpointsOf: (id) => (id === 21 ? conn.endpoints : []) as never, zoneOf: (la, ln) => placeZone({ lat: la, lng: ln }) })
    expect(feed.start).toBe('America/Chicago')
    const row = dayRows({ id: SUN, date: '2026-11-08', assignments: [] }, new Map(), () => '', [conn, pickup], days).find(x => x.resId === 40)
    expect(row?.zone).toBe('America/Chicago')
  })
})

import { rmpRowMixedZones } from '@trek/shared'
import { bookingFacts } from '../components/Planner/bookings/bookingFacts'
describe('P8 R2 card dates and mixed clocks (Sol 3, 5)', () => {
  it('a one-clock booking on Sunday\'s rally night reads Monday alone, never "Monday → Sunday"', () => {
    const sun = buildDay({ id: SUN, date: '2026-11-08', day_number: 4, title: 'Sunday' }), mon = buildDay({ id: 9, date: '2026-11-09', day_number: 5, title: 'Monday' })
    const f = bookingFacts({ id: 40, type: 'other', title: 'Passes', day_id: SUN, end_day_id: null, reservation_time: '2026-11-09T01:30', reservation_end_time: null } as never, { t: (k: string) => k, locale: 'en-US', timeFormat: '24h', days: [sun, mon], assignmentLookup: {}, hasLinkedCost: false } as never)
    expect(f.day?.range).toBe(false)
    expect(f.day?.label).toBe('Monday')
  })
  it('Toronto and New York at one instant are one clock; Detroit and Chicago are two', () => {
    const at = (who: number, zone: string) => ({ minutes: 600, text: '', placeZone: zone, hasPlace: true, who: [who] })
    const lunch = { minutes: 750, text: 'Lunch', placeZone: null, hasPlace: false, who: [1, 2] }
    expect(rmpRowMixedZones([at(1, 'America/Toronto'), at(2, 'America/New_York'), lunch], '2026-10-28')[2]).toEqual([])
    expect(rmpRowMixedZones([at(1, 'America/Detroit'), at(2, 'America/Chicago'), lunch], '2026-10-28')[2].length).toBe(2)
  })
})
