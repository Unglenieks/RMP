// RMP (P7 R2, Sol 5 / Fable 2, 3, 6 / Opus 2, 5, 7): the dates of a typed Flight or Rental car.
//
// The transport form's day pickers hold each end's CIVIL date, the date on the airline's or the rental desk's
// confirmation ("Return Mon, Nov 9 03:15"). The day a booking is FILED on follows from that date and its clock by the
// rally-day rule everything else in RMP uses (rmpPlanDayOf): 00:00–03:59 belongs to the night of the day before, so a
// Monday 03:15 return sits on Sunday's sheet as "03:15 +1". The form shows that under the clock ("+1 · Mon, Nov 9 · on
// Sun, Nov 8's sheet"). An edit opens on the civil dates the booking was saved with, and the filing is worked out again
// from whatever the chief leaves in the form: a return moved from 03:15 to 05:15 on Monday moves to Monday's sheet.
// The server files a dated save the same way (rmp/bookingDays on the server).
import { isAfterMidnight, rmpLegCivil, rmpLegZones, rmpMeta, rmpPlanDayOf, rmpWallUtc } from '@trek/shared'
import type { Day, Reservation } from '../types'
import type { RouteSeedOptions, TransportDraft, TransportFields, TransportPayload, TransportPayloadOptions, TransportRoute, WaypointForm } from '../components/Planner/transportEndpoints'
import { placeZone } from './printModel'

type DayLike = { id: number; date?: string | null }
type EndpointLike = { role?: string | null; local_date?: string | null; local_time?: string | null; sequence?: number | null }
type Saved = { type?: string | null; day_id?: number | null; end_day_id?: number | null; reservation_time?: string | null; reservation_end_time?: string | null; endpoints?: EndpointLike[] | null }

const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
const isClock = (s: unknown): s is string => typeof s === 'string' && /^\d{2}:\d{2}/.test(s)
const shift = (date: string, n: number): string => {
  const d = new Date(`${date}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
const dayOn = (days: readonly DayLike[], date: string | null | undefined) => (date ? days.find(d => d.date === date) : undefined)

/** "Mon, Nov 9" for a plan date. */
export function rmpShortDate(date: string): string {
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`))
}

/** A saved end's civil date and clock: its endpoint's, else the booking's own time. */
export function rmpSavedEnd(r: Saved | null | undefined, side: 'from' | 'to'): { date: string | null; time: string | null } {
  if (!r) return { date: null, time: null }
  const ep = (r.endpoints ?? []).find(e => e.role === side)
  const iso = side === 'from' ? r.reservation_time : r.reservation_end_time
  const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/.exec(String(iso ?? ''))
  const tOnly = /^(\d{2}:\d{2})/.exec(String(iso ?? ''))
  return {
    date: isDate(ep?.local_date) ? ep!.local_date! : m ? m[1] : null,
    time: isClock(ep?.local_time) ? ep!.local_time!.slice(0, 5) : m?.[2] ?? tOnly?.[1] ?? null,
  }
}

/** The day the editor's picker opens on for a saved end: the day of its civil date, while that date agrees with where
 *  the booking is filed (the same day, or the day after for a 00:00–03:59 clock). A date that disagrees (stale after a
 *  day was moved), that the plan has no day for, or an end filed on no day leaves what TREK seeded. */
export function rmpCivilDayId(days: readonly DayLike[], filedDayId: number | string | null | undefined, civilDate: string | null | undefined, time: string | null | undefined): number | '' | typeof RMP_AFTER_PLAN {
  // The day after the plan's last day opens on its own picker value, whatever it is filed on (P9 R1, all seats: a Tuesday
  // 09:00 return opened on Monday, and a clock edit then saved it on Monday, before the pickup).
  if (isDate(civilDate) && !dayOn(days, civilDate) && civilDate === rmpAfterPlanDate(days)) return RMP_AFTER_PLAN
  const filed = filedDayId === '' || filedDayId == null ? null : Number(filedDayId)
  // An end filed on no day stays so: its saved date is no day of the plan's, or TREK's own edit rule holds (a stale
  // local_date never files a booking on an unchanged save).
  if (filed == null) return ''
  const d = isDate(civilDate) ? dayOn(days, civilDate) : undefined
  if (d && (d.id === filed || (isAfterMidnight(time ?? '') && dayOn(days, shift(civilDate!, -1))?.id === filed))) return d.id
  return filed ?? ''
}

/** The plan day an end is filed on: by its civil date and clock (rmpPlanDayOf, the rally night included). A full date the
 *  dated plan has no day for is on no day's sheet, as the server files it (rmp/bookingDays: no snapping; P9 R1, Sol 3 /
 *  Neon 2: a Tuesday 09:00 return was filed on Monday here and on no day there). The day picked stands only when the end
 *  has no date or the plan has no dates. */
export function rmpFilingDayId(days: readonly DayLike[], civilDate: string | null | undefined, time: string | null | undefined, fallback: number | null): number | null {
  if (!isDate(civilDate)) return fallback
  const d = isClock(time) ? rmpPlanDayOf(`${civilDate}T${time.slice(0, 5)}`, days) : dayOn(days, civilDate)
  return d ? d.id : days.some(x => isDate(x.date)) ? null : fallback
}

/** "+1 · Mon, Nov 9 · on Sun, Nov 8's sheet" under a 00:00–03:59 clock whose civil date's night belongs to the day before;
 *  null for any other clock. */
export function rmpNightHint(days: readonly DayLike[], dayId: number | string | null | undefined, time: string | null | undefined, civilDate?: string | null): string | null {
  const d = days.find(x => x.id === Number(dayId))
  // A saved civil date the plan has no day for (Tuesday after the last rally night) is named, as it is saved (P8 R2, Sol 1).
  const date = isDate(civilDate) ? civilDate : dayId === RMP_AFTER_PLAN ? rmpAfterPlanDate(days) : d?.date
  if (!isDate(date)) return null
  const filed = isClock(time) && isAfterMidnight(time) ? dayOn(days, shift(date, -1)) : undefined
  if (filed?.date) return `+1 · ${rmpShortDate(date)} · on ${rmpShortDate(filed.date)}'s sheet (rally night)`
  if (!isDate(date) || dayOn(days, date)) return null
  const dated = days.map(x => x.date).filter(isDate).sort()
  return `${rmpShortDate(date)} (${dated.length && date > dated[dated.length - 1] ? 'after the plan, on no day\'s sheet' : dated.length && date < dated[0] ? 'before the plan' : 'no day of the plan'})`
}

