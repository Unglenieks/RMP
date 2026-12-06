// RMP: a booking carries its own date, so it doesn't need the rally-night guess. 01:30 on the plan day's own date (the
// first day of the trip, which has no evening before it) is early that morning: no "+1", sorted first; 01:30 on the
// next date is the end of the plan day: "+1", sorted last (Panel FT3 R5, Sol). A clock with no date keeps the rule.
import { isAfterMidnight, rallyMinutes, rmpBookingEndUnknown, rmpBookingZoneSides, rmpBookingZones, rmpBookingZonesKnown, rmpIsFlightLike } from '@trek/shared'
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
 *  the location or the airports named, and how to write it when that is a guess. `type` is the booking's type: a flight
 *  entered as Other and a shuttle read differently (P5 R5, Neon 1 and Astra 3: without it the flight wording was never
 *  reached, and the hint promised a zone the calendar doesn't use). */
export function rmpBookingZoneHint(title: string | null | undefined, location: string | null | undefined, date?: string | null, type: string | null = 'other'): string {
  const zones = rmpBookingZones(title, location, type)
  const d = /^\d{4}-\d{2}-\d{2}/.test(String(date || '')) ? String(date).slice(0, 10) : new Date().toISOString().slice(0, 10)
  const short = (z: string) => { try { return new Intl.DateTimeFormat('en-US', { timeZone: z, timeZoneName: 'short' }).formatToParts(new Date(`${d}T12:00:00Z`)).find(x => x.type === 'timeZoneName')?.value?.replace(/^([A-Z])[SD]T$/, '$1T') || z } catch { return z } }
  const sides = rmpBookingZoneSides(title, location, type)
  const flight = rmpIsFlightLike({ type, title, location })
  if (sides && (sides[0] == null) !== (sides[1] == null)) {
    // The same rule as the calendar, the daily sheet and the crew link (P5 R4, Astra; shared rmpBookingZonesKnown): a
    // flight's unknown arrival is shown as "?" and left out of the calendar; its unknown departure is read where its
    // travelers are; anything else takes the other end's zone.
    if (sides[0] && !flight) return `The end's zone isn't written: the calendar uses ${short(sides[0])} for both ends. Write it, e.g. "MSP (Central)".`
    if (sides[0]) return `The end's zone isn't written and its airport isn't known: the plan shows its arrival as "?" and the calendar leaves it out. Write it, e.g. "MSP (Central)".`
    if (!flight) return `The start's zone isn't written: the calendar uses ${short(sides[1] as string)} for both ends. Write it, e.g. "MQT (Eastern)".`
    return `The start's zone isn't written and its airport isn't known: the calendar reads it where its travelers are; the end is ${short(sides[1] as string)}. Write it, e.g. "MQT (Eastern)".`
  }
  if (sides && !sides[0] && !sides[1]) return `Neither end's zone is written${flight ? ' and no airport is known' : ''}: the calendar reads ${flight ? 'the departure' : 'both ends'} where its travelers are${flight ? ' and leaves the arrival out' : ''}. Write each end's zone or airport, e.g. "MQT (Eastern) → MSP (Central)".`
  if (zones.length > 1 && zones[0] !== zones[zones.length - 1]) return `Calendar: starts in ${short(zones[0])}, ends in ${short(zones[zones.length - 1])}.`
  if (zones.length) return `Calendar: ${short(zones[0])} at both ends. A flight between zones: write each end's zone or airport, e.g. "MQT (Eastern) → MSP (Central)".`
  return 'No zone written: the calendar reads it where the crew is that day. A flight or a trip between zones: write each end\'s zone or airport, e.g. "MQT (Eastern) → MSP (Central)".'
}

/** The zone tags beside a booking's two clocks on the booking cards (share Bookings tab, phone and desktop cards), by the
 *  rule every surface uses (shared rmpBookingZonesKnown with the booking's type): "06:00 ET → 06:25 CT" (P5 R1, Opus F3).
 *  An end the booking doesn't say: the server's answer on the share page (rmp_zone_start/end, its travelers' zone), else
 *  "zone?" on a booking written with an arrow, else nothing (P5 R5, Astra 3: a shuttle's arrival said "zone?" where the
 *  calendar used Central). */
export function rmpBookingCardTags(r: { title?: string | null; location?: string | null; type?: string | null; reservation_time?: string | null; reservation_end_time?: string | null; rmp_zone_start?: string | null; rmp_zone_end?: string | null }): [string, string] {
  if (r.type === 'hotel') return ['', '']
  const known = rmpBookingZonesKnown(r.title, r.location, r.type)
  const sides = rmpBookingZoneSides(r.title, r.location, r.type)
  const endUnknown = rmpBookingEndUnknown(r.title, r.location, r.type)
  const zs = known[0] ?? r.rmp_zone_start ?? null, ze = endUnknown ? null : known[1] ?? r.rmp_zone_end ?? null
  if (!zs && !ze) return sides ? ['zone?', 'zone?'] : ['', '']
  const at = (z: string, iso?: string | null) => {
    const d = /^\d{4}-\d{2}-\d{2}/.test(String(iso || '')) ? String(iso).slice(0, 10) : new Date().toISOString().slice(0, 10)
    try { return new Intl.DateTimeFormat('en-US', { timeZone: z, timeZoneName: 'short' }).formatToParts(new Date(`${d}T12:00:00Z`)).find(x => x.type === 'timeZoneName')?.value?.replace(/^([A-Z])[SD]T$/, '$1T') || '' } catch { return '' }
  }
  return [zs ? at(zs, r.reservation_time) : 'zone?', ze ? at(ze, r.reservation_end_time || r.reservation_time) : 'zone?']
}
