// RMP (P9 R1): a saved end after the plan's last day reopens on "After the plan" and survives an edit, on both editor
// shells; a metadata-only connection is checked for leg order; one 04:00 filing for the outer ends and the legs; the
// day line of a booking filed on no day; the phone's destination night hint; the desktop day popover's "+1".
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildDay, buildReservation } from '../../tests/helpers/factories'
import { render, screen } from '../../tests/helpers/render'
import { dayDetailProps, resetDayDetailPanel } from '../../tests/helpers/dayDetailPanel'
import type { Reservation } from '../types'
import { buildTransportPayload, readTransportMeta, seedTransportRoute, transportFieldsFrom, transportTypeOf, type TransportPayloadOptions } from '../components/Planner/transportEndpoints'
import { bookingFacts } from '../components/Planner/bookings/bookingFacts'
import DayDetailPanel from '../components/Planner/DayDetailPanel'
import { MRouteStopCard } from '../mobile/screens/trip/sheets/MBookingFields'
import { cardWhen } from '../mobile/screens/trip/tabs/transportsModel'
import { useTripStore } from '../store/tripStore'
import { RMP_AFTER_PLAN, rmpBookingDayLabel, rmpFollowDay, rmpHoldsEnd, rmpFollowWaypoints, rmpFormEndDate, rmpNightHint, rmpTransportFormMissing } from './transportDates'
import { RmpNightHint } from './transportHints'

const days = [5, 6, 7, 8, 9].map((d, i) => buildDay({ id: 5 + i, date: `2026-11-0${d}`, day_number: i + 1 }))
const SUN = 8, MON = 9
const TUE = '2026-11-10', WED = '2026-11-11'
const SHELLS = { desktop: { stop: false, anchor: false }, phone: { stop: true, anchor: true } } as const
type Shell = keyof typeof SHELLS
const t = ((k: string, p?: Record<string, unknown>) => (p ? `${k}#${Object.values(p).join(',')}` : k)) as never

/** The form as a shell opens it on a saved booking (useTransportForm.seed, then its follow rules). */
function opened(r: Reservation, shell: Shell) {
  const type = transportTypeOf(r.type, 'flight')
  const form = transportFieldsFrom(r, days, type)
  const route = seedTransportRoute(r, readTransportMeta(r), type, days, { isEdit: true, stopDaysFromEndpoints: SHELLS[shell].stop })
  return { form: { ...form, end_day_id: type !== 'flight' && rmpHoldsEnd(r, days) ? form.end_day_id : rmpFollowDay(form.start_day_id, form.end_day_id) }, waypoints: rmpFollowWaypoints(route.waypoints), trainWaypoints: route.trainWaypoints, fromPick: route.fromPick, toPick: route.toPick, carStops: route.carStops }
}
const saveOpts = (r: Reservation, shell: Shell): TransportPayloadOptions => ({ reservation: r, prefill: null, budgetEnabled: false, anchorOnStations: SHELLS[shell].anchor, ...(shell === 'desktop' ? { url: '' } : {}) })
const dateOf = (p: { endpoints?: unknown }, role: string) => ((p.endpoints ?? []) as { role: string; local_date: string | null }[]).find(e => e.role === role)?.local_date
type Leg = Record<string, unknown>
const legsOf = (p: { metadata?: unknown }) => (p.metadata as { legs: Leg[] }).legs

/** A Rental car picked up Monday 10:00 and returned on Tuesday at `ret`, as the server stores it: the return filed on
 *  Monday's night for a 00:00–03:59 clock, else on no day. */
const rental = (ret: string, date = TUE) => buildReservation({ id: 70, type: 'car', title: 'Hertz PDX', day_id: MON, end_day_id: (Number(ret.slice(0, 2)) < 4 && date === TUE ? MON : null) as never,
  reservation_time: '2026-11-09T10:00', reservation_end_time: `${date}T${ret}`,
  endpoints: [{ id: 1, reservation_id: 70, role: 'from', sequence: 0, name: 'Hertz PDX', code: null, lat: 45.59, lng: -122.6, timezone: null, local_date: '2026-11-09', local_time: '10:00' },
    { id: 2, reservation_id: 70, role: 'to', sequence: 1, name: 'Hertz PDX', code: null, lat: 45.59, lng: -122.6, timezone: null, local_date: date, local_time: ret }] as never })

const ap = (id: number, role: string, sequence: number, code: string, tz: string, local_date: string, local_time: string) =>
  ({ id, reservation_id: 80, role, sequence, name: `${code} airport (${code})`, code, lat: 45, lng: -100, timezone: tz, local_date, local_time })