/** A row end's saved civil date and the picker day it opened on (rmpSeedFlightWaypoints). */
export interface RmpRowSeed { dayId: string | number; date: string }
type SeededRow = { depDayId: string | number; arrDayId: string | number; rmpDep?: RmpRowSeed; rmpArr?: RmpRowSeed }
/** The civil date of a flight row's end: the saved date while its picker is the day it opened on (a date the plan has no
 *  day for stays itself; P8 R2, Sol 1), else the picked day's date. */
export function rmpRowCivil(days: readonly DayLike[], w: SeededRow | null | undefined, side: 'dep' | 'arr'): string | null {
  if (!w) return null
  const seed = side === 'dep' ? w.rmpDep : w.rmpArr
  const id = side === 'dep' ? w.depDayId : w.arrDayId
  if (seed && String(seed.dayId) === String(id)) return seed.date
  if (id === RMP_AFTER_PLAN) return rmpAfterPlanDate(days)
  return days.find(d => d.id === Number(id))?.date ?? null
}

/** The dates a transport form saves: each end's civil date (`civil`) and the day it is filed on (`file`). One reading for
 *  buildTransportPayload, the desktop form and the phone sheet. */
export function rmpTransportDates(days: readonly DayLike[], reservation: Saved | null | undefined) {
  const saved = { from: rmpSavedEnd(reservation, 'from'), to: rmpSavedEnd(reservation, 'to') }
  const seeded = {
    from: reservation ? rmpCivilDayId(days, reservation.day_id, saved.from.date, saved.from.time) : '',
    // An end with no filing id of its own takes the pickup's only when its date is a plan day (a same-day legacy booking); a
    // date the plan has no day for (Wed after the plan) stays unfiled, so its picker opens blank and an explicit Monday
    // means Monday (P9 R3, Sol 2 / Opus 2: it opened on the pickup's Monday and picking Monday kept Wednesday).
    // A Flight's arrival too (P9 R4, Sol 1): its row opens blank and holds the date (rmpFollowWaypoints leaves it).
    to: reservation ? rmpCivilDayId(days, reservation.end_day_id ?? (isDate(saved.to.date) && !dayOn(days, saved.to.date) ? null : reservation.day_id), saved.to.date, saved.to.time) : '',
  }
  // A dated end filed on no day whose date the plan has no day for (before the plan, or past the day after it): its picker
  // opens blank, not on TREK's nearest day, and keeps that date until the chief picks a day (P9 R2, Sol 1 / Opus 2: a
  // Tue Nov 3 pickup reopened on Thursday and a return-clock edit moved it there).
  const outside = { from: !!reservation && seeded.from === '' && isDate(saved.from.date) && !dayOn(days, saved.from.date), to: !!reservation && seeded.to === '' && isDate(saved.to.date) && !dayOn(days, saved.to.date) }
  /** The civil date of an end on the picked day. The picker shows only plan days, so a saved date the plan has no day
   *  for is kept while the chief leaves that end's day as it opened. */
  const civil = (dayId: string | number | null | undefined, side: 'from' | 'to'): string | null => {
    if (dayId === RMP_AFTER_PLAN) return rmpAfterPlanDate(days)
    if ((dayId === '' || dayId == null) && outside[side]) return saved[side].date
    const d = days.find(x => x.id === Number(dayId))
    if (!d) return null
    const keep = reservation && seeded[side] !== '' && Number(seeded[side]) === d.id && isDate(saved[side].date) && !dayOn(days, saved[side].date)
    return keep ? saved[side].date : d.date ?? null
  }
  const file = (date: string | null, time: string | null | undefined, picked: string | number | null | undefined): number | null =>
    rmpFilingDayId(days, date, time ?? null, picked === '' || picked == null ? null : Number(picked))
  return { civil, file, seeded, saved, outside }
}

/** The civil date a Rental car's end saves with its picker as it stands (rmpTransportDates().civil): the hint under its
 *  clock names it, both shells (P9 R1: a Tuesday 03:15 return read as Monday's night). */
export function rmpFormEndDate(days: readonly DayLike[], reservation: Saved | null | undefined, pick: string | number | null | undefined, side: 'from' | 'to'): string | null {
  return rmpTransportDates(days, reservation).civil(pick, side)
}

/** A leg of a multi-leg flight as metadata.legs stores it: the filing days (TREK's dep_day_id/arr_day_id, which place the
 *  leg's row in the day plan) and the civil dates beside them (dep_date/arr_date), which the calendar feed and the editor
 *  read (Sol 2: a red-eye connection exported a day early from its filing day). */
export function rmpLegDates(days: readonly DayLike[], dep: { dayId: string | number; time: string; date?: string | null }, arr: { dayId: string | number; time: string; date?: string | null }) {
  const dateOf = (x: { dayId: string | number; date?: string | null }) => x.date ?? days.find(d => d.id === Number(x.dayId))?.date ?? null
  const dDate = dateOf(dep), aDate = dateOf(arr)
  const id = (x: string | number) => (x === '' || x == null ? null : x === RMP_AFTER_PLAN ? null : Number(x))
  return {
    dep_day_id: rmpFilingDayId(days, dDate, dep.time, id(dep.dayId)),
    arr_day_id: rmpFilingDayId(days, aDate, arr.time, id(arr.dayId)),
    ...(dDate ? { dep_date: dDate } : {}),
    ...(aDate ? { arr_date: aDate } : {}),
  }
}

/** The picker day of a saved leg's end: its civil date's day when the leg carries one, else its stored day. */
export function rmpLegCivilDayId<S extends number | ''>(days: readonly DayLike[], stored: S, civilDate: unknown, time: string | null | undefined): S | number | typeof RMP_AFTER_PLAN {
  if (!isDate(civilDate)) return stored
  const id = rmpCivilDayId(days, stored === '' ? null : stored, civilDate, time)
  return id === '' ? stored : id
}

/** What a new Flight or Rental car still needs before Add (Fable 6: a flight saved with one airport and no day read
 *  "MSP → MSP"): its days and both ends. Null when nothing is missing or the type is neither. */
