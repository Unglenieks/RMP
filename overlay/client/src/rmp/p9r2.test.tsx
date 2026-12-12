// RMP (P9 R2): a Rental dated before the plan keeps its dates through an edit of the other end, on both editor shells; a
// Rental returned before its pickup is refused; a >= 04:00 end on no day's sheet leaves the day views (03:59 stays with
// "+1"); "+1" on both clocks of a rally-night range; no repeated date line.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDay, buildReservation } from '../../tests/helpers/factories'
import { render, screen } from '../../tests/helpers/render'
import { dayDetailProps, resetDayDetailPanel } from '../../tests/helpers/dayDetailPanel'
import type { Reservation } from '../types'
import { buildTransportPayload, EMPTY_TRANSPORT_FIELDS, readTransportMeta, seedTransportRoute, transportFieldsFrom, transportTypeOf, type TransportPayloadOptions } from '../components/Planner/transportEndpoints'
import { bookingFacts } from '../components/Planner/bookings/bookingFacts'
import DayDetailPanel from '../components/Planner/DayDetailPanel'
import { TransportRow } from '../mobile/screens/trip/plan/MPlanTimelineRows'
import type { TransportEntry } from '../mobile/screens/trip/plan/planTimelineModel'
import { cardWhen } from '../mobile/screens/trip/tabs/transportsModel'
import { useTripStore } from '../store/tripStore'
import { rmpEndOnDay } from './bookingClock'
import { bookingRows } from './printModel'
import { rmpTimeCell } from './printClock'
import { RMP_AFTER_PLAN, rmpFollowDay, rmpHoldsEnd, rmpFollowWaypoints, rmpFormEndDate, rmpNightHint, rmpTransportFormMissing } from './transportDates'

const days = [5, 6, 7, 8, 9].map((d, i) => buildDay({ id: 5 + i, date: `2026-11-0${d}`, day_number: i + 1 }))
const THU = 5, MON = 9
const SHELLS = { desktop: { stop: false, anchor: false }, phone: { stop: true, anchor: true } } as const
type Shell = keyof typeof SHELLS
const t = ((k: string, p?: Record<string, unknown>) => (p ? `${k}#${Object.values(p).join(',')}` : k)) as never
beforeEach(() => { useTripStore.setState({ days, assignments: {}, reservations: [], places: [] } as never) })
afterEach(() => { useTripStore.setState({ days: [], assignments: {}, reservations: [], places: [] } as never) })

function opened(r: Reservation, shell: Shell) {
  const type = transportTypeOf(r.type, 'flight')
  const form = transportFieldsFrom(r, days, type)
  const route = seedTransportRoute(r, readTransportMeta(r), type, days, { isEdit: true, stopDaysFromEndpoints: SHELLS[shell].stop })
  return { form: { ...form, end_day_id: type !== 'flight' && rmpHoldsEnd(r, days) ? form.end_day_id : rmpFollowDay(form.start_day_id, form.end_day_id) }, waypoints: rmpFollowWaypoints(route.waypoints), trainWaypoints: route.trainWaypoints, fromPick: route.fromPick, toPick: route.toPick, carStops: route.carStops }
}
const saveOpts = (r: Reservation, shell: Shell): TransportPayloadOptions => ({ reservation: r, prefill: null, budgetEnabled: false, anchorOnStations: SHELLS[shell].anchor, ...(shell === 'desktop' ? { url: '' } : {}) })
const dateOf = (p: { endpoints?: unknown }, role: string) => ((p.endpoints ?? []) as { role: string; local_date: string | null }[]).find(e => e.role === role)?.local_date
const PDX = { name: 'Hertz PDX', lat: 45.59, lng: -122.6 }, BOI = { name: 'Hertz BOI', lat: 43.56, lng: -116.22 }
const ep = (role: string, sequence: number, at: typeof PDX, local_date: string, local_time: string) => ({ id: sequence + 1, reservation_id: 71, role, sequence, name: at.name, code: null, lat: at.lat, lng: at.lng, timezone: null, local_date, local_time })
const car = (o: { day_id: number | null; end_day_id: number | null; from: [typeof PDX, string, string]; to: [typeof PDX, string, string] }) => buildReservation({ id: 71, type: 'car', title: 'Hertz', day_id: o.day_id as never, end_day_id: o.end_day_id as never,
  reservation_time: `${o.from[1]}T${o.from[2]}`, reservation_end_time: `${o.to[1]}T${o.to[2]}`, endpoints: [ep('from', 0, o.from[0], o.from[1], o.from[2]), ep('to', 1, o.to[0], o.to[1], o.to[2])] as never })

