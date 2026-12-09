// RMP (P7 R2): the transport forms' rally-night line under a clock and the "still needed" line by Add (rmp/transportDates).
import { rmpNightHint } from './transportDates'

type DayLike = { id: number; date?: string | null }

/** "+1 · Mon, Nov 9 · on Sun, Nov 8's sheet (rally night)" under a 00:00–03:59 clock; nothing otherwise. */
export function RmpNightHint({ days, dayId, time, className }: { days: readonly DayLike[]; dayId: string | number | null | undefined; time: string | null | undefined; className?: string }) {
  const hint = rmpNightHint(days, dayId, time)
  return hint ? <div data-rmp-night className={className ?? 'mt-1 text-[11px] text-content-faint'}>{hint}</div> : null
}

/** A clock, or "start → end", with each end's zone tag and "+1" in its own span (rmpDetailClockTags; P7 R2, Opus 1): the
 *  text of the clocks stays what it was, the tags sit beside them. */
export function RmpTaggedClocks({ text, tags, className = 'text-content-faint' }: { text: string; tags: { dep: string; arr: string }; className?: string }) {
  const [start, end] = text.split(' → ')
  const tag = (s: string) => (s ? <span data-rmp-zone className={className}>{s}</span> : null)
  return end === undefined ? <>{start}{tag(tags.dep)}</> : <>{start}{tag(tags.dep)}{' → '}{end}{tag(tags.arr)}</>
}
