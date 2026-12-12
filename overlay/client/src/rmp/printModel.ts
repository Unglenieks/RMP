// RMP print module: pure helpers (no React), so they can be unit-checked and reused.
import { RMP_DAY_CUTOFF_MINUTES, leadingClock, rmpDayHasBothTags, rmpInstantKey, rmpBookingZonesAt, rmpDayAnchors, rmpIsFallBackNight, rmpOnDay, rmpRowClockConflicts, rmpRowMixedZones, rmpRowZones, rmpStructuredZones, rmpBookingCodes, rmpLegCivil, rmpWithLegs, type RmpDayBooking, type RmpZoneRow } from '@trek/shared'
import { rmpNotePeopleIds } from './notePeople'
import tzlookup from 'tz-lookup'
import { rmpTransportEnds, rmpTransportWhere } from './transportText' // RMP: a typed booking's ends on paper (P7 R1)

export type Any = Record<string, any>

/** Venue types that go in the Venues table; everything in RESOURCE_TYPES is a local resource. */
export const VENUE_TYPES = ['Rally HQ', 'Service park', 'Parc exposé/fermé', 'Tech', 'Lodging', 'Stage/recce']
export const RESOURCE_TYPES = ['Fuel', 'Parts', 'Tires', 'Grocery', 'Hardware', 'Medical', 'Food']

/** A note marks its personnel as a trailing "[Crew]"; the app shows it as written. */
const WHO = /\s*\[([^\]]+)\]\s*$/

/** Minutes of a row time: a stop's "HH:MM" / ISO time or a note's leading clock (the same
 *  range-checked rule as the day order and the calendar). */
export function minutesOf(t?: string | null): number | null {
  if (!t) return null
  const iso = /T(\d{2}):(\d{2})/.exec(t)
  const c = iso ? `${iso[1]}:${iso[2]}` : leadingClock(t)
  if (!c) return null
  return Number(c.slice(0, 2)) * 60 + Number(c.slice(3, 5))
}

/** What follows a note's clock ("00:25 Meet by trailer" → "Meet by trailer"). */
export function timeDetail(t?: string | null): string {
  const m = /^\s*\d{1,2}:\d{2}\b\s*[·•\-–—:,]?\s*(.*)$/s.exec(t || '')
  return m ? m[1].trim() : ''
}

/** Rally-day order: times before the cut-off (04:00) come after 23:59. Untimed rows last. */
export function rallyKey(t?: string | null): number {
  const m = minutesOf(t)
  if (m === null) return 99 * 60
  return m < RMP_DAY_CUTOFF_MINUTES ? m + 24 * 60 : m
}

export function hhmm(t?: string | null): string {
  const m = minutesOf(t)
  if (m === null) return ''
  return String(Math.floor(m / 60)).padStart(2, '0') + String(m % 60).padStart(2, '0')
}

export function isNextDay(t?: string | null): boolean {
  const m = minutesOf(t)
  return m !== null && m < RMP_DAY_CUTOFF_MINUTES
}

export function fmtDate(d?: string | null, opts: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'short', day: 'numeric' }): string {
  if (!d) return ''
  const dt = new Date(String(d).slice(0, 10) + 'T12:00:00')
  return Number.isNaN(dt.getTime()) ? String(d) : dt.toLocaleDateString('en-US', opts)
}

/** The car number from a title like "Sno*Drift 2027 · Car 262". */
export function carNumber(title?: string): string | null {
  const m = /\bCar\s+#?(\w+)/i.exec(title || '')
  return m ? m[1] : null
}

/** A place's type: its category, else a type named at the start of its notes ("Grocery · …"). */
export function placeType(p: Any): string | null {
  const cat = p.category_name || p.category?.name
  if (cat) return cat
  const first = String(p.notes || '').split(/[·,\n]/)[0].trim()
  return RESOURCE_TYPES.find(r => r.toLowerCase() === first.toLowerCase()) || null
}

export function placeHours(p: Any): string {
  const oh = p.opening_hours
  if (oh) {
    if (typeof oh === 'string') {
      try {
        const j = JSON.parse(oh)
        if (Array.isArray(j?.weekday_text)) return j.weekday_text.join('; ')
        if (Array.isArray(j)) return j.join('; ')
      } catch { return oh }
    } else if (Array.isArray(oh?.weekday_text)) return oh.weekday_text.join('; ')
  }
  const m = /Hours:\s*([^·\n]+)/i.exec(String(p.notes || ''))
  return m ? m[1].trim() : ''
}

