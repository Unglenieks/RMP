// RMP: the zone tag beside a clock on screen (planner, phone timeline, share page), as on paper and in the calendar:
// which of the two 01:xx a row means on the night the clocks go back (Panel FT3 R9, Sol), or the row's zone on a day
// whose rows span zones (field test 5, B9). The day's order (dayMerge chronoKeyOf) already resolves every row's zone
// and instant; it records the tag here by assignment and note id, and the row renderers read it without needing the
// day passed down.
const tags = { a: new Map<number, string>(), n: new Map<number, string>() }

/** Record (or clear, with '') a row's occurrence tag. */
export function rmpSetOccurrence(kind: 'a' | 'n', id: number | null | undefined, tag: string): void {
  if (id == null) return
  if (tag) tags[kind].set(id, tag)
  else tags[kind].delete(id)
}

/** " CDT" / " CST" for a row in the repeated hour, else ''. `a`: an assignment (place row), `n`: a day note. */
export function rmpOcc(kind: 'a' | 'n', id: number | null | undefined): string {
  const t = id == null ? undefined : tags[kind].get(id)
  return t ? ` ${t}` : ''
}