export function rmpTransportMissing(d: {
  type: string
  startDay: string | number
  endDay: string | number
  from: boolean
  to: boolean
}): string | null {
  if (d.type !== 'flight' && d.type !== 'car') return null
  const flight = d.type === 'flight'
  const need: string[] = []
  if (d.startDay === '' || d.startDay == null) need.push(flight ? 'departure day' : 'pickup day')
  if (!d.from) need.push(flight ? 'departure airport' : 'pickup place')
  if (d.endDay === '' || d.endDay == null) need.push(flight ? 'arrival day' : 'return day')
  if (!d.to) need.push(flight ? 'arrival airport' : 'return place')
  return need.length ? `Still needed: ${need.join(', ')}.` : null
}

/** An empty end day follows the start day once that is picked (Fable 3: no planner day is seeded; picking the pickup
 *  day sets the return to it until the chief changes it). */
export function rmpFollowDay<T extends string | number>(start: T | '', end: T | ''): T | '' {
  return end === '' && start !== '' ? start : end
}

/** P7 R2, Astra 1: a flight saved with its airport codes and zones in metadata only (no airport rows) keeps them through
 *  an unchanged Update: an end left without a picked airport carries its stored code and zone forward. A picked airport
 *  writes its own; an end that had an airport row and lost it is not filled from metadata. */
export function rmpKeepFlightEnds(metadata: Record<string, unknown>, reservation: { endpoints?: EndpointLike[] | null; metadata?: unknown } | null | undefined, picked: { from: boolean; to: boolean }): void {
  if (!reservation) return
  const prev = rmpMeta(reservation.metadata)
  const had = (role: string) => (reservation.endpoints ?? []).some(e => e.role === role)
  const keep = (keys: string[]) => { for (const k of keys) if (metadata[k] == null && typeof prev[k] === 'string' && prev[k]) metadata[k] = prev[k] }
  if (!picked.from && !had('from')) keep(['departure_airport', 'departure_timezone'])
  if (!picked.to && !had('to')) keep(['arrival_airport', 'arrival_timezone'])
}

/** A flight's later rows with no day yet take the departure day once it is picked (stops' departures too). The same
 *  array when nothing changes, so a state setter can return it. */
export function rmpFollowWaypoints<W extends { arrDayId: string | number; depDayId: string | number }>(wps: W[]): W[] {
  const start = wps[0]?.depDayId
  if (start === '' || start == null) return wps
  let changed = false
  const out = wps.map((w, i) => {
    if (i === 0) return w
    const last = i === wps.length - 1
    // A row whose blank arrival holds a saved date the plan has no day for (rmpArr seeded on '') keeps it until a day is
    // picked (P9 R4, Sol 1: a Wednesday arrival followed the Monday departure, and an explicit Monday kept Wednesday).
    const held = (w as { rmpArr?: RmpRowSeed }).rmpArr
    const holds = w.arrDayId === '' && !!held && String(held.dayId) === '' && isDate(held.date)
    const arr = w.arrDayId === '' && !holds ? start : w.arrDayId, dep = !last && w.depDayId === '' && !holds ? arr : w.depDayId
    if (arr === w.arrDayId && dep === w.depDayId) return w
    changed = true
    return { ...w, arrDayId: arr, depDayId: dep }
  })
  return changed ? out : wps
}

/** rmpTransportMissing over what a new booking's transport form holds (both shells). An edit or an import under review
 *  (`existing`) is never held back: a saved booking may sit outside the plan's days (booked weeks ahead) or keep its airports
 *  in metadata only, and an import may not have geocoded them; Update and the review must still save it as it is. */
export function rmpTransportFormMissing(
  form: { type: string; start_day_id: string | number; end_day_id: string | number; departure_time?: string; arrival_time?: string },
  waypoints: readonly { airport?: unknown; depDayId: string | number; arrDayId: string | number }[],
  fromPick: { location?: unknown }, toPick: { location?: unknown },
  existing: object | null | undefined,
  days?: readonly DayLike[],
): string | null {
  if (form.type === 'flight' && days) {
    const order = rmpLegOrderProblem(waypoints as readonly LegRow[], days)
    if (order) return order
  }
  if (form.type === 'car' && days) {
    const order = rmpRentalOrderProblem(form, fromPick, toPick, existing as Saved | null | undefined, days)
    if (order) return order
  }
  if (existing) return null
  if (form.type === 'flight') {
    const first = waypoints[0], last = waypoints[waypoints.length - 1]
    return rmpTransportMissing({ type: 'flight', startDay: first?.depDayId ?? '', endDay: last?.arrDayId ?? '', from: !!first?.airport, to: !!last?.airport && last !== first })
  }
  return rmpTransportMissing({ type: form.type, startDay: form.start_day_id, endDay: form.end_day_id, from: !!fromPick.location, to: !!toPick.location })
}

/** RMP (P9 R2, Sol 3 / Opus 1): "The return is before the pickup" when a Rental car's two clocks, each read on the civil date
 *  its picker holds (rmpFormEndDate) in its own place's zone, put the return before the pickup: a 10:59 PT pickup and an
 *  11:45 MT return the same day, or a 21:00 pickup with a 03:30 return left on the pickup's day. A clock or a day not
 *  entered yet is not judged (a partial record still saves). An end without a known zone takes the other end's. */
export function rmpRentalOrderProblem(
  form: { start_day_id: string | number; end_day_id: string | number; departure_time?: string; arrival_time?: string },
  fromPick: { location?: unknown }, toPick: { location?: unknown },
  existing: Saved | null | undefined, days: readonly DayLike[],
): string | null {
  const dep = form.departure_time ?? '', arr = form.arrival_time ?? ''
  if (!isClock(dep) || !isClock(arr)) return null
  const d0 = rmpFormEndDate(days, existing, form.start_day_id, 'from'), d1 = rmpFormEndDate(days, existing, form.end_day_id, 'to')
  if (!isDate(d0) || !isDate(d1)) return null
  const zoneOf = (p: { location?: unknown }) => { const l = p.location as { lat?: number; lng?: number } | null | undefined; return l && typeof l.lat === 'number' && typeof l.lng === 'number' ? zoneAt(l.lat, l.lng) : null }
  const z0 = zoneOf(fromPick), z1 = zoneOf(toPick)
  const a = rmpWallUtc(z0 ?? z1 ?? 'UTC', d0, dep), b = rmpWallUtc(z1 ?? z0 ?? 'UTC', d1, arr)
  if (a == null || b == null || b >= a) return null
  return 'The return is before the pickup: check the return day (a return after midnight is on the next day).'
}

