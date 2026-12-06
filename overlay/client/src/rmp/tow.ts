// RMP: towing on the planner's drive chips. TREK times each leg as a car; a crew towing a trailer is slower
// (fill uses ×1.25 for its "Leave for … · towing" rows). The tow state is read from the rows as fill reads it
// (tools/fill-rules.json, keep the two in step): on from a row that tows or hitches, off at one that drops the
// trailer, for that row's people (a row with nobody on it: everyone), carried over to the next day.
// Panel FT2 R2–R4: the chips showed 4 h 34 where the plan's towing row said 5 h 45.
import { useMemo } from 'react'
import { useTripStore } from '../store/tripStore'
import type { RouteSegment } from '../types'
import { rmpNotePeopleIds } from './notePeople'
import { carNumber, placeZone } from './printModel'
import { rmpRouteGroups, rmpStageUnresolved } from './routeGroups'
import { getMergedItems } from '../utils/dayMerge'
import { rmpRowEndUtc, rmpRowStartUtc, zoneFromText } from '@trek/shared'

const TOW = /\btow(ing|ed|s)?\b|\bhitch(ed|es|ing)?\b(?! lock)|\b(pick(s|ed|ing)? up|collect(s|ed|ing)?|fetch(es|ed|ing)?) (the |our |a )?([\w-]+ )?trailer\b|\b(on|onto) (the |our |a |his |her |their )?([\w-]+'s |[\w-]+s' )?(open |enclosed |race |car )?trailer\b|\b(depart|leav|head|tow|driv|go|goes|going|arriv|come|bring)\w*\b[^.;]*\bwith (the |our |a )?([\w-]+'s |[\w-]+s' )?(open |enclosed |race |car |[\w-]+ and (the )?)?trailer\b|\b(hook(ed|s|ing)? up|coupl(e|ed|es|ing))\b[^.;]*\btrailer\b|\btrailer\b[^.;]*\b(hooked( up)?|coupled)\b|\b(depart|leav|head|tow|driv)\w*\b[^.;]*\b[\w-]+ and (the |a )?trailer\b|\b[\w-]+ and (the |a )?trailer (leave|depart|head|to)\b/i
// "Drive 717 over, no trailer" is not towing (Panel FT2 R5, Sol); "trailer on the side lot" parks it (FT3 R1, Opus).
const UNTOW = /\bno trailer\b|\bwithout (the |a )?trailer\b|\btrailer stays\b|\bunhitch|\bdrop(ped|s)? (off )?(the )?trailer|\btrailer (parked|dropped|off)|\bpark(ed|s|ing)? (the )?([\w-]+ and (the )?)?trailer\b|\bleav(e|es|ing) (the )?([\w-]+ and (the )?)?trailer (at|in|on|by|behind)\b|\btrailer parking\b|\btrailer\b[^.]*\bpark it\b|\b(move|put) (the )?trailer (to|in|into) /i
// A trailer left on a lot is parked, unless the same row tows or hitches (Panel FT3 R2, Opus R2-1).
const PARK = /\btrailer (on|in|at|by|beside|behind) (the |a )?[^.;]*?\b(lot|yard|pole|bay)\b|\bhitch lock\b/i
// The rally car leaving under its own power ends the tow for its people, unless the row tows (Panel FT3 R7, Opus R7-1).
const OWN_SRC = String.raw`\b(drive|drives|driving) (the )?(rally |race )?car\b(?![^.;]*\btrailer)|\b{car} (leaves|drives|departs)\b(?![^.;]*\btrailer)|\bdrive {car}\b(?![^.;]*\btrailer)`
/** The own-power rule for a plan's car number ("· Car 141" in its title); without one, no number matches (Opus R9-3: "Ram 2500 leaves"). */
const ownRe = (car: string | null) => new RegExp(OWN_SRC.replace(/\{car\}/g, car ? car.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : String.raw`(?!x)x`), 'i')
export const RMP_TOW_FACTOR = 1.25

type Any = Record<string, any>
const minutes = (t?: string | null) => { const m = /(\d{1,2}):(\d{2})/.exec(t || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null }
const rally = (m: number) => (m < 240 ? m + 1440 : m)
/** A row's words without its people suffix: "[Tow crew]" names people, it doesn't tow (Panel FT2 R5, Opus). */
export const rmpTowText = (t: string) => t.replace(/\s*\[[^\]]*\]\s*$/, '')

