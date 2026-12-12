// RMP (P9 R3): a leg's day by its own civil filing on the day views; the phone day sheet's clocks; an unfiled return two
// days after the plan opens blank; a booking picked up before the plan shows on its return day; "→ Tue 04:00 (in Bookings)".
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDay, buildReservation } from '../../tests/helpers/factories'
import { act, render, waitFor } from '../../tests/helpers/render'
import { resetAllStores } from '../../tests/helpers/store'
import { weatherApi } from '../api/client'
import type { Reservation } from '../types'
import { buildTransportPayload, readTransportMeta, seedTransportRoute, transportFieldsFrom, transportTypeOf, type TransportPayloadOptions } from '../components/Planner/transportEndpoints'
import { getDisplayTimeForDay, getSpanPhase, getTransportForDay } from '../utils/dayMerge'
import MDaySheet from '../mobile/screens/trip/sheets/MDaySheet'
import type { MTripShellApi, TripPlanner } from '../mobile/screens/trip/MTripShell'
import { TransportRow } from '../mobile/screens/trip/plan/MPlanTimelineRows'
import type { TransportEntry } from '../mobile/screens/trip/plan/planTimelineModel'
import { useTripStore } from '../store/tripStore'
import { rmpDaySpanText, rmpOffSheetEnd } from './bookingClock'
import { bookingRows } from './printModel'
import { rmpFollowDay, rmpHoldsEnd, rmpFollowWaypoints, rmpFormEndDate } from './transportDates'

const days = [5, 6, 7, 8, 9].map((d, i) => buildDay({ id: 5 + i, trip_id: 1, date: `2026-11-0${d}`, day_number: i + 1 }))
const THU = 5, FRI = 6, MON = 9
beforeEach(() => { useTripStore.setState({ days, assignments: {}, reservations: [], places: [] } as never) })
afterEach(() => { useTripStore.setState({ days: [], assignments: {}, reservations: [], places: [] } as never) })
const onDay = (r: unknown, dayId: number) => getTransportForDay({ reservations: [r], dayId, dayAssignmentIds: [], days })

// ---- 1 (Sol 1, Neon 1): a leg with null filing ids and civil dates is filed by them, not by the booking's day ----
const connection = (dep2: string, arr2: string, ids2: { dep: number | null; arr: number | null } = { dep: null, arr: null }) => buildReservation({ id: 50, type: 'flight', title: 'DL 971/972', day_id: MON, end_day_id: null as never,
  reservation_time: '2026-11-09T19:30', reservation_end_time: `2026-11-10T${arr2}`, endpoints: [] as never,
  metadata: { legs: [
    { from: 'PDX', to: 'MSP', flight_number: 'DL 971', dep_day_id: MON, dep_time: '19:30', arr_day_id: MON, arr_time: '01:05', dep_date: '2026-11-09', arr_date: '2026-11-10' },
    { from: 'MSP', to: 'MQT', flight_number: 'DL 972', dep_day_id: ids2.dep, dep_time: dep2, arr_day_id: ids2.arr, arr_time: arr2, dep_date: '2026-11-10', arr_date: '2026-11-10' }] } as never })

describe('a leg filed on no day stays off the day views (P9 R3, Sol 1 / Neon 1)', () => {
  it("Sol's PDX 19:30 → MSP 01:05 / MSP 04:00 → MQT 07:05: only the first leg is on Monday", () => {
    const rows = onDay(connection('04:00', '07:05'), MON)
    expect(rows.map(x => x.__leg?.index)).toEqual([0])
  })
  it("Neon's MSP 06:00 → MQT 08:30 (both ids null): off Monday", () => {
    expect(onDay(connection('06:00', '08:30'), MON).map(x => x.__leg?.index)).toEqual([0])
  })
  it('a 03:59 departure stays on Monday\'s night, its 07:05 arrival left to Bookings', () => {
    const rows = onDay(connection('03:59', '07:05'), MON)
    expect(rows.map(x => x.__leg?.index)).toEqual([0, 1])
    const base = { dayId: MON, chrome: { editing: false, t: ((k: string) => k) as never, language: 'en', timeFormat: '24h' }, reorder: null, onOpen: vi.fn() }
    const { container } = render(<TransportRow {...base} res={rows[1] as unknown as TransportEntry} />)
    expect(container.textContent).toContain('03:59 +1')
    expect(container.textContent).toContain('→ Tue 07:05 (in Bookings)')
  })
  it('a legacy leg without civil dates keeps TREK\'s fallback to the booking\'s day', () => {
    const r = connection('02:00', '03:00')
    const legs = (r.metadata as unknown as { legs: Record<string, unknown>[] }).legs
    delete legs[1].dep_date; delete legs[1].arr_date
    expect(onDay(r, MON).map(x => x.__leg?.index)).toEqual([0, 1])
  })
})