describe('a Rental dated before the plan keeps its dates through an edit of the other end (P9 R2, Sol 1 / Opus 2)', () => {
  for (const shell of ['desktop', 'phone'] as const) {
    it(`${shell}: Tue Nov 3 10:59 PT → Wed Nov 4 03:15 MT, return edited to 03:20: both dates kept, both on no day`, () => {
      const r = car({ day_id: null, end_day_id: null, from: [PDX, '2026-11-03', '10:59'], to: [BOI, '2026-11-04', '03:15'] })
      const d = opened(r, shell)
      expect([d.form.start_day_id, d.form.end_day_id]).toEqual(['', '']) // not Thursday, the nearest plan day
      expect([rmpFormEndDate(days, r, d.form.start_day_id, 'from'), rmpFormEndDate(days, r, d.form.end_day_id, 'to')]).toEqual(['2026-11-03', '2026-11-04'])
      expect(rmpNightHint(days, d.form.start_day_id, '10:59', rmpFormEndDate(days, r, '', 'from'))).toBe('Tue, Nov 3 (before the plan)')
      const form = { ...d.form, arrival_time: '03:20' }
      expect(rmpTransportFormMissing(form, d.waypoints, d.fromPick, d.toPick, r, days)).toBeNull()
      const p = buildTransportPayload({ ...d, form }, days, saveOpts(r, shell))
      expect([p.reservation_time, p.reservation_end_time, p.day_id, p.end_day_id]).toEqual(['2026-11-03T10:59', '2026-11-04T03:20', null, null])
      expect([dateOf(p, 'from'), dateOf(p, 'to')]).toEqual(['2026-11-03', '2026-11-04'])
    })

    it(`${shell}: R7 picked up Wed Nov 4 14:00, returned Thu 09:00: a return edit keeps the Wednesday pickup`, () => {
      const r = car({ day_id: null, end_day_id: THU, from: [BOI, '2026-11-04', '14:00'], to: [PDX, '2026-11-05', '09:00'] })
      const d = opened(r, shell)
      expect([d.form.start_day_id, d.form.end_day_id]).toEqual(['', THU])
      const p = buildTransportPayload({ ...d, form: { ...d.form, arrival_time: '10:00' } }, days, saveOpts(r, shell))
      expect([p.reservation_time, p.reservation_end_time, p.day_id, p.end_day_id]).toEqual(['2026-11-04T14:00', '2026-11-05T10:00', null, THU])
      expect(dateOf(p, 'from')).toBe('2026-11-04')
    })

    it(`${shell}: the after-the-plan neighbour still round-trips (Mon 10:59 → Tue 03:15 → 03:20)`, () => {
      const r = car({ day_id: MON, end_day_id: MON, from: [PDX, '2026-11-09', '10:59'], to: [BOI, '2026-11-10', '03:15'] })
      const d = opened(r, shell)
      expect(d.form.end_day_id).toBe(RMP_AFTER_PLAN)
      const p = buildTransportPayload({ ...d, form: { ...d.form, arrival_time: '03:20' } }, days, saveOpts(r, shell))
      expect([p.reservation_end_time, p.end_day_id]).toEqual(['2026-11-10T03:20', MON])
    })
  }
})

