// RMP (P9 R4): ONE fixture through EVERY surface that places a booking's clocks on a day: the desktop planner
// (DayPlanSidebar), the phone Plan row (MPlanTimelineRows), the phone day sheet (MDaySheet), the desktop day popover
// (DayDetailPanel), the signed-out share day card (SharedDayCard), the Letter day sheet (printModel.bookingRows +
// printClock), the Bookings appendix (printModel.appendixBooking) and the calendar feed's zones and leg clocks (server
// rmp/feed). Each fixture is a shape a reviewer found one surface getting wrong: a cross-zone return on no day's sheet, a
// red-eye leg landing on the next plan day, an inbound leg departing before the plan, and a rental picked up before the
// plan. Every surface must give the same date, clock, zone and day placement.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDay, buildReservation, buildTrip } from '../../tests/helpers/factories'
import { act, render, waitFor } from '../../tests/helpers/render'
import { resetAllStores } from '../../tests/helpers/store'
import { dayDetailProps, resetDayDetailPanel } from '../../tests/helpers/dayDetailPanel'
import { weatherApi } from '../api/client'
import DayPlanSidebar from '../components/Planner/DayPlanSidebar'
import DayDetailPanel from '../components/Planner/DayDetailPanel'
import MDaySheet from '../mobile/screens/trip/sheets/MDaySheet'
import type { MTripShellApi, TripPlanner } from '../mobile/screens/trip/MTripShell'
import { TransportRow } from '../mobile/screens/trip/plan/MPlanTimelineRows'
import type { TransportEntry } from '../mobile/screens/trip/plan/planTimelineModel'
import { SharedDayCard } from '../pages/sharedTrip/SharedDayCard'
import { useTripStore } from '../store/tripStore'
import { getMergedItems, getTransportForDay } from '../utils/dayMerge'
import type { Reservation } from '../types'
import { rmpBookingFeedZones, rmpLegClocks } from '../../../server/src/rmp/feed'
import { rmpMeta } from '@trek/shared'
import { appendixBooking, bookingRows, placeZone } from './printModel'
import { rmpTimeCell } from './printClock'