/** Notes without the "Hours:" and leading type words that have their own columns. */
export function placeNotes(p: Any): string {
  let s = String(p.notes || p.description || '')
  s = s.replace(/·?\s*Hours:\s*[^·\n]+/i, '')
  const t = placeType(p)
  if (t) s = s.replace(new RegExp('^\\s*' + t.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '\\s*(·|$)', 'i'), '')
  return s.replace(/^\s*·\s*/, '').trim()
}

export function splitWho(text: string): { what: string; who: string } {
  const m = WHO.exec(text || '')
  return m ? { what: text.slice(0, m.index).trim(), who: m[1] } : { what: text || '', who: '' }
}

export interface Row { time: string | null; end?: string | null; where: string; what: string; who: string; whoIds: number[]; order: number; auto: boolean; zone?: string | null; geoZone?: string | null; zoneText?: string; endZone?: string | null; booking?: boolean; sortKey?: number; nextDay?: boolean; endNextDay?: boolean; mixedZones?: string[]; resId?: number; resEnd?: boolean; endUnknown?: boolean; /** the row's time is none of the clocks its text writes (rmpClockConflict) */ conflict?: string }

/** The zone of a place (IANA), from its coordinates; null without them. */
export function placeZone(p: Any | null | undefined): string | null {
  if (!p || p.lat == null || p.lng == null) return null
  try { return tzlookup(Number(p.lat), Number(p.lng)) } catch { return null }
}

/** The clock change in a zone during a day (rally day: noon to next noon), as the crew should read it on paper
 *  ("clocks go back 1 h tonight: EDT → EST"), or '' (field test 4: Charlevoix's Saturday night). */
export function zoneChange(zone: string, date: string): string {
  const name = (iso: string) => {
    try {
      return new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' }).formatToParts(new Date(iso)).find(x => x.type === 'timeZoneName')?.value || ''
    } catch { return '' }
  }
  const next = new Date(`${date}T12:00:00Z`); next.setUTCDate(next.getUTCDate() + 1)
  const a = name(`${date}T17:00:00Z`), b = name(next.toISOString())
  if (!a || !b || a === b) return ''
  return /S?T$/.test(a) && /DT$/.test(a) ? `clocks go back 1 h tonight: ${a} → ${b}` : `clocks go forward 1 h tonight: ${a} → ${b}`
}

/** "CT", "ET", "MT", "PT"… for a zone on a date: the short name a crew reads on paper. */
export function zoneShort(zone: string, date: string): string {
  try {
    const n = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' })
      .formatToParts(new Date(`${date}T12:00:00Z`)).find(x => x.type === 'timeZoneName')?.value || ''
    return n.replace(/^([A-Z])[SD]T$/, '$1T')
  } catch { return '' }
}

/** Display names for participant/traveler lists: guests' own usernames are internal ids,
 *  so names come from the trip's member list. Everyone on the trip prints as "All Team". */
export function nameResolver(members: Any[], assigned?: Set<number>): (list?: Any[]) => string {
  const nameById = new Map<number, string>(members.map(m => [m.id, m.username]))
  // "All Team" is the crew: every guest, and every account that is on some row (the chief), never an admin or agent
  // account that only set the plan up (Panel FT3 R1, Sol: two guests without the chief printed "All Team").
  const team = members.filter(m => m.is_guest || (assigned ? assigned.has(m.id) : false)).map(m => m.id)
  return (list: Any[] = []) => {
    const ids = list.map(p => p.user_id ?? p.id)
    if (team.length > 1 && team.every(g => ids.includes(g))) return 'All Team'
    return ids.map(id => nameById.get(id) || '').filter(Boolean).join(', ')
  }
}

/** A booking's travelers as ids. */
const travelerIds = (r: Any): number[] => (r.travelers || []).map((p: Any) => p.user_id ?? p.id).filter((x: unknown) => x != null).map(Number)

