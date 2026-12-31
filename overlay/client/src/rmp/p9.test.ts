// RMP (P9, the P8 round-3 findings): dated detail tiles, the people rule on the map, "After the plan", a single-zone
// day's out-of-zone booking, and the day line of a booking after the plan.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildAssignment, buildDay, buildPlace, buildReservation } from '../../tests/helpers/factories'
import { buildDayRouteRuns } from '../components/Map/dayRoutePlan'
import { buildTransportPayload, EMPTY_TRANSPORT_FIELDS, emptyWaypoint, transportDayOptions } from '../components/Planner/transportEndpoints'
import type { Airport } from '../components/Planner/AirportSelect'
import { bookingFacts } from '../components/Planner/bookings/bookingFacts'
import { cardWhen } from '../mobile/screens/trip/tabs/transportsModel'
import { useTripStore } from '../store/tripStore'
import { getMergedItems } from '../utils/dayMerge'
import { rmpDetailClockTags } from './bookingClock'
import { RMP_AFTER_PLAN, rmpLegOrderProblem, rmpTransportFormMissing } from './transportDates'

const days = [5, 6, 7, 8, 9].map((d, i) => buildDay({ id: 5 + i, date: `2026-11-0${d}`, day_number: i + 1, title: ['Thursday', 'Friday', 'Saturday', 'Sunday', 'Monday · Travel home'][i] }))
const SUN = 8, MON = 9
beforeEach(() => { useTripStore.setState({ days, assignments: {}, reservations: [], places: [] } as never) })
afterEach(() => { useTripStore.setState({ days: [], assignments: {}, reservations: [], places: [] } as never) })
const t = ((k: string, p?: Record<string, unknown>) => (p ? `${k}#${Object.values(p).join(',')}` : k)) as never

describe('a clock shown under its own date takes its zone only (Opus 1)', () => {
  it('the dated tiles: zone tag, no "+1", no weekday', () => {
    const r = { id: 1, type: 'flight', title: 'Red-eye', day_id: SUN, end_day_id: SUN, reservation_time: '2026-11-08T19:30', reservation_end_time: '2026-11-09T03:15', endpoints: [{ role: 'from', sequence: 0, timezone: 'America/Los_Angeles' }, { role: 'to', sequence: 1, timezone: 'America/Detroit' }] }
    expect(rmpDetailClockTags(r)).toEqual({ dep: ' PT', arr: ' ET +1' })
    expect(rmpDetailClockTags(r, null, { dated: true })).toEqual({ dep: ' PT', arr: ' ET' })
    const one = { id: 2, type: 'other', title: 'Passes', day_id: SUN, reservation_time: '2026-11-09T01:30', reservation_end_time: null, location: 'MSP (CT)' }
    expect(rmpDetailClockTags(one, null, { dated: true }).dep).toBe(' CT')
  })
})

describe('booking day lines name the civil day (Neon 2, Opus 4)', () => {
  it('phone card: a 01:25 Monday booking filed on Sunday reads "Monday", as the desktop card', () => {
    const r = buildReservation({ id: 12, type: 'other', title: 'Terminal gate coffee', day_id: SUN, end_day_id: null as never, reservation_time: '2026-11-09T01:25', reservation_end_time: null as never })
    expect(cardWhen(r, days[3], undefined, t, 'en-US', '24h').dayValue).toBe('Monday · Travel home')
  })
  it('a booking on the Tuesday after the plan reads "Tue, Nov 10 (after the plan)" on every card', () => {
    const r = buildReservation({ id: 13, type: 'other', title: 'Return the passes', day_id: MON, end_day_id: null as never, reservation_time: '2026-11-10T09:00', reservation_end_time: null as never })
    expect(bookingFacts(r, { t, locale: 'en-US', timeFormat: '24h', days, assignmentLookup: {}, hasLinkedCost: false } as never).day?.label).toBe('Tue, Nov 10 (after the plan)')
    expect(cardWhen(r, days[4], undefined, t, 'en-US', '24h').dayValue).toBe('Tue, Nov 10 (after the plan)')
  })
})

describe('a Rental car nobody is on ends no drive on the map (Opus 2, Opus 5)', () => {
  it('a day naming people: the nobody\'s rental gives the day\'s run no end at its desks', () => {
    const hotel = buildPlace({ id: 1, lat: 45.86, lng: -122.82 }), shop = buildPlace({ id: 2, lat: 45.5, lng: -122.6 })
    const assignments = { [String(SUN)]: [buildAssignment({ id: 51, day_id: SUN, order_index: 0, place: { ...hotel, place_time: '08:00' } as never, participants: [{ user_id: 7 }] as never }), buildAssignment({ id: 52, day_id: SUN, order_index: 1, place: { ...shop, place_time: '12:00' } as never, participants: [{ user_id: 7 }] as never })] }
    const rental = buildReservation({ id: 60, type: 'car', title: 'Hertz', day_id: SUN, end_day_id: SUN, reservation_time: '2026-11-08T14:00', reservation_end_time: '2026-11-08T22:00', travelers: [] as never,
      endpoints: [{ role: 'from', sequence: 0, name: 'PDX', lat: 45.59, lng: -122.6, timezone: 'America/Los_Angeles' }, { role: 'to', sequence: 1, name: 'Boise', lat: 43.56, lng: -116.22, timezone: 'America/Boise' }] as never })
    const runs = buildDayRouteRuns(SUN, { days, assignments: assignments as never, reservations: [rental], accommodations: [], optimizeFromAccommodation: false })
    const atDesk = (rs: typeof runs) => rs.flat().some(p => !p.isPlace && (Math.abs(p.lat - 43.56) < 0.01 || Math.abs(p.lat - 45.59) < 0.01))
    expect(atDesk(runs)).toBe(false)
    // The same rental with its driver keeps its ends.
    const withDriver = { ...rental, travelers: [{ user_id: 7 }] }
    expect(atDesk(buildDayRouteRuns(SUN, { days, assignments: assignments as never, reservations: [withDriver as never], accommodations: [], optimizeFromAccommodation: false }))).toBe(true)
  })
})