/** Which stops (assignment ids) are left while towing, for the people on them. */
export function rmpTowingStops(days: Any[], assignments: Record<string, Any[]>, dayNotes: Record<string, Any[]>, car: string | null = null): Set<number> {
  const out = new Set<number>()
  const own = ownRe(car)
  // Marks carried from earlier days count from before the day starts (-1).
  let carried: { t: number; on: boolean; who: Set<number> }[] = []
  const sorted = [...days].sort((a, b) => (a.day_number ?? 0) - (b.day_number ?? 0))
  for (const d of sorted) {
    const rows: { t: number; text: string; who: Set<number>; id?: number }[] = []
    for (const a of assignments[String(d.id)] || []) {
      const t = minutes(a.assignment_time || a.place?.place_time)
      if (t != null) rows.push({ t: rally(t), text: rmpTowText(String(a.notes || '')), who: new Set((a.participants || []).map((p: Any) => p.user_id)), id: a.id })
    }
    for (const n of dayNotes[String(d.id)] || []) {
      const t = minutes(n.time)
      if (t != null && !String(n.text || '').startsWith('⚙')) rows.push({ t: rally(t), text: rmpTowText(String(n.text || '')), who: new Set(rmpNotePeopleIds(n)) })
    }
    rows.sort((x, y) => x.t - y.t)
    // Dropping wins; then towing words ("hitch", "tow", "pick up the trailer", "on Andrew's trailer"); a trailer
    // merely left on a lot parks it. A bare mention ("unloaded beside the trailer") changes nothing (Opus R2-1).
    const marks = [...carried.map(m => ({ ...m, t: -1 }))]
    for (const r of rows) {
      if (UNTOW.test(r.text)) marks.push({ t: r.t, on: false, who: r.who })
      else if (TOW.test(r.text)) marks.push({ t: r.t, on: true, who: r.who })
      else if (own.test(r.text) || PARK.test(r.text)) marks.push({ t: r.t, on: false, who: r.who })
    }
    const shares = (a: Set<number>, b: Set<number>) => !a.size || !b.size || [...a].some(w => b.has(w))
    const stateAt = (t: number, who: Set<number>) => {
      let state = false
      for (const m of marks) if (m.t <= t && shares(m.who, who)) state = m.on
      return state
    }
    // A leg tows when the trailer is on just before it arrives: a row partway through ("the trailer stays at
    // service") counts (Panel FT3 R3, Opus R3-1). Read at the leg's own stop when there is no next stop.
    for (const r of rows) {
      if (r.id == null) continue
      const next = rows.find(q => q.id != null && q.t > r.t && shares(q.who, r.who))
      if (stateAt(next ? next.t - 0.5 : r.t, r.who)) out.add(r.id)
    }
    carried = marks
  }
  return out
}

/** For each stop, the minutes the plan leaves to drive to the next routed stop of that day: the next stop's start
 *  minus this stop's end (or start). Missing when either has no time. The chip compares the drive with it, so a
 *  row the tow can't reach in time shows (field test 4, F1: 15 travel rows were short of the chips' drive times). */
// A row or note that says the crew sets off: "Leave PDX in the rental 10:45", "Depart Marquette towing", "03:15 +1 Leave
// for PDX". The drive then starts at its time, not at the stop before it (P5 R4, Fable F1: fill's TOO TIGHT legs).
const LEAVE = /^\s*(?:\d{1,2}:\d{2}\s*(?:\+1\s*)?)?(?:⚙\s*)?(?:leave|depart|set off|head (?:out|off|to|for)|drive (?:to|out))\b/i
const noteText = (n: Any) => String(n?.text ?? n?.title ?? n?.content ?? '')

/** The latest "Leave …" note of a day between two rally minutes, for these people (or nobody in particular). */
function leaveNoteAt(notes: Any[], from: number, until: number, who: number[]): number | null {
  let best: number | null = null
  for (const n of notes) {
    const m = minutes(String(n?.time || '')); if (m == null) continue
    const t = rally(m)
    if (t < from || t >= until || !LEAVE.test(noteText(n))) continue
    const ids = rmpNotePeopleIds(n)
    if (ids.length && who.length && !ids.some(id => who.includes(id))) continue
    if (best == null || t > best) best = t
  }
  return best
}

