// RMP: a booking carries its own date, so it doesn't need the rally-night guess. 01:30 on the plan day's own date (the
// first day of the trip, which has no evening before it) is early that morning: no "+1", sorted first; 01:30 on the
// next date is the end of the plan day: "+1", sorted last (Panel FT3 R5, Sol). A clock with no date keeps the rule.
import { isAfterMidnight, rallyMinutes } from '@trek/shared'
import { useTripStore } from '../store/tripStore'

const dateOf = (raw: string | null | undefined) => /^(\d{4}-\d{2}-\d{2})/.exec(String(raw || ''))?.[1] ?? null
const dayDate = (dayId: number | null | undefined) =>
  dayId == null ? null : ((useTripStore.getState().days || []) as { id: number; date?: string | null }[]).find(d => d.id === dayId)?.date ?? null

/** Whether a booking's time is on the night after its plan day. */
export function rmpBookingNextDay(raw: string | null | undefined, clock: string | null | undefined, dayId: number | null | undefined): boolean {
  const own = dateOf(raw), day = dayDate(dayId)
  if (own && day) return own > day
  return isAfterMidnight(clock)
}

/** The minutes a booking orders by on its plan day. */
export function rmpBookingKey(raw: string | null | undefined, minutes: number | null, dayId: number | null | undefined): number | null {
  if (minutes == null) return null
  const own = dateOf(raw), day = dayDate(dayId)
  if (own && day) return own > day ? minutes + 1440 : minutes
  return rallyMinutes(minutes)
}