// ---- 2 (Opus 1): the phone day sheet's clocks ----
describe('the phone day sheet reads clocks as the plan rows do (P9 R3, Opus 1)', () => {
  it('rmpDaySpanText: 04:00 left to Bookings, 03:59 with "+1", a Wednesday return pointed to', () => {
    const f = (c: string) => c
    expect(rmpDaySpanText({ type: 'other', reservation_time: '2026-11-09T21:00', reservation_end_time: '2026-11-10T04:00', day_id: MON, end_day_id: null }, MON, f)).toBe('21:00 → Tue 04:00 (in Bookings)')
    expect(rmpDaySpanText({ type: 'other', reservation_time: '2026-11-09T21:00', reservation_end_time: '2026-11-10T03:59', day_id: MON, end_day_id: MON }, MON, f)).toBe('21:00 – 03:59 +1')
    expect(rmpDaySpanText({ type: 'other', reservation_time: '2026-11-10T01:00', reservation_end_time: '2026-11-10T03:45', day_id: MON, end_day_id: MON }, MON, f)).toBe('01:00 +1 – 03:45 +1')
    expect(rmpDaySpanText({ type: 'car', reservation_time: '2026-11-09T10:00', reservation_end_time: '2026-11-11T18:00', day_id: MON, end_day_id: null }, MON, f)).toBe('10:00 → Wed 18:00 (in Bookings)')
  })
  it('the sheet renders those clocks', async () => {
    resetAllStores()
    useTripStore.setState({ days } as never)
    vi.spyOn(weatherApi, 'getDetailed').mockResolvedValue({ temp: 10, temp_max: 12, temp_min: 5, main: 'Clear', description: 'clear', type: 'forecast' } as never)
    const res = [buildReservation({ id: 61, type: 'other', title: 'Late hop', day_id: MON, end_day_id: null as never, reservation_time: '2026-11-09T21:00', reservation_end_time: '2026-11-10T04:00' }),
      buildReservation({ id: 62, type: 'other', title: 'Night hop', day_id: MON, end_day_id: MON, reservation_time: '2026-11-09T21:00', reservation_end_time: '2026-11-10T03:59' })]
    const planner = { tripId: 1, trip: { id: 1, title: 'Rally', start_date: '2026-11-05', end_date: '2026-11-09' }, language: 'en', days, places: [], assignments: {}, reservations: res, tripAccommodations: [], selectedDayId: MON,
      routeShown: false, setRouteShown: vi.fn(), routeProfile: 'driving', setRouteProfile: vi.fn(), handleSelectDay: vi.fn(), handleUpdateDayTitle: vi.fn(), handleReorder: vi.fn(), handlePlaceClick: vi.fn(),
      setEditingTransport: vi.fn(), setTransportModalDayId: vi.fn(), setShowTransportModal: vi.fn(), setEditingReservation: vi.fn(), setShowReservationModal: vi.fn(), setTransitPrefill: vi.fn(), setTransportModalAutomated: vi.fn(),
      TRANSPORT_TYPES: new Set(['flight', 'car']), can: vi.fn(() => true), toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } } as unknown as TripPlanner
    const shell = { view: 'plan', mode: 'go', trTab: 'plan', sheet: { id: 'day', payload: { dayId: MON } }, openSheet: vi.fn(), closeSheet: vi.fn(), setTrTab: vi.fn(), toggleView: vi.fn(), setTravelMode: vi.fn() } as unknown as MTripShellApi
    render(<MDaySheet planner={planner} shell={shell} />)
    await act(async () => { await Promise.resolve() })
    await waitFor(() => expect(document.body.textContent).toContain('Late hop'))
    expect(document.body.textContent).toContain('21:00 → Tue 04:00 (in Bookings)')
    expect(document.body.textContent).toContain('21:00 – 03:59 +1')
  })
})

