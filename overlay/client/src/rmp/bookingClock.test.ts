// RMP (Panel FT3 R5, Sol): a booking's "+1" and order come from its own date.
import { describe, expect, it } from 'vitest'
import { chronoOrder } from '@trek/shared'
import { useTripStore } from '../store/tripStore'
import { rmpBookingKey, rmpBookingNextDay, rmpKnowDays } from './bookingClock'

describe('booking clock', () => {
  it('01:30 on the plan day itself is early that morning; on the next date it is +1', () => {
    useTripStore.setState({ days: [{ id: 1, date: '2026-10-31' }] } as never)
    expect(rmpBookingNextDay('2026-10-31T01:30', '01:30', 1)).toBe(false)
    expect(rmpBookingKey('2026-10-31T01:30', 90, 1)).toBeLessThan(0)
    expect(rmpBookingNextDay('2026-11-01T01:30', '01:30', 1)).toBe(true)
    expect(rmpBookingKey('2026-11-01T01:30', 90, 1)).toBe(1530)
    expect(rmpBookingNextDay('01:30', '01:30', 1)).toBe(true)
  })
  it('works signed out from the days the share page gives it', () => {
    useTripStore.setState({ days: [] } as never)
    rmpKnowDays([{ id: 7, date: '2026-10-26' }])
    expect(rmpBookingNextDay('2026-10-26T01:30', '01:30', 7)).toBe(false)
    expect(rmpBookingNextDay('2026-10-27T01:30', '01:30', 7)).toBe(true)
  })
  it('sorts a first-day 01:30 booking before the evening through the shared sorter (Opus R6-2)', () => {
    useTripStore.setState({ days: [{ id: 1, date: '2026-10-26' }] } as never)
    const rows = [{ k: 'bed', m: 22 * 60 }, { k: 'early', m: rmpBookingKey('2026-10-26T01:30', 90, 1) }, { k: 'night', m: rmpBookingKey('2026-10-27T01:30', 90, 1) }]
    expect(chronoOrder(rows, r => r.m).map(r => r.k)).toEqual(['early', 'bed', 'night'])
  })
})
