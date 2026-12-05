// RMP: towing on the planner's drive chips. TREK times each leg as a car; a crew towing a trailer is slower
// (fill uses ×1.25 for its "Leave for … · towing" rows). The tow state is read from the rows as fill reads it
// (tools/fill-rules.json, keep the two in step): on from a row that tows or hitches, off at one that drops the
// trailer, for that row's people (a row with nobody on it: everyone), carried over to the next day.
// Panel FT2 R2–R4: the chips showed 4 h 34 where the plan's towing row said 5 h 45.
import { useMemo } from 'react'
import { useTripStore } from '../store/tripStore'
import type { RouteSegment } from '../types'
import { rmpNotePeopleIds } from './notePeople'

const TOW = /\btow(ing)?\b|\btrailer\b|\bhitch(ed|es|ing)?\b/i
// "Drive 717 over, no trailer" is not towing (Panel FT2 R5, Sol).
const UNTOW = /\bno trailer\b|\bwithout (the |a )?trailer\b|\btrailer stays\b|\bunhitch|\bdrop(ped|s)? (off )?(the )?trailer|\btrailer (parked|dropped|off)|\bpark(ed|s)? (the )?trailer|\btrailer parking\b|\btrailer\b[^.]*\bpark it\b|\b(move|put) (the )?trailer (to|in|into) /i
export const RMP_TOW_FACTOR = 1.25

type Any = Record<string, any>
const minutes = (t?: string | null) => { const m = /(\d{1,2}):(\d{2})/.exec(t || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null }
const rally = (m: number) => (m < 240 ? m + 1440 : m)
/** A row's words without its people suffix: "[Tow crew]" names people, it doesn't tow (Panel FT2 R5, Opus). */
export const rmpTowText = (t: string) => t.replace(/\s*\[[^\]]*\]\s*$/, '')

/** Which stops (assignment ids) are left while towing, for the people on them. */
export function rmpTowingStops(days: Any[], assignments: Record<string, Any[]>, dayNotes: Record<string, Any[]>): Set<number> {
  const out = new Set<number>()
  let marks: { on: boolean; who: Set<number> }[] = []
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
    for (const r of rows) {
      if (UNTOW.test(r.text)) marks = [...marks, { on: false, who: r.who }]
      else if (TOW.test(r.text)) marks = [...marks, { on: true, who: r.who }]
      if (r.id != null) {
        let state = false
        for (const m of marks) if (!m.who.size || !r.who.size || [...m.who].some(w => r.who.has(w))) state = m.on
        if (state) out.add(r.id)
      }
    }
  }
  return out
}

export function useRmpTowing(): Set<number> {
  const days = useTripStore(s => s.days)
  const assignments = useTripStore(s => s.assignments)
  const dayNotes = useTripStore(s => s.dayNotes)
  return useMemo(() => rmpTowingStops(days as Any[], assignments as Any, dayNotes as Any), [days, assignments, dayNotes])
}

const hm = (sec: number) => { const m = Math.round(sec / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m} min` }

/** A drive leg out of a stop left while towing: the time ×1.25, marked "towing". Other legs unchanged. */
export function rmpTowSeg(seg: RouteSegment, towing: boolean | undefined): RouteSegment {
  if (!towing || !seg || seg.mode === 'walking' || !(seg.duration > 0)) return seg
  const text = hm(seg.duration * RMP_TOW_FACTOR)
  return { ...seg, durationText: text, drivingText: text, noteText: seg.noteText ? `${seg.noteText} · towing` : 'towing' }
}