/** The transport forms' title placeholder (Opus 4, Fable 8: it was the lodging booking's). */
export const RMP_TRANSPORT_TITLE_PLACEHOLDER = 'e.g. DL 1712 PDX → MSP, Hertz PDX'

// ---- P8 R1: the hooks transportEndpoints.ts calls (one for the form fields, one for a flight's rows, one after the payload) ----

const zoneAt = (la: number, ln: number) => placeZone({ lat: la, lng: ln })
const dayDateOf = (days: readonly DayLike[]) => (id: number) => days.find(d => d.id === id)?.date ?? null

/** The form fields of a saved booking with its pickers on the CIVIL dates it was saved with (P7 R2, Sol 5 / Opus 2). TREK's
 *  fields otherwise; an end filed on no day keeps TREK's seed. */
export function rmpSeedTransportFields<F extends TransportFields>(src: Reservation, days: readonly DayLike[], fields: F): F {
  const t = rmpTransportDates(days, src)
  const pick = (side: 'from' | 'to', trek: F['start_day_id']) => (t.seeded[side] !== '' ? t.seeded[side] : t.outside[side] ? '' : trek)
  return { ...fields, start_day_id: pick('from', fields.start_day_id), end_day_id: pick('to', fields.end_day_id) }
}

/** A saved flight's route rows with every picker on its civil day, read by THE civil-leg reader (rmpLegCivil, shared with
 *  the day plan, share page, printout and feed; P8 R1, Sol 1). A legacy connection filed on Sunday with dated outer
 *  endpoints and no leg dates opens its MSP arrival and departure on Monday, as the feed reads them. A flight whose legs
 *  live in metadata only (no airport rows) opens with one row per airport, each leg's clocks and number on its rows
 *  (Opus 1); its airports are written above the rows (rmpMetaRoute), and an unchanged save keeps the legs. */
export function rmpSeedFlightWaypoints(rows: WaypointForm[], src: Reservation, days: readonly DayLike[], opts: RouteSeedOptions, seedMeta?: unknown): WaypointForm[] {
  if (!opts.isEdit) return rows
  const t = rmpTransportDates(days, src)
  const meta = { ...rmpMeta(src.metadata), ...rmpMeta(seedMeta) }
  const legs = Array.isArray(meta.legs) ? (meta.legs as Record<string, unknown>[]) : []
  const civil = rmpLegCivil({ type: 'flight', metadata: meta, endpoints: src.endpoints ?? [] }, dayDateOf(days), zoneAt)
  let out = rows
  const legZone = (i: number): string | null => {
    if (!legs.length) return null
    const eps = src.endpoints ?? []
    const z = (j: number) => rmpLegZones({ endpoints: eps, metadata: meta }, { index: j, total: legs.length, from: legs[j]?.from as string | null, to: legs[j]?.to as string | null }, zoneAt)
    return (i < legs.length ? z(i)[0] : null) ?? (i > 0 ? z(i - 1)[1] : null)
  }
  // Legs in metadata only: one row per airport, as the stored legs say.
  if (legs.length >= 2 && !(src.endpoints ?? []).length && rows.length === 2) {
    out = Array.from({ length: legs.length + 1 }, (_, i) => {
      const into = legs[i - 1], outLeg = legs[i]
      const str = (v: unknown) => (typeof v === 'string' ? v : '')
      return {
        airport: null,
        arrDayId: into ? (into.arr_day_id as number) ?? '' : '', arrTime: into ? str(into.arr_time) : '',
        depDayId: outLeg ? (outLeg.dep_day_id as number) ?? '' : '', depTime: outLeg ? str(outLeg.dep_time) : '',
        airline: outLeg ? str(outLeg.airline) : '', flight_number: outLeg ? str(outLeg.flight_number) : '',
        seat: outLeg ? str(outLeg.seat) : '', confirmation_number: outLeg ? str(outLeg.confirmation_number) : '',
      }
    })
  }
  return out.map((w, i) => {
    const last = i === out.length - 1
    const depEnd = civil?.[i]?.dep, arrEnd = i > 0 ? civil?.[i - 1]?.arr : null
    // With legs, the legs decide (their civil reading, else TREK's seed); without, each outer end its saved civil date.
    let dep = !last ? (depEnd ? rmpCivilDayId(days, w.depDayId === '' ? (i === 0 ? src.day_id : null) : w.depDayId, depEnd.date, depEnd.time) || w.depDayId : i === 0 && !civil ? (t.seeded.from || w.depDayId) : w.depDayId) : w.depDayId
    let arr = i > 0 ? (arrEnd ? rmpCivilDayId(days, w.arrDayId === '' ? (last ? src.end_day_id ?? (isDate(arrEnd.date) && !dayOn(days, arrEnd.date) ? null : src.day_id) : null) : w.arrDayId, arrEnd.date, arrEnd.time) || w.arrDayId : last && !civil ? (t.seeded.to || w.arrDayId) : w.arrDayId) : w.arrDayId
    // A leg end stored with its civil date but no filing id (an agent's or API's flight; P9 R4, Opus 6) opens on its civil
    // date's day, not on TREK's fallback (the departure day): the form then reads it as saved.
    const unfiled = (stored: unknown, date: string | null | undefined) => legs.length > 0 && stored == null && isDate(date) ? dayOn(days, date)?.id : undefined
    const depU = !last ? unfiled(legs[i]?.dep_day_id, legs[i]?.dep_date as string | undefined) : undefined
    const arrU = i > 0 ? unfiled(legs[i - 1]?.arr_day_id, legs[i - 1]?.arr_date as string | undefined) : undefined
    if (depU != null) dep = depU
    if (arrU != null) arr = arrU
    // Each end keeps the civil date it was saved with beside its picker (a Tuesday after the plan's last day opens on
    // "After the plan"; another date the plan has no day for opens on the day it is filed on and is still itself; P8 R2,
    // Sol 1 / P9 R1).
    const depDate = depEnd?.date ?? (i === 0 && !civil ? t.saved.from.date : null)
    const arrDate = arrEnd?.date ?? (last && !civil ? t.saved.to.date : null)
    const seeds = { ...(depDate && !last ? { rmpDep: { dayId: dep, date: depDate } } : {}), ...(arrDate && i > 0 ? { rmpArr: { dayId: arr, date: arrDate } } : {}) }
    // A row with no airport row (legs in metadata only) carries its stored airport's zone, so the leg-order check reads
    // its clocks too (P9 R1, Sol 2: an MSP departure before the inbound leg landed saved).
    const zone = w.airport ? null : legZone(i)
    return { ...w, depDayId: dep, arrDayId: arr, ...seeds, ...(zone ? { rmpTz: zone } : {}) }
  })
}

