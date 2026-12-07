// RMP (P5 R1, Sol): a booking's zones from its title, location or airports; the form compares a flight's real instants.
import { describe, expect, it } from 'vitest'
import { rmpBookingZones } from '@trek/shared'
import { isEndBeforeStart } from '../components/Planner/reservationFormModel'
import { rmpBookingCardTags, rmpBookingZoneHint } from './bookingClock'
import { rmpIsFlightLike } from './routeGroups'

describe('booking zones', () => {
  it('reads airports when no zone is written; a written zone wins for its end', () => {
    expect(rmpBookingZones('DL 4150 MQT → MSP', '')).toEqual(['America/Detroit', 'America/Chicago'])
    expect(rmpBookingZones('DL 4150 MQT 06:00 (ET) → MSP', '')).toEqual(['America/New_York', 'America/Chicago'])
    expect(rmpBookingZones('Dinner at the Lodge', 'Main St')).toEqual([])
    // A lone zone in the location covers a local transfer whose title has an arrow; a flight's stays unknown (P5 R5, Astra 2).
    expect(rmpBookingZones('Panel downtown depot → service park', 'Depot (Pacific)', 'other')).toEqual(['America/Los_Angeles', 'America/Los_Angeles'])
    expect(rmpBookingZones('DL 3911 Minneapolis → Marquette', '(Eastern)', 'other')).toEqual([])
  })
  it('resolves each end on its own side; only the arrival tagged keeps the departure in its airport zone (P5 R2, Sol)', () => {
    expect(rmpBookingZones('DL 4150 MQT → MSP 06:25 (CT)', '')).toEqual(['America/Detroit', 'America/Chicago'])
    // A flight's unknown arrival is "?" and left out of the calendar (P5 R5, Neon 1: the flight wording was unreachable).
    expect(rmpBookingZoneHint('DL 9 MQT → XYZ', '', '2026-11-06T06:00', 'other')).toMatch(/^The end's zone isn't written and its airport isn't known: the plan shows its arrival as "\?" and the calendar leaves it out/)
  })
  it('accepts a westbound flight that lands "before" it leaves; refuses a real end before start', () => {
    const f = { type: 'other', reservation_time: '2026-11-06T06:00', end_date: '2026-11-06', reservation_end_time: '05:55' }
    expect(isEndBeforeStart({ ...f, title: 'DL 1 MQT (ET) → MSP (CT)', location: '' } as never)).toBe(false)
    expect(isEndBeforeStart({ ...f, title: 'DL 1 MQT → MSP', location: '' } as never)).toBe(false)
    expect(isEndBeforeStart({ ...f, title: 'Hire car', location: 'PDX' } as never)).toBe(true)
  })
  it('the form says which zone each end is read in', () => {
    expect(rmpBookingZoneHint('DL 4150 MQT → MSP', '', '2026-11-06T06:00')).toBe('Calendar: starts in ET, ends in CT.')
    expect(rmpBookingZoneHint('Enterprise', 'garage', '2026-11-06T06:00')).toMatch(/^No zone written/)
  })
  it('a card says "?" when a flight end has no zone, as every other surface does (P5 R2, Opus N1; P6 R1, Opus N3)', () => {
    expect(rmpBookingCardTags({ type: 'other', title: 'DL 4150 Marquette, MI → Minneapolis, MN', reservation_time: '2026-11-06T06:00' })).toEqual(['?', '?'])
    expect(rmpBookingCardTags({ type: 'other', title: 'DL 4150 MQT → Minneapolis, MN', reservation_time: '2026-11-06T06:00' })).toEqual(['ET', '?'])
  })
  it('recognises a flight filed as Other, not a rental or a meal', () => {
    expect(rmpIsFlightLike({ type: 'other', title: 'DL 4150 MQT → MSP' })).toBe(true)
    expect(rmpIsFlightLike({ type: 'other', title: 'Enterprise PDX · Ram 1500 crew cab' })).toBe(false)
    expect(rmpIsFlightLike({ type: 'other', title: 'Service space SS1 to SS4' })).toBe(false)
  })
})