/** A day's timed bookings (a flight entered as "Other", a rental) as schedule rows, on the day the app files them (day_id
 *  / end_day_id) and in the order their own dates give (rmp/bookingClock: 01:30 on the first plan day is that morning, no
 *  "+1"): the tester found flights only on the bookings page (field test 5; Panel FT3 R10, Sol; P5 R1, Astra). A booking
 *  spanning days prints its start on its first day and its end on its last.
 *  Each clock's zone by THE booking-zone rule (shared rmpBookingZonesAt, the function the feed and the share page call):
 *  written for that end, else its travelers' at that clock over `dayRows` (the day's venue rows and the other bookings'
 *  known ends; P5 R5, Opus R5-1: the day sheet read "(ET)" off the arrival for a Minneapolis departure). Without
 *  `dayRows` only what the booking writes. */
export function bookingRows(day: Any, reservations: Any[], names: (list?: Any[]) => string, dayRows: readonly RmpZoneRow[] = [], placeById: Map<number, Any> = new Map(), allDays?: Any[]): Row[] {
  const next = (d: string) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10) }
  const prev = (d: string) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10) }
  // Minutes on the plan day by the clock's own date: the next date is after midnight (+1); the plan day's own date
  // before 04:00 is early that morning.
  const keyOf = (iso: string) => {
    const date = iso.slice(0, 10), m = minutesOf(iso.slice(11, 16)) ?? 0
    return date > String(day.date) ? { key: m + 1440, nextDay: true } : m < RMP_DAY_CUTOFF_MINUTES ? { key: m - 1440, nextDay: false } : { key: m, nextDay: false }
  }
  const filedOn = (dayId: unknown, iso: string) => (dayId != null ? Number(dayId) === Number(day.id)
    : iso.slice(0, 10) === day.date ? (minutesOf(iso.slice(11, 16)) ?? 0) >= RMP_DAY_CUTOFF_MINUTES : iso.slice(0, 10) === next(String(day.date)) && (minutesOf(iso.slice(11, 16)) ?? 0) < RMP_DAY_CUTOFF_MINUTES)
  return reservations.flatMap((r): Row[] => {
    const st = String(r.reservation_time || ''), en = String(r.reservation_end_time || '')
    // A booking with a clock at either end: a date-only pickup with a timed 08:15 return still prints its return (P5 R2,
    // Astra).
    if (r.accommodation_id != null || /^(hotel|lodging|accommodation|parking)$/.test(String(r.type)) || (!/T\d\d:\d\d/.test(st) && !/T\d\d:\d\d/.test(en))) return []
    const whoIds = travelerIds(r)
    const endDay = r.end_day_id ?? r.day_id
    // A booking picked up before the plan (no start day) and returned on a plan day prints its "· ends" row there (P9 R3, Neon 2).
    const oneDay = !/T\d\d:\d\d/.test(en) || endDay == null || (r.day_id != null && Number(endDay) === Number(r.day_id))
    const startHere = /T\d\d:\d\d/.test(st) && filedOn(r.day_id, st)
    // A one-day row's end whose rally day (04:00 rule) is after this day is on no day's sheet: the row prints its start
    // only, the Bookings appendix the whole itinerary (P9 R2, Sol 2: "1930 PT–0400 +1 ET", "0800 +1 MT" on Monday).
    const rallyOf = (iso: string) => ((minutesOf(iso.slice(11, 16)) ?? 0) < RMP_DAY_CUTOFF_MINUTES ? prev(iso.slice(0, 10)) : iso.slice(0, 10))
    const endShown = /T\d\d:\d\d/.test(en) && (!day.date || rallyOf(en) <= String(day.date))
    const endHere = (!oneDay || !/T\d\d:\d\d/.test(st)) && /T\d\d:\d\d/.test(en) && filedOn(endDay, en)
    // The booking's own linked place's zone: the plan's venue by place_id (the reservations payload carries no coordinates;
    // P6 R2, Fable F1), else coordinates when an API gives them.
    const own = placeZone(r.place_lat != null ? { lat: r.place_lat, lng: r.place_lng } : (r.place ?? (r.place_id != null ? placeById.get(Number(r.place_id)) : undefined)))
    const [fromZone, toZone] = rmpStructuredZones(r, (la, ln) => placeZone({ lat: la, lng: ln })) // a typed Flight/Rental's own ends (P7)
    const zz = rmpBookingZonesAt({ id: r.id, title: r.title, location: r.location, type: r.type, who: whoIds, placeZone: own, placeName: r.place_name ?? (r.place_id != null ? placeById.get(Number(r.place_id))?.name ?? null : null), fromZone, toZone,
      startMin: startHere ? rmpOnDay(st, day.date) : null, endMin: endHere || (startHere && oneDay) ? rmpOnDay(en, day.date) : null }, dayRows, day.date)
    // A typed Flight or Rental car keeps its places in its endpoints: the start row says where it leaves from (and both ends
    // when it is one row), the end row where it arrives; a flight's number goes with its title (P7 R1, Sol 4, Astra 3).
    const ends = rmpTransportEnds(r)
    const whereAt = (side: 'both' | 'from' | 'to') => String(r.location || r.place_name || (side === 'from' ? ends.from : side === 'to' ? ends.to : rmpTransportWhere(r)) || '')
    const legsOf = rmpLegCivil(r, (id) => ((allDays ?? [day]).find((d: Any) => Number(d.id) === id)?.date ?? null), (la, ln) => placeZone({ lat: la, lng: ln }))
    // A connection names its stops on the day sheet and points to its legs in the bookings appendix (P8 R1, Sol 5 / Opus 3).
    const via = legsOf && legsOf.length > 1 ? ` · via ${legsOf.slice(1).map(l => l.from).filter(Boolean).join(', ')} (${legsOf.length} legs: see Bookings)` : ''
    const titled = String(r.title || '') + (ends.number && !String(r.title || '').includes(ends.number) ? ` · ${ends.number}` : '') + via
    const base = {
      where: whereAt('both'), who: names(r.travelers), whoIds,
      auto: false, zoneText: `${r.title ?? ''} ${r.location ?? ''}`, booking: true,
    }
    const out: Row[] = []
    if (startHere) {
      const k = keyOf(st)
      // An end on no day's sheet is pointed to: "→ Tue 0400 (in Bookings)" (P9 R3, Opus 4).
      // With its zone when it isn't the start's (the column is read in the page's zone; P9 R4, all seats), "?" when unknown;
      // "(in Bookings)" only when the end is on no plan day's sheet.
      const offTag = !/^\d{4}-\d{2}-\d{2}/.test(en) ? '' : zz.endUnknown ? ' ?' : zz.end && zz.end !== zz.start ? ` ${zoneShort(zz.end, en.slice(0, 10))}` : ''
      const offSheet = () => !(allDays ?? []).some((d: Any) => d.date === rallyOf(en))
      const off = oneDay && /T\d\d:\d\d/.test(en) && !endShown ? ` → ${new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${en.slice(0, 10)}T12:00:00Z`))} ${en.slice(11, 13)}${en.slice(14, 16)}${offTag}${offSheet() ? ' (in Bookings)' : ''}` : ''
      out.push({ ...base, where: whereAt(oneDay ? 'both' : 'from'), time: st.slice(11, 16), end: oneDay && endShown ? en.slice(11, 16) : null, what: titled + (oneDay ? off : ' · starts'),
        order: 2e6 + Number(r.id || 0), zone: zz.start, endZone: oneDay ? zz.end : null, sortKey: k.key, nextDay: k.nextDay, resId: Number(r.id), endUnknown: oneDay && zz.endUnknown,
        endNextDay: oneDay && endShown ? en.slice(0, 10) > String(day.date) : undefined })
    }
    if (endHere) {
      const k = keyOf(en)
      out.push({ ...base, where: whereAt('to'), time: en.slice(11, 16), end: null, what: `${titled} · ends`, order: 2e6 + Number(r.id || 0) + 0.5,
        zone: zz.end, endZone: null, sortKey: k.key, nextDay: k.nextDay, resId: Number(r.id), resEnd: true, endUnknown: zz.endUnknown })
    }
    return out
  })
}

export function dayRows(day: Any, placeById: Map<number, Any>, names: (list?: Any[]) => string = l => (l || []).map(p => p.username).join(', '), bookings: Any[] = [], allDays?: Any[]): Row[] {
  const placeRows: Row[] = (day.assignments || []).map((a: Any): Row => {
    const place = a.place || placeById.get(a.place_id) || {}
    const what = String(a.notes || '')
    return {
      time: a.assignment_time || place.place_time || null,
      zoneText: what,
      geoZone: placeZone(place),
      end: a.assignment_end_time || null,
      where: place.name || '',
      what: what.replace(/^⚙\s*/, ''),
      who: names(a.participants),
      whoIds: (a.participants || []).map((p: Any) => p.user_id),
      order: a.order_index ?? 0,
      auto: what.startsWith('⚙'),
    }
  })
  // The day's venue rows and the bookings' known ends as places their travelers are at (shared rmpDayAnchors, by the
  // bookings' own dates), the inputs the feed and the share page give the same rule (P5 R2, Opus N2; P5 R5, Opus R5-1).
  const whoOf = new Map<number, number[]>(bookings.map(r => [Number(r.id), travelerIds(r)]))
  // A multi-leg flight anchors its people leg by leg (P8 R1, Opus 5); the plan's days give its legs' filing dates.
  const typedBookings = bookings.map(r => { const [fromZone, toZone] = rmpStructuredZones(r, (la, ln) => placeZone({ lat: la, lng: ln })); return rmpWithLegs({ ...r, fromZone, toZone } as RmpDayBooking, (id) => ((allDays ?? [day]).find((d: Any) => Number(d.id) === id)?.date ?? null), (la, ln) => placeZone({ lat: la, lng: ln })) }) as RmpDayBooking[]
  const bookingDayRows: RmpZoneRow[] = [
    ...placeRows.filter(r => r.time != null).map(r => ({ minutes: rallyKey(r.time), text: r.zoneText ?? '', placeZone: r.geoZone ?? null, hasPlace: true, who: r.whoIds })),
    ...rmpDayAnchors(typedBookings, day.date, id => whoOf.get(id) ?? []),
  ]
  const rows: Row[] = [
    ...bookingRows(day, bookings, names, bookingDayRows, placeById, allDays),
    ...placeRows,
    ...(day.notes_items || []).map((n: Any): Row => {
      // The note's people (rmp_people, Panel FT2 F5); an older note's "[Tow crew]" tag until check --fix converts it.
      const ids = rmpNotePeopleIds(n)
      const tagged = splitWho(String(n.text || ''))
      const what = tagged.what
      const who = ids.length ? names(ids.map(id => ({ user_id: id }))) || tagged.who : tagged.who
      const detail = minutesOf(n.time) !== null ? timeDetail(n.time) : String(n.time || '').trim()
      const text = what.replace(/^⚙\s*/, '') + (detail ? ` (${detail})` : '')
      return { time: minutesOf(n.time) !== null ? n.time : null, where: '', what: text, who, whoIds: ids, order: 1e6 + (n.sort_order || 0), auto: String(n.text || '').startsWith('⚙'), zoneText: `${n.text ?? ''} ${n.time ?? ''}` }
    }),
  ]
  // Untimed rows (a day's note, an untimed award) lead the day instead of trailing after "Bed" (field test 3).
  // On the fall-back night, rows naming CDT and CST print in the order they happen (Panel FT3 R6, Sol).
  const dayZone = rows.find(r => r.geoZone)?.geoZone ?? null
  const both = rmpDayHasBothTags(rows.map(r => r.zoneText ?? r.what)) || rmpIsFallBackNight(dayZone, day.date)
  // Every row's zone by the one rule the calendar feed calls too (rmpRowZones in shared rally.ts), before sorting:
  // a place-less row sorts in the zone the crew is in at that time (Panel FT3 R9, Astra: a Detroit note by Chicago time).
  // A booking row's zones are already decided above (rmpBookingZonesAt); its text takes no part here (P5 R5, Opus R5-1: the
  // arrival's "(ET)" in the title was read as the departure's zone).
  const zoneRows = rows.map(r => ({ minutes: r.time == null ? null : rallyKey(r.time), text: r.booking ? '' : (r.zoneText ?? r.what), placeZone: r.geoZone ?? null, hasPlace: !!r.where && !r.booking, who: r.whoIds }))
  const anchors = rmpDayAnchors(typedBookings, day.date, id => whoOf.get(id) ?? [])
  const zones = rmpRowZones([...zoneRows, ...anchors], day.date).slice(0, zoneRows.length)
  // A row whose people are in two zones prints both ("ET/MT"), so the chief splits it (P5 R1, Sol).
  rmpRowMixedZones([...zoneRows, ...anchors], day.date).slice(0, zoneRows.length).forEach( // with the bookings' anchors, as the clock (P8 R1, Sol 3)
    (m, i) => { if (m.length && !rows[i].booking) rows[i].mixedZones = m }) // a booking's two zones are its two ends
  // A row timed with none of its written clocks says so on paper, as on screen and in the feed (P6 R1, Sol 2).
  rmpRowClockConflicts(zoneRows, day.date).forEach((c, i) => { if (c) rows[i].conflict = c })
  rows.forEach((r, i) => { if (!r.booking) r.zone = zones[i] })
  // A booking orders by its own date (sortKey); everything else by the rally-day clock.
  const key = (r: Row) => (r.time == null ? -1e4 : r.sortKey != null && (!both || r.sortKey < 0) ? r.sortKey : both
    ? rmpInstantKey(r.sortKey ?? rallyKey(r.time), r.zoneText ?? r.what, r.zone ?? dayZone, day.date)
    : rallyKey(r.time))
  return rows.sort((x, y) => key(x) - key(y) || x.order - y.order)
}

/** The zone a day sheet's TIME header names: the zone most of the day's timed rows are in, so Thursday in Marquette and
 *  Boise heads "(ET)" with the Boise rows tagged MT, not "(PT)" with every row tagged (P5 R4–R5, Opus R4-7). The event's
 *  zone breaks a tie and stands in when no row has one. */
export function dayHeadZone(rows: readonly Pick<Row, 'time' | 'zone'>[], eventZone: string | null, date: string): string | null {
  const count = new Map<string, number>()
  for (const r of rows) if (r.time && r.zone) count.set(zoneShort(r.zone, date) || r.zone, (count.get(zoneShort(r.zone, date) || r.zone) ?? 0) + 1)
  if (!count.size) return eventZone
  const best = Math.max(...count.values())
  const tops = [...count.entries()].filter(([, n]) => n === best).map(([k]) => k)
  if (eventZone && tops.includes(zoneShort(eventZone, date) || eventZone)) return eventZone
  const top = tops[0]
  return rows.find(r => r.time && r.zone && (zoneShort(r.zone, date) || r.zone) === top)?.zone ?? eventZone
}

/** "Key: value" lines of a note (the Car note), keys lower-cased. */
export function keyValues(content: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of String(content || '').split('\n')) {
    if (/^\s*#/.test(line)) continue  // comment lines, as in the Fuel note
    const m = /^\s*[-*]?\s*([^:]{1,40}):\s*(.+?)\s*$/.exec(line)
    if (m) out[m[1].trim().toLowerCase()] = m[2]
  }
  return out
}

/** A value that starts with a number ("98.4", "15.9 gal"); text such as "(confirm for car 262)" is not a number. */
export function num(v?: string): number | null {
  if (v == null) return null
  const m = /^\s*(-?\d+(?:\.\d+)?)/.exec(String(v).replace(/,/g, ''))
  return m ? Number(m[1]) : null
}

export function cToF(c?: number | null): number | null {
  return c == null ? null : Math.round(c * 9 / 5 + 32)
}

export function fmtDuration(seconds?: number | null): string {
  if (seconds == null) return ''
  const m = Math.round(seconds / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`
}