/** "PDX → MSP → MQT · DL 1700, DL 3900" for a flight saved with its airports in metadata only: the editor shows it above
 *  the empty airport rows, so the chief sees what an unchanged save keeps (Opus 1). Null otherwise. */
export function rmpMetaRoute(src: { metadata?: unknown; endpoints?: unknown[] | null } | null | undefined): string | null {
  if (!src || (src.endpoints ?? []).length) return null
  const m = rmpMeta(src.metadata)
  const legs = Array.isArray(m.legs) ? (m.legs as Record<string, unknown>[]) : []
  const codes = legs.length ? [legs[0].from, ...legs.map(l => l.to)] : [m.departure_airport, m.arrival_airport]
  const route = codes.filter(c => typeof c === 'string' && c).join(' → ')
  if (!route) return null
  const nums = (legs.length ? legs.map(l => [l.airline, l.flight_number].filter(Boolean).join(' ')) : [[m.airline, m.flight_number].filter(Boolean).join(' ')]).filter(Boolean)
  return `Saved route: ${route}${nums.length ? ` · ${nums.join(', ')}` : ''}. Pick the airports to change it; Update keeps it as it is.`
}

/** Whether a saved booking's end opens blank to hold a date the plan has no day for (rmpTransportDates().outside.to): the
 *  form's follow rule leaves it blank until the chief changes the start day (P9 R3, Sol 2 / Opus 2: it followed the pickup
 *  to Monday, and an explicit Monday could not be told from the held Wednesday). */
export function rmpHoldsEnd(reservation: Saved | null | undefined, days: readonly DayLike[]): boolean {
  return !!reservation && rmpTransportDates(days, reservation).outside.to
}

/** A seeded draft as the form holds it once its follow rules ran (useTransportForm): an empty end day follows the start,
 *  unless it holds a date outside the plan (rmpHoldsEnd). */
function rmpFollowSeed<T extends { form: TransportFields; waypoints: WaypointForm[] }>(seed: T, hold = false): T {
  return { ...seed, form: { ...seed.form, end_day_id: hold ? seed.form.end_day_id : rmpFollowDay(seed.form.start_day_id, seed.form.end_day_id) }, waypoints: rmpFollowWaypoints(seed.waypoints) }
}

type SeedOf = (r: Reservation) => { form: TransportFields } & Required<TransportRoute>

/** What the route and the clocks of a draft say, to tell whether the chief changed the schedule. */
function scheduleOf(d: { form: TransportFields } & Pick<TransportDraft, 'waypoints' | 'fromPick' | 'toPick' | 'carStops'>): string {
  const pt = (l?: { name?: string; lat?: number; lng?: number } | null) => (l ? [l.name, l.lat, l.lng] : null)
  if (d.form.type === 'flight') return JSON.stringify(['flight', d.waypoints.map(w => [w.airport?.iata ?? null, String(w.depDayId), w.depTime, String(w.arrDayId), w.arrTime])])
  return JSON.stringify([d.form.type, String(d.form.start_day_id), d.form.departure_time, String(d.form.end_day_id), d.form.arrival_time, pt(d.fromPick.location), pt(d.toPick.location), d.carStops.map(c => [pt(c.location), c.time])])
}
/** Each leg's detail on the rows (number, seat, code), apart from the schedule. */
function detailOf(d: Pick<TransportDraft, 'waypoints'> & { form: TransportFields }): string {
  return d.form.type === 'flight' ? JSON.stringify(d.waypoints.map(w => [w.airline, w.flight_number, w.seat, w.confirmation_number])) : ''
}
const SCHEDULE_KEYS = ['dep_day_id', 'dep_time', 'arr_day_id', 'arr_time', 'dep_date', 'arr_date', 'day_positions', 'from', 'to'] as const

/**
 * RMP (P8 R1, Sol 1, 2 / Opus 1, 8): THE hook after TREK builds a transport payload. TREK's function is unchanged; this
 * rewrites what RMP decides:
 * - An edit whose schedule (airports, places, days and clocks) is as the form opened saves the schedule exactly as stored:
 *   its day ids, both times, its endpoints and its legs' days, clocks and civil dates. Whatever shape the record has (a
 *   legacy connection without leg dates, a booking dated outside the plan, legs in metadata only), an unchanged Update
 *   leaves it identical. The legs' numbers and codes still take what the chief typed.
 * - Otherwise each end is on the civil date its picker holds, a blank picker on a booking filed on no day keeps the date it
 *   had, each end is filed by the 04:00 rule (rmpFilingDayId), a leg carries its civil dates beside its filing days, and a
 *   flight with no airport picked keeps the codes, zones and legs it carries in metadata.
 */
