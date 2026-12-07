// RMP (P7 R1, Sol 1): an unchanged save of a structured booking keeps its civil dates. A rental returned at 03:15 MT on
// Monday Nov 9 is filed on Sunday's rally day (end_day_id = Sunday); the editor seeds Sunday; Update without a change
// must write Monday again, not Sunday. The same for a flight in the rally night. A day the chief changes is taken at its
// own date.
import { describe, expect, it } from 'vitest'
import { buildDay, buildReservation } from '../../tests/helpers/factories'
import type { ReservationEndpoint } from '../types'
import type { Airport } from '../components/Planner/AirportSelect'
import { EMPTY_TRANSPORT_FIELDS, buildTransportPayload, emptyWaypoint, readTransportMeta, seedTransportRoute, transportFieldsFrom, type TransportPayloadOptions } from '../components/Planner/transportEndpoints'

const sun = buildDay({ id: 608, date: '2026-11-08', day_number: 4 }), mon = buildDay({ id: 609, date: '2026-11-09', day_number: 5 }), fri = buildDay({ id: 606, date: '2026-11-06', day_number: 2 })
const days = [fri, sun, mon]
const ep = (role: 'from' | 'to', sequence: number, extra: Partial<ReservationEndpoint>): ReservationEndpoint => ({ role, sequence, name: role, code: null, lat: 45, lng: -116, timezone: null, local_time: null, local_date: null, ...extra })
const save = (reservation: ReturnType<typeof buildReservation> | null): TransportPayloadOptions => ({ reservation, prefill: null, budgetEnabled: false, anchorOnStations: false, url: '' })

describe('an unchanged save keeps the civil dates (P7 R1, Sol 1)', () => {
  it('a rental returned at 03:15 Monday, filed on Sunday, is saved back on Monday', () => {
    const rental = buildReservation({ id: 40, type: 'car', title: 'Hertz', day_id: 606, end_day_id: 608, reservation_time: '2026-11-06T10:30', reservation_end_time: '2026-11-09T03:15',
      endpoints: [ep('from', 0, { name: 'PDX', local_date: '2026-11-06', local_time: '10:30', timezone: 'America/Los_Angeles' }), ep('to', 1, { name: 'Boise Airport', local_date: '2026-11-09', local_time: '03:15', timezone: 'America/Boise' })] })
    const form = transportFieldsFrom(rental, days, 'car')
    expect(form.end_day_id).toBe(608) // the editor seeds the rally-day filing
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