/** For each plan day, the minutes between the night before's last "+1" departure ("03:15 +1 Leave for PDX" on Sunday's
 *  list) and the day's first timed stop (PDX 04:00 Monday): the morning hotel leg's chip compares its drive with it
 *  (P5 R4, Fable F1). Missing without such a departure. */
export function rmpMorningSlack(days: Any[], assignments: Record<string, Any[]>, dayNotes: Record<string, Any[]> = {}): Map<number, number> {
  const out = new Map<number, number>()
  const byDate = new Map(days.filter(d => d.date).map(d => [String(d.date), d]))
  for (const d of days) {
    if (!d.date) continue
    const prevDate = new Date(`${d.date}T12:00:00Z`); prevDate.setUTCDate(prevDate.getUTCDate() - 1)
    const p = byDate.get(prevDate.toISOString().slice(0, 10)); if (!p) continue
    const after = (t: string | null | undefined) => { const m = minutes(t); return m != null && m < 240 ? m + 1440 : null }
    // Departures and first stops paired by people, as rmpLegSlack pairs rows: two groups leaving at night never lend each
    // other a departure (P5 R5, Fable F5). A departure or stop for nobody in particular pairs with anyone.
    const deps = [
      ...(dayNotes[String(p.id)] || []).filter(n => LEAVE.test(noteText(n))).map(n => ({ t: after(n.time), who: rmpNotePeopleIds(n) })),
      ...(assignments[String(p.id)] || []).filter(a => LEAVE.test(String(a.notes || ''))).map(a => ({ t: after(a.assignment_time || a.place?.place_time), who: ((a.participants || []) as Any[]).map(q => Number(q.user_id)) })),
    ].filter((x): x is { t: number; who: number[] } => x.t != null)
    if (!deps.length) continue
    const first = (assignments[String(d.id)] || []).filter(a => !a.route_excluded && a.place?.lat != null)
      .map(a => ({ t: minutes(a.assignment_time || a.place?.place_time), who: ((a.participants || []) as Any[]).map(q => Number(q.user_id)) }))
      .filter((x): x is { t: number; who: number[] } => x.t != null && x.t < 600)
    const overlap = (a: number[], b: number[]) => !a.length || !b.length || a.some(u => b.includes(u))
    const slacks = first.flatMap(f => deps.filter(dep => overlap(dep.who, f.who)).map(dep => f.t + 1440 - dep.t))
    if (!slacks.length) continue
    const slack = Math.min(...slacks)
    if (slack > 0) out.set(Number(d.id), slack)
  }
  return out
}

