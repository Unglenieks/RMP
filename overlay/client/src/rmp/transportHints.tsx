// RMP (P7 R2): the transport forms' rally-night line under a clock and the "still needed" line by Add (rmp/transportDates).
import { rmpNightHint } from './transportDates'
import { useTripStore } from '../store/tripStore'
import { rmpLegRowsCivil } from './dayZones'
import { zoneShort } from './printModel'

type DayLike = { id: number; date?: string | null }

/** "+1 · Mon, Nov 9 · on Sun, Nov 8's sheet (rally night)" under a 00:00–03:59 clock; nothing otherwise. */
export function RmpNightHint({ days, dayId, time, date, className }: { days: readonly DayLike[]; dayId: string | number | null | undefined; time: string | null | undefined; date?: string | null; className?: string }) {
  const hint = rmpNightHint(days, dayId, time, date)
  return hint ? <div data-rmp-night className={className ?? 'mt-1 text-[11px] text-content-faint'}>{hint}</div> : null
}

/** A clock, or "start → end", with each end's zone tag and "+1" in its own span (rmpDetailClockTags; P7 R2, Opus 1): the
 *  text of the clocks stays what it was, the tags sit beside them. */
export function RmpTaggedClocks({ text, tags, className = 'text-content-faint' }: { text: string; tags: { dep: string; arr: string }; className?: string }) {
  const [start, end] = text.split(' → ')
  const tag = (s: string) => (s ? <span data-rmp-zone className={className}>{s}</span> : null)
  return end === undefined ? <>{start}{tag(tags.dep)}</> : <>{start}{tag(tags.dep)}{' → '}{end}{tag(tags.arr)}</>
}

/** RMP (P8 R1, Opus 4): the clock(s) beside an airport in a Flight's route list on the desktop booking detail: the first
 *  airport's departure, the last's arrival, a stop's arrival and departure ("arr 01:05 +1 CT · dep 02:10 +1 CT"), each with
 *  its zone and "+1" after the day it is filed on, read by THE civil-leg reader. Null when the flight has no legs. */
export function RmpRouteClock({ r, index, count, fmt }: { r: Record<string, unknown>; index: number; count: number; fmt: (hhmm: string) => string }) {
  const days = (useTripStore.getState().days || []) as { id: number; date?: string | null }[]
  const legs = rmpLegRowsCivil(r, days)
  if (!legs || legs.length !== count - 1) return null
  const filed = days.find(d => d.id === Number(r.day_id))?.date ?? null
  const one = (e: { date: string; time: string; zone: string | null } | null | undefined) => {
    if (!e) return ''
    const z = e.zone ? zoneShort(e.zone, e.date) : ''
    return [fmt(e.time), filed && e.date > filed ? '+1' : '', z].filter(Boolean).join(' ')
  }
  const arr = index > 0 ? one(legs[index - 1].arr) : '', dep = index < count - 1 ? one(legs[index].dep) : ''
  return <>{arr && dep ? `arr ${arr} · dep ${dep}` : arr || dep}</>
}
