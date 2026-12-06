// RMP (Panel FT3 R5, Sol): a booking's "+1" and order come from its own date.
import { describe, expect, it } from 'vitest'
import { useTripStore } from '../store/tripStore'
import { rmpBookingKey, rmpBookingNextDay } from './bookingClock'

describe('booking clock', () => {
  it('01:30 on the plan day itself is early that morning; on the next date it is +1', () => {
    useTripStore.setState({ days: [{ id: 1, date: '2026-10-31' }] } as never)
    expect(rmpBookingNextDay('2026-10-31T01:30', '01:30', 1)).toBe(false)
    expect(rmpBookingKey('2026-10-31T01:30', 90, 1)).toBe(90)
    expect(rmpBookingNextDay('2026-11-01T01:30', '01:30', 1)).toBe(true)
    expect(rmpBookingKey('2026-11-01T01:30', 90, 1)).toBe(1530)
    expect(rmpBookingNextDay('01:30', '01:30', 1)).toBe(true)
  })
})