export function rmpFileTransportPayload(payload: TransportPayload, draft: TransportDraft, days: readonly DayLike[], opts: TransportPayloadOptions, seedOf: SeedOf): TransportPayload {
  const r = opts.reservation
  const meta = payload.metadata as Record<string, unknown>
  const flight = draft.form.type === 'flight'
  // Flight and Rental car, RMP's own types; a legacy train or bus keeps TREK's save.
  if (r && draft.form.type === (r.type as string) && (flight || draft.form.type === 'car')) {
    const seed = rmpFollowSeed(seedOf(r), !flight && rmpHoldsEnd(r, days))
    if (scheduleOf(draft) === scheduleOf(seed)) {
      const stored = rmpMeta(r.metadata)
      const storedLegs = Array.isArray(stored.legs) ? (stored.legs as Record<string, unknown>[]) : []
      let metadata: Record<string, unknown>
      if (detailOf(draft) === detailOf(seed)) metadata = { ...stored }
      else {
        metadata = { ...stored, ...meta }
        const built = Array.isArray(meta.legs) ? (meta.legs as Record<string, unknown>[]) : []
        if (storedLegs.length) {
          metadata.legs = storedLegs.map((l, i) => {
            const w = draft.waypoints[i]
            const b = built[i] ?? (w ? { airline: w.airline || undefined, flight_number: w.flight_number || undefined, seat: w.seat || undefined, confirmation_number: w.confirmation_number || undefined } : {})
            const keep = Object.fromEntries(SCHEDULE_KEYS.filter(k => k in l).map(k => [k, l[k]]))
            const detail = Object.fromEntries(Object.entries(b).filter(([k, v]) => !(SCHEDULE_KEYS as readonly string[]).includes(k) && v !== undefined && v !== ''))
            return { ...keep, ...detail }
          })
        }
      }
      return {
        ...payload,
        day_id: r.day_id ?? null, end_day_id: r.end_day_id ?? null,
        reservation_time: r.reservation_time ?? null, reservation_end_time: r.reservation_end_time ?? null,
        endpoints: (r.endpoints ?? []).map(({ role, sequence, name, code, lat, lng, timezone, local_date, local_time }) => ({ role, sequence, name, code: code ?? null, lat, lng, timezone: timezone ?? null, local_date: local_date ?? null, local_time: local_time ?? null })),
        metadata,
      }
    }
  }
  const out: TransportPayload = { ...payload }
  const eps = ((out.endpoints as { role: string; local_date: string | null; local_time: string | null }[]) ?? []).map(e => ({ ...e }))
  out.endpoints = eps
  // A flight whose first or last row has no airport (legs in metadata only, an end being replaced) is read by its rows:
  // TREK anchored it on the picked airports, so a lone picked arrival became the departure (Astra 1).
  const rows = draft.waypoints
  if (flight && rows.length >= 2 && rows.some(w => w.airport) && !(rows[0].airport && rows[rows.length - 1].airport)) {
    const first = rows[0], last = rows[rows.length - 1]
    const dd = (id: string | number) => days.find(d => d.id === Number(id))?.date ?? null
    const at = (id: string | number, time: string) => (!time ? null : dd(id) ? `${dd(id)}T${time}` : time)
    const civilAt = (w: WaypointForm, side: 'dep' | 'arr', time: string) => { const d = rmpRowCivil(days, w, side); return !time ? null : d ? `${d}T${time}` : at(side === 'dep' ? w.depDayId : w.arrDayId, time) }
    out.reservation_time = civilAt(first, 'dep', first.depTime)
    out.reservation_end_time = civilAt(last, 'arr', last.arrTime)
    out.day_id = first.depDayId === '' ? null : Number(first.depDayId)
    out.end_day_id = last.arrDayId === '' ? null : Number(last.arrDayId)
    for (const k of ['departure_airport', 'departure_timezone']) if (!first.airport) delete meta[k]
    for (const k of ['arrival_airport', 'arrival_timezone']) if (!last.airport) delete meta[k]
    if (first.airport) { meta.departure_airport = first.airport.iata; meta.departure_timezone = first.airport.tz }
    if (last.airport) { meta.arrival_airport = last.airport.iata; meta.arrival_timezone = last.airport.tz }
    const pickedRows = rows.filter(w => w.airport)
    eps.forEach((e, j) => { const w = pickedRows[j]; e.role = w === first ? 'from' : w === last ? 'to' : 'stop' })
  }
  // A blank picker left as it opened on a booking filed on no day keeps the civil date it had (Sol 2).
  if (r) {
    const seed = seedOf(r)
    const t = rmpTransportDates(days, r)
    const startPick = flight ? draft.waypoints[0]?.depDayId : draft.form.start_day_id
    const endPick = flight ? draft.waypoints[draft.waypoints.length - 1]?.arrDayId : draft.form.end_day_id
    const seedStart = flight ? seed.waypoints[0]?.depDayId : seed.form.start_day_id
    const seedEnd = flight ? seed.waypoints[seed.waypoints.length - 1]?.arrDayId : seed.form.end_day_id
    // TREK writes such an end time-only, or on the start day's date for a blank return (P9 R3: a held Wednesday return).
    const keepDate = (iso: unknown, date: string | null, pick: unknown, seedPick: unknown) => {
      const clock = typeof iso === 'string' ? /^(?:\d{4}-\d{2}-\d{2}T)?(\d{2}:\d{2})/.exec(iso)?.[1] : undefined
      return (pick === '' || pick == null) && (seedPick === '' || seedPick == null) && date && clock ? `${date}T${clock}` : iso
    }
    out.reservation_time = keepDate(out.reservation_time, t.saved.from.date, startPick, seedStart) as string | null
    out.reservation_end_time = keepDate(out.reservation_end_time, t.saved.to.date, endPick, seedEnd) as string | null
    for (const e of eps) {
      if (e.role === 'from' && (startPick === '' || startPick == null) && (seedStart === '' || seedStart == null) && t.saved.from.date) e.local_date = t.saved.from.date
      if (e.role === 'to' && (endPick === '' || endPick == null) && (seedEnd === '' || seedEnd == null) && t.saved.to.date) e.local_date = t.saved.to.date
    }
  }
  // Each end of a Rental car on its civil date (P9 R1, all seats): an end picked "After the plan" is on the day after the
  // plan's last day (P9, Opus 3: TREK read the value as no day), and an end whose picker is the day it opened on keeps the
  // date it was saved with when the plan has no day for it (a Wednesday return stays Wednesday through a clock edit). The
  // filing below works out its sheet: the last day for a 00:00-03:59 end, no day's sheet for a later one.
  if (!flight) {
    const t = r ? rmpTransportDates(days, r) : null
    const sides = [[draft.form.start_day_id, draft.form.departure_time, 'reservation_time', 'from'], [draft.form.end_day_id, draft.form.arrival_time, 'reservation_end_time', 'to']] as const
    for (const [pick, time, key, role] of sides) {
      const unchanged = !!t && pick !== '' && pick != null && String(pick) === String(t.seeded[role])
      const date = pick === RMP_AFTER_PLAN ? rmpAfterPlanDate(days) : unchanged ? t!.civil(pick, role) : null
      if (!date || dayOn(days, date)) continue
      out[key] = time ? `${date}T${time}` : null
      eps.filter(e => e.role === role).forEach(e => { e.local_date = date })
    }
  }
  // An unreadable pick (the "After the plan" value) is no day until its date files it (P9 R1, Sol 3 / Neon 2: it was the
  // last day, while the server files a Tuesday 09:00 end on no day).
  const fixId = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  out.day_id = fixId(out.day_id)
  out.end_day_id = fixId(out.end_day_id)
  // Each end filed by its civil date and clock (the rally night on the day before).
  const split = (iso: unknown) => { const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(String(iso ?? '')); return m ? [m[1], m[2]] as const : null }
  const s0 = split(out.reservation_time), e0 = split(out.reservation_end_time)
  if (s0) out.day_id = rmpFilingDayId(days, s0[0], s0[1], (out.day_id as number | null) ?? null)
  // An end picked "After the plan" is filed by its date too: Monday's sheet for a 00:00-03:59 clock, else none.
  const endAfter = (flight ? draft.waypoints[draft.waypoints.length - 1]?.arrDayId : draft.form.end_day_id) === RMP_AFTER_PLAN
  if (e0 && (out.end_day_id != null || endAfter)) out.end_day_id = rmpFilingDayId(days, e0[0], e0[1], (out.end_day_id as number | null) ?? null)
  if (flight) {
    // Legs: filing days by the rule, civil dates beside them.
    const legs = Array.isArray(meta.legs) ? (meta.legs as Record<string, unknown>[]) : null
    const picked = draft.waypoints.filter(w => w.airport)
    if (legs) {
      meta.legs = legs.map((l, i) => ({ ...l, ...rmpLegDates(days, { dayId: picked[i]?.depDayId ?? '', time: picked[i]?.depTime ?? '', date: rmpRowCivil(days, picked[i], 'dep') }, { dayId: picked[i + 1]?.arrDayId ?? '', time: picked[i + 1]?.arrTime ?? '', date: rmpRowCivil(days, picked[i + 1], 'arr') }) }))
    }
    // Each end on its row's civil date (a saved Tuesday the plan has no day for stays Tuesday; P8 R2, Sol 1).
    // The same civil reading for a flight with its airports in metadata only (no airport picked): its rows are its
    // anchors (P9, Sol 1: a layover clock edit on a last-night connection moved Tuesday's clocks to Monday).
    const anchors = picked.length >= 2 ? picked : !picked.length && rows.length >= 2 ? rows : null
    if (anchors) {
      if (picked.length >= 2) eps.forEach((e, j) => { const w = picked[j]; const d = w ? rmpRowCivil(days, w, j === picked.length - 1 ? 'arr' : 'dep') : null; if (d) e.local_date = d })
      const f = anchors[0], l = anchors[anchors.length - 1]
      const d0 = rmpRowCivil(days, f, 'dep'), d1 = rmpRowCivil(days, l, 'arr')
      if (d0 && f.depTime) out.reservation_time = `${d0}T${f.depTime}`
      if (d1 && l.arrTime) out.reservation_end_time = `${d1}T${l.arrTime}`
      const s1 = split(out.reservation_time), e1 = split(out.reservation_end_time)
      if (s1) out.day_id = rmpFilingDayId(days, s1[0], s1[1], (out.day_id as number | null) ?? null)
      if (e1 && (out.end_day_id != null || endAfter)) out.end_day_id = rmpFilingDayId(days, e1[0], e1[1], (out.end_day_id as number | null) ?? null)
    }
    // Airports in metadata only: an end with no airport picked keeps its stored code and zone (Astra 1), and legs kept
    // in metadata only are written from the rows (Opus 1).
    rmpKeepFlightEnds(meta, r, { from: !!draft.waypoints[0]?.airport, to: !!draft.waypoints[draft.waypoints.length - 1]?.airport })
    const storedLegs = r ? (rmpMeta(r.metadata).legs as Record<string, unknown>[] | undefined) : undefined
    if (r && !picked.length && Array.isArray(storedLegs) && storedLegs.length === draft.waypoints.length - 1) {
      meta.legs = storedLegs.map((l, i) => {
        const w = draft.waypoints[i], n = draft.waypoints[i + 1]
        return { from: l.from, to: l.to, ...(w.airline ? { airline: w.airline } : {}), ...(w.flight_number ? { flight_number: w.flight_number } : {}), ...(w.seat ? { seat: w.seat } : {}), ...(w.confirmation_number ? { confirmation_number: w.confirmation_number } : {}),
          ...rmpLegDates(days, { dayId: w.depDayId, time: w.depTime, date: rmpRowCivil(days, w, 'dep') }, { dayId: n.arrDayId, time: n.arrTime, date: rmpRowCivil(days, n, 'arr') }), dep_time: w.depTime || null, arr_time: n.arrTime || null, ...(l.day_positions ? { day_positions: l.day_positions } : {}) }
      })
    }
  }
  return out
}

