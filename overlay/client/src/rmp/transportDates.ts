// RMP (P7 R2, Sol 5 / Fable 2, 3, 6 / Opus 2, 5, 7): the dates of a typed Flight or Rental car.
//
// The transport form's day pickers hold each end's CIVIL date, the date on the airline's or the rental desk's
// confirmation ("Return Mon, Nov 9 03:15"). The day a booking is FILED on follows from that date and its clock by the
// rally-day rule everything else in RMP uses (rmpPlanDayOf): 00:00–03:59 belongs to the night of the day before, so a
// Monday 03:15 return sits on Sunday's sheet as "03:15 +1". The form shows that under the clock ("+1 · Mon, Nov 9 · on
// Sun, Nov 8's sheet"). An edit opens on the civil dates the booking was saved with, and the filing is worked out again
// from whatever the chief leaves in the form: a return moved from 03:15 to 05:15 on Monday moves to Monday's sheet.
// The server files a dated save the same way (rmp/bookingDays on the server).
import { isAfterMidnight, rmpPlanDayOf } from '@trek/shared'

type DayLike = { id: number; date?: string | null }
type EndpointLike = { role?: string | null; local_date?: string | null; local_time?: string | null; sequence?: number | null }
type Saved = { day_id?: number | null; end_day_id?: number | null; reservation_time?: string | null; reservation_end_time?: string | null; endpoints?: EndpointLike[] | null }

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
export function rmpCivilDayId(days: readonly DayLike[], filedDayId: number | string | null | undefined, civilDate: string | null | undefined, time: string | null | undefined): number | '' {
  const filed = filedDayId === '' || filedDayId == null ? null : Number(filedDayId)
  // An end filed on no day stays so: its saved date is no day of the plan's, or TREK's own edit rule holds (a stale
  // local_date never files a booking on an unchanged save).
  if (filed == null) return ''
  const d = isDate(civilDate) ? dayOn(days, civilDate) : undefined
  if (d && (d.id === filed || (isAfterMidnight(time ?? '') && dayOn(days, shift(civilDate!, -1))?.id === filed))) return d.id
  return filed ?? ''
}

/** The plan day an end is filed on: by its civil date and clock (rmpPlanDayOf, the rally night included), else the day
 *  picked when the plan has no day for that date. */
export function rmpFilingDayId(days: readonly DayLike[], civilDate: string | null | undefined, time: string | null | undefined, fallback: number | null): number | null {
  if (!isDate(civilDate)) return fallback
  const d = isClock(time) ? rmpPlanDayOf(`${civilDate}T${time.slice(0, 5)}`, days) : dayOn(days, civilDate)
  return d ? d.id : fallback
}

/** "+1 · Mon, Nov 9 · on Sun, Nov 8's sheet" under a 00:00–03:59 clock whose civil date's night belongs to the day before;
 *  null for any other clock. */
export function rmpNightHint(days: readonly DayLike[], dayId: number | string | null | undefined, time: string | null | undefined): string | null {
  if (!isClock(time) || !isAfterMidnight(time)) return null
  const d = days.find(x => x.id === Number(dayId))
  if (!d || !isDate(d.date)) return null
  const filed = dayOn(days, shift(d.date, -1))
  if (!filed?.date) return null
  return `+1 · ${rmpShortDate(d.date)} · on ${rmpShortDate(filed.date)}'s sheet (rally night)`
}

/** The dates a transport form saves: each end's civil date (`civil`) and the day it is filed on (`file`). One reading for
 *  buildTransportPayload, the desktop form and the phone sheet. */
export function rmpTransportDates(days: readonly DayLike[], reservation: Saved | null | undefined) {
  const saved = { from: rmpSavedEnd(reservation, 'from'), to: rmpSavedEnd(reservation, 'to') }
  const seeded = {
    from: reservation ? rmpCivilDayId(days, reservation.day_id, saved.from.date, saved.from.time) : '',
    to: reservation ? rmpCivilDayId(days, reservation.end_day_id ?? reservation.day_id, saved.to.date, saved.to.time) : '',
  }
  /** The civil date of an end on the picked day. The picker shows only plan days, so a saved date the plan has no day
   *  for is kept while the chief leaves that end's day as it opened. */
  const civil = (dayId: string | number | null | undefined, side: 'from' | 'to'): string | null => {
    const d = days.find(x => x.id === Number(dayId))
    if (!d) return null
    const keep = reservation && seeded[side] !== '' && Number(seeded[side]) === d.id && isDate(saved[side].date) && !dayOn(days, saved[side].date)
    return keep ? saved[side].date : d.date ?? null
  }
  const file = (date: string | null, time: string | null | undefined, picked: string | number | null | undefined): number | null =>
    rmpFilingDayId(days, date, time ?? null, picked === '' || picked == null ? null : Number(picked))
  return { civil, file, seeded, saved }
}

/** A leg of a multi-leg flight as metadata.legs stores it: the filing days (TREK's dep_day_id/arr_day_id, which place the
 *  leg's row in the day plan) and the civil dates beside them (dep_date/arr_date), which the calendar feed and the editor
 *  read (Sol 2: a red-eye connection exported a day early from its filing day). */
export function rmpLegDates(days: readonly DayLike[], dep: { dayId: string | number; time: string; date?: string | null }, arr: { dayId: string | number; time: string; date?: string | null }) {
  const dateOf = (x: { dayId: string | number; date?: string | null }) => x.date ?? days.find(d => d.id === Number(x.dayId))?.date ?? null
  const dDate = dateOf(dep), aDate = dateOf(arr)
  const id = (x: string | number) => (x === '' || x == null ? null : Number(x))
  return {
    dep_day_id: rmpFilingDayId(days, dDate, dep.time, id(dep.dayId)),
    arr_day_id: rmpFilingDayId(days, aDate, arr.time, id(arr.dayId)),
    ...(dDate ? { dep_date: dDate } : {}),
    ...(aDate ? { arr_date: aDate } : {}),
  }
}

/** The picker day of a saved leg's end: its civil date's day when the leg carries one, else its stored day. */
export function rmpLegCivilDayId<S extends number | ''>(days: readonly DayLike[], stored: S, civilDate: unknown, time: string | null | undefined): S | number {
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
  let prev: Record<string, unknown> = {}
  try { prev = typeof reservation.metadata === 'string' ? JSON.parse(reservation.metadata || '{}') : ((reservation.metadata as Record<string, unknown>) ?? {}) } catch { prev = {} }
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
    const arr = w.arrDayId === '' ? start : w.arrDayId, dep = !last && w.depDayId === '' ? arr : w.depDayId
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
  form: { type: string; start_day_id: string | number; end_day_id: string | number },
  waypoints: readonly { airport?: unknown; depDayId: string | number; arrDayId: string | number }[],
  fromPick: { location?: unknown }, toPick: { location?: unknown },
  existing: object | null | undefined,
): string | null {
  if (existing) return null
  if (form.type === 'flight') {
    const first = waypoints[0], last = waypoints[waypoints.length - 1]
    return rmpTransportMissing({ type: 'flight', startDay: first?.depDayId ?? '', endDay: last?.arrDayId ?? '', from: !!first?.airport, to: !!last?.airport && last !== first })
  }
  return rmpTransportMissing({ type: form.type, startDay: form.start_day_id, endDay: form.end_day_id, from: !!fromPick.location, to: !!toPick.location })
}

/** The transport forms' title placeholder (Opus 4, Fable 8: it was the lodging booking's). */
export const RMP_TRANSPORT_TITLE_PLACEHOLDER = 'e.g. DL 1712 PDX → MSP, Hertz PDX'