// Keyed by the origin row's id (the first leg out of it, as before) AND by edge "from>to" for every leg, so a row two
// groups share gets each leg's own slack (P6 R2, Opus M1).
export function rmpLegSlack(days: Any[], assignments: Record<string, Any[]>, dayNotes: Record<string, Any[]> = {}): Map<number | string, number> {
  const out = new Map<number | string, number>()
  const setBoth = (x: Any, y: Any, v: number) => { out.set(`${x.id}>${y.id}`, v); if (!out.has(x.id)) out.set(x.id, v) }
  for (const d of days) {
    // The rows in the order the day shows and routes them (dayMerge), paired as the map pairs them: within each group's
    // own path (rmpRouteGroups). The stored order_index can differ after a time is saved (Panel FT3 R10, Sol: the chip
    // under 01:45 described no leg the map drew).
    const shown = getMergedItems({ dayAssignments: (assignments[String(d.id)] || []).filter(a => !a.route_excluded), dayNotes: [], dayTransports: [], dayId: d.id })
      .filter(i => i.type === 'place' && i.data?.place?.lat != null && i.data?.place?.lng != null).map(i => i.data as Any)
      .map(a => ({ kind: 'place', who: (a.participants || []).map((p: Any) => p.user_id) as number[], a, t: minutes(a.assignment_time || a.place?.place_time), e: minutes(a.assignment_end_time || a.place?.end_time) }))
    const pairs: [typeof shown[number], typeof shown[number]][] = []
    for (const g of rmpRouteGroups(shown)) for (let i = 0; i + 1 < g.length; i++) pairs.push([g[i], g[i + 1]])
    for (const [x, y] of pairs) {
      if (out.has(`${x.a.id}>${y.a.id}`)) continue
      if (x.t == null || y.t == null) continue
      // Only between rows of the same people (or with nobody on them): the drivers leaving HQ and the chief's row at
      // the Manoir are not one drive (Panel FT3 R2, Opus R2-3).
      const wx = (x.a.participants || []).map((p: Any) => p.user_id), wy = new Set((y.a.participants || []).map((p: Any) => p.user_id))
      // Marked NaN, so the chip says so instead of showing a drive nobody makes (field test 5, B8: "31 h 50 min ·
      // 1743.9 mi" between the flyers' airport row and the tow crew's Boise row).
      if (wx.length && wy.size && !wx.some((u: number) => wy.has(u))) { setBoth(x.a, y.a, NaN); continue }
      const from = rally(x.e != null && rally(x.e) >= rally(x.t) ? x.e : x.t)
      // Real minutes, not wall clocks: 08:00 Chicago to 09:20 Detroit is 20 minutes (Panel FT3 R1, Sol). Each end
      // on its venue's own clock for that date; unknown zones count as the same.
      // Each end on its own zone at its own dated clock (a night across the clock change; Panel FT3 R2, Astra); an end
      // whose zone isn't known takes the other end's.
      // A zone written in the row wins, as on paper and in the feed (Panel FT3 R3, Sol).
      const own = (a: Any) => zoneFromText(String(a.notes || '')) ?? placeZone(a.place)
      const zx = own(x.a) ?? own(y.a), zy = own(y.a) ?? zx
      if (!d.date) { setBoth(x.a, y.a, rally(y.t) - from); continue }
      // Each end as an instant: on the fall-back night a written "(CST)" picks its 01:10, an untagged clock the first
      // one, as the calendar does (shared rmpRowStartUtc; Panel FT3 R8, Sol).
      const inst = (a: Any, rm: number, zone: string | null) => {
        const day = new Date(`${d.date}T12:00:00Z`); if (rm >= 1440) day.setUTCDate(day.getUTCDate() + 1)
        const date = day.toISOString().slice(0, 10), m = ((rm % 1440) + 1440) % 1440
        const hhmm = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
        const u = rmpRowStartUtc(date, hhmm, zone, String(a.notes || ''))
        return u != null ? u / 60000 : Date.parse(`${date}T00:00:00Z`) / 60000 + m - zoneOffsetMin(zone, d.date, rm)
      }
      // The origin's end as the feed reads it: its clock's first instant after the start, with a written end tag
      // (shared rmpRowEndUtc), so a service ending at the second 01:10 leaves from 07:10Z (Panel FT3 R9, Sol).
      // A "Leave …" note between the two rows: the drive starts then (P5 R4, Fable F1).
      const leaveNote = leaveNoteAt(dayNotes[String(d.id)] || [], from, rally(y.t), wx)
      let leave = inst(x.a, leaveNote ?? from, zx)
      // An end clock equal to the start is no stay ("13:47–13:47"): the drive leaves at the start, not a day later (P6 R2).
      if (leaveNote == null && x.e != null && rally(x.e) !== rally(x.t) && zx) {
        const s = inst(x.a, rally(x.t), zx), sd = new Date(`${d.date}T12:00:00Z`); if (rally(x.t) >= 1440) sd.setUTCDate(sd.getUTCDate() + 1)
        const em = ((x.e % 1440) + 1440) % 1440
        leave = rmpRowEndUtc(s * 60000, `${String(Math.floor(em / 60)).padStart(2, '0')}:${String(em % 60).padStart(2, '0')}`, zx, sd.toISOString().slice(0, 10), String(x.a.notes || '')) / 60000
      }
      setBoth(x.a, y.a, Math.round(inst(y.a, rally(y.t), zy) - leave))
    }
  }
  return out
}

/** A zone's offset from UTC in minutes at a rally-day clock on a date (1440+ is after midnight, the next civil
 *  date); Chicago in November: -360. 0 when unknown. */
