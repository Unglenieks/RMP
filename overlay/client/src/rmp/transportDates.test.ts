// RMP (P7 R1, Sol 1): an unchanged save of a structured booking keeps its civil dates. A rental returned at 03:15 MT on
// Monday Nov 9 is filed on Sunday's rally day (end_day_id = Sunday); the editor seeds Sunday; Update without a change
// must write Monday again, not Sunday. The same for a flight in the rally night. A day the chief changes is taken at its
// own date.
import { describe, expect, it } from 'vitest'
import { buildDay, buildReservation } from '../../tests/helpers/factories'
import type { ReservationEndpoint } from '../types'
import type { Airport } from '../components/Planner/AirportSelect'
import { EMPTY_TRANSPORT_FIELDS, buildTransportPayload, emptyWaypoint, readTransportMeta, seedTransportRoute, transportFieldsFrom, type TransportPayloadOptions } from '../components/Planner/transportEndpoints'
import { rmpFilingDayId, rmpFollowWaypoints, rmpNightHint, rmpTransportFormMissing } from './transportDates'

const sun = buildDay({ id: 608, date: '2026-11-08', day_number: 4 }), mon = buildDay({ id: 609, date: '2026-11-09', day_number: 5 }), fri = buildDay({ id: 606, date: '2026-11-06', day_number: 2 })
const days = [fri, sun, mon]
const ep = (role: 'from' | 'to', sequence: number, extra: Partial<ReservationEndpoint>): ReservationEndpoint => ({ role, sequence, name: role, code: null, lat: 45, lng: -116, timezone: null, local_time: null, local_date: null, ...extra })
const save = (reservation: ReturnType<typeof buildReservation> | null): TransportPayloadOptions => ({ reservation, prefill: null, budgetEnabled: false, anchorOnStations: false, url: '' })

describe('an unchanged save keeps the civil dates (P7 R1, Sol 1)', () => {
  it('a rental returned at 03:15 Monday, filed on Sunday, is saved back on Monday', () => {
    const rental = buildReservation({ id: 40, type: 'car', title: 'Hertz', day_id: 606, end_day_id: 608, reservation_time: '2026-11-06T10:30', reservation_end_time: '2026-11-09T03:15',
      endpoints: [ep('from', 0, { name: 'PDX', local_date: '2026-11-06', local_time: '10:30', timezone: 'America/Los_Angeles' }), ep('to', 1, { name: 'Boise Airport', local_date: '2026-11-09', local_time: '03:15', timezone: 'America/Boise' })] })
    const form = transportFieldsFrom(rental, days, 'car')
    expect(form.end_day_id).toBe(609) // P7 R2: the editor opens on the civil date (Monday), not the rally day it is filed on
    const route = seedTransportRoute(rental, readTransportMeta(rental), 'car', days, { isEdit: true, stopDaysFromEndpoints: false })
    const payload = buildTransportPayload({ form, waypoints: [emptyWaypoint(), emptyWaypoint()], trainWaypoints: [], fromPick: route.fromPick ?? {}, toPick: route.toPick ?? {}, carStops: [] }, days, save(rental))
    expect(payload.reservation_end_time).toBe('2026-11-09T03:15')
    expect(payload.end_day_id).toBe(608) // still filed on Sunday's rally day
    expect((payload.endpoints as { role: string; local_date: string | null }[]).find(e => e.role === 'to')?.local_date).toBe('2026-11-09')
    expect(payload.reservation_time).toBe('2026-11-06T10:30')
  })
  it('a day the chief changes is taken at its own date', () => {
    const rental = buildReservation({ id: 41, type: 'car', title: 'Hertz', day_id: 606, end_day_id: 608, reservation_time: '2026-11-06T10:30', reservation_end_time: '2026-11-09T03:15',
      endpoints: [ep('from', 0, { local_date: '2026-11-06', local_time: '10:30' }), ep('to', 1, { local_date: '2026-11-09', local_time: '03:15' })] })
    const form = { ...transportFieldsFrom(rental, days, 'car'), end_day_id: 609, arrival_time: '12:00' }
    const route = seedTransportRoute(rental, readTransportMeta(rental), 'car', days, { isEdit: true, stopDaysFromEndpoints: false })
    const payload = buildTransportPayload({ form, waypoints: [emptyWaypoint(), emptyWaypoint()], trainWaypoints: [], fromPick: route.fromPick ?? {}, toPick: route.toPick ?? {}, carStops: [] }, days, save(rental))
    expect(payload.reservation_end_time).toBe('2026-11-09T12:00')
    expect(payload.end_day_id).toBe(609)
  })
  it('a flight landing at 04:00 Monday, filed on Monday, and one at 03:15 filed on Sunday both keep their dates', () => {
    const airport = (iata: string, tz: string): Airport => ({ iata, icao: null, name: `${iata} Airport`, city: iata, country: 'US', lat: 45, lng: -116, tz })
    const flight = (id: number, endDay: number, arr: string) => buildReservation({ id, type: 'flight', title: 'DL 1712', day_id: 606, end_day_id: endDay, reservation_time: '2026-11-06T22:00', reservation_end_time: `2026-11-09T${arr}`,
      endpoints: [ep('from', 0, { code: 'PDX', local_date: '2026-11-06', local_time: '22:00', timezone: 'America/Los_Angeles' }), ep('to', 1, { code: 'MSP', local_date: '2026-11-09', local_time: arr, timezone: 'America/Chicago' })] })
    for (const [r, endDay] of [[flight(42, 608, '03:15'), 608], [flight(43, 609, '04:00'), 609]] as const) {
      const form = transportFieldsFrom(r, days, 'flight')
      const route = seedTransportRoute(r, readTransportMeta(r), 'flight', days, { isEdit: true, stopDaysFromEndpoints: false })
      const waypoints = (route.waypoints ?? []).map((w, i) => ({ ...w, airport: w.airport ?? airport(i === 0 ? 'PDX' : 'MSP', i === 0 ? 'America/Los_Angeles' : 'America/Chicago') }))
      const payload = buildTransportPayload({ form, waypoints, trainWaypoints: [], fromPick: {}, toPick: {}, carStops: [] }, days, save(r))
      expect(payload.reservation_end_time).toBe(r.reservation_end_time)
      expect(payload.end_day_id).toBe(endDay)
      expect((payload.endpoints as { role: string; local_date: string | null }[]).find(e => e.role === 'to')?.local_date).toBe('2026-11-09')
      expect(payload.reservation_time).toBe('2026-11-06T22:00')
    }
  })
  it('a new booking takes the selected day\'s date, as before', () => {
    const payload = buildTransportPayload({ form: { ...EMPTY_TRANSPORT_FIELDS, title: 'Hertz', type: 'car', start_day_id: 608, end_day_id: 609, departure_time: '09:00', arrival_time: '12:00' }, waypoints: [emptyWaypoint(), emptyWaypoint()], trainWaypoints: [], fromPick: { location: { name: 'A', lat: 1, lng: 2 } }, toPick: { location: { name: 'B', lat: 3, lng: 4 } }, carStops: [] }, days, save(null))
    expect(payload.reservation_time).toBe('2026-11-08T09:00')
    expect(payload.reservation_end_time).toBe('2026-11-09T12:00')
  })
})

