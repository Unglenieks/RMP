// RMP: the printout's time cell. On the night the clocks go back, each clock carries the occurrence it means: the one
// the row writes ("01:10 (CST)"), else the first, as the calendar feed exports it ("0150 +1 CDT"); a range naming a tag
// at each end prints each after its own clock ("0130 +1 EDT–0115 EST") (Panel FT3 R6–R9, Sol, Astra, Opus).
// Elsewhere a row outside the plan's zone shows its zone ("1600 ET").
import { rmpRowStartUtc, rmpWallOffsets } from '@trek/shared'
import { hhmm, isNextDay, zoneShort } from './printModel'

type CellRow = { time: string | null; end?: string | null; zone?: string | null; zoneText?: string; what: string }
/** A piece of the time cell: plain text, or a zone tag (printed smaller). */
export type CellPart = { text: string; tz?: boolean }

const TAGS = /\b(EDT|EST|CDT|CST|MDT|MST|PDT|PST|AKDT|AKST)\b/g
const writtenTags = (r: CellRow) => [...(r.zoneText ?? r.what).matchAll(TAGS)].map(m => m[1])
const nextDate = (d: string) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10) }

/** The occurrence an untagged clock in the repeated hour resolves to in the row's zone, or ''. */
function resolvedTag(r: CellRow, date: string): string {
  const hm = hhmm(r.time).replace(/^(\d\d)(\d\d)$/, '$1:$2')
  if (!r.zone || !/^\d\d:\d\d$/.test(hm)) return ''
  const civil = isNextDay(r.time) ? nextDate(date) : date
  if (rmpWallOffsets(r.zone, civil, hm).length < 2) return ''
  const at = rmpRowStartUtc(civil, hm, r.zone, r.zoneText ?? r.what)
  if (at == null) return ''
  try { return new Intl.DateTimeFormat('en-US', { timeZone: r.zone, timeZoneName: 'short' }).formatToParts(new Date(at)).find(x => x.type === 'timeZoneName')?.value || '' } catch { return '' }
}

/** The time cell of a print row on a day (`fallBack`: the night the clocks go back, or a day naming both tags). */
export function rmpTimeCell(r: CellRow, date: string, fallBack: boolean, eventZone: string | null): CellPart[] {
  if (!r.time) return []
  const parts: CellPart[] = [{ text: hhmm(r.time) + (isNextDay(r.time) ? ' +1' : '') }]
  const w = writtenTags(r)
  if (fallBack && r.end && w.length > 1 && w[0] !== w[1]) {
    return [...parts, { text: ` ${w[0]}`, tz: true }, { text: `–${hhmm(r.end)}` }, { text: ` ${w[w.length - 1]}`, tz: true }]
  }
  if (r.end) parts.push({ text: `–${hhmm(r.end)}` })
  const tag = fallBack ? (w[0] || resolvedTag(r, date)) : ''
  if (tag) parts.push({ text: ` ${tag}`, tz: true })
  else if (r.zone && (!eventZone || zoneShort(r.zone, date) !== zoneShort(eventZone, date))) parts.push({ text: ` ${zoneShort(r.zone, date)}`, tz: true })
  return parts
}