vi.mock('../components/PDF/TripPDF', () => ({ downloadTripPDF: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../components/Map/RouteCalculator', () => ({
  calculateRoute: vi.fn().mockResolvedValue({ distanceText: '', durationText: '', coordinates: [] }),
  generateGoogleMapsUrl: vi.fn().mockReturnValue(''), generateCoMapsUrl: vi.fn().mockReturnValue(''),
  optimizeRoute: vi.fn().mockImplementation((p: unknown) => p),
  calculateRouteWithLegs: vi.fn().mockResolvedValue({ coordinates: [], distance: 0, duration: 0, distanceText: '', durationText: '', legs: [] }),
}))
vi.mock('../services/photoService', () => ({ getCached: vi.fn(() => null), isLoading: vi.fn(() => false), fetchPhoto: vi.fn(), onThumbReady: vi.fn(() => () => {}) }))
vi.mock('../components/Weather/WeatherWidget', () => ({ default: () => null }))
class MockIO { observe = vi.fn(); disconnect = vi.fn(); unobserve = vi.fn() }
beforeAll(() => { (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = MockIO; Element.prototype.scrollTo = vi.fn() as never })

const names = ['Thursday', 'Friday', 'Saturday', 'Sunday', 'Monday']
const days = [5, 6, 7, 8, 9].map((d, i) => buildDay({ id: 5 + i, trip_id: 1, date: `2026-11-0${d}`, day_number: i + 1, title: names[i] }))
const THU = 5, SAT = 7, SUN = 8, MON = 9
const PDX = { lat: 45.59, lng: -122.6 }, BOI = { lat: 43.56, lng: -116.22 }, MSP = { lat: 44.88, lng: -93.22 }, MQT = { lat: 46.35, lng: -87.4 }
const ep = (id: number, role: string, sequence: number, name: string, at: { lat: number; lng: number }, tz: string | null, local_date: string, local_time: string) =>
  ({ id: id * 10 + sequence, reservation_id: id, role, sequence, name, code: null, ...at, timezone: tz, local_date, local_time })

/** R4: PDX 21:00 PT Monday → Boise Tue 04:00 MT, the return on no day's sheet (coordinate-only ends, as the editors save). */
const R4 = buildReservation({ id: 104, type: 'car', title: 'R4 Hertz', day_id: MON, end_day_id: null as never, reservation_time: '2026-11-09T21:00', reservation_end_time: '2026-11-10T04:00', travelers: [] as never,
  endpoints: [ep(104, 'from', 0, 'Hertz PDX', PDX, null, '2026-11-09', '21:00'), ep(104, 'to', 1, 'Hertz BOI', BOI, null, '2026-11-10', '04:00')] as never })
/** M8: a red-eye PDX Sat 23:00 PT → MSP Sun 05:10 CT, then MSP 06:30 CT → MQT 09:05 ET, filed Saturday → Sunday. */
const M8 = buildReservation({ id: 108, type: 'flight', title: 'M8 red-eye', day_id: SAT, end_day_id: SUN, reservation_time: '2026-11-07T23:00', reservation_end_time: '2026-11-08T09:05', travelers: [] as never,
  metadata: { legs: [
    { from: 'PDX', to: 'MSP', flight_number: 'DL 1', dep_day_id: SAT, dep_time: '23:00', arr_day_id: SUN, arr_time: '05:10', dep_date: '2026-11-07', arr_date: '2026-11-08' },
    { from: 'MSP', to: 'MQT', flight_number: 'DL 2', dep_day_id: SUN, dep_time: '06:30', arr_day_id: SUN, arr_time: '09:05', dep_date: '2026-11-08', arr_date: '2026-11-08' }] } as never,
  endpoints: [ep(108, 'from', 0, 'PDX', PDX, 'America/Los_Angeles', '2026-11-07', '23:00'), ep(108, 'stop', 1, 'MSP', MSP, 'America/Chicago', '2026-11-08', '06:30'), ep(108, 'to', 2, 'MQT', MQT, 'America/Detroit', '2026-11-08', '09:05')] as never })
/** DL 975: inbound, PDX Wed Nov 4 23:00 PT (before the plan, no departure day) → MSP Thu 05:05 CT, then MSP 07:00 → MQT 10:30 ET. */
const DL975 = buildReservation({ id: 175, type: 'flight', title: 'DL 975 inbound', day_id: null as never, end_day_id: THU, reservation_time: '2026-11-04T23:00', reservation_end_time: '2026-11-05T10:30', travelers: [] as never,
  metadata: { legs: [
    { from: 'PDX', to: 'MSP', flight_number: 'DL 975', dep_day_id: null, dep_time: '23:00', arr_day_id: THU, arr_time: '05:05', dep_date: '2026-11-04', arr_date: '2026-11-05' },
    { from: 'MSP', to: 'MQT', flight_number: 'DL 976', dep_day_id: THU, dep_time: '07:00', arr_day_id: THU, arr_time: '10:30', dep_date: '2026-11-05', arr_date: '2026-11-05' }] } as never,
  endpoints: [ep(175, 'from', 0, 'PDX', PDX, 'America/Los_Angeles', '2026-11-04', '23:00'), ep(175, 'stop', 1, 'MSP', MSP, 'America/Chicago', '2026-11-05', '07:00'), ep(175, 'to', 2, 'MQT', MQT, 'America/Detroit', '2026-11-05', '10:30')] as never })
/** R11: picked up in Boise Tue Nov 3 09:00 MT (before the plan), returned at PDX Sat 14:00 PT. */
const R11 = buildReservation({ id: 111, type: 'car', title: 'R11 Hertz', day_id: null as never, end_day_id: SAT, reservation_time: '2026-11-03T09:00', reservation_end_time: '2026-11-07T14:00', travelers: [] as never,
  endpoints: [ep(111, 'from', 0, 'Hertz BOI', BOI, null, '2026-11-03', '09:00'), ep(111, 'to', 1, 'Hertz PDX', PDX, null, '2026-11-07', '14:00')] as never })
const ALL = [R4, M8, DL975, R11]

beforeEach(() => { resetAllStores(); useTripStore.setState({ days, assignments: {}, reservations: ALL, places: [] } as never) })
afterEach(() => { useTripStore.setState({ days: [], assignments: {}, reservations: [], places: [] } as never) })

const dayIndex = (id: number) => days.findIndex(d => d.id === id)
const t = ((k: string) => k) as never
const flat = (s: string | null | undefined) => String(s ?? '').replace(/\s+/g, ' ')

/** The desktop planner's text for one day. */
function planner(dayId: number): string {
  const { container, unmount } = render(<DayPlanSidebar {...({ tripId: 1, trip: buildTrip({ id: 1 }), days, places: [], categories: [], assignments: {}, selectedDayId: null, selectedPlaceId: null, selectedAssignmentId: null,
    onSelectDay: vi.fn(), onPlaceClick: vi.fn(), onDayDetail: vi.fn(), accommodations: [], onReorder: vi.fn(), onUpdateDayTitle: vi.fn(), onRouteCalculated: vi.fn(), onAssignToDay: vi.fn(), onRemoveAssignment: vi.fn(),
    onEditPlace: vi.fn(), onDeletePlace: vi.fn(), reservations: ALL, onAddReservation: vi.fn(), onNavigateToFiles: vi.fn() } as never)} />)
  const body = container.querySelectorAll('[data-dp="day-body"]')[dayIndex(dayId)]
  const text = flat(body?.textContent)
  unmount()
  return text
}
/** The day's merged rows, as the phone Plan and the share page build them. */
const items = (dayId: number) => getMergedItems({ dayAssignments: [], dayNotes: [], dayTransports: getTransportForDay({ reservations: ALL, dayId, dayAssignmentIds: [], days }), dayId })
/** The phone Plan rows' text for one day. */
function phonePlan(dayId: number): string {
  return items(dayId).filter(i => i.type === 'transport').map(i => {
    const { container, unmount } = render(<TransportRow res={i.data as TransportEntry} dayId={dayId} chrome={{ editing: false, t, language: 'en', timeFormat: '24h' } as never} reorder={null} onOpen={vi.fn()} rmpTag={i.rmpTag} />)
    const s = flat(container.textContent); unmount(); return s
  }).join(' | ')
}
/** The signed-out share page's day card. */
function shareCard(dayId: number): string {
  const day = days[dayIndex(dayId)]
  const { container, unmount } = render(<SharedDayCard day={day} index={dayIndex(dayId)} selected={false} collapsed={false} onSelect={vi.fn()} onToggleCollapse={vi.fn()} items={items(dayId)} stays={[]} placeCount={0} stopNumber={{}} categories={[]} />)
  const s = flat(container.textContent); unmount(); return s
}
/** The desktop day popover's bookings. */
async function popover(dayId: number): Promise<string> {
  resetDayDetailPanel({ time_format: '24h', temperature_unit: 'celsius', blur_booking_codes: false })
  useTripStore.setState({ days } as never)
  const { container, unmount } = render(<DayDetailPanel {...dayDetailProps} day={days[dayIndex(dayId)]} days={days} reservations={ALL} />)
  await act(async () => { await Promise.resolve() })
  const s = flat(container.ownerDocument.body.textContent); unmount(); return s
}
/** The phone day sheet's bookings. */
async function daySheet(dayId: number): Promise<string> {
  vi.spyOn(weatherApi, 'getDetailed').mockResolvedValue({ temp: 10, temp_max: 12, temp_min: 5, main: 'Clear', description: 'clear', type: 'forecast' } as never)
  const planner = { tripId: 1, trip: { id: 1, title: 'Rally', start_date: '2026-11-05', end_date: '2026-11-09' }, language: 'en', days, places: [], assignments: {}, reservations: ALL, tripAccommodations: [], selectedDayId: dayId,
    routeShown: false, setRouteShown: vi.fn(), routeProfile: 'driving', setRouteProfile: vi.fn(), handleSelectDay: vi.fn(), handleUpdateDayTitle: vi.fn(), handleReorder: vi.fn(), handlePlaceClick: vi.fn(),
    setEditingTransport: vi.fn(), setTransportModalDayId: vi.fn(), setShowTransportModal: vi.fn(), setEditingReservation: vi.fn(), setShowReservationModal: vi.fn(), setTransitPrefill: vi.fn(), setTransportModalAutomated: vi.fn(),
    TRANSPORT_TYPES: new Set(['flight', 'car']), can: vi.fn(() => true), toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } } as unknown as TripPlanner
  const shell = { view: 'plan', mode: 'go', trTab: 'plan', sheet: { id: 'day', payload: { dayId } }, openSheet: vi.fn(), closeSheet: vi.fn(), setTrTab: vi.fn(), toggleView: vi.fn(), setTravelMode: vi.fn() } as unknown as MTripShellApi
  const { unmount } = render(<MDaySheet planner={planner} shell={shell} />)
  await act(async () => { await Promise.resolve() })
  await waitFor(() => expect(document.body.textContent).toContain(names[dayIndex(dayId)]))
  const s = flat(document.body.textContent); unmount(); return s
}
/** The Letter day sheet's booking rows: time cell + description. */
function letter(dayId: number): string {
  const day = { ...days[dayIndex(dayId)], assignments: [] }
  return bookingRows(day, ALL, () => '', [], new Map(), days).map(r => `${rmpTimeCell(r, String(day.date), false, null).map(p => p.text).join('')} ${r.what}`).join(' | ')
}
const appendix = (r: Reservation) => appendixBooking(r, undefined, new Map(), null, days)
const feedZones = (r: Reservation) => rmpBookingFeedZones(r as never, { days, bookings: ALL as never, bookingIds: new Map(), stopRowsOfDay: () => [], ownPlace: null, endpointsOf: (id) => (ALL.find(x => x.id === id)?.endpoints ?? []) as never, zoneOf: (la, ln) => placeZone({ lat: la, lng: ln }) })
const feedLegs = (r: Reservation) => rmpLegClocks(rmpMeta(r.metadata).legs as never, (r.endpoints ?? []) as never, rmpMeta(r.metadata), (id) => days.find(d => d.id === id)?.date ?? undefined, () => null)?.map(l => [`${l.dep.date} ${l.dep.time}`, l.arr ? `${l.arr.date} ${l.arr.time}` : null])