export function zoneOffsetMin(zone: string | null | undefined, date: string, minute = 720): number {
  if (!zone) return 0
  const at = (ms: number) => {
    try {
      const n = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
        .formatToParts(new Date(ms)).find(x => x.type === 'timeZoneName')?.value || ''
      const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(n)
      return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0)) : 0
    } catch { return 0 }
  }
  const local = Date.parse(`${date}T00:00:00Z`) + minute * 60000
  if (Number.isNaN(local)) return 0
  const guess = at(local)
  return at(local - guess * 60000)
}

export function useRmpLegSlack(): Map<number | string, number> {
  const days = useTripStore(s => s.days)
  const assignments = useTripStore(s => s.assignments)
  const dayNotes = useTripStore(s => s.dayNotes)
  return useMemo(() => rmpLegSlack(days as Any[], assignments as Any, dayNotes as Any), [days, assignments, dayNotes])
}

export function useRmpMorningSlack(): Map<number, number> {
  const days = useTripStore(s => s.days)
  const assignments = useTripStore(s => s.assignments)
  const dayNotes = useTripStore(s => s.dayNotes)
  return useMemo(() => rmpMorningSlack(days as Any[], assignments as Any, dayNotes as Any), [days, assignments, dayNotes])
}

export function useRmpTowing(): Set<number> {
  const days = useTripStore(s => s.days)
  const assignments = useTripStore(s => s.assignments)
  const dayNotes = useTripStore(s => s.dayNotes)
  const title = useTripStore(s => s.trip?.title)
  const car = carNumber(title ?? undefined)
  return useMemo(() => rmpTowingStops(days as Any[], assignments as Any, dayNotes as Any, car), [days, assignments, dayNotes, car])
}

const hm = (sec: number) => { const m = Math.round(sec / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m} min` }

/** A drive leg out of a stop left while towing: the time ×1.25, marked "towing". With the minutes the plan leaves
 *  for the leg, a drive that doesn't fit says so ("⚠ 40 min short"). Other legs unchanged. */
export function rmpTowSeg(seg: RouteSegment, towing: boolean | undefined, slackMin?: number, legRows?: { from?: number | null; to?: number | null }): RouteSegment {
  if (seg && slackMin != null && Number.isNaN(slackMin)) {
    // Two groups' rows next to each other: not a drive anyone makes (field test 5, B8). The phone hides a leg under 50 m.
    return { ...seg, distance: 0, durationText: '', drivingText: '', distanceText: '', noteText: 'another group: not one drive' }
  }
  if (!seg || seg.mode === 'walking' || !(seg.duration > 0)) return seg
  const sec = seg.duration * (towing ? RMP_TOW_FACTOR : 1)
  // A leg to or from a stage venue goes to its line's start or leaves its finish (routeGroups rmpStageLeg, P5 R3 Fable
  // F4). Where the line can't be used (a pin two tracked venues share, a line saved reversed) the leg runs via the pin:
  // an estimate, and the chip says so (P5 R4, Sol 3).
  // The leg's own rows (assignment ids) settle which venue's line counts at a shared pin, as the route did (P5 R5, Opus M-1).
  const state = useTripStore.getState() as Any
  const places = (state.places || []) as Any[]
  const placeOf = (aid?: number | null): number | null => {
    if (aid == null) return null
    const a = (Object.values(state.assignments || {}) as Any[][]).flat().find(x => Number(x?.id) === Number(aid))
    return a ? (a.place_id ?? a.place?.id ?? null) : null
  }
  const pt = (c?: [number, number]) => (c ? { lat: c[0], lng: c[1] } : null)
  const estimate = rmpStageUnresolved(pt(seg.from), places, placeOf(legRows?.from)) || rmpStageUnresolved(pt(seg.to), places, placeOf(legRows?.to))
  const notes = [seg.noteText, towing ? 'towing' : null, estimate ? 'est. via stage pin' : null]
  // Negative slack (the first row ends after the next one starts) is short by the drive and the overlap (Astra).
  const short = slackMin != null ? Math.round(sec / 60) - slackMin : 0
  // Any shortfall, as fill and check report it ("49 min, the plan leaves 45"; P5 R3, Fable F7).
  if (short > 0) notes.push(`⚠ ${hm(short * 60)} short`)
  if (!towing && short <= 0 && !estimate) return seg
  const text = hm(sec)
  return { ...seg, durationText: text, drivingText: text, noteText: notes.filter(Boolean).join(' · ') }
}