/** A flight with both ends on the Tuesday after the plan (filed on no day). */
const tuesdayFlight = () => buildReservation({ id: 80, type: 'flight', title: 'DL 2200 MSP → MQT', day_id: null as never, end_day_id: null as never, reservation_time: `${TUE}T08:00`, reservation_end_time: `${TUE}T10:30`, metadata: { flight_number: 'DL 2200' } as never,
  endpoints: [ap(1, 'from', 0, 'MSP', 'America/Chicago', TUE, '08:00'), ap(2, 'to', 1, 'MQT', 'America/Detroit', TUE, '10:30')] as never })
/** A connection whose second leg was saved on Tuesday by mistake: PDX Mon 06:00 → MSP Mon 11:00; MSP Tue 13:00 → MQT Tue 15:30. */
const slippedConnection = () => buildReservation({ id: 81, type: 'flight', title: 'Home', day_id: MON, end_day_id: null as never, reservation_time: '2026-11-09T06:00', reservation_end_time: `${TUE}T15:30`,
  metadata: { legs: [
    { from: 'PDX', to: 'MSP', flight_number: 'DL 10', dep_day_id: MON, dep_time: '06:00', arr_day_id: MON, arr_time: '11:00', dep_date: '2026-11-09', arr_date: '2026-11-09' },
    { from: 'MSP', to: 'MQT', flight_number: 'DL 11', dep_day_id: null, dep_time: '13:00', arr_day_id: null, arr_time: '15:30', dep_date: TUE, arr_date: TUE }] } as never,
  endpoints: [ap(1, 'from', 0, 'PDX', 'America/Los_Angeles', '2026-11-09', '06:00'), ap(2, 'stop', 1, 'MSP', 'America/Chicago', TUE, '13:00'), ap(3, 'to', 2, 'MQT', 'America/Detroit', TUE, '15:30')] as never })
/** The metadata-only connection on the last rally night (P9, Sol 1's record), its MSP departure at `dep`. */
const metaConnection = (dep: string) => buildReservation({ id: 82, type: 'flight', title: 'Red-eye home MD-only', day_id: MON, end_day_id: MON, reservation_time: '2026-11-09T19:30', reservation_end_time: `${TUE}T03:15`,
  metadata: { departure_airport: 'PDX', arrival_airport: 'MQT', departure_timezone: 'America/Los_Angeles', arrival_timezone: 'America/Detroit', legs: [
    { from: 'PDX', to: 'MSP', flight_number: 'DL 1700', dep_day_id: MON, dep_time: '19:30', arr_day_id: MON, arr_time: '01:05', dep_date: '2026-11-09', arr_date: TUE },
    { from: 'MSP', to: 'MQT', flight_number: 'DL 3900', dep_day_id: MON, dep_time: dep, arr_day_id: MON, arr_time: '03:15', dep_date: TUE, arr_date: TUE }] } as never, endpoints: [] as never })