describe('R4: a cross-zone return on no day\'s sheet points to Bookings with its zone, on every surface (P9 R4, all seats)', () => {
  it('Monday: the pickup with PT; the return as "→ Tue 04:00 MT (in Bookings)", never a bare 04:00', async () => {
    const want = /21:00 PT.*→ Tue 04:00 MT \(in Bookings\)/
    expect(planner(MON)).toMatch(want)
    expect(phonePlan(MON)).toMatch(want)
    expect(shareCard(MON)).toMatch(want)
    expect(await popover(MON)).toMatch(want)
    expect(await daySheet(MON)).toMatch(want)
    expect(letter(MON)).toMatch(/2100 PT R4 Hertz → Tue 0400 MT \(in Bookings\)/)
    for (const s of [planner(MON), phonePlan(MON), shareCard(MON)]) expect(s).not.toMatch(/– 04:00/)
    expect(appendix(R4)).toMatchObject({ fromTag: ' PT', toTag: ' MT' })
    expect(feedZones(R4)).toMatchObject({ start: 'America/Los_Angeles', end: 'America/Boise' })
  })
})

describe('M8: a red-eye leg shows its departure on Saturday and its arrival on Sunday, on every day view (P9 R4, Opus 1)', () => {
  it('Saturday: 23:00 PT with "→ Sun 05:10 CT" (a plan day: no "(in Bookings)")', async () => {
    for (const s of [planner(SAT), phonePlan(SAT), shareCard(SAT)]) {
      expect(s).toMatch(/23:00 PT.*→ Sun 05:10 CT/)
      expect(s).not.toMatch(/05:10 CT \(in Bookings\)/)
    }
    expect(letter(SAT)).toMatch(/2300 PT M8 red-eye.*· starts/)
  })
  it('Sunday: the leg reads its 05:10 CT arrival, never "23:00 CT"', async () => {
    for (const s of [planner(SUN), phonePlan(SUN), shareCard(SUN)]) {
      expect(s).toMatch(/05:10 CT/)
      expect(s).not.toMatch(/23:00/)
    }
    expect(letter(SUN)).toMatch(/0905 ET M8 red-eye.*· ends/)
    expect(await popover(SUN)).toMatch(/– 09:05 ET · arrival/)
    expect(feedLegs(M8)).toEqual([['2026-11-07 23:00', '2026-11-08 05:10'], ['2026-11-08 06:30', '2026-11-08 09:05']])
  })
})

