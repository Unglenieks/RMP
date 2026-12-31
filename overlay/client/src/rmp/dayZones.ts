// RMP: each row's zone on a plan day and the zone tags beside its clocks, for the day's order (dayMerge chronoKeyOf) and
// for the planner, phone timeline and share page (rmpTag on each merged row). Kept here, not in patch 0024, so the
// upstream file only calls in (P5 R1, Sol: maintainability). Pure: no store writes, no module state.
import { leadingClock, rallyMinutes, rmpBookingAnchors, rmpBookingZonesAt, rmpInstantKey, rmpDayHasBothTags, rmpIsFallBackNight, rmpOccurrenceTag, rmpPlanDayOf, rmpRowClockConflicts, rmpRowMixedZones, rmpRowZones, rmpLegCivil, rmpLegZones, rmpStructuredZones, zoneFromText, type RmpLegCivil } from '@trek/shared'
import { rmpRouteWhoOf, rmpTravelerIds } from './routeGroups'
import type { MergedItem } from '../utils/dayMerge'
import { rmpBookingKey, rmpDayDate, rmpOwnPlaceName, rmpOwnPlaceZone } from './bookingClock'
import { rmpRangeTags } from './printClock'
import { placeZone, zoneShort } from './printModel'

type Any = Record<string, any>
type DisplayTimeOf = (r: MergedItem['data'], dayId: number) => string | null

/** A typed booking's own zones, [from, to]: a leg row of a multi-leg flight its leg's (MQT → MSP, not the booking's outer
 *  MQT → PDX; P7 R2, Neon 2), else the booking's endpoints or stored zones (rmpStructuredZones). */
export function rmpTypedZones(r: Any | null | undefined): [string | null, string | null] {
  const zoneOf = (la: number, ln: number) => placeZone({ lat: la, lng: ln })
  return r?.__leg ? rmpLegZones(r as Parameters<typeof rmpLegZones>[0], r.__leg, zoneOf) : rmpStructuredZones(r as Parameters<typeof rmpStructuredZones>[0], zoneOf)
}

