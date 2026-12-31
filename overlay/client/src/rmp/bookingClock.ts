// RMP: a booking carries its own date, so it doesn't need the rally-night guess. 01:30 on the plan day's own date (the
// first day of the trip, which has no evening before it) is early that morning: no "+1", sorted first; 01:30 on the
// next date is the end of the plan day: "+1", sorted last (Panel FT3 R5, Sol). A clock with no date keeps the rule.
import { isAfterMidnight, rallyClock, rallyMinutes, rmpBookingEndUnknown, rmpBookingZoneSides, rmpBookingZones, rmpBookingZonesAt, rmpBookingZonesKnown, rmpBookingZonesOnDays, rmpDayAnchors, rmpIsFlightLike, rmpLegZones, rmpLinkedPlaceIsOrigin, rmpStructuredZones, rmpWithLegs, type RmpBookingZones, type RmpDayBooking, type RmpZoneRow } from '@trek/shared'
import { useTripStore } from '../store/tripStore'
import { splitReservationDateTime } from '../utils/formatters'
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

/** RMP (P9 R2, Sol 2): whether a one-day row's end clock belongs on this plan day's sheet. A dated end whose rally day (its
 *  date, or the date before for 00:00-03:59) is after the day is on no day's sheet (Tue 04:00 after a Monday 19:30
 *  departure; a rental returned Tue 08:00): the day views show the start only and the end lives in Bookings. A 03:59 end
 *  stays on the night with "+1"; an end with no date, or a day with no date, keeps TREK's row. */