// ---- 3 (Sol 2, Opus 2): a return two days after the plan, filed on no day ----
const SHELLS = { desktop: { stop: false, anchor: false }, phone: { stop: true, anchor: true } } as const
function opened(r: Reservation, shell: keyof typeof SHELLS) {
  const type = transportTypeOf(r.type, 'flight')
  const form = transportFieldsFrom(r, days, type)
  const route = seedTransportRoute(r, readTransportMeta(r), type, days, { isEdit: true, stopDaysFromEndpoints: SHELLS[shell].stop })
  return { form: { ...form, end_day_id: type !== 'flight' && rmpHoldsEnd(r, days) ? form.end_day_id : rmpFollowDay(form.start_day_id, form.end_day_id) }, waypoints: rmpFollowWaypoints(route.waypoints), trainWaypoints: route.trainWaypoints, fromPick: route.fromPick, toPick: route.toPick, carStops: route.carStops }
}
const saveOpts = (r: Reservation, shell: keyof typeof SHELLS): TransportPayloadOptions => ({ reservation: r, prefill: null, budgetEnabled: false, anchorOnStations: SHELLS[shell].anchor, ...(shell === 'desktop' ? { url: '' } : {}) })
const r9 = () => buildReservation({ id: 72, type: 'car', title: 'Hertz', day_id: MON, end_day_id: null as never, reservation_time: '2026-11-09T10:59', reservation_end_time: '2026-11-11T09:00',
  endpoints: [{ id: 1, reservation_id: 72, role: 'from', sequence: 0, name: 'PDX', code: null, lat: 45.59, lng: -122.6, timezone: null, local_date: '2026-11-09', local_time: '10:59' },
    { id: 2, reservation_id: 72, role: 'to', sequence: 1, name: 'BOI', code: null, lat: 43.56, lng: -116.22, timezone: null, local_date: '2026-11-11', local_time: '09:00' }] as never })

describe('a return two days after the plan opens blank; picking Monday saves Monday (P9 R3, Sol 2 / Opus 2)', () => {
  for (const shell of ['desktop', 'phone'] as const) {
    it(`${shell}`, () => {
      const r = r9()
      const d = opened(r, shell)
      expect([d.form.start_day_id, d.form.end_day_id]).toEqual([MON, ''])
      expect(rmpFormEndDate(days, r, d.form.end_day_id, 'to')).toBe('2026-11-11')
      const keep = buildTransportPayload({ ...d, form: { ...d.form, arrival_time: '09:30' } }, days, saveOpts(r, shell))
      expect([keep.reservation_end_time, keep.end_day_id]).toEqual(['2026-11-11T09:30', null])
      const mon = buildTransportPayload({ ...d, form: { ...d.form, end_day_id: MON, arrival_time: '12:30' } }, days, saveOpts(r, shell))
      expect([mon.reservation_end_time, mon.end_day_id]).toEqual(['2026-11-09T12:30', MON])
    })
  }
})

// ---- 4 (Neon 2): picked up before the plan, returned on a plan day ----
describe('a booking picked up before the plan shows on its return day (P9 R3, Neon 2)', () => {
  const wedThu = { id: 73, type: 'car', title: 'Hertz WedToThu', day_id: null, end_day_id: THU, reservation_time: '2026-11-04T14:00', reservation_end_time: '2026-11-05T09:00', travelers: [], endpoints: [] }
  it('day views: on Thursday as its end (the return clock)', () => {
    const rows = onDay(wedThu, THU)
    expect(rows).toHaveLength(1)
    expect(getSpanPhase(wedThu, THU)).toBe('end')
    expect(getDisplayTimeForDay(wedThu, THU)).toBe('2026-11-05T09:00')
    expect(onDay(wedThu, FRI)).toHaveLength(0)
  })
  it('Letter: Thursday prints its "· ends" row', () => {
    const rows = bookingRows({ ...days[0], assignments: [] }, [wedThu], () => '')
    expect(rows.map(x => [x.time, x.what])).toEqual([['09:00', 'Hertz WedToThu · ends']])
  })
})

// ---- 6 (Opus 4): the pointer on a start-only row ----
describe('a start-only row points to its end (P9 R3, Opus 4)', () => {
  it('"→ Tue 04:00 (in Bookings)" on the day, nothing for an end on the day', () => {
    expect(rmpOffSheetEnd('2026-11-10T04:00', MON)).toBe('→ Tue 04:00 (in Bookings)')
    expect(rmpOffSheetEnd('2026-11-10T03:59', MON)).toBe('')
  })
  it('Letter: the start row carries it', () => {
    const r = { id: 74, type: 'flight', title: 'DL 1700', day_id: MON, end_day_id: null, reservation_time: '2026-11-09T19:30', reservation_end_time: '2026-11-10T04:00', travelers: [], endpoints: [] }
    expect(bookingRows({ ...days[4], assignments: [] }, [r], () => '')[0].what).toBe('DL 1700 → Tue 0400 ? (in Bookings)') // no arrival zone known: "?" (P9 R4)
  })
})