/** RMP (P7 R2): one booking's line in the printed bookings appendix, apart from its dates. `resolved` is what the day
 *  sheets read for it (bookingZoneById); a booking on no sheet (unfiled, or filed outside the plan's days) reads what it
 *  writes, its typed ends, else its own linked place, by the same rule, the linked place's NAME included: a linked origin
 *  is no evidence for the arrival, which prints "?" (Sol 4). A zone goes beside each clock, a time-only clock of an unfiled
 *  booking included (Neon 3: "06:00" printed bare), read on `fallbackDate` (the plan's first day) when it has no date. The
 *  title carries a typed flight's airline and number as the day sheet does (Opus 3), and the code cell every code the
 *  booking carries, its legs' too (Neon 3). */
export function appendixBooking(r: Any, resolved: { start?: string; end?: string; endUnknown?: boolean } | undefined, placeById: Map<number, Any>, fallbackDate: string | null, allDays: Any[] = []): { title: string; fromTag: string; toTag: string; conf: string | null; legs: string[] } {
  const zoneOf = (la: number, ln: number) => placeZone({ lat: la, lng: ln })
  const own = r.place_lat != null ? { lat: r.place_lat, lng: r.place_lng } : r.place_id != null ? placeById.get(Number(r.place_id)) : undefined
  const fallback = () => {
    const [fromZone, toZone] = rmpStructuredZones(r, zoneOf)
    const z = rmpBookingZonesAt({ title: r.title, location: r.location, type: r.type, startMin: null, endMin: null, who: [], fromZone, toZone, placeZone: placeZone(own), placeName: r.place_name ?? (r.place_id != null ? placeById.get(Number(r.place_id))?.name ?? null : null) }, [])
    return { start: z.start ?? undefined, end: z.end ?? undefined, endUnknown: z.endUnknown }
  }
  // The day sheets resolve only the ends they print: a booking picked up before the plan has its return resolved and no
  // pickup, which then printed without its zone (P9 R4, Neon 1 / Opus 4). A missing end takes the booking's own.
  const fb = !resolved || !resolved.start || (!resolved.end && !resolved.endUnknown) ? fallback() : null
  const res = resolved && fb ? { start: resolved.start ?? fb.start, end: resolved.end ?? (resolved.endUnknown ? undefined : fb.end), endUnknown: resolved.endUnknown ?? (resolved.end ? false : fb.endUnknown) } : resolved ?? fb!
  const clocked = (when: unknown) => /(?:^|T)\d{2}:\d{2}/.test(String(when ?? ''))
  const dateOf = (when: unknown) => /^\d{4}-\d{2}-\d{2}/.test(String(when ?? '')) ? String(when).slice(0, 10) : fallbackDate ?? new Date().toISOString().slice(0, 10)
  const zAt = (z: string | undefined, when: unknown) => (z && clocked(when) ? ` ${zoneShort(z, dateOf(when))}` : '')
  const ends = rmpTransportEnds(r)
  const title = String(r.title || r.accommodation_name || '') + (ends.number && !String(r.title || '').includes(ends.number) ? ` · ${ends.number}` : '')
  return {
    title,
    fromTag: zAt(res.start, r.reservation_time),
    toTag: res.endUnknown ? (clocked(r.reservation_end_time) ? ' ?' : '') : zAt(res.end, r.reservation_end_time),
    conf: rmpBookingCodes(r.confirmation_number, r.metadata),
    legs: appendixLegs(r, allDays),
  }
}

