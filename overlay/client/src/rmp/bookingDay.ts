// RMP: which day a new booking is filed under. A dated booking goes on its own date (the server derives
// it), except one timed 00:00–03:59: on a rally that is the night of the day before (a 00:30 tow after
// Friday's night stages belongs to Friday), so it is filed under the previous date's day when the plan
// has one. Undated bookings keep the planner's selected day.
import { isAfterMidnight } from '@trek/shared'
import { useTripStore } from '../store/tripStore'

export function rmpBookingDayId(reservationTime: string | null | undefined, selectedDayId: number | null | undefined): number | null | undefined {
  if (!reservationTime) return selectedDayId || null
  const date = /^(\d{4}-\d{2}-\d{2})T/.exec(reservationTime)?.[1]
  if (!date || !isAfterMidnight(reservationTime)) return undefined
  const prev = new Date(date + 'T12:00:00Z'); prev.setUTCDate(prev.getUTCDate() - 1)
  const prevDate = prev.toISOString().slice(0, 10)
  const day = (useTripStore.getState().days || []).find(d => d.date === prevDate)
  return day ? day.id : undefined
}

/** For an edit: the previous date's day when the booking is timed 00:00–03:59, else nothing (the server
 *  then keeps or derives the day as before). */
export function rmpNightDayId(reservationTime: string | null | undefined): number | undefined {
  return reservationTime ? (rmpBookingDayId(reservationTime, null) ?? undefined) || undefined : undefined
}