/** Minutes of a clock ("01:30", "2026-11-01T01:30"), or null. */
const mins = (s: string | null | undefined): number | null => {
  const m = /(?:^|T)(\d{1,2}):(\d{2})/.exec(String(s ?? ''))
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

/** RMP: the day's order key for each row (dayMerge chronoKeyOf calls this). The rally day (00:00–03:59 after the
 *  evening); a booking by its own date (bookingClock); on a day that orders by instant (rmpDayContext `both`) every row
 *  by its instant in its own zone, so the repeated hour reads in the order it happens (Panel FT3 R7–R9). TREK's zoned
 *  clock slots stay on other days; on such a day they would be plain clock minutes beside instant keys, about 4 h apart
 *  (Panel FT3 R8, Opus R8-2). Moved out of patch 0026 (P5 R3, Fable F9). */
export function rmpChronoKey(
  items: readonly MergedItem[], dayId: number, getDisplayTime: DisplayTimeOf,
  transportTimeZone: (r: MergedItem['data'], dayId: number) => string | null,
  zonedSlots: (clockOf: (it: MergedItem) => number | null) => Map<MergedItem, number>,
): (it: MergedItem) => number | null {
  const { clockOf, textOf, both, rowZone } = rmpDayContext(items, dayId, getDisplayTime)
  // TREK's zoned slots hand out the day's clocks by instant; given rally-day keys, a red-eye's 01:05 +1 arrival is a slot
  // after the evening's 19:30, not before it (P8 R1, Neon 1).
  const rallyKey = (it: MergedItem): number | null => it.type === 'place' || it.type === 'note' ? rallyMinutes(clockOf(it)) : rmpBookingKey(getDisplayTime(it.data, dayId), clockOf(it), dayId)
  const zoned = zonedSlots(rallyKey)
  const zoneOf = (it: MergedItem): string | null => rowZone.get(it) ?? zoneFromText(textOf(it)) ??
    (it.type === 'place' ? placeZone(it.data?.place) : (it.type !== 'note' ? transportTimeZone(it.data, dayId) : null))
  const dayZone = both ? (items.map(i => (i.type === 'place' ? placeZone(i.data?.place) : null)).find(Boolean) ?? null) : null
  const dayDate = both ? rmpDayDate(dayId) : null
  const shift = (it: MergedItem, k: number | null) => (k == null || !both || k < 0 ? k : rmpInstantKey(k, textOf(it), zoneOf(it) ?? dayZone, dayDate))
  return it => (zoned.has(it) && !both ? (zoned.get(it) as number)
    : it.type !== 'place' && it.type !== 'note' ? shift(it, rmpBookingKey(getDisplayTime(it.data, dayId), clockOf(it), dayId))
    : shift(it, rallyMinutes(clockOf(it))))
}

/** RMP: what the day's order and its zone tags both need: each row's clock, text and zone (rmpRowZones, or the share
 *  page's server-resolved rmp_zone), and whether the day orders by instant (the fall-back night, or both tags named). */
export function rmpDayContext(items: readonly MergedItem[], dayId: number, getDisplayTime: DisplayTimeOf) {
  const clockOf = (it: MergedItem): number | null => {
    if (it.type === 'place') return mins(it.data?.place?.place_time)
    if (it.type === 'note') return mins(leadingClock(it.data?.time)) // RMP: a note time may carry detail
    return mins(getDisplayTime(it.data, dayId))
  }
  const textOf = (it: MergedItem): string => it.type === 'place' ? String(it.data?.notes ?? '')
    : it.type === 'note' ? `${it.data?.text ?? ''} ${it.data?.time ?? ''}` : String(it.data?.title ?? '')
  // A day whose night is the fall-back one (or that names both CDT and CST) orders by instant (Panel FT3 R8, Astra).
  const placeZone0 = items.map(i => (i.type === 'place' ? placeZone(i.data?.place) : null)).find(Boolean) ?? null
  const civil = rmpDayDate(dayId)
  const both = rmpDayHasBothTags(items.map(textOf)) || rmpIsFallBackNight(placeZone0, civil)
  // Each row's zone by the rule the feed and print use (rmpRowZones): a place-less row is where its own people are at
  // that time (Panel FT3 R9, Astra; field test 5, B1).
  const rowZone = new Map<MergedItem, string | null>()
  const list = items.filter(it => it.type === 'place' || it.type === 'note')
  const whoOf = (it: MergedItem): number[] => it.type === 'place' ? (it.data?.participants || []).map((p: { user_id: number }) => p.user_id) : (() => { // a note's people (day_notes.rmp_people, a JSON array of ids)
    const raw = it.data?.rmp_people; try { const v = Array.isArray(raw) ? raw : typeof raw === 'string' && raw ? JSON.parse(raw) : []; return Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : [] } catch { return [] }
  })()
  // The day's rows for the zone rule, and the bookings' ends as places their travelers are at (a flight lands at MSP at
  // 06:25: "Lunch at MSP" after it is in Central time; P5 R2, Opus N2).
  const zoneRows = list.map(it => ({ minutes: rallyMinutes(clockOf(it)), text: textOf(it), placeZone: it.type === 'place' ? placeZone(it.data?.place) : null, hasPlace: it.type === 'place', who: whoOf(it) }))
  const endMin = (r: Any): number | null => { const m = /^(\d{4}-\d{2}-\d{2})T(\d\d:\d\d)/.exec(String(r?.reservation_end_time || '')); if (!m || !civil) return null; const mm = mins(m[2]) as number; return m[1] === civil ? (mm < 240 ? null : mm) : m[1] > civil && mm < 240 ? mm + 1440 : null }
  const structured = (r: Any) => rmpTypedZones(r) // a typed Flight/Rental's own ends (P7), a leg's own (P7 R2)
  const anchors = items.filter(it => it.type === 'transport').flatMap(it => rmpBookingAnchors({ id: it.data?.id, title: it.data?.title, location: it.data?.location, type: it.data?.type, startMin: rallyMinutes(clockOf(it)), endMin: endMin(it.data), who: rmpRouteWhoOf(it.data), fromZone: structured(it.data)[0], toZone: structured(it.data)[1] }))
  const dayRows = [...zoneRows, ...anchors]
  const zs = rmpRowZones(dayRows, civil).slice(0, zoneRows.length)
  // The share page gets each row's zone from the server, which knows the people even when the page doesn't.
  list.forEach((it, i) => rowZone.set(it, it.data && 'rmp_zone' in it.data ? (it.data.rmp_zone as string | null) : zs[i]))
  // A row whose people are in two zones (P5 R1, Sol); the share page gets it from the server too.
  const mixed = new Map<MergedItem, string[]>()
  const ms = rmpRowMixedZones(dayRows, civil).slice(0, zoneRows.length) // with the bookings' anchors, as the clock (P8 R1, Sol 3)
  list.forEach((it, i) => { const m = it.data && Array.isArray(it.data.rmp_mixed) ? (it.data.rmp_mixed as string[]) : ms[i]; if (m.length > 1) mixed.set(it, m) })
  // A row timed with none of the clocks its text writes (shared rmpClockConflict; the share page gets it from the server):
  // every surface marks it and the calendar gives it no alarm time (P6 R1, Sol 2).
  const conflict = new Map<MergedItem, string>()
  const cs = rmpRowClockConflicts(zoneRows, civil)
  list.forEach((it, i) => { const c = (it.data && typeof it.data.rmp_conflict === 'string' ? it.data.rmp_conflict : null) ?? cs[i]; if (c) conflict.set(it, c) })
  return { clockOf, textOf, both, rowZone, civil, mixed, dayRows, endMin, conflict }
}

/** The short tag a clock conflict shows beside a clock, on every surface. */
export const RMP_CONFLICT_TAG = '⚠ time ≠ text'

/** RMP: the zone tag beside each clock on screen (planner, phone timeline, share page), carried on the merged row
 *  (`rmpTag`), as on paper and in the calendar: on the night the clocks go back, which of the two 01:xx a clock means
 *  (and the end's own, when a range crosses the change); on a day whose rows span zones, each row's zone; a booking
 *  between zones, each end's (Panel FT3 R9–R10, Sol, Opus; field test 5, B9). Pure: it sets fields on the rows it is
 *  given, which getMergedItems creates for each call. */
export function rmpTagItems(items: MergedItem[], dayId: number, getDisplayTime: DisplayTimeOf, transportTimeZone: (r: MergedItem['data'], dayId: number) => string | null): MergedItem[] {
  const { clockOf, textOf, both, rowZone, civil, mixed, dayRows, endMin, conflict } = rmpDayContext(items, dayId, getDisplayTime)
  const hm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
  const civilOf = (rm: number) => { const d = new Date(`${civil}T12:00:00Z`); if (rm >= 1440) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10) }
  const dayShorts = !civil ? new Set<string>() : new Set([...rowZone.entries()].filter(([it, z]) => z && clockOf(it) != null).map(([, z]) => zoneShort(z as string, civil)))
  const multiZone = dayShorts.size > 1
  // The one zone a single-zone day's rows are in: a booking read in another zone says so (P9, Neon 1: a 01:25 CT coffee at
  // MSP on an all-PT Sunday showed "01:25 +1" on the plan, "CT" everywhere else).
  const dayShort = dayShorts.size === 1 ? [...dayShorts][0] : ''
  for (const it of items) {
    it.rmpTag = undefined
    if (!civil) continue
    if (it.type === 'place' || it.type === 'note') {
      const rm = rallyMinutes(clockOf(it)), z = rowZone.get(it) ?? zoneFromText(textOf(it))
      if (rm == null) continue
      let start = both ? rmpOccurrenceTag(civilOf(rm), hm(rm % 1440), z, textOf(it)) : ''
      let end = ''
      const endClock = it.type === 'place' ? it.data?.place?.end_time : null
      if (both && endClock && z) {
        const r = rmpRangeTags({ time: it.data?.place?.place_time, end: endClock, zone: z, what: textOf(it) }, civil)
        if (r) { start = r[0]; end = r[1] !== r[0] ? r[1] : '' }
      }
      if (!start && multiZone && z) start = zoneShort(z, civil)
      const mz = mixed.get(it)
      if (mz) start = [...new Set(mz.map(x => zoneShort(x, civil)))].join('/')
      if (conflict.has(it)) { start = RMP_CONFLICT_TAG; end = '' }
      if (start || end) it.rmpTag = { start, end }
    } else {
      // A booking: each end in its written zone, else its endpoint's (transportTimeZone).
      // With neither, where the crew is at that time, as the feed reads it (zoneAtTime over the day's place rows; P5 R1,
      // Astra: the PDX rental showed "10:30" untagged beside "10:30 PT").
      // Each clock by THE booking-zone rule (shared rmpBookingZonesAt, as the feed, print and share page): written for that
      // end, else its endpoint's (transportTimeZone), else its travelers' at that clock over the day's rows (P5 R2, Opus N1;
      // P5 R5). The share page gets the server's answer (rmp_zone_start/end: it knows the people the page may not).
      const r = it.data
      // Its endpoint's zone (TREK's transport metadata), else its own linked venue's (P6 R2, Fable F1: the feed and the share
      // page read the venue; the tags read the travelers).
      const [fromZone, toZone] = rmpTypedZones(r) // a leg row its own leg's pair (P7 R2, Neon 2)
      const zz = rmpBookingZonesAt({ id: r?.id, title: r?.title, location: r?.location, type: r?.type, who: rmpTravelerIds(r), placeZone: transportTimeZone(r, dayId) ?? rmpOwnPlaceZone(r), placeName: rmpOwnPlaceName(r), fromZone, toZone,
        startMin: rallyMinutes(clockOf(it)), endMin: endMin(r) }, dayRows, civil)
      // The share page's server-resolved zones are the booking's outer pair: a leg row reads its own (P7 R2, Neon 2).
      const srvStart = r?.__leg ? null : r?.rmp_zone_start, srvEnd = r?.__leg ? null : r?.rmp_zone_end
      const zs = srvStart ?? zz.start, ze = srvEnd ?? zz.end ?? zs
      const st = String(getDisplayTime(r, dayId) || ''), en = String(r?.reservation_end_time || '')
      const text = `${r?.title ?? ''} ${r?.location ?? ''}`
      const tagAt = (iso: string, z: string | null): string => {
        const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso)
        if (!m || !z) return ''
        return (both && rmpOccurrenceTag(m[1], m[2], z, text)) || (multiZone || (zs && ze && zs !== ze) || (dayShort && zoneShort(z, m[1]) !== dayShort) ? zoneShort(z, m[1]) : '')
      }
      // A flight-like booking whose arrival names no zone or known airport: "?" rather than the start's zone, as the
      // booking cards say (P5 R3, Opus R3-1).
      const endUnknown = srvEnd || (r?.__leg && toZone) ? false : zz.endUnknown // the server resolved a linked arrival (P6 R3, Neon 2)
      // On a multi-day booking's last day the clock shown is its end, in the end's zone (P5 R3, Neon 2).
      const endDay = r?.end_day_id != null && Number(r.end_day_id) === Number(dayId) && Number(r?.day_id) !== Number(dayId)
      const start = endDay ? (endUnknown ? '?' : tagAt(st, ze)) : tagAt(st, zs)
      const end = endUnknown ? (en ? '?' : '') : tagAt(en, ze)
      if (start || end) it.rmpTag = { start, end }
    }
  }
  return items
}