describe('a saved end after the plan reopens on "After the plan" and survives an edit (P9 R1, all seats)', () => {
  for (const shell of ['desktop', 'phone'] as const) {
    it(`${shell}: Rental returned Tue 09:00: reopens on After the plan; a clock edit saves Tuesday on no day's sheet`, () => {
      const r = rental('09:00')
      const d = opened(r, shell)
      expect([d.form.start_day_id, d.form.end_day_id]).toEqual([MON, RMP_AFTER_PLAN])
      expect(rmpFormEndDate(days, r, d.form.end_day_id, 'to')).toBe(TUE)
      // Unchanged: identical.
      const same = buildTransportPayload(d, days, saveOpts(r, shell))
      expect([same.reservation_time, same.reservation_end_time, same.day_id, same.end_day_id]).toEqual([r.reservation_time, r.reservation_end_time, MON, null])
      // The return clock moved: still Tuesday, after the pickup, on no day (the server's filing).
      const p = buildTransportPayload({ ...d, form: { ...d.form, arrival_time: '09:30' } }, days, saveOpts(r, shell))
      expect([p.reservation_time, p.reservation_end_time, p.day_id, p.end_day_id]).toEqual(['2026-11-09T10:00', `${TUE}T09:30`, MON, null])
      expect(dateOf(p, 'to')).toBe(TUE)
      // The pickup clock moved: the return is untouched.
      const q = buildTransportPayload({ ...d, form: { ...d.form, departure_time: '11:00' } }, days, saveOpts(r, shell))
      expect([q.reservation_end_time, q.end_day_id, dateOf(q, 'to')]).toEqual([`${TUE}T09:00`, null, TUE])
      // Moved back to Monday by its picker: Monday.
      const m = buildTransportPayload({ ...d, form: { ...d.form, end_day_id: MON, arrival_time: '21:00' } }, days, saveOpts(r, shell))
      expect([m.reservation_end_time, m.end_day_id, dateOf(m, 'to')]).toEqual(['2026-11-09T21:00', MON, '2026-11-09'])
    })

    it(`${shell}: Rental returned Tue 03:15 → 03:30 stays on Monday's night; → 09:00 leaves every sheet`, () => {
      const r = rental('03:15')
      const d = opened(r, shell)
      expect(d.form.end_day_id).toBe(RMP_AFTER_PLAN)
      const p = buildTransportPayload({ ...d, form: { ...d.form, arrival_time: '03:30' } }, days, saveOpts(r, shell))
      expect([p.reservation_end_time, p.end_day_id, dateOf(p, 'to')]).toEqual([`${TUE}T03:30`, MON, TUE])
      const q = buildTransportPayload({ ...d, form: { ...d.form, arrival_time: '09:00' } }, days, saveOpts(r, shell))
      expect([q.reservation_end_time, q.end_day_id]).toEqual([`${TUE}T09:00`, null])
    })

    it(`${shell}: Rental returned Wednesday (another date the plan has no day for) keeps Wednesday through a clock edit`, () => {
      const r = rental('09:00', WED)
      const d = opened(r, shell)
      const p = buildTransportPayload({ ...d, form: { ...d.form, arrival_time: '09:30' } }, days, saveOpts(r, shell))
      expect([p.reservation_end_time, p.end_day_id, dateOf(p, 'to')]).toEqual([`${WED}T09:30`, null, WED])
    })

    it(`${shell}: a Flight with both ends after the plan reopens on After the plan, not blank, and keeps Tuesday`, () => {
      const r = tuesdayFlight()
      const d = opened(r, shell)
      expect([d.waypoints[0].depDayId, d.waypoints[d.waypoints.length - 1].arrDayId]).toEqual([RMP_AFTER_PLAN, RMP_AFTER_PLAN])
      const p = buildTransportPayload({ ...d, waypoints: d.waypoints.map((w, i) => (i === 1 ? { ...w, arrTime: '10:40' } : w)) }, days, saveOpts(r, shell))
      expect([p.reservation_time, p.reservation_end_time, p.day_id, p.end_day_id]).toEqual([`${TUE}T08:00`, `${TUE}T10:40`, null, null])
      expect(((p.endpoints ?? []) as { local_date: string }[]).map(e => e.local_date)).toEqual([TUE, TUE])
    })

    it(`${shell}: a leg saved on Tuesday moves back to Monday by its pickers; legs and outer ends agree`, () => {
      const r = slippedConnection()
      const d = opened(r, shell)
      expect([d.waypoints[1].depDayId, d.waypoints[2].arrDayId]).toEqual([RMP_AFTER_PLAN, RMP_AFTER_PLAN])
      const rows = d.waypoints.map((w, i) => (i === 1 ? { ...w, depDayId: MON } : i === 2 ? { ...w, arrDayId: MON } : w))
      expect(rmpTransportFormMissing(d.form, rows, {}, {}, r, days)).toBeNull()
      const p = buildTransportPayload({ ...d, waypoints: rows }, days, saveOpts(r, shell))
      expect([p.reservation_end_time, p.end_day_id]).toEqual(['2026-11-09T15:30', MON])
      expect(legsOf(p).map(l => [l.dep_date, l.arr_date, l.dep_day_id, l.arr_day_id])).toEqual([['2026-11-09', '2026-11-09', MON, MON], ['2026-11-09', '2026-11-09', MON, MON]])
      expect(((p.endpoints ?? []) as { local_date: string }[]).map(e => e.local_date)).toEqual(['2026-11-09', '2026-11-09', '2026-11-09'])
    })

    it(`${shell}: the connection left on Tuesday with a clock edit: the last leg's day = the outer end day (no day)`, () => {
      const r = slippedConnection()
      const d = opened(r, shell)
      const p = buildTransportPayload({ ...d, waypoints: d.waypoints.map((w, i) => (i === 2 ? { ...w, arrTime: '15:40' } : w)) }, days, saveOpts(r, shell))
      const legs = legsOf(p)
      expect([p.reservation_end_time, p.end_day_id, legs[1].arr_day_id, legs[1].arr_date]).toEqual([`${TUE}T15:40`, null, null, TUE])
    })
  }
})

