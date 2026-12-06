// RMP: a booking carries its own date, so it doesn't need the rally-night guess. 01:30 on the plan day's own date (the
// first day of the trip, which has no evening before it) is early that morning: no "+1", sorted first; 01:30 on the
// next date is the end of the plan day: "+1", sorted last (Panel FT3 R5, Sol). A clock with no date keeps the rule.
import { isAfterMidnight, rallyMinutes } from '@trek/shared'
import { useTripStore } from '../store/tripStore'

const dateOf = (raw: string | null | undefined) => /^(\d{4}-\d{2}-\d{2})/.exec(String(raw || ''))?.[1] ?? null
// Days known outside the signed-in store: the signed-out share page tells us its days (Panel FT3 R6, Astra).
const known = new Map<number, string>()
export function rmpKnowDays(days: { id: number; date?: string | null }[] | null | undefined): void {
  for (const d of days || []) if (d.date) known.set(d.id, d.date)
}
export const rmpDayDate = (dayId: number | null | undefined): string | null =>
  dayId == null ? null : ((useTripStore.getState().days || []) as { id: number; date?: string | null }[]).find(d => d.id === dayId)?.date ?? known.get(dayId) ?? null

/** Whether a booking's time is on the night after its plan day. */
export function rmpBookingNextDay(raw: string | null | undefined, clock: string | null | undefined, dayId: number | null | undefined): boolean {
  const own = dateOf(raw), day = rmpDayDate(dayId)
  if (own && day) return own > day
  return isAfterMidnight(clock)
}

/** The minutes a booking orders by on its plan day. */
export function rmpBookingKey(raw: string | null | undefined, minutes: number | null, dayId: number | null | undefined): number | null {
  if (minutes == null) return null
  const own = dateOf(raw), day = rmpDayDate(dayId)
  // Early on the plan day's own date: below zero, because the shared sorter (chronoOrder) applies the rally rule
  // again to anything 00:00-03:59 (Panel FT3 R6, Sol: it came out after 22:45).
  if (own && day) return own > day ? minutes + 1440 : minutes < 240 ? minutes - 1440 : minutes
  return rallyMinutes(minutes)
}

/** Under a booking's location (field test 5, B2): a flight entered as "Other" is read in each end's written zone. */
export const RMP_BOOKING_ZONE_HINT = 'A flight or a trip between time zones: write each end\'s zone, e.g. "MQT (Eastern) → MSP (Central)". The calendar reads the start in the first zone and the end in the second.'
