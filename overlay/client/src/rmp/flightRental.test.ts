// RMP (P7 R2): the Flight and Rental car fixes at their output: a multi-leg flight's leg rows in the day plan (desktop, phone
// and share page tag rows the same way), the detail popover/sheet clocks, the printed bookings appendix, the share page's
// booking codes, and the guard that keeps the generic booking editor off a Flight or Rental car.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { rmpBookingCodes } from '@trek/shared'
import { useTripStore } from '../store/tripStore'
import { expandFlightLegsForDay, getMergedItems } from '../utils/dayMerge'
import { rmpDetailClockTags } from './bookingClock'
import { appendixBooking } from './printModel'
import { rmpIsTransportBooking, rmpOpenTransportOfType, rmpTakeTransportType, useRmpTransportEditGuard, type RmpTransportOpeners } from './transportIntent'
import { rmpWithPlanVenues } from './transportText'

const DET = 'America/Detroit', CT = 'America/Chicago', PT = 'America/Los_Angeles', MT = 'America/Boise'
const days = [{ id: 606, date: '2026-11-06' }, { id: 608, date: '2026-11-08' }, { id: 609, date: '2026-11-09' }]
const order = (id: number) => days.findIndex(d => d.id === id)
const legs = [
  { from: 'MQT', to: 'MSP', airline: 'Delta', flight_number: 'DL 4151', dep_day_id: 606, dep_time: '06:00', arr_day_id: 606, arr_time: '06:25', confirmation_number: 'FL2R2A' },
  { from: 'MSP', to: 'PDX', airline: 'Delta', flight_number: 'DL 2401', dep_day_id: 606, dep_time: '08:10', arr_day_id: 606, arr_time: '10:00' },
]
const flight = (withEndpoints: boolean, extra: Record<string, unknown> = {}) => ({
  id: 11, type: 'flight', title: 'Outbound', day_id: 606, end_day_id: 606, reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T10:00', travelers: [],
  confirmation_number: 'GQ7K2M',
  metadata: JSON.stringify({ airline: 'Delta', flight_number: 'DL 4151', departure_airport: 'MQT', departure_timezone: DET, arrival_airport: 'PDX', arrival_timezone: PT, legs }),
  endpoints: withEndpoints ? [
    { role: 'from', sequence: 0, code: 'MQT', name: 'Marquette (MQT)', timezone: DET, lat: 46.35, lng: -87.4, local_date: '2026-11-06', local_time: '06:00' },
    { role: 'stop', sequence: 1, code: 'MSP', name: 'Minneapolis (MSP)', timezone: CT, lat: 44.88, lng: -93.22, local_date: '2026-11-06', local_time: '08:10' },
    { role: 'to', sequence: 2, code: 'PDX', name: 'Portland (PDX)', timezone: PT, lat: 45.59, lng: -122.6, local_date: '2026-11-06', local_time: '10:00' },
  ] : [],
  ...extra,
})

beforeEach(() => { useTripStore.setState({ days, assignments: {}, reservations: [], places: [] } as never) })
afterEach(() => { useTripStore.setState({ days: [], assignments: {}, reservations: [], places: [] } as never) })

describe('a multi-leg Flight\'s leg rows carry their own zones (Neon 2)', () => {
  const tags = (r: Record<string, unknown>) => {
    const rows = expandFlightLegsForDay(r, 606, order, days)
    const m = getMergedItems({ dayAssignments: [], dayNotes: [], dayTransports: rows, dayId: 606 })
    return m.filter(i => i.type === 'transport').map(i => [i.rmpTag?.start ?? '', i.rmpTag?.end ?? ''])
  }
  it('with an endpoint per airport: MQT → MSP is ET → CT, MSP → PDX is CT → PT', () => {
    expect(tags(flight(true))).toEqual([['ET', 'CT'], ['CT', 'PT']])
  })
  it('with its airports in metadata only: the legs\' airport codes', () => {
    expect(tags(flight(false))).toEqual([['ET', 'CT'], ['CT', 'PT']])
  })
  it('on the share page, the server\'s outer pair does not land on each leg', () => {
    expect(tags(flight(true, { rmp_zone_start: DET, rmp_zone_end: PT }))).toEqual([['ET', 'CT'], ['CT', 'PT']])
  })
  it('a red-eye leg reads its civil date: an arrival after midnight carries "+1" on its filing day', () => {
    const r = flight(true, { metadata: JSON.stringify({ legs: [
      { from: 'PDX', to: 'MSP', dep_day_id: 608, dep_time: '19:30', arr_day_id: 608, arr_time: '01:05', dep_date: '2026-11-08', arr_date: '2026-11-09' },
      { from: 'MSP', to: 'MQT', dep_day_id: 608, dep_time: '01:50', arr_day_id: 608, arr_time: '03:15', dep_date: '2026-11-09', arr_date: '2026-11-09' }] }), endpoints: [] })
    const rows = expandFlightLegsForDay(r, 608, order, days)
    expect(rows.map(x => [x.reservation_time, x.reservation_end_time])).toEqual([['2026-11-08T19:30', '2026-11-09T01:05'], ['2026-11-09T01:50', '2026-11-09T03:15']])
  })
})