describe('"After the plan" for an end the morning after the last day (Opus 3)', () => {
  const ap = (iata: string, tz: string): Airport => ({ iata, icao: null, name: iata, city: iata, country: 'US', lat: 45, lng: -100, tz })
  it('the pickers offer it after the last day, named by its date', () => {
    const opts = transportDayOptions(days, t, 'en-US')
    expect(opts[opts.length - 1]).toEqual({ value: RMP_AFTER_PLAN, label: 'After the plan', badge: 'Tue, Nov 10' })
  })
  it('a new connection landing on Tuesday is added, on its civil dates, filed on Monday', () => {
    const w = (a: Airport, extra: Partial<ReturnType<typeof emptyWaypoint>>) => ({ ...emptyWaypoint(), airport: a, ...extra })
    const rows = [w(ap('PDX', 'America/Los_Angeles'), { depDayId: MON, depTime: '19:30' }), w(ap('MSP', 'America/Chicago'), { arrDayId: RMP_AFTER_PLAN, arrTime: '01:05', depDayId: RMP_AFTER_PLAN, depTime: '01:45' }), w(ap('MQT', 'America/Detroit'), { arrDayId: RMP_AFTER_PLAN, arrTime: '03:15' })]
    const form = { ...EMPTY_TRANSPORT_FIELDS, title: 'Return', type: 'flight' as const }
    expect(rmpLegOrderProblem(rows as never, days)).toBeNull()
    expect(rmpTransportFormMissing(form, rows, {}, {}, null, days)).toBeNull()
    const p = buildTransportPayload({ form, waypoints: rows, trainWaypoints: [], fromPick: {}, toPick: {}, carStops: [] }, days, { reservation: null, prefill: null, budgetEnabled: false, anchorOnStations: false, url: '' })
    expect([p.reservation_time, p.reservation_end_time, p.day_id, p.end_day_id]).toEqual(['2026-11-09T19:30', '2026-11-10T03:15', MON, MON])
    const legs = (p.metadata as { legs: Record<string, unknown>[] }).legs
    expect(legs.map(l => [l.dep_date, l.arr_date, l.dep_day_id, l.arr_day_id])).toEqual([['2026-11-09', '2026-11-10', MON, MON], ['2026-11-10', '2026-11-10', MON, MON]])
    expect((p.endpoints as { local_date: string }[]).map(e => e.local_date)).toEqual(['2026-11-09', '2026-11-10', '2026-11-10'])
  })
  it('a rental returned Tuesday morning is added on Tuesday, on no day\'s sheet', () => {
    const form = { ...EMPTY_TRANSPORT_FIELDS, title: 'Hertz', type: 'car' as const, start_day_id: MON, end_day_id: RMP_AFTER_PLAN, departure_time: '10:00', arrival_time: '08:00' }
    const p = buildTransportPayload({ form, waypoints: [emptyWaypoint(), emptyWaypoint()], trainWaypoints: [], fromPick: { location: { name: 'PDX', lat: 45.59, lng: -122.6 } }, toPick: { location: { name: 'BOI', lat: 43.56, lng: -116.22 } }, carStops: [] }, days, { reservation: null, prefill: null, budgetEnabled: false, anchorOnStations: false, url: '' })
    expect([p.reservation_time, p.reservation_end_time, p.day_id, p.end_day_id]).toEqual(['2026-11-09T10:00', '2026-11-10T08:00', MON, null]) // 08:00 is past the rally night: no day's sheet, as the server files it (P9 R1)
    expect((p.endpoints as { role: string; local_date: string }[]).find(e => e.role === 'to')?.local_date).toBe('2026-11-10')
  })
})

describe('a single-zone day\'s out-of-zone booking keeps its zone tag (Neon 1)', () => {
  it('a 01:25 CT booking on an all-PT Sunday shows CT on the plan rows', () => {
    const pt = (id: number, time: string) => buildAssignment({ id, day_id: SUN, order_index: id, place: { ...buildPlace({ id, lat: 45.86, lng: -122.82 }), place_time: time } as never })
    const coffee = { id: 12, type: 'other', title: 'Terminal gate coffee', location: 'MSP (CT)', day_id: SUN, end_day_id: SUN, reservation_time: '2026-11-09T01:25', reservation_end_time: null, travelers: [] }
    const m = getMergedItems({ dayAssignments: [pt(1, '08:00'), pt(2, '20:00')], dayNotes: [], dayTransports: [coffee], dayId: SUN })
    const it_ = m.find(i => i.type === 'transport')!
    expect(it_.rmpTag?.start).toBe('CT')
  })
})
