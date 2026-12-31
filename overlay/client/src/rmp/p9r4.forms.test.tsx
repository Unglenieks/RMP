// RMP (P9 R4): the editors on the real form hook (useTransportForm: its follow rules run as in both shells) and the
// payload hook, then what each surface reads from the saved record: a Flight whose arrival is two days after the plan
// moves to Monday when Monday is picked; a pickup-only edit leaves a saved Wednesday return alone; legs saved with dates
// and no filing ids open on their dates; the booking card names a 01:30 end by its night.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { buildDay, buildReservation } from '../../tests/helpers/factories'
import type { Day, Reservation } from '../types'
import { EMPTY_TRANSPORT_FIELDS, type TransportPayloadOptions } from '../components/Planner/transportEndpoints'
import { useTransportForm } from '../components/Planner/useTransportForm'
import { bookingFacts } from '../components/Planner/bookings/bookingFacts'
import { cardWhen } from '../mobile/screens/trip/tabs/transportsModel'
import { useTripStore } from '../store/tripStore'
import { appendixBooking } from './printModel'
import { RMP_AFTER_PLAN, rmpFormEndDate } from './transportDates'

const days = [5, 6, 7, 8, 9].map((d, i) => buildDay({ id: 5 + i, trip_id: 1, date: `2026-11-0${d}`, day_number: i + 1 })) as Day[]
const SAT = 7, SUN = 8, MON = 9
beforeEach(() => { useTripStore.setState({ days, assignments: {}, reservations: [], places: [] } as never) })
afterEach(() => { useTripStore.setState({ days: [], assignments: {}, reservations: [], places: [] } as never) })
const SHELLS = { desktop: { stop: false, anchor: false }, phone: { stop: true, anchor: true } } as const
const opts = (r: Reservation, shell: keyof typeof SHELLS): TransportPayloadOptions => ({ reservation: r, prefill: null, budgetEnabled: false, anchorOnStations: SHELLS[shell].anchor, ...(shell === 'desktop' ? { url: '' } : {}) })
/** The form hook opened on a saved booking, as a shell seeds it. */
function openForm(r: Reservation, shell: keyof typeof SHELLS) {
  const h = renderHook(() => useTransportForm({ ...EMPTY_TRANSPORT_FIELDS }))
  act(() => { h.result.current.seed(r, days, { isEdit: true, stopDaysFromEndpoints: SHELLS[shell].stop, fallbackType: 'flight', dayId: '' }) })
  return h
}
const ep = (id: number, role: string, sequence: number, name: string, lat: number, lng: number, tz: string | null, local_date: string, local_time: string) =>
  ({ id: id * 10 + sequence, reservation_id: id, role, sequence, name, code: role === 'from' ? 'PDX' : 'BOI', lat, lng, timezone: tz, local_date, local_time })

describe('a Flight arriving two days after the plan: Monday means Monday (P9 R4, Sol 1)', () => {
  const flight = () => buildReservation({ id: 201, type: 'flight', title: 'DL 1 PDX → BOI', day_id: MON, end_day_id: null as never, reservation_time: '2026-11-09T10:00', reservation_end_time: '2026-11-11T12:00', metadata: {} as never,
    endpoints: [ep(201, 'from', 0, 'PDX', 45.59, -122.6, 'America/Los_Angeles', '2026-11-09', '10:00'), ep(201, 'to', 1, 'BOI', 43.56, -116.22, 'America/Boise', '2026-11-11', '12:00')] as never })
  for (const shell of ['desktop', 'phone'] as const) {
    it(`${shell}: opens blank holding Wednesday; a clock edit keeps it; After the plan then Monday saves Monday`, () => {
      const r = flight()
      const h = openForm(r, shell)
      const last = () => h.result.current.waypoints[h.result.current.waypoints.length - 1]
      expect(last().arrDayId).toBe('') // not Monday's picker
      act(() => { h.result.current.setWaypoints(ws => ws.map((w, i) => (i === ws.length - 1 ? { ...w, arrTime: '12:30' } : w))) })
      let p = h.result.current.payload(days, opts(r, shell))
      expect([p.reservation_end_time, p.end_day_id]).toEqual(['2026-11-11T12:30', null])
      act(() => { h.result.current.setWaypoints(ws => ws.map((w, i) => (i === ws.length - 1 ? { ...w, arrDayId: RMP_AFTER_PLAN } : w))) })
      act(() => { h.result.current.setWaypoints(ws => ws.map((w, i) => (i === ws.length - 1 ? { ...w, arrDayId: MON } : w))) })
      p = h.result.current.payload(days, opts(r, shell))
      expect([p.reservation_end_time, p.end_day_id]).toEqual(['2026-11-09T12:30', MON])
    })
  }
})