// ---- P7 R2: civil dates in the editor, filing by the rally-day rule, metadata-only ends kept, Add needs its ends ----
type Ep = { role: string; local_date: string | null; local_time?: string | null; timezone?: string | null; code?: string | null }
const eps = (p: Record<string, unknown>) => p.endpoints as Ep[]
const sat = buildDay({ id: 607, date: '2026-11-07', day_number: 3 })
const all = [fri, sat, sun, mon]
const rentalFriMon = (endTime: string, endDay: number) => buildReservation({ id: 50, type: 'car', title: 'Hertz PDX', day_id: 606, end_day_id: endDay, reservation_time: '2026-11-06T10:30', reservation_end_time: `2026-11-09T${endTime}`,
  endpoints: [ep('from', 0, { name: 'PDX', local_date: '2026-11-06', local_time: '10:30', timezone: 'America/Los_Angeles' }), ep('to', 1, { name: 'Boise Airport', local_date: '2026-11-09', local_time: endTime, timezone: 'America/Boise' })] })
const saveRental = (r: ReturnType<typeof buildReservation>, patch: Partial<ReturnType<typeof transportFieldsFrom>>) => {
  const form = { ...transportFieldsFrom(r, all, 'car'), ...patch }
  const route = seedTransportRoute(r, readTransportMeta(r), 'car', all, { isEdit: true, stopDaysFromEndpoints: false })
  return { form, payload: buildTransportPayload({ form, waypoints: [emptyWaypoint(), emptyWaypoint()], trainWaypoints: [], fromPick: route.fromPick ?? {}, toPick: route.toPick ?? {}, carStops: [] }, all, save(r)) }
}

