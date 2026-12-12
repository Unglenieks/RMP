// RMP: the printout's time cell. On the night the clocks go back, each clock carries the occurrence it means: the one
// the row writes ("01:10 (CST)"), else the first, as the calendar feed exports it ("0150 +1 CDT"); a range naming a tag
// at each end prints each after its own clock ("0130 +1 EDT–0115 EST") (Panel FT3 R6–R9, Sol, Astra, Opus).
// Elsewhere a row outside the plan's zone shows its zone ("1600 ET").
import { rmpOccurrenceTag, rmpRowEndUtc, rmpRowStartUtc, rmpWallOffsets } from '@trek/shared'
import { hhmm, isNextDay, zoneShort } from './printModel'

type CellRow = { time: string | null; end?: string | null; zone?: string | null; zoneText?: string; what: string; endZone?: string | null; nextDay?: boolean; endNextDay?: boolean; mixedZones?: string[]; endUnknown?: boolean; resEnd?: boolean; conflict?: string }
/** A piece of the time cell: plain text, or a zone tag (printed smaller). */
export type CellPart = { text: string; tz?: boolean }

const TAGS = /\b(EDT|EST|CDT|CST|MDT|MST|PDT|PST|AKDT|AKST)\b/g
const writtenTags = (r: CellRow) => [...(r.zoneText ?? r.what).matchAll(TAGS)].map(m => m[1])
const nextDate = (d: string) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10) }

/** The occurrence an untagged clock in the repeated hour resolves to in the row's zone, or ''. */
function resolvedTag(r: CellRow, date: string): string {
  const hm = hhmm(r.time).replace(/^(\d\d)(\d\d)$/, '$1:$2')
  return rmpOccurrenceTag((r.nextDay ?? isNextDay(r.time)) ? nextDate(date) : date, hm, r.zone, r.zoneText ?? r.what)
}

const shortAt = (zone: string, ms: number) => {
  try { return new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' }).formatToParts(new Date(ms)).find(x => x.type === 'timeZoneName')?.value || '' } catch { return '' }
}
const colon = (t: string | null | undefined) => hhmm(t).replace(/^(\d\d)(\d\d)$/, '$1:$2')

/** The start and end abbreviations of a range when either clock is in the repeated hour, else null. */
export function rmpRangeTags(r: CellRow, date: string): [string, string] | null {
  const zone = r.zone as string, text = r.zoneText ?? r.what
  const sd = (r.nextDay ?? isNextDay(r.time)) ? nextDate(date) : date, s = colon(r.time)
  const ed = (r.endNextDay ?? isNextDay(r.end)) ? nextDate(date) : date, e = colon(r.end)
  if (!/^\d\d:\d\d$/.test(s) || !/^\d\d:\d\d$/.test(e)) return null
  if (rmpWallOffsets(zone, sd, s).length < 2 && rmpWallOffsets(zone, ed, e).length < 2) return null
  const offs = rmpWallOffsets(zone, sd, s)
  const start = rmpRowStartUtc(sd, s, zone, text) ?? (offs.length ? Date.parse(`${sd}T${s}:00Z`) - offs[0] * 60000 : null)
  if (start == null) return null
  return [shortAt(zone, start), shortAt(zone, rmpRowEndUtc(start, e, zone, sd, text))]
}

/** The time cell of a print row on a day (`fallBack`: the night the clocks go back, or a day naming both tags). */
/** " +1" after an end clock on the night after the plan day, as the start clock carries it and the share page writes it
 *  ("0320 +1–0350 +1"; P6 R3, Fable F5). */
// A range whose end falls after midnight carries +1 on its end clock when its start doesn't already say so (P6 R3, Fable F5):
// "2330–0115 +1"; a wake row "0245 +1–0315" says it once.
// P9 R2 (Opus 5): both clocks of a range inside the rally night carry it ("0100 +1–0345 +1"), as the share page, the
// popover and the planner write them; it was said once and read as a return on the night's own date.
const endPlusOne = (r: CellRow): string => ((r.endNextDay ?? isNextDay(r.end)) ? ' +1' : '')

export function rmpTimeCell(r: CellRow, date: string, fallBack: boolean, eventZone: string | null): CellPart[] {
  if (!r.time) return []
  const parts: CellPart[] = [{ text: hhmm(r.time) + ((r.nextDay ?? isNextDay(r.time)) ? ' +1' : '') }]
  // The row's time is none of the clocks its text writes: no zone can be trusted; the description says what to fix (P6 R1, Sol 2).
  if (r.conflict) {
    if (r.end) parts.push({ text: `–${hhmm(r.end)}${endPlusOne(r)}` })
    return [...parts, { text: ' ⚠', tz: true }]
  }
  // People in two zones on one row: both, so the crew sees the clock is ambiguous (P5 R1, Sol).
  if (r.mixedZones && r.mixedZones.length > 1) {
    if (r.end) parts.push({ text: `–${hhmm(r.end)}${endPlusOne(r)}` })
    return [...parts, { text: ` ${[...new Set(r.mixedZones.map(z => zoneShort(z, date)))].join('/')}`, tz: true }]
  }
  // A flight whose arrival zone isn't known: its start's zone, then "?" (P5 R3, Opus R3-1).
  if (r.endUnknown) {
    if (r.resEnd) return [...parts, { text: ' ?', tz: true }]
    return [...parts, ...(r.zone ? [{ text: ` ${zoneShort(r.zone, date)}`, tz: true }] : []), ...(r.end ? [{ text: `–${hhmm(r.end)}${endPlusOne(r)}` }, { text: ' ?', tz: true }] : [])]
  }
  // A booking between zones (a flight MQT → MSP): each clock in its own zone, "0600 ET–0625 CT".
  if (r.end && r.zone && r.endZone && r.endZone !== r.zone) {
    return [...parts, { text: ` ${zoneShort(r.zone, date)}`, tz: true }, { text: `–${hhmm(r.end)}${endPlusOne(r)}` }, { text: ` ${zoneShort(r.endZone, date)}`, tz: true }]
  }
  const w = writtenTags(r)
  if (fallBack && r.end && w.length > 1 && w[0] !== w[1]) {
    return [...parts, { text: ` ${w[0]}`, tz: true }, { text: `–${hhmm(r.end)}${endPlusOne(r)}` }, { text: ` ${w[w.length - 1]}`, tz: true }]
  }
  // A range on that night whose start or end is in the repeated hour: each clock with its own occurrence, the end as
  // the feed ends it (rmpRowEndUtc): "0150 +1 CDT–0110 CST", "0130 +1 CDT–0215 CST" (Panel FT3 R9, Opus R9-1).
  if (fallBack && r.end && r.zone) {
    const ends = rmpRangeTags(r, date)
    if (ends) return [...parts, { text: ` ${ends[0]}`, tz: true }, { text: `–${hhmm(r.end)}${endPlusOne(r)}` }, { text: ` ${ends[1]}`, tz: true }]
  }
  if (r.end) parts.push({ text: `–${hhmm(r.end)}${endPlusOne(r)}` })
  const tag = fallBack ? (w[0] || resolvedTag(r, date)) : ''
  if (tag) parts.push({ text: ` ${tag}`, tz: true })
  else if (r.zone && (!eventZone || zoneShort(r.zone, date) !== zoneShort(eventZone, date))) parts.push({ text: ` ${zoneShort(r.zone, date)}`, tz: true })
  return parts
}