/** RMP (P8 R1, Sol 5 / Opus 3): one line per leg of a connection for the bookings appendix, read by THE civil-leg reader:
 *  "Delta DL 1700 · PDX → MSP · Sun, Nov 8 19:30 PT → Mon, Nov 9 01:05 CT · code FL2R2A". Empty for anything else. */
export function appendixLegs(r: Any, allDays: Any[] = []): string[] {
  const legs = rmpLegCivil(r, (id) => allDays.find((d: Any) => Number(d.id) === id)?.date ?? null, (la, ln) => placeZone({ lat: la, lng: ln }))
  if (!legs) return []
  const meta = (() => { let m: unknown = r.metadata; for (let i = 0; i < 2 && typeof m === 'string'; i++) { try { m = JSON.parse(m) } catch { m = {} } } return (m ?? {}) as Any })()
  const end = (e: { date: string; time: string; zone: string | null } | null) => (e ? `${fmtDate(e.date, { weekday: 'short', month: 'short', day: 'numeric' })} ${e.time}${e.zone ? ` ${zoneShort(e.zone, e.date)}` : ''}` : '?')
  return legs.map((l, i) => {
    const m = (meta.legs?.[i] ?? {}) as Any
    const num = [m.airline, m.flight_number].filter(Boolean).join(' ')
    return [num, `${l.from ?? '?'} → ${l.to ?? '?'}`, `${end(l.dep)} → ${end(l.arr)}`, m.confirmation_number ? `code ${m.confirmation_number}` : ''].filter(Boolean).join(' · ')
  })
}

/** RMP (P8 R2, Sol 4): each leg's clocks alone ("Sun, Nov 8 19:30 PT → Mon, Nov 9 01:05 CT"), for the share page's
 *  itinerary beside its own carrier/number/route line; '' for a leg without clocks. */
export function legClockLines(r: Any, allDays: Any[] = []): string[] {
  const legs = rmpLegCivil(r, (id) => allDays.find((d: Any) => Number(d.id) === id)?.date ?? null, (la, ln) => placeZone({ lat: la, lng: ln }))
  if (!legs) return []
  const end = (e: { date: string; time: string; zone: string | null } | null) => (e ? `${fmtDate(e.date, { weekday: 'short', month: 'short', day: 'numeric' })} ${e.time}${e.zone ? ` ${zoneShort(e.zone, e.date)}` : ''}` : null)
  return legs.map(l => { const d = end(l.dep), a = end(l.arr); return d || a ? `${d ?? '?'} → ${a ?? '?'}` : '' })
}