/** RMP (P9 R3, Sol 1 / Neon 1): the plan days a multi-leg flight's leg is filed on, for the day views. A stored filing id
 *  stands. A leg end stored with no filing id but with its civil date (dep_date/arr_date, as the forms save it) is filed by
 *  that date and its clock (rmpPlanDayOf: a Tue 03:59 departure on Monday's night, Tue 04:00 after the plan on none), so an
 *  unfiled Tuesday leg stays off Monday's plan. Only an end with neither (a legacy leg) falls back as TREK did: the
 *  departure to the booking's day, the arrival to the departure's. */
export function rmpLegDayIds(leg: Any, r: Any, days: readonly { id: number; date?: string | null }[]): { dep: number | null; arr: number | null } {
  const filed = (id: unknown, date: unknown, time: unknown): number | null | undefined => {
    if (id != null && id !== '') return Number(id)
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined
    const iso = typeof time === 'string' && /^\d\d:\d\d/.test(time) ? `${date}T${time.slice(0, 5)}` : null
    const d = iso ? rmpPlanDayOf(iso, days) : days.find(x => x.date === date)
    return d ? d.id : null
  }
  const d0 = filed(leg?.dep_day_id, leg?.dep_date, leg?.dep_time)
  const dep = d0 === undefined ? (r?.day_id ?? null) : d0
  const a0 = filed(leg?.arr_day_id, leg?.arr_date, leg?.arr_time)
  const arr = a0 === undefined ? dep : a0
  return { dep, arr }
}

/** A multi-leg flight's legs on their civil dates (THE shared reader, rmpLegCivil), for its leg rows in the day plan,
 *  desktop, phone and share page alike (P8 R1, Sol 1 / Neon 1, 3): a red-eye's connection after midnight is on Monday,
 *  so it sorts after the Sunday-evening departure and shows "+1". Null for anything else. */
export function rmpLegRowsCivil(r: Any | null | undefined, days: readonly { id: number; date?: string | null }[]): RmpLegCivil[] | null {
  return rmpLegCivil(r as Parameters<typeof rmpLegCivil>[0], (id) => days.find(d => d.id === id)?.date ?? null, (la, ln) => placeZone({ lat: la, lng: ln }))
}