type LegRow = SeededRow & { airport?: { tz?: string | null } | null; depTime: string; arrTime: string; rmpTz?: string | null }

/** RMP (P8 R1, Opus 2): "Leg 2 departs before leg 1 lands." when a flight's rows are out of time order: each departure is
 *  read on its picker's civil date in its airport's zone (a picked airport's, else the stored zone a flight with its
 *  airports in metadata only carries on the row) and must not come before the arrival into that airport. Rows without a
 *  day, clock or zone are not judged. */
export function rmpLegOrderProblem(rows: readonly LegRow[], days: readonly DayLike[]): string | null {
  // The picked airport's zone, else the stored one a metadata-only row carries (P9 R1, Sol 2).
  const zoneOfRow = (row: LegRow) => (row.airport ? row.airport.tz : row.rmpTz) ?? null
  const at = (row: LegRow, side: 'dep' | 'arr', tz: string | null | undefined): number | null => {
    const d = rmpRowCivil(days, row, side), time = side === 'dep' ? row.depTime : row.arrTime
    if (!d || !isClock(time)) return null
    const ms = Date.parse(`${d}T${time.slice(0, 5)}:00Z`)
    if (!tz) return null
    const off = (() => { try { const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(new Date(ms)).find(x => x.type === 'timeZoneName')?.value ?? 'GMT'; const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(p); return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0 } catch { return 0 } })()
    return ms - off * 60000
  }
  for (let i = 1; i < rows.length - 1; i++) {
    const arr = at(rows[i], 'arr', zoneOfRow(rows[i])), dep = at(rows[i], 'dep', zoneOfRow(rows[i]))
    if (arr != null && dep != null && dep < arr) return `Leg ${i + 1} departs before leg ${i} lands: check the stop's departure day.`
  }
  for (let i = 0; i < rows.length - 1; i++) {
    const dep = at(rows[i], 'dep', zoneOfRow(rows[i])), arr = at(rows[i + 1], 'arr', zoneOfRow(rows[i + 1]))
    if (dep != null && arr != null && arr < dep) return `Leg ${i + 1} lands before it departs: check its arrival day.`
  }
  return null
}