describe('DL 975: an inbound leg departing before the plan shows only its arrival on Thursday (P9 R4, Sol 3)', () => {
  it('Thursday: 05:05 CT, no 23:00; the appendix and feed keep Wednesday', async () => {
    for (const s of [planner(THU), phonePlan(THU), shareCard(THU)]) {
      expect(s).toMatch(/05:05 CT/)
      expect(s).not.toMatch(/23:00/)
    }
    expect(letter(THU)).not.toMatch(/2300/)
    expect(await daySheet(THU)).toMatch(/– 10:30 ET · arrival/)
    expect(appendix(DL975).legs.join(' ')).toMatch(/Wed, Nov 4 23:00 PT/)
    expect(feedLegs(DL975)?.[0]).toEqual(['2026-11-04 23:00', '2026-11-05 05:05'])
  })
})

describe('R11: a rental picked up before the plan is a return on Saturday, its pickup zone kept in the appendix (P9 R4, Neon 1 / Opus 3, 4)', () => {
  it('Saturday: the 14:00 PT return on every day view; the appendix says MT for the Tue Nov 3 pickup', async () => {
    for (const s of [planner(SAT), phonePlan(SAT), shareCard(SAT)]) expect(s).toMatch(/14:00 PT/)
    expect(await popover(SAT)).toMatch(/– 14:00 PT · return/)
    expect(await daySheet(SAT)).toMatch(/– 14:00 PT · return/)
    expect(letter(SAT)).toMatch(/1400 PT R11 Hertz · ends/)
    // The day sheet resolved only the return; the pickup still gets its own zone.
    expect(appendixBooking(R11, { end: 'America/Los_Angeles' }, new Map(), null, days)).toMatchObject({ fromTag: ' MT', toTag: ' PT' })
    expect(feedZones(R11)).toMatchObject({ start: 'America/Boise', end: 'America/Los_Angeles' })
  })
})

describe('R5: a timed note on the phone day sheet reads as on the Plan (P9 R5, Sol 2)', () => {
  it('Thursday: a 03:50 wake-up shows "03:50 +1", never a bare 03:50', async () => {
    const wake = { id: 501, day_id: THU, trip_id: 1, text: 'Wake up (Marquette)', time: '03:50', icon: 'FileText', color: null, sort_order: 0 }
    const noon = { id: 502, day_id: THU, trip_id: 1, text: 'Lunch', time: '12:15', icon: 'FileText', color: null, sort_order: 1 }
    useTripStore.setState({ dayNotes: { [String(THU)]: [wake, noon] } } as never)
    const s = await daySheet(THU)
    expect(s).toMatch(/Wake up \(Marquette\)\s*03:50 \+1/)
    expect(s).toMatch(/Lunch\s*12:15(?! \+1)/)
    const tag = items(THU).length >= 0 && getMergedItems({ dayAssignments: [], dayNotes: [wake], dayTransports: [], dayId: THU }).find(i => i.type === 'note')?.rmpTag?.start
    if (tag) expect(s).toContain(`03:50 +1 ${tag}`)
  })
})