describe('a metadata-only connection is checked for leg order (P9 R1, Sol 2)', () => {
  for (const shell of ['desktop', 'phone'] as const) {
    it(`${shell}: an MSP departure at 00:50 before the 01:05 landing is held back; 01:50 is not`, () => {
      const bad = metaConnection('00:50')
      const d = opened(bad, shell)
      expect(rmpTransportFormMissing(d.form, d.waypoints, {}, {}, bad, days)).toBe("Leg 2 departs before leg 1 lands: check the stop's departure day.")
      const good = metaConnection('01:50')
      const g = opened(good, shell)
      expect(rmpTransportFormMissing(g.form, g.waypoints, {}, {}, good, days)).toBeNull()
      // Edited into the wrong order in the form: held back too.
      expect(rmpTransportFormMissing(g.form, g.waypoints.map((w, i) => (i === 1 ? { ...w, depTime: '00:40' } : w)), {}, {}, good, days)).toMatch(/^Leg 2 departs before leg 1 lands/)
    })
  }
})

describe('one day line for a booking filed on no day (P9 R1, Sol 3 / Neon 2)', () => {
  beforeEach(() => { useTripStore.setState({ days, assignments: {}, reservations: [], places: [] } as never) })
  afterEach(() => { useTripStore.setState({ days: [], assignments: {}, reservations: [], places: [] } as never) })
  it('desktop and phone cards: "Tue, Nov 10 (after the plan)" with day_id null', () => {
    const r = tuesdayFlight()
    expect(bookingFacts(r, { t, locale: 'en-US', timeFormat: '24h', days, assignmentLookup: {}, hasLinkedCost: false } as never).day?.label).toBe('Tue, Nov 10 (after the plan)')
    expect(cardWhen(r, undefined, undefined, t, 'en-US', '24h').dayValue).toBe('Tue, Nov 10 (after the plan)')
    expect(rmpBookingDayLabel(days, { start: null, end: null }, TUE, WED, d => String(d.id))?.label).toBe('Tue, Nov 10 (after the plan) → Wed, Nov 11 (after the plan)')
    expect(rmpBookingDayLabel([], { start: null, end: null }, TUE, null, d => String(d.id))).toBeNull()
  })
  it('the night hint names a Tuesday 09:00 end as on no day\'s sheet, a 03:15 one as Monday\'s night', () => {
    expect(rmpNightHint(days, RMP_AFTER_PLAN, '09:00', TUE)).toBe("Tue, Nov 10 (after the plan, on no day's sheet)")
    expect(rmpNightHint(days, RMP_AFTER_PLAN, '03:15', TUE)).toBe("+1 · Tue, Nov 10 · on Mon, Nov 9's sheet (rally night)")
  })
})

describe('the phone route card shows the destination\'s night hint (P9 R1, Neon 3)', () => {
  it('the TO row renders its arrival hint', () => {
    render(<MRouteStopCard t={t} roleLabel="To" picker={null} isFirst={false} isLast onRemove={() => {}} times={{ arrDayId: RMP_AFTER_PLAN, arrTime: '03:15', depDayId: '', depTime: '' }} onTimesChange={() => {}} dayOptions={[]}
      arrHint={<RmpNightHint days={days} dayId={RMP_AFTER_PLAN} time="03:15" date={TUE} />} />)
    expect(screen.getByText("+1 · Tue, Nov 10 · on Mon, Nov 9's sheet (rally night)")).toBeInTheDocument()
  })
})

describe('the desktop day popover marks a next-day end (P9 R1, Opus 4)', () => {
  beforeEach(() => { resetDayDetailPanel({ time_format: '24h', temperature_unit: 'celsius', blur_booking_codes: false }) })
  it('a Sunday red-eye landing 03:15 Monday reads "+1"', async () => {
    const sun = buildDay({ id: SUN, trip_id: 1, date: '2026-11-08', title: 'Sunday' }), mon = buildDay({ id: MON, trip_id: 1, date: '2026-11-09', title: 'Monday' })
    const r = buildReservation({ id: 90, type: 'flight', title: 'Red-eye', status: 'confirmed', day_id: SUN, end_day_id: SUN, reservation_time: '2026-11-08T19:30', reservation_end_time: '2026-11-09T03:15', endpoints: [] as never })
    render(<DayDetailPanel {...dayDetailProps} day={sun} days={[sun, mon]} reservations={[r]} />)
    await screen.findByText('Red-eye')
    expect(screen.getByText(/03:15.*\+1/)).toBeInTheDocument()
  })
})