describe('the Flight and Rental car detail shows zone tags and "+1" (Opus 1)', () => {
  it('a typed flight: 06:00 ET → 06:25 CT', () => {
    const r = { id: 1, type: 'flight', title: 'Outbound', day_id: 606, end_day_id: 606, reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', endpoints: [{ role: 'from', sequence: 0, timezone: DET }, { role: 'to', sequence: 1, timezone: CT }] }
    expect(rmpDetailClockTags(r)).toEqual({ dep: ' ET', arr: ' CT' })
  })
  it('a rental returned three days later at 03:30 reads its weekday, not "+1" (P8 R2, Opus 3)', () => {
    const r = { id: 2, type: 'car', title: 'Hertz', day_id: 606, end_day_id: 608, reservation_time: '2026-11-06T10:30', reservation_end_time: '2026-11-09T03:30', endpoints: [{ role: 'from', sequence: 0, timezone: PT }, { role: 'to', sequence: 1, timezone: MT }] }
    expect(rmpDetailClockTags(r)).toEqual({ dep: ' PT', arr: ' MT Mon' })
    expect(rmpDetailClockTags({ ...r, day_id: 608, reservation_time: '2026-11-08T22:00' })).toEqual({ dep: ' PT', arr: ' MT +1' })
  })
  it('a leg opened from its own row: its own pair', () => {
    expect(rmpDetailClockTags(flight(true), { index: 1, total: 2, from: 'MSP', to: 'PDX', dep_day_id: 606, dep_time: '08:10', arr_day_id: 606, arr_time: '10:00' })).toEqual({ dep: ' CT', arr: ' PT' })
  })
})

describe('the printed bookings appendix (Sol 4, Opus 3, Neon 3)', () => {
  const places = new Map([[158, { id: 158, name: 'Sawyer International Airport (MQT)', lat: 46.35, lng: -87.4 }]])
  it('an unfiled, time-only typed flight keeps its zone tags, its airline and number, and every code', () => {
    const r = { ...flight(true), day_id: null, end_day_id: null, reservation_time: '06:00', reservation_end_time: '10:00' }
    expect(appendixBooking(r, undefined, places, '2026-11-05', days)).toMatchObject({ title: 'Outbound · Delta DL 4151', fromTag: ' ET', toTag: ' PT', conf: 'GQ7K2M · FL2R2A' })
  })
  it('an unfiled flight linked to its origin airport prints its unknown arrival as "?"', () => {
    const r = { id: 23, type: 'other', title: 'DL 4150 MQT 06:00 (ET) → Unlisted Field 06:25', location: 'Sawyer International Airport (MQT)', place_id: 158, day_id: null, reservation_time: '2026-11-03T06:00', reservation_end_time: '2026-11-03T06:25' }
    const a = appendixBooking(r, undefined, places, '2026-11-05')
    expect([a.fromTag, a.toTag]).toEqual([' ET', ' ?'])
  })
  it('the share page\'s Crew brief codes include each leg\'s, once each', () => {
    expect(rmpBookingCodes('GQ7K2M', { legs: [{ confirmation_number: 'FL2R2A' }, { confirmation_number: 'GQ7K2M' }, {}] })).toBe('GQ7K2M · FL2R2A')
    expect(rmpBookingCodes(null, '{}')).toBeNull()
  })
})

describe('a Flight or Rental car is never edited in the generic booking editor (Neon 1, Fable 1)', () => {
  const openers = (): RmpTransportOpeners => ({
    setShowReservationModal: vi.fn(), setEditingReservation: vi.fn(), setEditingTransport: vi.fn(), setTransportModalDayId: vi.fn(),
    setTransportModalAutomated: vi.fn(), setTransitPrefill: vi.fn(), setTransitJourney: vi.fn(), setShowTransportModal: vi.fn(),
  })
  it('the booking editor opened on a flight hands it to the transport form', () => {
    const s = openers()
    const r = flight(true) as never
    renderHook(() => useRmpTransportEditGuard(true, r, s))
    expect(s.setShowReservationModal).toHaveBeenCalledWith(false)
    expect(s.setEditingTransport).toHaveBeenCalledWith(r)
    expect(s.setShowTransportModal).toHaveBeenCalledWith(true)
  })
  it('an Other booking stays in the booking editor', () => {
    const s = openers()
    renderHook(() => useRmpTransportEditGuard(true, { id: 3, type: 'other' } as never, s))
    expect(s.setShowTransportModal).not.toHaveBeenCalled()
    expect([rmpIsTransportBooking({ type: 'car' }), rmpIsTransportBooking({ type: 'parking' })]).toEqual([true, false])
  })
  it('Flight or Rental car from a booking chooser opens the transport form with no day picked (Fable 3)', () => {
    const s = openers()
    rmpOpenTransportOfType(s, 'car')
    expect(s.setTransportModalDayId).toHaveBeenCalledWith(null)
    expect(rmpTakeTransportType()).toBe('car')
  })
})

describe('the pickup/return picker keeps the plan\'s venues at any length (Fable 5)', () => {
  it('"Edwa" lists the Edwards race shop first, the public results after it without a duplicate', () => {
    const venues = [{ name: 'Edwards race shop', lat: 43.61, lng: -116.2 }, { name: 'PDX', lat: 45.59, lng: -122.6 }]
    const results = [{ name: 'Edwards race shop, Boise', lat: 43.61, lng: -116.2 }, { name: 'Edwards AFB', lat: 34.9, lng: -117.9 }]
    expect(rmpWithPlanVenues(venues, results, p => /edwa/i.test(p.name)).map(r => r.name)).toEqual(['Edwards race shop', 'Edwards AFB'])
  })
})