export function rmpEndOnDay(raw: string | null | undefined, dayId: number | null | undefined): boolean {
  const own = dateOf(raw), day = rmpDayDate(dayId)
  if (!own || !day) return true
  const clock = /T(\d{2}:\d{2})/.exec(String(raw ?? ''))?.[1] ?? null
  if (!clock) return own <= day
  const rally = isAfterMidnight(clock) ? new Date(Date.parse(`${own}T12:00:00Z`) - 86400000).toISOString().slice(0, 10) : own
  return rally <= day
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
export function rmpBookingZoneHint(title: string | null | undefined, location: string | null | undefined, date?: string | null, type: string | null = 'other', placeZone?: string | null, placeName?: string | null): string {
  const zones = rmpBookingZones(title, location, type)
  const d = /^\d{4}-\d{2}-\d{2}/.test(String(date || '')) ? String(date).slice(0, 10) : new Date().toISOString().slice(0, 10)
  const short = (z: string) => { try { return new Intl.DateTimeFormat('en-US', { timeZone: z, timeZoneName: 'short' }).formatToParts(new Date(`${d}T12:00:00Z`)).find(x => x.type === 'timeZoneName')?.value?.replace(/^([A-Z])[SD]T$/, '$1T') || z } catch { return z } }
  const sides = rmpBookingZoneSides(title, location, type)
  const flight = rmpIsFlightLike({ type, title, location })
  // A linked venue that is the flight's origin says nothing about the arrival (P7 R1, Sol 3).
  if (placeZone && rmpLinkedPlaceIsOrigin(title, location, type, placeName)) placeZone = null
  // An Other booking written as a flight: the Flight type carries each airport's zone itself (P7 R1).
  const asFlight = flight && type !== 'flight' ? ' Or make it a Flight booking: its airports carry their zones.' : ''
  // A flight whose arrival has no zone basis, written without a separator ("MSP 13:10 (CT), arrival ABE 15:30"): the same
  // "?" and no calendar time as with an arrow (P6 R2, Sol 2).
  // A linked venue is the arrival's basis: no "?" and no missing calendar time (P6 R3, Sol 2).
  if (flight && placeZone && rmpBookingEndUnknown(title, location, type)) {
    const known = rmpBookingZonesKnown(title, location, type)
    return known[0] ? `Calendar: starts in ${short(known[0])}, ends at the linked venue (${short(placeZone)}).` : `Calendar: the departure is read where its travelers are; the arrival is at the linked venue (${short(placeZone)}).`
  }
  if (!sides && flight && rmpBookingEndUnknown(title, location, type)) {
    const known = rmpBookingZonesKnown(title, location, type)
    if (known[0]) return `The end's zone isn't written and its airport isn't known: the plan shows its arrival as "?" and the calendar leaves it out. Write it, e.g. "${short(known[0])} departure → MSP (Central)".${asFlight}`
    return `Neither end's zone is written and no airport is known: the calendar reads the departure where its travelers are and leaves the arrival out. Write each end's zone or airport, e.g. "MQT (Eastern) → MSP (Central)".${asFlight}`
  }
  if (sides && (sides[0] == null) !== (sides[1] == null)) {
    // The same rule as the calendar, the daily sheet and the crew link (P5 R4, Astra; shared rmpBookingZonesKnown): a
    // flight's unknown arrival is shown as "?" and left out of the calendar; its unknown departure is read where its
    // travelers are; anything else takes the other end's zone.
    if (sides[0] && !flight) return `The end's zone isn't written: the calendar uses ${short(sides[0])} for both ends. Write it, e.g. "MSP (Central)".${asFlight}`
    if (sides[0] && placeZone) return `Calendar: starts in ${short(sides[0])}, ends at the linked venue (${short(placeZone)}).`
    if (sides[0]) return `The end's zone isn't written and its airport isn't known: the plan shows its arrival as "?" and the calendar leaves it out. Write it, e.g. "MSP (Central)".${asFlight}`
    if (!flight) return `The start's zone isn't written: the calendar uses ${short(sides[1] as string)} for both ends. Write it, e.g. "MQT (Eastern)".${asFlight}`
    return `The start's zone isn't written and its airport isn't known: the calendar reads it where its travelers are; the end is ${short(sides[1] as string)}. Write it, e.g. "MQT (Eastern)".${asFlight}`
  }
  if (sides && !sides[0] && !sides[1]) return `Neither end's zone is written${flight ? ' and no airport is known' : ''}: the calendar reads ${flight ? 'the departure' : 'both ends'} where its travelers are${flight ? ' and leaves the arrival out' : ''}. Write each end's zone or airport, e.g. "MQT (Eastern) → MSP (Central)".${asFlight}`
  if (zones.length > 1 && zones[0] !== zones[zones.length - 1]) return `Calendar: starts in ${short(zones[0])}, ends in ${short(zones[zones.length - 1])}.`
  if (zones.length) return `Calendar: ${short(zones[0])} at both ends. A flight between zones: write each end's zone or airport, e.g. "MQT (Eastern) → MSP (Central)".${asFlight}`
  // An empty form points a flight at the Flight type, whose airports carry their zones (P7 R2, Opus 4).
  return 'No zone written: the calendar reads it where the crew is that day. A flight: make it a Flight booking (Booking type → Flight); its airports carry their zones. A drive between zones: write each end\'s zone, e.g. "Marquette (Eastern) → Duluth (Central)".'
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
  // Signed out, the server's resolved ends win: it knew the booking's linked place and the travelers' rows; the text alone
  // may say "unknown" where the server resolved a linked arrival (P6 R3, Sol 2, Neon 2).
  const z = rmpBookingZonesInPlan(r) ?? (() => { const [fromZone, toZone] = rmpStructuredZones(r as Record<string, unknown>, (la, ln) => placeZone({ lat: la, lng: ln })); const k = rmpBookingZonesAt({ title: r.title, location: r.location, type: r.type, who: [], startMin: null, endMin: null, fromZone, toZone }, []); return { start: r.rmp_zone_start ?? k.start ?? null, end: r.rmp_zone_end ?? (k.endUnknown ? null : k.end ?? null), endUnknown: r.rmp_zone_end ? false : k.endUnknown } })()
  if (!z.start && !z.end) return sides ? ['?', '?'] : ['', '']
  const at = (zone: string, iso?: string | null) => {
    const d = /^\d{4}-\d{2}-\d{2}/.test(String(iso || '')) ? String(iso).slice(0, 10) : new Date().toISOString().slice(0, 10)
    try { return new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' }).formatToParts(new Date(`${d}T12:00:00Z`)).find(x => x.type === 'timeZoneName')?.value?.replace(/^([A-Z])[SD]T$/, '$1T') || '' } catch { return '' }
  }
  return [z.start ? at(z.start, r.reservation_time) : '?', z.end ? at(z.end, r.reservation_end_time || r.reservation_time) : '?']
}

/** RMP: the zone of a booking's own linked venue (place_id → the plan's places in the store), or null. The feed and the
 *  share page read the booking's place too; the planner tags and the print day sheet read it through this (P6 R2, Fable F1). */
export function rmpOwnPlaceZone(r: { place_id?: number | null } | null | undefined): string | null {
  if (r?.place_id == null) return null
  const places = ((useTripStore.getState() as { places?: { id: number; lat?: number | null; lng?: number | null }[] }).places || [])
  return placeZone(places.find(p => Number(p.id) === Number(r.place_id)))
}

/** RMP: the booking's own linked place's name from the plan in the store, for the linked-origin rule (P7 R1, Sol 3). */
export function rmpOwnPlaceName(r: { place_id?: number | null; place_name?: string | null } | null | undefined): string | null {
  if (r?.place_name) return r.place_name
  if (r?.place_id == null) return null
  const places = ((useTripStore.getState() as { places?: { id: number; name?: string | null }[] }).places || [])
  return places.find(p => Number(p.id) === Number(r.place_id))?.name ?? null
}

/** RMP: a booking's two clock zones from the signed-in plan in the store, by THE rule (shared rmpBookingZonesOnDays, the
 *  function the feed uses): each clock on ITS OWN plan day with that day's venue rows (their people and places), every
 *  booking's known ends (rmpDayAnchors) and the booking's own linked place. A Friday pickup returned on Monday reads its
 *  return on Monday (P6 R2, Sol 1). Null when the store holds no plan (signed out). */
export function rmpBookingZonesInPlan(r: { id?: number; day_id?: number | null; place_id?: number | null; title?: string | null; location?: string | null; type?: string | null; reservation_time?: string | null; reservation_end_time?: string | null; travelers?: { user_id?: number; id?: number }[] }): RmpBookingZones | null {
  const st = useTripStore.getState() as { days?: { id: number; date?: string | null }[]; assignments?: Record<string, Record<string, unknown>[]>; reservations?: Record<string, unknown>[] }
  const days = st.days || []
  if (!days.length) return null
  const all = (st.reservations || []) as unknown as (RmpDayBooking & { travelers?: { user_id?: number; id?: number }[] })[]
  const whoOf = (id: number) => rmpTravelerIds(all.find(x => Number(x.id) === id))
  const rowsOf = (day: { id: number; date?: string | null }): RmpZoneRow[] => [
    ...(st.assignments?.[String(day.id)] || []).flatMap(a => {
      const place = a.place as { lat?: number | null; lng?: number | null; place_time?: string | null } | undefined
      const t = rallyClock((a.assignment_time as string | null) || place?.place_time)
      if (t == null || place?.lat == null) return []
      return [{ minutes: t, text: String(a.notes ?? ''), placeZone: placeZone(place), hasPlace: true, who: ((a.participants as { user_id: number }[] | undefined) || []).map(p => Number(p.user_id)) }]
    }),
    // A connection anchors its people leg by leg, as on the share page, paper and feed (P8 R2, Sol 2 / Neon 2).
    ...rmpDayAnchors(all.map(b => { const [fromZone, toZone] = rmpStructuredZones(b as unknown as Record<string, unknown>, (la, ln) => placeZone({ lat: la, lng: ln })); return rmpWithLegs({ ...b, fromZone, toZone }, (id) => days.find(d => d.id === id)?.date ?? null, (la, ln) => placeZone({ lat: la, lng: ln })) }), day.date, whoOf),
  ]
  if (!rmpPlanDay(r, days)) return null
  const [fromZone, toZone] = rmpStructuredZones(r as Record<string, unknown>, (la, ln) => placeZone({ lat: la, lng: ln })) // a typed Flight/Rental's own ends (P7)
  return rmpBookingZonesOnDays({ id: r.id, title: r.title, location: r.location, type: r.type, who: rmpTravelerIds(r), placeZone: rmpOwnPlaceZone(r), placeName: rmpOwnPlaceName(r), reservation_time: r.reservation_time, reservation_end_time: r.reservation_end_time, fromZone, toZone }, days, rowsOf)
}

/** Whether a booking falls on any plan day (by its filed day or its own dates). */
function rmpPlanDay(r: { day_id?: number | null; reservation_time?: string | null; reservation_end_time?: string | null }, days: { id: number; date?: string | null }[]): boolean {
  if (r.day_id != null && days.some(d => d.id === r.day_id)) return true
  for (const iso of [r.reservation_time, r.reservation_end_time]) {
    const civil = dateOf(iso); if (!civil) continue
    const prev = new Date(`${civil}T12:00:00Z`); prev.setUTCDate(prev.getUTCDate() - 1)
    if (days.some(d => d.date === civil || (isAfterMidnight(String(iso)) && d.date === prev.toISOString().slice(0, 10)))) return true
  }
  return false
}

/** RMP (P7 R2, Opus 1): the zone tag and "+1" after each clock of a Flight or Rental car's detail (the desktop popover and
 *  the phone sheet), as its card, day list, share page, paper and feed show them: "06:00 ET → 06:25 CT", a rally-night
 *  return "03:30 MT +1". A leg opened from its own row reads its own pair (rmpLegZones). Empty strings for a booking with
 *  no zone to show. */
export function rmpDetailClockTags(
  res: Parameters<typeof rmpBookingCardTags>[0] & { end_day_id?: number | null; endpoints?: unknown; metadata?: unknown },
  leg?: { index: number; total: number; from?: string | null; to?: string | null; dep_day_id?: number | null; arr_day_id?: number | null; dep_time?: string | null; arr_time?: string | null; dep_date?: string | null; arr_date?: string | null } | null,
  opts: { dated?: boolean } = {},
): { dep: string; arr: string } {
  // A clock shown under its own civil date ("Mon, Nov 9 · 03:15") takes its zone only: "+1" or a weekday would count the
  // night twice (P9, Opus 1).
  if (opts.dated) {
    const t = rmpDetailClockTags(res, leg)
    const zoneOnly = (s: string) => s.replace(/ (\+1|Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/, '')
    return { dep: zoneOnly(t.dep), arr: zoneOnly(t.arr) }
  }
  const short = (zone: string | null | undefined, iso: string | null | undefined): string => {
    if (!zone) return ''
    const d = dateOf(iso) ?? new Date().toISOString().slice(0, 10)
    try { return new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' }).formatToParts(new Date(`${d}T12:00:00Z`)).find(x => x.type === 'timeZoneName')?.value?.replace(/^([A-Z])[SD]T$/, '$1T') || '' } catch { return '' }
  }
  const join = (...parts: string[]) => { const s = parts.filter(Boolean).join(' '); return s ? ` ${s}` : '' }
  if (leg) {
    const [zf, zt] = rmpLegZones(res as Parameters<typeof rmpLegZones>[0], leg, (la, ln) => placeZone({ lat: la, lng: ln }))
    const depIso = leg.dep_date && leg.dep_time ? `${leg.dep_date}T${leg.dep_time}` : null, arrIso = leg.arr_date && leg.arr_time ? `${leg.arr_date}T${leg.arr_time}` : null
    return {
      dep: join(short(zf, depIso), rmpBookingNextDay(depIso, leg.dep_time, leg.dep_day_id) ? '+1' : ''),
      arr: join(zt ? short(zt, arrIso) : (leg.arr_time ? '?' : ''), rmpBookingNextDay(arrIso, leg.arr_time, leg.arr_day_id) ? '+1' : ''),
    }
  }
  const [a, b] = rmpBookingCardTags(res)
  const clock = (iso: string | null | undefined) => /T(\d{2}:\d{2})/.exec(String(iso ?? ''))?.[1] ?? null
  return {
    dep: join(a, res.reservation_time && rmpBookingNextDay(res.reservation_time, clock(res.reservation_time), res.day_id) ? '+1' : ''),
    arr: join(res.reservation_end_time ? b : '', rmpEndDayMark(res.reservation_time, res.reservation_end_time, res.end_day_id ?? res.day_id)),
  }
}

/** RMP (P8 R2, Opus 3): what follows an end's clock in a booking's detail: "+1" when it is the rally night of the day it is
 *  filed on (the night after the start), else its weekday when it is on another day than the start ("Mon" for a Friday
 *  pickup returned Monday 03:30: three days, not "+1"), else nothing. */
export function rmpEndDayMark(startIso: string | null | undefined, endIso: string | null | undefined, endDayId: number | null | undefined): string {
  const end = dateOf(endIso), start = dateOf(startIso)
  if (!end) return ''
  const clock = /T(\d{2}:\d{2})/.exec(String(endIso ?? ''))?.[1] ?? null
  const days = start ? Math.round((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`)) / 86400000) : 0
  if (days <= 0) return rmpBookingNextDay(endIso, clock, endDayId) ? '+1' : ''
  if (days === 1 && isAfterMidnight(clock)) return '+1'
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${end}T12:00:00Z`))
}

/** Whether a date is one of the plan's days (the store's, else the days the share page told us). */
const planHasDate = (date: string): boolean =>
  ((useTripStore.getState().days || []) as { date?: string | null }[]).some(d => d.date === date) || [...known.values()].includes(date)

/** RMP (P9 R3 / R4, Opus 4 / all seats): the pointer a one-day row adds when its end is not on this day's sheet: "→ Tue 04:00
 *  MT (in Bookings)" for an end on no day's sheet, "→ Sun 05:10 CT" for one on another plan day's sheet. `fmt` formats a
 *  clock as the row does; `tag` is the end's zone tag as the row writes it ("MT", "?"; empty when it is the day's zone).
 *  Empty when the end is on the day or has no date. */
export function rmpOffSheetEnd(raw: string | null | undefined, dayId: number | null | undefined, fmt: (clock: string) => string = c => c, tag = ''): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(String(raw ?? ''))
  if (!m || rmpEndOnDay(raw, dayId)) return ''
  const wd = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${m[1]}T12:00:00Z`))
  const rally = isAfterMidnight(m[2]) ? new Date(Date.parse(`${m[1]}T12:00:00Z`) - 86400000).toISOString().slice(0, 10) : m[1]
  return `→ ${wd} ${fmt(m[2])}${tag ? ` ${tag}` : ''}${planHasDate(rally) ? '' : ' (in Bookings)'}`
}

/** The mark after an end clock on a day list, relative to the day shown: "+1" for the night after it, the weekday for a
 *  later day ("Sun"), nothing on the day (P9 R4, Opus 7). A day without a date keeps rmpEndDayMark. */
function rmpEndMarkOn(startIso: string | null | undefined, endIso: string | null | undefined, endDayId: number | null | undefined, dayId: number): string {
  const day = rmpDayDate(dayId), end = dateOf(endIso)
  if (!day || !end) return rmpEndDayMark(startIso, endIso, endDayId)
  if (end <= day) return ''
  const clock = /T(\d{2}:\d{2})/.exec(String(endIso ?? ''))?.[1] ?? null
  const next = new Date(Date.parse(`${day}T12:00:00Z`) + 86400000).toISOString().slice(0, 10)
  if (end === next && isAfterMidnight(clock)) return '+1'
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${end}T12:00:00Z`))
}

/** RMP (P9 R2-R4, Opus 5 / Opus 1 / Opus 3): a booking's clocks on a day list (the desktop day popover, the phone day sheet):
 *  each dated clock on the night after the day marked "+1", then its zone tag; an end on a later day marked by its weekday;
 *  an end on no day's sheet left out, with a pointer. On the day a booking ends but did not start (a return, an
 *  arrival; P9 R4, Opus 3) only its end: "– 04:00 PT · return". `fmt` formats a clock. */
export function rmpDaySpanText(r: Parameters<typeof rmpBookingCardTags>[0] & { end_day_id?: number | null }, dayId: number, fmt: (clock: string) => string): string {
  const clockOf = (raw: string | null | undefined) => splitReservationDateTime(raw).time // TREK's reading, a stored meridiem too
  const st = r.reservation_time, en = r.reservation_end_time
  const s = clockOf(st), e = clockOf(en)
  const [ts, te] = rmpBookingCardTags(r)
  const dated = (raw: string | null | undefined) => /^\d{4}-\d{2}-\d{2}T/.test(String(raw ?? ''))
  if (r.end_day_id != null && Number(r.end_day_id) === Number(dayId) && Number(r.day_id ?? NaN) !== Number(dayId)) {
    const word = r.type === 'flight' ? 'arrival' : r.type === 'car' ? 'return' : 'ends'
    return e ? `– ${fmt(e)}${te ? ` ${te}` : ''} · ${word}` : ''
  }
  if (r.day_id != null && Number(r.day_id) !== Number(dayId)) return '' // a day the booking only spans
  const start = s ? fmt(s) + (dated(st) && rmpBookingNextDay(st, s, dayId) ? ' +1' : '') + (ts ? ` ${ts}` : '') : ''
  const endOn = !!e && (r.end_day_id != null || rmpEndOnDay(en, dayId))
  const mark = endOn ? rmpEndMarkOn(st, en, r.end_day_id ?? r.day_id, dayId) : ''
  const end = endOn ? `${fmt(e!)}${mark ? ` ${mark}` : ''}${te ? ` ${te}` : ''}` : ''
  const off = e && !endOn ? rmpOffSheetEnd(en, dayId, fmt, te) : ''
  return (start ? [start, end].filter(Boolean).join(' – ') : end ? `– ${end}` : '') + (off ? ` ${off}` : '')
}

/** RMP (P9 R4, Opus 3): a day's notes with the timed ones in rally-clock order (06:15 before 10:50, a 01:30 night note
 *  last), each untimed note kept where the chief put it. */
export function rmpTimedNotesInOrder<N extends { time?: string | null }>(notes: N[]): N[] {
  const key = (n: N) => { const m = /^\s*(\d{1,2}):(\d{2})/.exec(String(n.time ?? '')); return m ? rallyMinutes(Number(m[1]) * 60 + Number(m[2])) : null }
  const timed = notes.filter(n => key(n) != null).sort((a, b) => (key(a) as number) - (key(b) as number))
  let i = 0
  return notes.map(n => (key(n) != null ? timed[i++] : n))
}
