// RMP: a booking carries its own date, so it doesn't need the rally-night guess. 01:30 on the plan day's own date (the
// first day of the trip, which has no evening before it) is early that morning: no "+1", sorted first; 01:30 on the
// next date is the end of the plan day: "+1", sorted last (Panel FT3 R5, Sol). A clock with no date keeps the rule.
import { isAfterMidnight, rallyMinutes, rmpBookingZoneSides, rmpBookingZones, rmpIsFlightLike } from '@trek/shared'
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

/** Under a booking's location (field test 5, B2; P5 R1, Sol): which zone the calendar reads each end in, from the title,
 *  the location or the airports named, and how to write it when that is a guess. */
export function rmpBookingZoneHint(title: string | null | undefined, location: string | null | undefined, date?: string | null): string {
  const zones = rmpBookingZones(title, location)
  const d = /^\d{4}-\d{2}-\d{2}/.test(String(date || '')) ? String(date).slice(0, 10) : new Date().toISOString().slice(0, 10)
  const short = (z: string) => { try { return new Intl.DateTimeFormat('en-US', { timeZone: z, timeZoneName: 'short' }).formatToParts(new Date(`${d}T12:00:00Z`)).find(x => x.type === 'timeZoneName')?.value?.replace(/^([A-Z])[SD]T$/, '$1T') || z } catch { return z } }
  const sides = rmpBookingZoneSides(title, location)
  if (sides && (sides[0] == null) !== (sides[1] == null)) {
    // The same rule as the calendar, the daily sheet and the crew link (P5 R4, Astra): an unknown arrival is shown as
    // "?" and left out of the calendar; an unknown departure is read where its travelers are.
    if (sides[0] && !rmpIsFlightLike({ title, location })) return `The end's zone isn't written: the calendar uses ${short(sides[0])} for both ends. Write it, e.g. "MSP (Central)".`
    if (sides[0]) return `The end's zone isn't written and its airport isn't known: the plan shows its arrival as "?" and the calendar leaves it out. Write it, e.g. "MSP (Central)".`
    if (!rmpIsFlightLike({ title, location })) return `The start's zone isn't written: the calendar uses ${short(sides[1] as string)} for both ends. Write it, e.g. "MQT (Eastern)".`
    return `The start's zone isn't written and its airport isn't known: the calendar reads it where its travelers are; the end is ${short(sides[1] as string)}. Write it, e.g. "MQT (Eastern)".`
  }
  if (zones.length > 1 && zones[0] !== zones[zones.length - 1]) return `Calendar: starts in ${short(zones[0])}, ends in ${short(zones[zones.length - 1])}.`
  if (zones.length) return `Calendar: ${short(zones[0])} at both ends. A flight between zones: write each end's zone or airport, e.g. "MQT (Eastern) → MSP (Central)".`
  return 'No zone written: the calendar reads it where the crew is that day. A flight or a trip between zones: write each end\'s zone or airport, e.g. "MQT (Eastern) → MSP (Central)".'
}

/** The zone tags beside a booking's two clocks on the booking cards (share Bookings tab, phone and desktop cards), from
 *  the zones it writes or the airports it names: "06:00 ET → 06:25 CT" (P5 R1, Opus F3). Empty when none is known. */
export function rmpBookingCardTags(r: { title?: string | null; location?: string | null; type?: string | null; reservation_time?: string | null; reservation_end_time?: string | null }): [string, string] {
  if (r.type === 'hotel') return ['', '']
  const zones = rmpBookingZones(r.title, r.location)
  // A flight-like booking ("A → B") whose ends name no zone or known airport says so on the card (P5 R2, Opus N1).
  const sides = rmpBookingZoneSides(r.title, r.location)
  if (sides && !sides[0] && !sides[1]) return ['zone?', 'zone?']
  if (!zones.length) return ['', '']
  const at = (z: string, iso?: string | null) => {
    const d = /^\d{4}-\d{2}-\d{2}/.test(String(iso || '')) ? String(iso).slice(0, 10) : new Date().toISOString().slice(0, 10)
    try { return new Intl.DateTimeFormat('en-US', { timeZone: z, timeZoneName: 'short' }).formatToParts(new Date(`${d}T12:00:00Z`)).find(x => x.type === 'timeZoneName')?.value?.replace(/^([A-Z])[SD]T$/, '$1T') || '' } catch { return '' }
  }
  return [sides && !sides[0] ? 'zone?' : at(zones[0], r.reservation_time), sides && !sides[1] ? 'zone?' : at(zones[zones.length - 1], r.reservation_end_time || r.reservation_time)]
}