describe('the editor holds civil dates; the filing follows the clock (P7 R2, Sol 5 / Fable 2 / Opus 2)', () => {
  it('a return edited from 03:15 to 05:15 on Monday moves to Monday\'s sheet, form and saved day agreeing', () => {
    const r = rentalFriMon('03:15', 608)
    const { form, payload } = saveRental(r, { arrival_time: '05:15' })
    expect(form.end_day_id).toBe(609) // Monday, as the chief sees it
    expect(payload.reservation_end_time).toBe('2026-11-09T05:15')
    expect(payload.end_day_id).toBe(609)
    expect(eps(payload).find(e => e.role === 'to')?.local_date).toBe('2026-11-09')
  })
  it('a return picked on Monday at 03:15 is filed on Sunday\'s rally night, on Monday\'s date', () => {
    const r = rentalFriMon('12:00', 609)
    const { payload } = saveRental(r, { end_day_id: 609, arrival_time: '03:15' })
    expect(payload.reservation_end_time).toBe('2026-11-09T03:15')
    expect(payload.end_day_id).toBe(608)
  })
  it('a new rental: the picked civil days, the night return filed on the day before', () => {
    const payload = buildTransportPayload({ form: { ...EMPTY_TRANSPORT_FIELDS, title: 'Hertz', type: 'car', start_day_id: 606, end_day_id: 609, departure_time: '10:30', arrival_time: '03:15' }, waypoints: [emptyWaypoint(), emptyWaypoint()], trainWaypoints: [], fromPick: { location: { name: 'PDX', lat: 45.59, lng: -122.6 } }, toPick: { location: { name: 'BOI', lat: 43.56, lng: -116.22 } }, carStops: [] }, all, save(null))
    expect([payload.day_id, payload.end_day_id, payload.reservation_end_time]).toEqual([606, 608, '2026-11-09T03:15'])
  })
  it('the form says where a night clock is filed: "+1 · Mon, Nov 9 · on Sun, Nov 8\'s sheet"', () => {
    expect(rmpNightHint(all, 609, '03:15')).toBe("+1 · Mon, Nov 9 · on Sun, Nov 8's sheet (rally night)")
    expect(rmpNightHint(all, 609, '05:15')).toBeNull()
    expect(rmpNightHint(all, 606, '03:15')).toBeNull() // the first day has no evening before it
  })
  it('filing: the rally night, the first morning of the plan, a date the plan has no day for', () => {
    expect(rmpFilingDayId(all, '2026-11-09', '03:59', 609)).toBe(608)
    expect(rmpFilingDayId(all, '2026-11-09', '04:00', 609)).toBe(609)
    expect(rmpFilingDayId(all, '2026-11-06', '01:00', 606)).toBe(606)
    expect(rmpFilingDayId(all, '2026-10-20', '10:00', null)).toBeNull()
  })
})

describe('a metadata-only flight keeps its ends through an unchanged Update (P7 R2, Astra 1)', () => {
  const legacy = () => buildReservation({ id: 60, type: 'flight', title: 'Outbound', day_id: 606, end_day_id: 606, reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', endpoints: [],
    metadata: JSON.stringify({ airline: 'Delta', flight_number: 'DL 4150', departure_airport: 'MQT', departure_timezone: 'America/Detroit', arrival_airport: 'MSP', arrival_timezone: 'America/Chicago' }) })
  it('the saved payload carries the stored codes and zones, the clocks and days unchanged', () => {
    const r = legacy()
    const form = transportFieldsFrom(r, all, 'flight')
    const route = seedTransportRoute(r, readTransportMeta(r), 'flight', all, { isEdit: true, stopDaysFromEndpoints: false })
    const payload = buildTransportPayload({ form, waypoints: route.waypoints, trainWaypoints: [], fromPick: {}, toPick: {}, carStops: [] }, all, save(r))
    expect(payload.metadata).toMatchObject({ airline: 'Delta', flight_number: 'DL 4150', departure_airport: 'MQT', departure_timezone: 'America/Detroit', arrival_airport: 'MSP', arrival_timezone: 'America/Chicago' })
    expect([payload.reservation_time, payload.reservation_end_time, payload.day_id, payload.end_day_id]).toEqual(['2026-11-06T06:00', '2026-11-06T06:25', 606, 606])
  })
  it('a replacement airport writes its own zone', () => {
    const r = legacy()
    const form = transportFieldsFrom(r, all, 'flight')
    const route = seedTransportRoute(r, readTransportMeta(r), 'flight', all, { isEdit: true, stopDaysFromEndpoints: false })
    const pdx: Airport = { iata: 'PDX', icao: null, name: 'Portland', city: 'Portland', country: 'US', lat: 45.59, lng: -122.6, tz: 'America/Los_Angeles' }
    const waypoints = route.waypoints.map((w, i) => (i === 1 ? { ...w, airport: pdx } : w))
    const payload = buildTransportPayload({ form, waypoints, trainWaypoints: [], fromPick: {}, toPick: {}, carStops: [] }, all, save(r))
    expect(payload.metadata).toMatchObject({ departure_airport: 'MQT', departure_timezone: 'America/Detroit', arrival_airport: 'PDX', arrival_timezone: 'America/Los_Angeles' })
    expect(eps(payload).map(e => [e.role, e.code])).toEqual([['to', 'PDX']]) // the picked arrival is the arrival
  })
})