/** RMP (P8 R1, Opus 2): a stop's departure day follows its arrival day while it was following it (or empty): a red-eye's
 *  arrival moved to Monday takes the connection's departure to Monday too. `prev` is the rows before the change. The same
 *  array when nothing changes. */
export function rmpFollowStops<W extends { arrDayId: string | number; depDayId: string | number }>(prev: readonly W[] | null, next: W[]): W[] {
  if (!prev || prev.length !== next.length) return next
  let changed = false
  const out = next.map((w, i) => {
    if (i === 0 || i === next.length - 1) return w
    const was = prev[i]
    if (was.arrDayId !== w.arrDayId && w.arrDayId !== '' && (w.depDayId === '' || String(w.depDayId) === String(was.arrDayId)) && w.depDayId !== w.arrDayId) { changed = true; return { ...w, depDayId: w.arrDayId } }
    return w
  })
  return changed ? out : next
}

/** RMP (P8 R1–R3, Opus 4 / Opus 6 / Sol 3 / Neon 2): the day line of a booking card, desktop, phone and share alike: each end
 *  named by its CIVIL date's plan day (a Monday 03:30 return filed on Sunday's rally night reads "Monday"); a civil date
 *  the plan has no day for reads as itself ("Tue, Nov 10 (after the plan)"), not as the day it is filed on; a booking
 *  with one clock is one day, never "Monday → Sunday"; a day without a date keeps its own name (#2590). */
export function rmpBookingDayLabel<D extends DayLike>(days: readonly D[], span: { start?: D | null; end?: D | null }, startDate: string | null | undefined, endDate: string | null | undefined, dayName: (d: D) => string, clocks?: { start?: string | null; end?: string | null }): { label: string; range: boolean; datesOnly?: boolean } | null {
  const dated = days.map(d => d.date).filter(isDate).sort()
  // A booking filed on no day whose start the plan has no day for (both ends after the plan, P9 R1 Sol 3 / Neon 2) is
  // named by its dates against the plan's; otherwise TREK's own line stands (a dated booking not yet filed on its day).
  if (!span.start && !(isDate(startDate) && dated.length && !dayOn(days, startDate))) return null
  // A 00:00-03:59 clock on the date after a plan day is that day's night: "Tue, Nov 10 (on Mon, Nov 9's sheet)", as the
  // editor says it (P9 R4, Opus 7: a 01:30 pickup read "(after the plan)").
  const nightOf = (date: string, clock: string | null | undefined) => (isClock(clock) && isAfterMidnight(clock) ? dayOn(days, shift(date, -1)) : undefined)
  const outside = (date: string, clock?: string | null) => nightOf(date, clock)?.date ? `${rmpShortDate(date)} (on ${rmpShortDate(nightOf(date, clock)!.date!)}'s sheet)` : `${rmpShortDate(date)} (${dated.length && date > dated[dated.length - 1] ? 'after the plan' : dated.length && date < dated[0] ? 'before the plan' : 'no day of the plan'})`
  // The name for an end: its civil date's plan day, or the date itself when the plan has none; the filed day otherwise.
  const nameOf = (date: string | null | undefined, filed: D | null | undefined, clock?: string | null): { key: string; name: string; dated?: boolean } => {
    if (isDate(date) && (!filed || (filed.date && date !== filed.date))) {
      const d = dayOn(days, date) as D | undefined
      return d ? { key: `d${d.id}`, name: dayName(d) } : { key: date, name: outside(date, clock), dated: true }
    }
    return filed ? { key: `d${filed.id}`, name: dayName(filed) } : { key: '', name: '' }
  }
  const realEnd = !!endDate || (!!span.end && span.end.id !== span.start?.id)
  const a = nameOf(startDate, span.start, clocks?.start)
  const b = realEnd ? nameOf(endDate, span.end ?? span.start, clocks?.end) : a
  if (!b.name) return { label: a.name, range: false, datesOnly: !!a.dated }
  const range = b.key !== a.key
  // datesOnly: every name is a date already ("Tue, Nov 10 (after the plan)"): the card's date line would say it again
  // (P9 R2, Opus 4).
  return { label: range ? `${a.name} → ${b.name}` : a.name, range, datesOnly: !!a.dated && (!range || !!b.dated) }
}

// ---- P9 (Opus 3): an end on the day after the plan's last day ----

/** The day picker value for "the day after the plan's last day": a new connection or a rental returned the morning after
 *  the last rally night can be entered, and a saved one reopens on it. It is saved on its civil date and filed by the
 *  04:00 rule: a 00:00-03:59 end on the last day's sheet (the rally night), a later one on no day's sheet. */
export const RMP_AFTER_PLAN = 'after-plan'
/** The civil date that value stands for: the day after the last dated plan day. */
export function rmpAfterPlanDate(days: readonly DayLike[]): string | null {
  const dated = days.map(d => d.date).filter(isDate).sort()
  return dated.length ? shift(dated[dated.length - 1], 1) : null
}
/** The extra picker option, after the last day: "After the plan · Tue, Nov 10". None for a plan without dates. */
export function rmpAfterPlanOption(days: readonly DayLike[], _locale?: string): { value: string; label: string; badge?: string }[] {
  const d = rmpAfterPlanDate(days)
  return d ? [{ value: RMP_AFTER_PLAN, label: 'After the plan', badge: rmpShortDate(d) }] : []
}