describe('a Rental returned before its pickup is refused (P9 R2, Sol 3 / Opus 1)', () => {
  const add = (o: Partial<typeof EMPTY_TRANSPORT_FIELDS>, from = PDX, to = BOI) => rmpTransportFormMissing({ ...EMPTY_TRANSPORT_FIELDS, title: 'Hertz', type: 'car', ...o }, [], { location: from }, { location: to }, null, days)
  it('10:59 PT → 11:45 MT the same day is before the pickup; 12:30 MT is not', () => {
    expect(add({ start_day_id: MON, end_day_id: MON, departure_time: '10:59', arrival_time: '11:45' })).toMatch(/^The return is before the pickup/)
    expect(add({ start_day_id: MON, end_day_id: MON, departure_time: '10:59', arrival_time: '12:30' })).toBeNull()
  })
  it('a Monday 21:00 pickup with a 03:30 return left on Monday is refused; on the next day it is fine', () => {
    expect(add({ start_day_id: MON, end_day_id: MON, departure_time: '21:00', arrival_time: '03:30' }, PDX, PDX)).toMatch(/return after midnight is on the next day/)
    expect(add({ start_day_id: MON, end_day_id: RMP_AFTER_PLAN, departure_time: '21:00', arrival_time: '03:30' }, PDX, PDX)).toBeNull()
  })
  it('a partial record (one clock missing) is not judged', () => {
    expect(add({ start_day_id: MON, end_day_id: MON, departure_time: '21:00', arrival_time: '' })).toBeNull()
  })
  for (const shell of ['desktop', 'phone'] as const) {
    it(`${shell}: an Update that reverses a saved rental is held back`, () => {
      const r = car({ day_id: MON, end_day_id: MON, from: [PDX, '2026-11-09', '10:59'], to: [BOI, '2026-11-09', '16:00'] })
      const d = opened(r, shell)
      expect(rmpTransportFormMissing(d.form, d.waypoints, d.fromPick, d.toPick, r, days)).toBeNull()
      expect(rmpTransportFormMissing({ ...d.form, arrival_time: '11:45' }, d.waypoints, d.fromPick, d.toPick, r, days)).toMatch(/^The return is before the pickup/)
    })
  }
})

describe('an end on no day\'s sheet leaves the day views; 03:59 stays on the night (P9 R2, Sol 2)', () => {
  const MON_DAY = { ...days[4], assignments: [] }
  const flight = (arr: string) => ({ id: 40, type: 'flight', title: 'DL 1700', day_id: MON, end_day_id: arr < '04:00' ? MON : null, reservation_time: '2026-11-09T19:30', reservation_end_time: `2026-11-10T${arr}`, travelers: [], endpoints: [] })
  const rental = { id: 41, type: 'car', title: 'Hertz', day_id: MON, end_day_id: null, reservation_time: '2026-11-09T10:59', reservation_end_time: '2026-11-10T08:00', travelers: [], endpoints: [] }
  it('the rule: Tue 03:59 is on Monday\'s sheet, Tue 04:00 is not', () => {
    expect(rmpEndOnDay('2026-11-10T03:59', MON)).toBe(true)
    expect(rmpEndOnDay('2026-11-10T04:00', MON)).toBe(false)
    expect(rmpEndOnDay('2026-11-09T23:00', MON)).toBe(true)
    expect(rmpEndOnDay('04:00', MON)).toBe(true) // no date: TREK's row
  })
  it('Letter day sheet: 03:59 prints "1930–0359 +1"; 04:00 and the 08:00 return print the start only', () => {
    const cell = (r: Record<string, unknown>) => { const row = bookingRows(MON_DAY, [r], () => '')[0]; return rmpTimeCell(row, '2026-11-09', false, null).map(p => p.text).join('') }
    expect(cell(flight('03:59'))).toMatch(/^1930–0359 \+1/) // (a flight with no airport zone adds its "?")
    expect(cell(flight('04:00'))).not.toContain('0400')
    expect(cell(flight('04:00'))).toMatch(/^1930/)
    expect(cell(rental)).toBe('1059')
  })
  it('phone plan row: 03:59 shows the end with +1; 04:00 does not', () => {
    const base = { dayId: MON, chrome: { editing: false, t: ((k: string) => k) as never, language: 'en', timeFormat: '24h' }, reorder: null, onOpen: vi.fn() }
    const a = render(<TransportRow {...base} res={flight('03:59') as unknown as TransportEntry} />)
    expect(a.container.textContent).toContain('19:30 – 03:59 +1')
    a.unmount()
    const b = render(<TransportRow {...base} res={flight('04:00') as unknown as TransportEntry} />)
    expect(b.container.textContent).toContain('19:30') // the pointer on its own line, not a range (P9 R3, Opus 4; R4)
    expect(b.container.querySelector('[data-rmp-pointer]')?.textContent).toBe('→ Tue 04:00 (in Bookings)')
    expect(b.container.textContent).not.toContain('– 04:00')
  })
})