describe('a pickup-only edit leaves a saved Wednesday return alone (P9 R4, Sol 2)', () => {
  const rental = () => buildReservation({ id: 202, type: 'car', title: 'Hertz', day_id: MON, end_day_id: null as never, reservation_time: '2026-11-09T10:59', reservation_end_time: '2026-11-11T14:00',
    endpoints: [ep(202, 'from', 0, 'Hertz PDX', 45.59, -122.6, null, '2026-11-09', '10:59'), ep(202, 'to', 1, 'Hertz BOI', 43.56, -116.22, null, '2026-11-11', '14:00')] as never })
  for (const shell of ['desktop', 'phone'] as const) {
    it(`${shell}: pickup moved to Sunday keeps Wed 14:00; picking Monday for the return saves Monday`, () => {
      const r = rental()
      const h = openForm(r, shell)
      expect(h.result.current.form.end_day_id).toBe('')
      act(() => { h.result.current.set('start_day_id', SUN) })
      expect(h.result.current.form.end_day_id).toBe('') // no same-day autofill over a saved date
      let p = h.result.current.payload(days, opts(r, shell))
      expect([p.reservation_time, p.reservation_end_time, p.day_id, p.end_day_id]).toEqual(['2026-11-08T10:59', '2026-11-11T14:00', SUN, null])
      act(() => { h.result.current.set('end_day_id', MON) })
      p = h.result.current.payload(days, opts(r, shell))
      expect([p.reservation_end_time, p.end_day_id]).toEqual(['2026-11-09T14:00', MON])
      // A new rental still gets the same-day autofill.
      const n = renderHook(() => useTransportForm({ ...EMPTY_TRANSPORT_FIELDS, type: 'car' as const }))
      act(() => { n.result.current.seed(null, days, { isEdit: false, fallbackType: 'car', dayId: '' }) })
      act(() => { n.result.current.set('start_day_id', SAT) })
      expect(n.result.current.form.end_day_id).toBe(SAT)
    })
  }
})

describe('legs saved with dates and no filing ids open on their dates (P9 R4, Opus 6)', () => {
  it('M3: leg 1 lands Sun Nov 8; the MSP row opens on Sunday, not on the departure\'s Saturday', () => {
    const r = buildReservation({ id: 203, type: 'flight', title: 'M3', day_id: SAT, end_day_id: SUN, reservation_time: '2026-11-07T22:00', reservation_end_time: '2026-11-08T09:00', endpoints: [] as never,
      metadata: { legs: [
        { from: 'PDX', to: 'MSP', dep_time: '22:00', arr_time: '04:30', dep_date: '2026-11-07', arr_date: '2026-11-08', dep_day_id: null, arr_day_id: null },
        { from: 'MSP', to: 'MQT', dep_time: '06:00', arr_time: '09:00', dep_date: '2026-11-08', arr_date: '2026-11-08', dep_day_id: null, arr_day_id: null }] } as never })
    for (const shell of ['desktop', 'phone'] as const) {
      const h = openForm(r, shell)
      const msp = h.result.current.waypoints[1]
      expect([msp.arrDayId, msp.depDayId]).toEqual([SUN, SUN])
    }
  })
})

describe('the booking card names a 01:30 end by its night (P9 R4, Opus 7)', () => {
  it('"Tue, Nov 10 (on Mon, Nov 9\'s sheet)", desktop and phone, not "(after the plan)"', () => {
    const t = ((k: string) => k) as never
    const r = buildReservation({ id: 204, type: 'other', title: 'R14 pickup', day_id: MON, end_day_id: null as never, reservation_time: '2026-11-10T01:30', reservation_end_time: null as never })
    expect(bookingFacts(r, { t, locale: 'en-US', timeFormat: '24h', days, assignmentLookup: {}, hasLinkedCost: false } as never).day?.label).toBe("Tue, Nov 10 (on Mon, Nov 9's sheet)")
    expect(cardWhen(r, days[4], undefined, t, 'en-US', '24h').dayValue).toBe("Tue, Nov 10 (on Mon, Nov 9's sheet)")
    expect(rmpFormEndDate(days, r, RMP_AFTER_PLAN, 'from')).toBe('2026-11-10')
    expect(appendixBooking(r, undefined, new Map(), null, days).title).toBe('R14 pickup')
  })
})
