// RMP: a booking carries its own date, so it doesn't need the rally-night guess. 01:30 on the plan day's own date (the
// first day of the trip, which has no evening before it) is early that morning: no "+1", sorted first; 01:30 on the
// next date is the end of the plan day: "+1", sorted last (Panel FT3 R5, Sol). A clock with no date keeps the rule.
import { isAfterMidnight, rallyClock, rallyMinutes, rmpBookingZoneSides, rmpBookingZones, rmpBookingZonesAt, rmpBookingZonesKnown, rmpDayAnchors, rmpIsFlightLike, rmpOnDay, type RmpBookingZones, type RmpDayBooking, type RmpZoneRow } from '@trek/shared'
import { useTripStore } from '../store/tripStore'
import { placeZone } from './printModel'
import { rmpTravelerIds } from './routeGroups'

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
 *  An end the booking doesn't say: the same computed result every other surface shows, from the signed-in plan in the
 *  store (rmpBookingZonesInPlan: the booking's day rows, the other bookings' ends and its own place) or, signed out, the
 *  server's answer on the share page (rmp_zone_start/end). An end nobody can resolve (a flight's unknown arrival) reads
 *  "?" as on the plan, print and feed, never "zone?" (P6 R1, Sol 1, Fable F1, Opus N3). */
export function rmpBookingCardTags(r: { id?: number; day_id?: number | null; place_id?: number | null; title?: string | null; location?: string | null; type?: string | null; reservation_time?: string | null; reservation_end_time?: string | null; rmp_zone_start?: string | null; rmp_zone_end?: string | null; travelers?: { user_id?: number; id?: number }[] }): [string, string] {
  if (r.type === 'hotel') return ['', '']
  const sides = rmpBookingZoneSides(r.title, r.location, r.type)
  const z = rmpBookingZonesInPlan(r) ?? (() => { const k = rmpBookingZonesAt({ title: r.title, location: r.location, type: r.type, who: [], startMin: null, endMin: null }, []); return { start: k.start ?? r.rmp_zone_start ?? null, end: k.endUnknown ? null : k.end ?? r.rmp_zone_end ?? null, endUnknown: k.endUnknown } })()
  if (!z.start && !z.end) return sides ? ['?', '?'] : ['', '']
  const at = (zone: string, iso?: string | null) => {
    const d = /^\d{4}-\d{2}-\d{2}/.test(String(iso || '')) ? String(iso).slice(0, 10) : new Date().toISOString().slice(0, 10)
    try { return new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' }).formatToParts(new Date(`${d}T12:00:00Z`)).find(x => x.type === 'timeZoneName')?.value?.replace(/^([A-Z])[SD]T$/, '$1T') || '' } catch { return '' }
  }
  return [z.start ? at(z.start, r.reservation_time) : '?', z.end ? at(z.end, r.reservation_end_time || r.reservation_time) : '?']
}

/** RMP: a booking's two clock zones from the signed-in plan in the store, by THE rule (shared rmpBookingZonesAt) with the
 *  inputs the feed, print and share page give it: the booking's plan day's venue rows (their people and places), every
 *  booking's known ends (rmpDayAnchors) and the booking's own linked place. Null when the store holds no plan (signed out)
 *  or the booking is on no plan day. */
export function rmpBookingZonesInPlan(r: { id?: number; day_id?: number | null; place_id?: number | null; title?: string | null; location?: string | null; type?: string | null; reservation_time?: string | null; reservation_end_time?: string | null; travelers?: { user_id?: number; id?: number }[] }): RmpBookingZones | null {
  const st = useTripStore.getState() as { days?: { id: number; date?: string | null }[]; assignments?: Record<string, Record<string, unknown>[]>; reservations?: Record<string, unknown>[]; places?: { id: number; lat?: number | null; lng?: number | null }[] }
  const days = st.days || []
  if (!days.length) return null
  const iso = String(r.reservation_time || r.reservation_end_time || '')
  const civil = dateOf(iso)
  // The plan day: the one the booking is filed on, else its own date (00:00–03:59 is the night before's, when the plan has it).
  const prev = civil ? (() => { const d = new Date(`${civil}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10) })() : null
  const day = days.find(d => r.day_id != null && d.id === r.day_id) ?? (civil && isAfterMidnight(iso) ? days.find(d => d.date === prev) : undefined) ?? days.find(d => d.date === civil)
  if (!day?.date) return null
  const rows: RmpZoneRow[] = (st.assignments?.[String(day.id)] || []).flatMap(a => {
    const place = a.place as { lat?: number | null; lng?: number | null; place_time?: string | null } | undefined
    const t = rallyClock((a.assignment_time as string | null) || place?.place_time)
    if (t == null || place?.lat == null) return []
    return [{ minutes: t, text: String(a.notes ?? ''), placeZone: placeZone(place), hasPlace: true, who: ((a.participants as { user_id: number }[] | undefined) || []).map(p => Number(p.user_id)) }]
  })
  const all = (st.reservations || []) as unknown as (RmpDayBooking & { travelers?: { user_id?: number; id?: number }[] })[]
  const whoOf = (id: number) => rmpTravelerIds(all.find(x => Number(x.id) === id))
  const own = r.place_id != null ? placeZone((st.places || []).find(p => Number(p.id) === Number(r.place_id))) : null
  return rmpBookingZonesAt({ id: r.id, title: r.title, location: r.location, type: r.type, who: rmpTravelerIds(r), placeZone: own,
    startMin: rmpOnDay(r.reservation_time, day.date), endMin: rmpOnDay(r.reservation_end_time, day.date) }, [...rows, ...rmpDayAnchors(all, day.date, whoOf)], day.date)
}