describe('the desktop day popover (P9 R2, Sol 2 / Opus 5)', () => {
  beforeEach(() => { resetDayDetailPanel({ time_format: '24h', temperature_unit: 'celsius', blur_booking_codes: false }); useTripStore.setState({ days } as never) })
  const mon = buildDay({ id: MON, trip_id: 1, date: '2026-11-09', title: 'Monday' })
  it('both clocks of a rally-night range carry "+1"', async () => {
    const r = buildReservation({ id: 91, type: 'flight', title: 'Night hop', status: 'confirmed', day_id: MON, end_day_id: MON, reservation_time: '2026-11-10T01:00', reservation_end_time: '2026-11-10T03:45', endpoints: [] as never })
    render(<DayDetailPanel {...dayDetailProps} day={mon} days={[mon]} reservations={[r]} />)
    await screen.findByText('Night hop')
    expect(screen.getByText(/01:00 \+1.*03:45 \+1/)).toBeInTheDocument()
  })
  it('a Tue 04:00 end on no day\'s sheet shows the start only', async () => {
    const r = buildReservation({ id: 92, type: 'flight', title: 'Home', status: 'confirmed', day_id: MON, end_day_id: null as never, reservation_time: '2026-11-09T19:30', reservation_end_time: '2026-11-10T04:00', endpoints: [] as never })
    render(<DayDetailPanel {...dayDetailProps} day={mon} days={[mon]} reservations={[r]} />)
    await screen.findByText('Home')
    expect(screen.getByText(/19:30/).textContent).not.toContain('– 04:00')
    expect(screen.getByText(/19:30/).textContent).toContain('→ Tue 04:00 (in Bookings)')
  })
})

describe('Letter rows: "+1" on both clocks inside the night (P9 R2, Opus 5)', () => {
  it('a Tue 01:00 → 03:45 range on Monday reads "0100 +1–0345 +1"', () => {
    expect(rmpTimeCell({ time: '01:00', end: '03:45', what: 'x', nextDay: true, endNextDay: true }, '2026-11-09', false, null).map(p => p.text).join('')).toBe('0100 +1–0345 +1')
  })
})

describe('one date line for a booking after the plan (P9 R2, Opus 4)', () => {
  it('desktop and phone cards drop the date line when the label is already the date', () => {
    const r = buildReservation({ id: 13, type: 'other', title: 'Return the passes', day_id: MON, end_day_id: null as never, reservation_time: '2026-11-10T09:00', reservation_end_time: null as never })
    const f = bookingFacts(r, { t, locale: 'en-US', timeFormat: '24h', days, assignmentLookup: {}, hasLinkedCost: false } as never).day
    expect([f?.label, f?.date]).toEqual(['Tue, Nov 10 (after the plan)', null])
    const w = cardWhen(r, days[4], undefined, t, 'en-US', '24h')
    expect([w.dayValue, w.dayDate]).toEqual(['Tue, Nov 10 (after the plan)', null])
  })
})