describe('a multi-leg flight saves each end\'s civil date beside its filing day (P7 R2, Sol 2)', () => {
  const airport = (iata: string, tz: string): Airport => ({ iata, icao: null, name: iata, city: iata, country: 'US', lat: 45, lng: -100, tz })
  it('PDX 19:30 Sun → MSP 01:05 Mon → MQT 03:15 Mon: legs filed on Sunday, dated Sunday, Monday and Monday', () => {
    const w = (a: Airport, extra: Partial<ReturnType<typeof emptyWaypoint>>) => ({ ...emptyWaypoint(), airport: a, ...extra })
    const waypoints = [w(airport('PDX', 'America/Los_Angeles'), { depDayId: 608, depTime: '19:30' }), w(airport('MSP', 'America/Chicago'), { arrDayId: 609, arrTime: '01:05', depDayId: 609, depTime: '01:50' }), w(airport('MQT', 'America/Detroit'), { arrDayId: 609, arrTime: '03:15' })]
    const payload = buildTransportPayload({ form: { ...EMPTY_TRANSPORT_FIELDS, title: 'Red-eye', type: 'flight' }, waypoints, trainWaypoints: [], fromPick: {}, toPick: {}, carStops: [] }, all, save(null))
    const legs = (payload.metadata as { legs: Record<string, unknown>[] }).legs
    expect(legs.map(l => [l.dep_day_id, l.dep_date, l.arr_day_id, l.arr_date])).toEqual([[608, '2026-11-08', 608, '2026-11-09'], [608, '2026-11-09', 608, '2026-11-09']])
    expect([payload.day_id, payload.end_day_id, payload.reservation_end_time]).toEqual([608, 608, '2026-11-09T03:15'])
    // Reopened, each row's picker shows its civil day again.
    const saved = buildReservation({ id: 70, type: 'flight', title: 'Red-eye', day_id: 608, end_day_id: 608, reservation_time: '2026-11-08T19:30', reservation_end_time: '2026-11-09T03:15', metadata: JSON.stringify(payload.metadata),
      endpoints: eps(payload).map((e, i) => ({ ...ep(e.role as 'from' | 'to', i, {}), ...e })) as ReservationEndpoint[] })
    const route = seedTransportRoute(saved, readTransportMeta(saved), 'flight', all, { isEdit: true, stopDaysFromEndpoints: false })
    expect(route.waypoints.map(x => [x.depDayId, x.arrDayId])).toEqual([[608, expect.anything()], [609, 609], [expect.anything(), 609]])
  })
})

describe('Add needs the days and both ends (P7 R2, Fable 3 / 6)', () => {
  const blank = { ...EMPTY_TRANSPORT_FIELDS }
  it('a Flight with one airport and no day is not ready, and says what is missing', () => {
    const wps = [{ ...emptyWaypoint(), airport: null }, { ...emptyWaypoint(), airport: { iata: 'MSP' } as Airport }]
    expect(rmpTransportFormMissing({ ...blank, type: 'flight' }, wps, {}, {}, null)).toBe('Still needed: departure day, departure airport, arrival day.')
  })
  it('a Rental car needs its pickup and return days and places', () => {
    expect(rmpTransportFormMissing({ ...blank, type: 'car', start_day_id: 606, end_day_id: '' }, [], { location: {} }, {}, null)).toBe('Still needed: return day, return place.')
    expect(rmpTransportFormMissing({ ...blank, type: 'car', start_day_id: 606, end_day_id: 609 }, [], { location: {} }, { location: {} }, null)).toBeNull()
  })
  it('an edit is never held back (a saved flight with its airports in metadata only, a booking outside the plan\'s days)', () => {
    const wps = [{ ...emptyWaypoint(''), airport: null }, { ...emptyWaypoint(''), airport: null }]
    expect(rmpTransportFormMissing({ ...blank, type: 'flight' }, wps, {}, {}, { metadata: { departure_airport: 'MQT', arrival_airport: 'MSP' } })).toBeNull()
  })
  it('a later row with no day follows the departure day once it is picked', () => {
    const wps = [{ ...emptyWaypoint(''), depDayId: 606 }, emptyWaypoint(''), emptyWaypoint('')]
    expect(rmpFollowWaypoints(wps).map(w => [w.arrDayId, w.depDayId])).toEqual([['', 606], [606, 606], [606, '']])
    const done = rmpFollowWaypoints(wps)
    expect(rmpFollowWaypoints(done)).toBe(done)
  })
})
