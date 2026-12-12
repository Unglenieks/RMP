/**
 * RMP: rally days run past midnight. A Friday plan ends with "00:45 crew arrives at
 * lodging, 01:00 bed", and those rows belong after 23:59 of Friday, not at the top.
 * Clock times before the cut-off sort as if they were on the next morning.
 * The value is idempotent: an already-shifted time (>= 24:00) is left alone.
 */
export const RMP_DAY_CUTOFF_MINUTES = 4 * 60;

export function rallyMinutes<T extends number | null | undefined>(minutes: T): T {
  if (typeof minutes === 'number' && minutes >= 0 && minutes < RMP_DAY_CUTOFF_MINUTES) {
    return (minutes + 24 * 60) as T;
  }
  return minutes;
}

/** "HH:MM" (or an ISO date-time) -> true when it falls in the after-midnight window. */
export function isAfterMidnight(time: string | null | undefined): boolean {
  if (!time) return false;
  const m = /(?:^|T)(\d{1,2}):(\d{2})/.exec(time);
  if (!m) return false;
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  return minutes < RMP_DAY_CUTOFF_MINUTES;
}

/** The leading clock of a note time that may carry detail ("00:25 Meet by trailer" → "00:25"),
 *  range-checked; null when there is no valid clock. Shared by the day order and the calendar. */
export function leadingClock(time: string | null | undefined): string | null {
  if (!time) return null;
  const m = /^\s*(\d{1,2}):(\d{2})\b/.exec(time);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

/** Minutes since midnight of an "HH:MM" (or ISO date-time) clock, in rally-day order; null when none. */
export function rallyClock(time: string | null | undefined): number | null {
  if (!time) return null;
  const m = /(?:^|T|\s)(\d{1,2}):(\d{2})/.exec(time);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return rallyMinutes(Number(m[1]) * 60 + Number(m[2]));
}

/**
 * RMP: crews write the zone of a time into the row when it isn't where the place is
 * ("UA 1823 ORD → SEA 08:30 (CT)", "Dinner at home 19:30 · Eastern time"). An explicit tag
 * wins over any guess; an IANA name ("America/Chicago") is taken as written.
 */
// An abbreviation counts only in brackets or right after a clock ("(CT)", "08:30 CT"): bare "MT tires",
// BC's "PST" sales tax or "ET Motorsport" are not zones. The names ("Central time") count anywhere.
// In brackets alone or last after a comma ("(ET)", "(ABE, ET)"; P7, Sol 1d), or right after a clock.
const abbr = (codes: string) => new RegExp(`\\((?:[^()]*,\\s*)?(?:${codes})\\)|\\d{1,2}:\\d{2}\\s*(?:${codes})\\b`)
// A zone name counts in brackets, alone or last after a comma ("(Central)", "(MSP, Central)"; field test 5, B2), never as
// a bare word ("Central Park").
const ZONE_TAGS: [RegExp, RegExp, string][] = [
  [abbr('ET|EST|EDT'), /\beastern time\b|\((?:[^()]*,\s*)?eastern\)/i, 'America/New_York'],
  [abbr('CT|CST|CDT'), /\bcentral time\b|\((?:[^()]*,\s*)?central\)/i, 'America/Chicago'],
  [abbr('MT|MST|MDT'), /\bmountain time\b|\((?:[^()]*,\s*)?mountain\)/i, 'America/Denver'],
  [abbr('PT|PST|PDT'), /\bpacific time\b|\((?:[^()]*,\s*)?pacific\)/i, 'America/Los_Angeles'],
  [abbr('AKT|AKST|AKDT'), /\balaska time\b|\((?:[^()]*,\s*)?alaska\)/i, 'America/Anchorage'],
];

export function zoneFromText(text: string | null | undefined): string | null {
  return zonesFromText(text)[0] ?? null
}

/**
 * The zone a place-less row happens in: the zone of the place row at or before it that day
 * (where the crew is), else the next place row after it. Stops are [rally minutes, zone].
 */
export function zoneAtTime(minutes: number | null, stops: [number, string | null][], date?: string | null): string | null {
  const known = stops.filter((s): s is [number, string] => s[1] != null).sort((a, b) => a[0] - b[0]);
  if (!known.length) return null;
  if (minutes == null) return known[0][1];
  if (date) {
    // RMP: with the day's date, by instant, not wall minutes: after a westbound flight (06:00 ET → 05:55 CT) a 06:05
    // reminder at the arrival airport is Central (P5 R3, Sol). The latest stop whose instant is at or before the row's,
    // reading the row's clock in that stop's zone.
    const off = (z: string) => rmpZoneOffsetMin(z, date)
    const byInstant = [...known].sort((a, b) => (a[0] - off(a[1])) - (b[0] - off(b[1])))
    for (let i = byInstant.length - 1; i >= 0; i--) {
      const [m, z] = byInstant[i]
      if (minutes - off(z) >= m - off(z)) return z
    }
    return byInstant[0][1]
  }
  const before = known.filter(s => s[0] <= minutes);
  return before.length ? before[before.length - 1][1] : known[0][1];
}

/** A zone's UTC offset in minutes at midday on a date (America/Chicago in November: -360); 0 when unknown. */
export function rmpZoneOffsetMin(zone: string, date: string): number {
  try {
    const n = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(new Date(`${date}T12:00:00Z`)).find(x => x.type === 'timeZoneName')?.value || ''
    const m = /GMT([+-]\d{1,2})(?::(\d{2}))?/.exec(n)
    return m ? Number(m[1]) * 60 + Math.sign(Number(m[1])) * Number(m[2] || 0) : 0
  } catch { return 0 }
}

/** Every zone written in a text, in order ("SEA 07:00 (PT) → MQT 18:05 (ET)" → [Los_Angeles, New_York]):
 *  a booking that names two takes the first for its start and the last for its end. */
export function zonesFromText(text: string | null | undefined): string[] {
  return zonesAt(text).map(f => f[1])
}

/** The zones a text writes with where each is written ([index, zone]), in text order. */
function zonesAt(text: string | null | undefined): [number, string][] {
  if (!text) return []
  const found: [number, string][] = []
  for (const [abbrRe, nameRe, zone] of ZONE_TAGS) {
    for (const re of [abbrRe, nameRe]) {
      const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')
      for (const m of text.matchAll(g)) found.push([m.index ?? 0, zone])
    }
  }
  const iana = /\b((?:America|Europe|Pacific|Asia|Australia|Africa|Atlantic)\/[A-Za-z_]+(?:\/[A-Za-z_]+)?)\b/g
  for (const m of text.matchAll(iana)) found.push([m.index ?? 0, m[1]])
  return found.sort((a, b) => a[0] - b[0])
}

/** The zones a text binds to its clock or writes as a tag ("18:00 ET", "(ET)", "(MSP, Central)"), as opposed to a zone
 *  only mentioned in prose ("Marquette crew eat on Eastern time"); a bound zone is an instruction for the row's clock. */
export function rmpBoundZones(text: string | null | undefined): string[] {
  if (!text) return []
  const names: Record<string, string> = { 'America/New_York': 'eastern', 'America/Chicago': 'central', 'America/Denver': 'mountain', 'America/Los_Angeles': 'pacific', 'America/Anchorage': 'alaska' }
  const out: string[] = []
  for (const [abbrRe, , zone] of ZONE_TAGS) {
    if (abbrRe.test(text) || new RegExp(`\\((?:[^()]*,\\s*)?${names[zone]}\\)`, 'i').test(text)) out.push(zone)
  }
  for (const m of text.matchAll(/\b((?:America|Europe|Pacific|Asia|Australia|Africa|Atlantic)\/[A-Za-z_]+(?:\/[A-Za-z_]+)?)\b/g)) out.push(m[1])
  return out
}

/** One row of a day for zone purposes: its rally minutes, its text, and the zone of its place by
 *  coordinates (null for a row without a place). */
export interface RmpZoneRow { minutes: number | null; text: string; placeZone: string | null; hasPlace: boolean; who?: number[]; /** the booking an anchor row stands for (rmpBookingAnchors) */ booking?: number | null }

/**
 * The zone every row of a day is shown in, by one rule the printout and the calendar feed both call
 * (Panel FT2 R5, Sol and Astra: they fed zoneAtTime different inputs and printed an hour apart):
 * a zone written in the row wins; else a place row is in its place's zone; else a place-less row is
 * where its people are (their own place rows; anyone's when it names nobody), taken from the place rows' own zones
 * by coordinates. A zone written on a place
 * row covers that row only: it never leaks into the rows after it. An untimed place-less row has no zone.
 */
export function rmpRowZones(rows: RmpZoneRow[], date?: string | null): (string | null)[] {
  const places = rows.filter(r => r.hasPlace && r.minutes != null)
  const anchorsOf = (list: RmpZoneRow[]): [number, string | null][] => list.map(r => [r.minutes as number, r.placeZone])
  const all = anchorsOf(places)
  // A row for some people is where THOSE people are: their own place rows (and rows for everyone), not another group's
  // row in another state (field test 5, B1: the Marquette crew's wake-up took the Boise crew's zone, 2 h late).
  const mine = (who: number[] | undefined): [number, string | null][] => {
    if (!who?.length) return all
    const own = places.filter(p => !p.who?.length || p.who.some(u => who.includes(u)))
    return own.some(p => p.who?.length) ? anchorsOf(own) : all
  }
  // A call written as one instant in several zones ("20:30 ET / 18:30 MT / 17:30 PT") timed with one of those clocks is
  // in THAT clock's zone, not the first zone in the text (P5 R5, Sol 2: 18:30 exported as 18:30 Eastern, 2 h early).
  return rows.map(r => rmpOneInstantZone(r.text, date, r.minutes) ?? zoneFromText(r.text) ?? (r.hasPlace ? r.placeZone : r.minutes == null ? null : zoneAtTime(r.minutes, mine(r.who), date)))
}

/** For each row: the zones its people are in when they are in more than one (a "Dinner at home" for the Marquette crew
 *  and the Boise crew: [Detroit, Boise]), else []. Such a row reads one clock in two zones; the screen and printout say
 *  so ("ET/MT") so the chief can split it (P5 R1, Sol). A zone written in the row decides it. */
export function rmpRowMixedZones(rows: RmpZoneRow[], date?: string | null): string[][] {
  const places = rows.filter(r => r.hasPlace && r.minutes != null && r.who?.length)
  return rows.map(r => {
    // A row whose text names two zones ("Marquette crew eat on Eastern time, Boise crew on Mountain time") is one clock
    // in two zones however its people are set (P5 R2, Sol); one written zone decides it.
    const named = [...new Set(zonesFromText(r.text))]
    // One call written in each zone ("20:30 ET / 18:30 MT / 17:30 PT") is one instant, not a split instruction
    // (P5 R3, Sol): every zone named with a clock, all the same moment. A row timed with none of those clocks is a
    // clock conflict, which rmpRowClockConflicts reports on its own (P6 R1, Sol 2), not a split.
    if (r.minutes != null && named.length > 1 && date && rmpOneInstant(r.text, date)) return []
    if (r.minutes != null && named.length > 1) return named
    // One zone written for the clock ("18:00 ET", "(ET)") decides the row; a zone only mentioned in prose ("Marquette
    // crew eat on Eastern time") does not hide that its people are in two zones (P6 R1, Sol 2).
    if (r.hasPlace || r.minutes == null || !r.who || r.who.length < 2 || rmpBoundZones(r.text).length) return []
    const zones = new Set<string>()
    for (const u of r.who) {
      const own = places.filter(p => p.who!.includes(u)).map(p => [p.minutes as number, p.placeZone] as [number, string | null])
      const z = own.length ? zoneAtTime(r.minutes, own, date) : null
      if (z) zones.add(z)
    }
    // Zones that keep the same clock (America/Toronto and America/New_York, EDT and EDT) are one zone here; Detroit and
    // Chicago, and the fall-back night's two readings, stay apart (P8 R2, Sol 5).
    const distinct: string[] = []
    for (const z of zones) if (!distinct.some(d => rmpSameZone(d, z))) distinct.push(z)
    return distinct.length > 1 ? distinct : []
  })
}

/** The fixed UTC offset (minutes) a row names when it writes a daylight or standard abbreviation itself ("01:30 (CST)"
 *  is -360, "(CDT)" -300); null for a generic "CT" or none. On the night the clocks go back such a row means one of
 *  the two 01:30s, and the calendar exports exactly that instant (Panel FT3 R5, Sol). */
export function rmpExplicitOffset(text: string | null | undefined): number | null {
  return rmpExplicitOffsets(text)[0] ?? null
}

/** Every offset a row writes, in order: "01:30 (CDT) to 02:30 (CST)" is [-300, -360]; the start takes the first, the
 *  end the last (Panel FT3 R6, Astra: a watch across the change ended an hour early). */
export function rmpExplicitOffsets(text: string | null | undefined): number[] {
  const hours: Record<string, number> = { EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7, AKST: -9, AKDT: -8 }
  const re = /\((EST|EDT|CST|CDT|MST|MDT|PST|PDT|AKST|AKDT)\)|\d{1,2}:\d{2}\s*(EST|EDT|CST|CDT|MST|MDT|PST|PDT|AKST|AKDT)\b/g
  return [...String(text || '').matchAll(re)].map(m => hours[m[1] || m[2]] * 60)
}

/** Whether a day's rows name both a daylight and a standard abbreviation (the fall-back night, written out). */
export function rmpDayHasBothTags(texts: (string | null | undefined)[]): boolean {
  const all = texts.join(' ')
  return /\b(EDT|CDT|MDT|PDT|AKDT)\b/.test(all) && /\b(EST|CST|MST|PST|AKST)\b/.test(all)
}

/** The UTC offsets (minutes) a wall clock can mean in a zone on a date: two on the night the clocks go back (01:30 in
 *  Toronto on 1 Nov 2026 is -240 or -300), one otherwise. */
export function rmpWallOffsets(zone: string, date: string, hhmm: string): number[] {
  const off = (ms: number) => {
    try {
      const n = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(new Date(ms)).find(x => x.type === 'timeZoneName')?.value || ''
      const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(n)
      return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0)) : 0
    } catch { return 0 }
  }
  const [h, mi] = hhmm.split(':').map(Number)
  const wall = Date.parse(`${date}T00:00:00Z`) + (h * 60 + mi) * 60000
  if (Number.isNaN(wall)) return []
  // Offsets in force within half a day either side: the wall clock is read as UTC here, up to 14 h off the instant.
  const cands = new Set([-14, -7, 0, 7, 14].map(h => off(wall + h * 3600000)))
  return [...cands].filter(o => off(wall - o * 60000) === o)
}

/** The written offset to export a row at, or null for the usual TZID export: only when the row's own clock happens
 *  twice that night in its zone and the abbreviation names one of the two (Panel FT3 R6, Opus R6-1: "Call 09:00 EST"
 *  in October means Eastern, not UTC-5). */
export function rmpWrittenOffsetToUse(written: number | null | undefined, zone: string | null | undefined, date: string, hhmm: string): number | null {
  if (written == null || !zone) return null
  const offs = rmpWallOffsets(zone, date, hhmm)
  return offs.length > 1 && offs.includes(written) ? written : null
}

/** A row's place in time on a rally day, for ordering the fall-back night: rally minutes made comparable across the
 *  repeated hour by the row's own offset there (its written abbreviation where it names one of the two, else the first
 *  occurrence, as calendars read an untagged time). The same zone for every row keeps ordinary rows in clock order
 *  (Panel FT3 R7, Astra: 00:55 collect before 01:10 CDT release before 01:05 CST call). */
export function rmpInstantKey(rallyMin: number, text: string | null | undefined, zone: string | null | undefined, dayDate: string | null | undefined): number {
  if (!zone || !dayDate) return rallyMin
  const d = new Date(`${dayDate}T12:00:00Z`)
  if (rallyMin >= 1440) d.setUTCDate(d.getUTCDate() + 1)
  const date = d.toISOString().slice(0, 10)
  const m = ((rallyMin % 1440) + 1440) % 1440
  const hhmm = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
  const offs = rmpWallOffsets(zone, date, hhmm)
  if (!offs.length) return rallyMin
  const w = rmpWrittenOffsetFor(text, hhmm, 'start')
  const off = w != null && offs.includes(w) ? w : Math.max(...offs)
  return rallyMin - off
}

/** Whether the night after a rally day is the one the clocks go back in a zone (its 01:30 happens twice). */
export function rmpIsFallBackNight(zone: string | null | undefined, dayDate: string | null | undefined): boolean {
  if (!zone || !dayDate) return false
  const d = new Date(`${dayDate}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)
  return rmpWallOffsets(zone, d.toISOString().slice(0, 10), '01:30').length > 1
}

/** The instant (ms) a row starts at on the fall-back night, or null for an ordinary TZID start: its written
 *  abbreviation where that names one of the two meanings, else the first occurrence of an ambiguous clock (as
 *  calendars read it). The calendar feed exports such rows in UTC (Panel FT3 R5–R8). */
/** The abbreviations a row writes right after a clock ("00:50 to 01:10 (CST)": [{ clock: '01:10', off: -360 }]); such a tag
 *  belongs to that clock only (Panel FT3 R10, Astra: a single end tag was read as the start's). */
export function rmpClockTags(text: string | null | undefined): { clock: string; off: number }[] {
  const hours: Record<string, number> = { EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7, AKST: -9, AKDT: -8 }
  return [...String(text || '').matchAll(/\b(\d{1,2}):(\d{2})\s*\(?(EST|EDT|CST|CDT|MST|MDT|PST|PDT|AKST|AKDT)\b\)?/g)]
    .map(m => ({ clock: `${m[1].padStart(2, '0')}:${m[2]}`, off: hours[m[3]] * 60 }))
}

/** The offset a row writes for one of its clocks: the tag after that clock; else, when no tag sits after any clock,
 *  the row's first (start) or last of two (end) written tags, as before; else none. */
export function rmpWrittenOffsetFor(text: string | null | undefined, hhmm: string, which: 'start' | 'end'): number | null {
  const tagged = rmpClockTags(text)
  const own = tagged.find(c => c.clock === hhmm)
  if (own) return own.off
  if (tagged.length) return null
  const offs = rmpExplicitOffsets(text)
  return which === 'start' ? (offs[0] ?? null) : (offs.length > 1 ? offs[offs.length - 1] : null)
}

export function rmpRowStartUtc(date: string, hhmm: string, zone: string | null | undefined, text: string | null | undefined): number | null {
  if (!zone) return null
  const w = rmpWrittenOffsetFor(text, hhmm, 'start')
  let off = w != null ? rmpWrittenOffsetToUse(w, zone, date, hhmm) : null
  if (off == null) {
    const all = rmpWallOffsets(zone, date, hhmm)
    if (all.length > 1) off = Math.max(...all)
  }
  if (off == null) return null
  const [h, mi] = hhmm.split(':').map(Number)
  return Date.parse(`${date}T00:00:00Z`) + (h * 60 + mi) * 60000 - off * 60000
}

/** The end instant of a row that starts at an instant: its own clock's first instant after the start (on its date
 *  or the next), with the abbreviation written after the end clock, or the last of two; else 15 real minutes. */
export function rmpRowEndUtc(startMs: number, endClock: string | null | undefined, zone: string | null | undefined, date: string, text: string | null | undefined): number {
  if (!endClock || !zone) return startMs + 15 * 60000
  const hhmm = endClock.slice(0, 5)
  const written = rmpWrittenOffsetFor(text, hhmm, 'end')
  const [h, mi] = hhmm.split(':').map(Number)
  const next = new Date(`${date}T12:00:00Z`); next.setUTCDate(next.getUTCDate() + 1)
  for (const d of [date, next.toISOString().slice(0, 10)]) {
    const wall = Date.parse(`${d}T00:00:00Z`) + (h * 60 + mi) * 60000
    const cands = rmpWallOffsets(zone, d, hhmm).filter(o => written == null || o === written).sort((a, b) => b - a)
    for (const o of cands) if (wall - o * 60000 > startMs) return wall - o * 60000
  }
  return startMs + 15 * 60000
}

/** The abbreviation a clock in the repeated hour means ("CDT" or "CST"), as the calendar exports it: the one the row
 *  writes, else the first occurrence; '' for a clock that happens once (Panel FT3 R9, Sol: print, planner, phone and
 *  share show it beside the clock). `date` is the clock's own civil date. */
export function rmpOccurrenceTag(date: string, hhmm: string, zone: string | null | undefined, text: string | null | undefined): string {
  if (!zone || !/^\d\d:\d\d$/.test(hhmm) || rmpWallOffsets(zone, date, hhmm).length < 2) return ''
  const at = rmpRowStartUtc(date, hhmm, zone, text)
  if (at == null) return ''
  try { return new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' }).formatToParts(new Date(at)).find(x => x.type === 'timeZoneName')?.value || '' } catch { return '' }
}

// ---- A booking's two ends (P5 R2–R5, P6 R1–R3, P7: Sol, Astra, Opus, Neon) ----
// ONE reading of a booking's text, shared by rmpBookingZoneSides, rmpBookingZones, rmpBookingZonesKnown,
// rmpBookingEndUnknown and rmpBookingEndWritten, so no two of them can drift. Each end of a flight resolves its zone
// ONLY from its own evidence (P7, Astra 1, Sol 1):
// - Ends are split at an explicit arrow ("→", "->") first; a flight-like booking also splits at the word "to", in any
//   case, when it has no arrow. Airport codes stay uppercase. "Tow to main time control" is no split.
// - A field that does not split lends its evidence to the end whose airport it names ("Lehigh Valley International
//   Airport (ABE, ET)" in Location is the arrival's when the title's arrival side says ABE).
// - Without a separator an arrival clause ("…, arrives MSP 06:25 (CT)", "lands", "arr.") starts the arrival's text; a
//   zone written there is the arrival's only. Else the second DISTINCT airport starts the arrival's text; a repeated
//   origin code ("MSP Terminal 1" in Location) is still the departure. A zone and an airport in the same zone describe
//   one end; two IANA names in one zone (America/Detroit, America/New_York) are one zone, not two ends.
// - A flight whose arrival has no basis (no zone written for it, no known airport named for it, and no linked place) has
//   an unknown arrival: no timed end, "?" everywhere, `check` warns.
// - A non-flight's one written zone covers both ends ("Depot (Pacific)"; its lone zone survives a title arrow).
interface RmpBookingEnds { flight: boolean; sides: [string | null, string | null] | null; start: string | null; end: string | null; endBasis: boolean }
const ARROW_SPLIT = /^(.*?)(?:→|->)(.*)$/s
const WORD_SPLIT = /^(.*?)\b[Tt][Oo]\b(.*)$/s
const ARRIVAL_CLAUSE = /\b(arr(?:ives?|ival|iving|\.)?|lands?|landing)\b/i

/** Whether two zones keep the same clock all year (America/Detroit and America/New_York are both Eastern). */
export function rmpSameZone(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  if (a === b) return true
  return rmpZoneOffsetMin(a, '2026-01-15') === rmpZoneOffsetMin(b, '2026-01-15') && rmpZoneOffsetMin(a, '2026-07-15') === rmpZoneOffsetMin(b, '2026-07-15')
}

/** The evidence a text gives for an end: the first zone written in it, else the first known airport named in it. */
function endEvidence(text: string): string | null {
  return zonesAt(text)[0]?.[1] ?? airportsAt(text)[0]?.[1] ?? null
}

/** The bracket group a position sits in ("(ABE, ET)"), else the clause up to the next comma or separator. */
function clauseAround(text: string, pos: number): [number, number] {
  const open = text.lastIndexOf('(', pos), close = text.indexOf(')', pos)
  if (open >= 0 && close > pos && !text.slice(open, pos).includes(')')) return [open, close + 1]
  const start = Math.max(text.lastIndexOf(',', pos), text.lastIndexOf('·', pos), text.lastIndexOf(';', pos), -1) + 1
  const ends = [text.indexOf(',', pos), text.indexOf('·', pos), text.indexOf(';', pos)].filter(i => i > pos)
  return [start, ends.length ? Math.min(...ends) : text.length]
}

function bookingEnds(title: string | null | undefined, location: string | null | undefined, type?: string | null): RmpBookingEnds {
  const flight = rmpIsFlightLike({ type: type ?? 'other', title, location })
  const split = (s: string | null | undefined): [string, string] | null => {
    const str = String(s ?? '')
    const m = ARROW_SPLIT.exec(str) ?? (flight ? WORD_SPLIT.exec(str) : null)
    return m ? [m[1], m[2]] : null
  }
  const fields = [String(title ?? ''), String(location ?? '')]
  const separated = fields.map(split)
  // Without a separator, an arrival clause ("…, arrives MSP 06:25 (CT)") splits ITS field the same way: what follows it is
  // the arrival's text (P7, Astra 1a). Each field is split on its own, by its arrow or by its clause, before the two
  // departure sides and the two arrival sides are put together: an arrow in the location ("Marquette → Minneapolis") must
  // not stop the title's clause from being read (P7 R1, Astra 1). A field with neither lends its evidence by the airport
  // it names, as below.
  const clauses = fields.map(f => { const m = ARRIVAL_CLAUSE.exec(f); return m ? [f.slice(0, m.index), f.slice(m.index)] as [string, string] : null })
  const splits = fields.map((_, k) => separated[k] ?? (flight ? clauses[k] : null))
  if (splits.some(Boolean)) {
    const sideText = (i: 0 | 1) => splits.map(x => x?.[i] ?? '').join(' ')
    let a = endEvidence(sideText(0)), b = endEvidence(sideText(1))
    if (flight) {
      // A field without a separator lends its evidence to the end whose code it names: "Lehigh Valley International Airport
      // (ABE, ET)" in Location is the arrival's zone when the title's arrival side says ABE; "MSP Terminal 1" repeats the
      // departure's airport and gives the arrival nothing (P7, Sol 1c–d).
      fields.forEach((f, k) => {
        if (splits[k]) return
        for (const m of f.matchAll(/\b([A-Z]{3})\b/g)) {
          const side = ([0, 1] as const).find(i => new RegExp(`\\b${m[1]}\\b`).test(sideText(i)))
          if (side == null) continue
          const [c0, c1] = clauseAround(f, m.index ?? 0)
          const tag = zonesAt(f.slice(c0, c1))[0]?.[1] ?? null
          const z = tag ?? AIRPORT_ZONE[m[1]] ?? null
          if (!z) continue
          if (side === 0) a = tag ?? a ?? z
          else b = tag ?? b ?? z
        }
      })
      return { flight, sides: separated.some(Boolean) ? [a, b] : null, start: a, end: b, endBasis: b != null }
    }
    if (a == null && b == null) {
      // A lone zone written in the field without an arrow covers both ends of a local booking (P5 R5, Astra 2).
      const lone = zonesFromText(fields.filter((_, k) => !splits[k]).join(' '))
      if (lone.length) { a = lone[0]; b = lone[lone.length - 1] }
    }
    // Anything else takes the other end's zone, as the form says.
    return { flight, sides: [a, b], start: a ?? b, end: b ?? a, endBasis: a != null || b != null }
  }
  const text = fields.join(' ')
  if (!flight) {
    const t = zonesFromText(fields[0]), l = zonesFromText(fields[1])
    // A complete pair wins (two in the title, else two in the location), then a single zone (Panel FT3 R10, Sol).
    const written = t.length > 1 ? t : l.length > 1 ? l : t.length ? t : l
    const airports = airportsAt(text)
    if (written.length > 1) return { flight, sides: null, start: written[0], end: written[written.length - 1], endBasis: true }
    if (airports.length > 1) return { flight, sides: null, start: written[0] ?? airports[0][1], end: airports[airports.length - 1][1], endBasis: true }
    const z = written[0] ?? airports[0]?.[1] ?? null
    return { flight, sides: null, start: z, end: z, endBasis: z != null }
  }
  // A flight with no separator and no arrival clause: the second DISTINCT airport starts the arrival's text; a repeated
  // origin code is still the departure (P7, Sol 1c).
  const codes = [...text.matchAll(/\b([A-Z]{3})\b/g)].filter(m => rmpAirportKnown(m[1]))
  const distinct = codes.filter((m, i) => codes.findIndex(x => x[1] === m[1]) === i)
  if (distinct.length > 1) {
    const cut = distinct[1].index ?? 0
    const a = endEvidence(text.slice(0, cut)), b = endEvidence(text.slice(cut))
    if (a != null || b != null) return { flight, sides: null, start: a, end: b, endBasis: b != null }
  }
  // No clause and one airport at most: two zones written are the two ends; a zone and an airport in different zones
  // are the two ends in text order; the same zone twice (a code and its tag, two names of one zone) is one end.
  const zones = zonesAt(text).filter((z, i, all) => i === 0 || !rmpSameZone(all[0][1], z[1]) || !all.slice(0, i).some(x => rmpSameZone(x[1], z[1])))
  const airport = distinct[0] ? [distinct[0].index ?? 0, AIRPORT_ZONE[distinct[0][1]]] as [number, string] : null
  const tokens = [...zones, ...(airport ? [airport] : [])].sort((x, y) => x[0] - y[0])
  const ends: string[] = []
  for (const [, z] of tokens) if (!ends.some(e => rmpSameZone(e, z))) ends.push(z)
  if (ends.length >= 2) return { flight, sides: null, start: ends[0], end: ends[1], endBasis: true }
  return { flight, sides: null, start: ends[0] ?? null, end: null, endBasis: false }
}

/** The zones a booking writes, start first ("MQT → MSP (CT)": Detroit, Chicago; "Depot (Pacific)": Los_Angeles once). A
 *  flight-like booking with an unknown arrival gives its departure only. The calendar feed and the printout both read it. */
export function rmpBookingZones(title: string | null | undefined, location: string | null | undefined, type?: string | null): string[] {
  const e = bookingEnds(title, location, type)
  if (e.sides) {
    const [a, b] = e.sides
    return a || b ? [a ?? (b as string), b ?? (a as string)] : []
  }
  if (e.start == null) return []
  return e.endBasis && e.end ? (e.flight || e.end !== e.start ? [e.start, e.end] : [e.start]) : [e.start]
}

/** For a booking written with a separator ("A → B"; for a flight also "A to B" when it has no arrow): the zone of each
 *  end from its own side, its written zone first, else its airport; null for an end neither says. Null when nothing
 *  is split. */
export function rmpBookingZoneSides(title: string | null | undefined, location: string | null | undefined, type?: string | null): [string | null, string | null] | null {
  return bookingEnds(title, location, type).sides
}

// Airports RRC flies through (North America), by IATA code. Only a booking's title or location is read for them.
const AIRPORT_ZONE: Record<string, string> = Object.fromEntries(Object.entries({
  'America/New_York': 'ATL BOS BWI CLT CVG CLE CMH DCA IAD FLL JFK LGA EWR MCO MIA PHL PIT RDU TPA BDL ALB BUF ROC SYR PWM BGR BTV MHT ORF RIC JAX CHS SAV GSP TYS CHA',
  'America/Detroit': 'DTW GRR MQT CMX TVC LAN FNT MBS PLN APN CIU ESC AZO',
  'America/Indiana/Indianapolis': 'IND',
  'America/Toronto': 'YYZ YOW YUL YQB YTZ YXU YQT',
  'America/Halifax': 'YHZ',
  'America/Chicago': 'ORD MDW MSP MKE STL MCI DFW DAL IAH HOU AUS SAT MSY MEM BNA OMA DSM GRB ATW MSN RST DLH CID TUL OKC LIT IMT IWD RHI CWA EAU LSE',
  'America/Winnipeg': 'YWG',
  'America/Denver': 'DEN SLC ABQ COS BZN BIL JAC GJT ASE EGE',
  'America/Boise': 'BOI',
  'America/Phoenix': 'PHX TUS',
  'America/Edmonton': 'YYC YEG',
  'America/Los_Angeles': 'LAX SFO OAK SJC SAN SMF SEA PDX GEG LAS RNO BUR ONT SNA PSP EUG MFR RDM',
  'America/Vancouver': 'YVR YLW YYJ',
  'America/Anchorage': 'ANC FAI',
  'Pacific/Honolulu': 'HNL OGG',
}).flatMap(([zone, codes]) => codes.split(' ').map(c => [c, zone])))

/** Whether a three-letter code is an airport the app knows ("MQT"; "UIN" and "MTC" are not). */
export const rmpAirportKnown = (code: string | null | undefined): boolean => !!code && code in AIRPORT_ZONE

/** The known airports a text names by IATA code, with where each is written ([index, zone]), in text order. */
function airportsAt(text: string): [number, string][] {
  return [...text.matchAll(/\b([A-Z]{3})\b/g)].filter(m => rmpAirportKnown(m[1])).map(m => [m.index ?? 0, AIRPORT_ZONE[m[1]]] as [number, string])
}

/** The zones of the airports a text names by IATA code, in order ("MQT → MSP": Detroit, Chicago). */
export function rmpAirportZones(text: string): string[] {
  return [...text.matchAll(/\b([A-Z]{3})\b/g)].map(m => AIRPORT_ZONE[m[1]]).filter((z): z is string => !!z)
}

/** The UTC instant (ms) of a wall clock in a zone on a date (its first occurrence), or null. */
export function rmpWallUtc(zone: string | null | undefined, date: string, hhmm: string): number | null {
  if (!zone || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d\d:\d\d/.test(hhmm)) return null
  const offs = rmpWallOffsets(zone, date, hhmm.slice(0, 5))
  if (!offs.length) return null
  return Date.parse(`${date}T${hhmm.slice(0, 5)}:00Z`) - Math.max(...offs) * 60000
}

/** RMP (field test 5 B8): a day's route entries, one list per person's own path when two neighbouring place rows share nobody (the crew
 *  flying from Marquette, the client towing from Boise): each person's rows plus the rows for nobody in particular and
 *  the bookings, the same list once. Any other day is one list, as before. */
/** RMP (P8 R1, Opus 7): the "person" a typed Flight or Rental car with no travelers takes: nobody. Such a booking joins no
 *  group's drives and anchors nobody's zone, as `check` says when it warns about it. */
export const RMP_NOBODY = -1
/** A booking's people for routes and zone anchors: its travelers; a typed Flight or Rental car with none is nobody's. */
export function rmpRouteWho(type: string | null | undefined, ids: number[]): number[] {
  return !ids.length && (type === 'flight' || type === 'car') ? [RMP_NOBODY] : ids
}

export function rmpRouteGroups<E extends { kind: string; who?: number[] }>(entries: E[]): E[][] {
  const places = entries.filter(e => e.kind === 'place')
  const split = places.some((e, i) => i > 0 && (e.who || []).length > 0 && (places[i - 1].who || []).length > 0
    && !(e.who || []).some(u => (places[i - 1].who || []).includes(u)))
  if (!split) return [entries]
  const people = [...new Set(places.flatMap(e => e.who || []))].filter(u => u !== RMP_NOBODY)
  const seen = new Map<string, E[]>()
  for (const u of people) {
    const list = entries.filter(e => !(e.who || []).length || (e.who || []).includes(u))
    const key = list.map(e => entries.indexOf(e)).join(',')
    if (!seen.has(key)) seen.set(key, list)
  }
  return [...seen.values()]
}


/** RMP: a booking's ends as places its travelers are at, for the zone rule (rmpRowZones): a flight's departure in its
 *  start zone at its start, its arrival in its end zone at its end, when the booking names them (written or airport).
 *  "Lunch at MSP between flights" is then read where the flyers landed, not where they last had a venue (P5 R2, Opus
 *  N2). `startMin`/`endMin` are rally minutes on the plan day (null when the end is on another day). */
export function rmpBookingAnchors(b: { id?: number | null; title?: string | null; location?: string | null; type?: string | null; startMin: number | null; endMin: number | null; who: number[]; fromZone?: string | null; toZone?: string | null }): RmpZoneRow[] {
  // An end the booking doesn't name (an unknown airport) anchors nobody: its zone would only be a guess (P5 R3, Sol).
  // The ends as every surface shows them (rmpBookingZonesKnown, a typed booking's own endpoint zones first), so an anchor
  // never says what the booking's own row doesn't.
  const known = rmpBookingZonesKnown(b.title, b.location, b.type)
  const zs = b.fromZone ?? known[0], ze = b.toZone ?? known[1]
  const out: RmpZoneRow[] = []
  const id = b.id ?? null
  if (b.startMin != null && zs) out.push({ minutes: b.startMin, text: '', placeZone: zs, hasPlace: true, who: b.who, booking: id })
  if (b.endMin != null && ze && (b.toZone || !rmpBookingEndUnknown(b.title, b.location, b.type))) out.push({ minutes: b.endMin, text: '', placeZone: ze, hasPlace: true, who: b.who, booking: id })
  return out
}

/** RMP: rally minutes of a dated clock ("2026-11-09T13:10") on a plan day, or null when it belongs to another day: a clock
 *  00:00–03:59 on the next date is that plan day's night (1440+); the plan day's own 00:00–03:59 is the night before's.
 *  One reading for the feed, the share page and the printout. */
export function rmpOnDay(iso: unknown, dayDate: string | null | undefined): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d\d:\d\d)/.exec(String(iso ?? '')); if (!m || !dayDate) return null
  const c = rallyClock(m[2]) as number
  const next = new Date(`${dayDate}T12:00:00Z`); next.setUTCDate(next.getUTCDate() + 1)
  return m[1] === dayDate ? (c >= 1440 ? null : c) : m[1] === next.toISOString().slice(0, 10) && c >= 1440 ? c : null
}

/** A booking as the surfaces hold it: id, text, type, its two clocks and who it is for. */
export interface RmpDayBooking { id: number; title?: string | null; location?: string | null; type?: string | null; reservation_time?: string | null; reservation_end_time?: string | null; /** a typed Flight/Rental's own endpoint zones (rmpStructuredZones), which win over its text */ fromZone?: string | null; toZone?: string | null; /** a multi-leg flight's legs on their civil dates (rmpWithLegs): it anchors its people leg by leg */ rmpLegs?: RmpLegAnchor[] | null }
/** One leg of a booking as an anchor: its civil departure and arrival ("2026-11-09T01:05") and their zones. */
export interface RmpLegAnchor { dep: string | null; arr: string | null; fromZone: string | null; toZone: string | null }

/** RMP (P7, Flight and Rental types): the zones a typed transport booking carries in its own fields: each endpoint's zone
 *  (its airport's, or its coordinates' through `zoneOf`), else the metadata's departure/arrival zone. [from, to]; null where
 *  it has none. Structured fields win over anything written in the title or location. */
export function rmpStructuredZones(r: { endpoints?: { role?: string | null; timezone?: string | null; lat?: number | null; lng?: number | null; sequence?: number | null }[] | null; metadata?: unknown } | null | undefined, zoneOf: (lat: number, lng: number) => string | null): [string | null, string | null] {
  if (!r) return [null, null]
  const eps = [...(r.endpoints ?? [])].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
  const zoneOfEp = (e: typeof eps[number] | undefined): string | null => e ? (e.timezone || (e.lat != null && e.lng != null ? zoneOf(Number(e.lat), Number(e.lng)) : null)) : null
  const from = eps.find(e => e.role === 'from') ?? (eps.length > 1 ? eps[0] : undefined), to = eps.find(e => e.role === 'to') ?? (eps.length > 1 ? eps[eps.length - 1] : undefined)
  let meta: Record<string, unknown> = {}
  try { meta = typeof r.metadata === 'string' ? JSON.parse(r.metadata) : (r.metadata as Record<string, unknown>) ?? {} } catch { meta = {} }
  const metaZone = (k: string) => (typeof meta[k] === 'string' && meta[k] ? String(meta[k]) : null)
  return [zoneOfEp(from) ?? metaZone('departure_timezone'), zoneOfEp(to) ?? metaZone('arrival_timezone')]
}

/** RMP (P7 R2, Neon 2): the zones of ONE leg of a multi-leg flight, [departure, arrival]: the leg's own two endpoints when
 *  the booking has one per airport, else the zones of the airport codes the leg names, else (for the first departure and
 *  the last arrival only) the booking's outer zones. A leg never takes the booking's outer pair: MQT → MSP is ET → CT, not
 *  ET → PT for a booking that ends at PDX. The day plan, phone, share page and feed read a leg's zones through this. */
export function rmpLegZones(r: Parameters<typeof rmpStructuredZones>[0], leg: { index: number; total: number; from?: string | null; to?: string | null }, zoneOf: (lat: number, lng: number) => string | null): [string | null, string | null] {
  const eps = [...(r?.endpoints ?? [])].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
  const zoneOfEp = (e: typeof eps[number] | undefined): string | null => e ? (e.timezone || (e.lat != null && e.lng != null ? zoneOf(Number(e.lat), Number(e.lng)) : null)) : null
  const code = (c: string | null | undefined): string | null => { const k = String(c ?? '').trim().toUpperCase(); return /^[A-Z]{3}$/.test(k) ? AIRPORT_ZONE[k] ?? null : null }
  const aligned = eps.length === leg.total + 1
  const [outerFrom, outerTo] = rmpStructuredZones(r, zoneOf)
  return [
    (aligned ? zoneOfEp(eps[leg.index]) : null) ?? code(leg.from) ?? (leg.index === 0 ? outerFrom : null),
    (aligned ? zoneOfEp(eps[leg.index + 1]) : null) ?? code(leg.to) ?? (leg.index === leg.total - 1 ? outerTo : null),
  ]
}

/** RMP: a plan day's bookings' known ends as places their travelers are at (rmpBookingAnchors), by the bookings' own dates.
 *  `whoOf` gives a booking's traveler ids. The feed, the share page and the printout all anchor a day with this. */
export function rmpDayAnchors(bookings: readonly RmpDayBooking[], dayDate: string | null | undefined, whoOf: (id: number) => number[]): RmpZoneRow[] {
  // A multi-leg flight anchors its people at each leg's ends, as the planner's leg rows do: during the MSP connection they
  // are in Chicago, not at the booking's outer ends (P8 R1, Opus 5).
  return bookings.flatMap(r => r.rmpLegs?.length ? r.rmpLegs.flatMap(l => rmpBookingAnchors({ id: Number(r.id), title: '', location: '', type: 'flight', startMin: rmpOnDay(l.dep, dayDate), endMin: rmpOnDay(l.arr, dayDate), who: rmpRouteWho(r.type, whoOf(Number(r.id))), fromZone: l.fromZone, toZone: l.toZone })) : rmpBookingAnchors({ id: Number(r.id), title: r.title, location: r.location, type: r.type, startMin: rmpOnDay(r.reservation_time, dayDate), endMin: rmpOnDay(r.reservation_end_time, dayDate), who: rmpRouteWho(r.type, whoOf(Number(r.id))), fromZone: r.fromZone, toZone: r.toZone }))
}

/** What rmpBookingZonesAt needs about one booking on one plan day: its clocks as rally minutes on that day (null for a
 *  clock on another day), its travelers, and its own place's zone when it has one (a booking at a venue). */
export interface RmpBookingClock { id?: number | null; title?: string | null; location?: string | null; type?: string | null; startMin: number | null; endMin: number | null; who: number[]; placeZone?: string | null; /** the linked place's name: a venue that is the flight's origin is no arrival evidence (rmpLinkedPlaceIsOrigin) */ placeName?: string | null; /** a typed booking's own endpoint zones (rmpStructuredZones): they win over the text */ fromZone?: string | null; toZone?: string | null }

/** RMP (P7 R1, Sol 3): whether a flight-like booking's linked venue is its ORIGIN: the venue names the departure's airport
 *  code ("Sawyer/MQT" for "DL 4150 MQT 06:00 (ET) → Unlisted Field"), or the departure side names the venue's own word.
 *  A linked origin says where the flight leaves from; it tells nothing about the arrival, so it must not clear the
 *  arrival's unknown state or lend it a zone. A linked destination (the Marquette shop for a flight into MQT) still does. */
export function rmpLinkedPlaceIsOrigin(title: string | null | undefined, location: string | null | undefined, type: string | null | undefined, placeName: string | null | undefined): boolean {
  const name = String(placeName ?? '').trim()
  if (!name) return false
  const e = bookingEnds(title, location, type)
  if (!e.flight) return false
  const codes = (s: string) => [...s.matchAll(/\b([A-Z]{3})\b/g)].map(x => x[1]).filter(c => c in AIRPORT_ZONE)
  // Each field on its own (P7 R2, Sol 3), as bookingEnds reads them: a field with an arrow, "to" or an arrival clause gives
  // its two sides; a field with none ("Sawyer International Airport (MQT)" in Location) belongs to the side whose airport
  // it names, the departure's when it repeats the origin, and to neither when it names neither. Joining the two fields
  // first put the repeated origin on the arrival side, and the linked origin then vouched for the arrival.
  const fields = [String(title ?? ''), String(location ?? '')]
  const splits = fields.map((f): [string, string] | null => {
    const m = ARROW_SPLIT.exec(f) ?? WORD_SPLIT.exec(f)
    if (m) return [m[1], m[2]]
    const c = ARRIVAL_CLAUSE.exec(f)
    return c ? [f.slice(0, c.index), f.slice(c.index)] : null
  })
  let depText = splits.map(x => x?.[0] ?? '').join(' '), arrText = splits.map(x => x?.[1] ?? '').join(' ')
  if (!splits.some(Boolean)) { depText = fields.join(' '); arrText = '' }
  else fields.forEach((f, k) => {
    if (splits[k]) return
    const fc = codes(f), onDep = fc.some(c => codes(depText).includes(c)), onArr = fc.some(c => codes(arrText).includes(c))
    if (onDep && !onArr) depText += ` ${f}`
    else if (onArr && !onDep) arrText += ` ${f}`
  })
  const depCodes = codes(depText), arrCodes = codes(arrText), nameCodes = codes(name)
  // The venue names an airport code: the departure's (and not the arrival's) makes it the origin.
  if (nameCodes.length) return nameCodes.some(c => depCodes.includes(c)) && !nameCodes.some(c => arrCodes.includes(c))
  // Else a distinctive word of the venue's name ("Marquette", "Sawyer") on the departure side only.
  const words = name.split(/[^A-Za-z]+/).filter(w => w.length >= 5).map(w => w.toLowerCase())
  const has = (s: string, w: string) => new RegExp(`\\b${w}`, 'i').test(s)
  return words.some(w => has(depText, w)) && !words.some(w => has(arrText, w))
}
export interface RmpBookingZones { start: string | null; end: string | null; endUnknown: boolean }

/**
 * RMP: THE booking-zone rule. The zone each clock of a booking is read in, by one function for the calendar feed, the
 * printout (day sheet and appendix), the share page and the booking cards (P5 R5, Opus R5-1 and Astra 1: a city-only
 * departure came out Pacific in the feed, Eastern in print and Central on the crew link; a layover breakfast between two
 * flights exported in Detroit time because the feed read only the day's venue rows).
 *
 * start: the zone written for that end (title, location or airport; a flight never borrows its arrival's), else the
 *   booking's own place's, else where its travelers are at that clock (rmpTravelerZone over `dayRows`: the day's timed
 *   venue rows plus the day's other bookings' known ends, rmpDayAnchors), else null.
 * end: null when unknown (a flight-like booking's arrival with no zone or known airport: "?", no DTEND); else written
 *   (rmpBookingEndWritten: a sole zone covers a non-flight's return), else its place's, else its travelers' at the end's
 *   clock, else the start's.
 * The booking's own anchors are left out of `dayRows` here, so it never reads itself.
 */
export function rmpBookingZonesAt(b: RmpBookingClock, dayRows: readonly RmpZoneRow[], date?: string | null): RmpBookingZones {
  const rows = b.id == null ? [...dayRows] : dayRows.filter(r => r.booking == null || Number(r.booking) !== Number(b.id))
  // A typed Flight or Rental carries each end's zone in its own fields: those win over the text (P7).
  const known = rmpBookingZonesKnown(b.title, b.location, b.type)
  // A linked venue that is the flight's origin speaks for the departure only (P7 R1, Sol 3).
  const origin = b.placeZone != null && rmpLinkedPlaceIsOrigin(b.title, b.location, b.type, b.placeName)
  const destZone = origin ? null : b.placeZone
  const endUnknown = b.toZone ? false : rmpBookingEndUnknown(b.title, b.location, b.type, destZone != null)
  const start = b.fromZone ?? known[0] ?? b.placeZone ?? rmpTravelerZone(b.startMin, b.who, rows, date)
  const end = endUnknown ? null
    : b.toZone ?? rmpBookingEndWritten(b.title, b.location, b.type) ?? known[1] ?? destZone ?? rmpTravelerZone(b.endMin, b.who, rows, date) ?? start
  return { start, end, endUnknown }
}

/** RMP: the zone a booking with no zone of its own is read in: where its travelers are at its time, by the rule rows
 *  use (rmpRowZones over the day's place rows and the other bookings' ends). The same on screen, in print and in the
 *  calendar (P5 R2, Opus N1: a city-names-only flight read MT, Boise and ET on three surfaces). */
export function rmpTravelerZone(minutes: number | null, who: number[], dayRows: RmpZoneRow[], date?: string | null): string | null {
  if (minutes == null) return null
  const zs = rmpRowZones([...dayRows, { minutes, text: '', placeZone: null, hasPlace: false, who }], date)
  return zs[zs.length - 1]
}

/** RMP: whether a flight-like booking's arrival has no zone basis (no zone written for it, no known airport named for it,
 *  and, when `hasPlace`, no linked place): the calendar then exports no arrival time it would have to guess, and every
 *  surface shows "?" (P5 R3, Sol; P6 R2, Sol 2: whatever the separator, or none). A non-flight's end is never unknown:
 *  it takes the other end's zone ("Shuttle MSP (Central) → hotel"). */
export function rmpBookingEndUnknown(title: string | null | undefined, location: string | null | undefined, type?: string | null, hasPlace = false): boolean {
  const e = bookingEnds(title, location, type)
  return e.flight && !e.endBasis && !hasPlace
}

/** RMP: the zone each end of a booking is written in, [start, end]; null for an end it doesn't say. A flight-like
 *  booking never lends one end's zone to the other: its unknown departure is read where its travelers are (P5 R4, Sol),
 *  its unknown arrival stays null. Anything else takes the other end's zone, as the form says. Shared by the day tags,
 *  print, share page, cards and feed. */
export function rmpBookingZonesKnown(title: string | null | undefined, location: string | null | undefined, type?: string | null): [string | null, string | null] {
  const e = bookingEnds(title, location, type)
  return [e.start, e.flight && !e.endBasis ? null : e.end ?? e.start]
}

/** RMP: the zone a booking writes for its END: the arrival's basis when it has one; a non-flight's one written zone
 *  ("Depot (Pacific)": pickup and return both Pacific; P5 R4, Astra); else null (a flight's single zone is its departure).
 *  The rule the calendar feed shares with the daily sheet, the appendix and the crew link. */
export function rmpBookingEndWritten(title: string | null | undefined, location: string | null | undefined, type?: string | null): string | null {
  const e = bookingEnds(title, location, type)
  return e.endBasis ? e.end : null
}

/** RMP: whether a text gives one moment in several zones ("20:30 ET / 18:30 MT / 17:30 PT"): at least two clocks each
 *  with its own zone, all the same instant on that date, and no zone named without a clock. */
export function rmpOneInstant(text: string | null | undefined, date: string, atMinutes?: number | null): boolean {
  const s = String(text ?? '')
  const pairs = [...s.matchAll(/\b(\d{1,2}):(\d{2})\s*\(?\b(AKST|AKDT|AKT|EST|EDT|ET|CST|CDT|CT|MST|MDT|MT|PST|PDT|PT)\b\)?/g)]
  if (pairs.length < 2) return false
  const zoneOf: Record<string, string> = { E: 'America/New_York', C: 'America/Chicago', M: 'America/Denver', P: 'America/Los_Angeles', A: 'America/Anchorage' }
  const instants = pairs.map(m => { const z = zoneOf[m[3][0]]; return z == null ? NaN : Number(m[1]) * 60 + Number(m[2]) - rmpZoneOffsetMin(z, date) })
  if (instants.some(Number.isNaN)) return false
  const norm = (x: number) => ((x % 1440) + 1440) % 1440
  if (atMinutes != null && !pairs.some(m => Number(m[1]) * 60 + Number(m[2]) === norm(atMinutes))) return false
  return instants.every(x => norm(x) === norm(instants[0])) && zonesFromText(s).length === pairs.length
}

/** RMP: the plan day a dated clock belongs to: its own date's day, or the day before's when the clock is 00:00–03:59 and the
 *  plan has that day (the rally night). Null when the plan has no such day. */
export function rmpPlanDayOf<D extends { id: number; date?: string | null }>(iso: unknown, days: readonly D[]): D | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d\d:\d\d)/.exec(String(iso ?? '')); if (!m) return null
  const prev = new Date(`${m[1]}T12:00:00Z`); prev.setUTCDate(prev.getUTCDate() - 1)
  const prevDate = prev.toISOString().slice(0, 10)
  const date = (rallyClock(m[2]) as number) >= 1440 && days.some(d => d.date === prevDate) ? prevDate : m[1]
  return days.find(d => d.date === date) ?? null
}

/** RMP: THE booking-zone rule across days: each clock of a booking is read on its OWN plan day, with that day's rows
 *  (`rowsOf(day)`: its venue rows and the other bookings' known ends), as the calendar feed does. A Friday pickup returned
 *  on Monday reads its return where the travelers are on Monday (P6 R2, Sol 1: the chief's card read both ends from the
 *  pickup day). The feed, the signed-in cards and the share page's and print's per-day passes all agree through this. A
 *  clock on no plan day gets only what the booking writes or its place says. */
export function rmpBookingZonesOnDays<D extends { id: number; date?: string | null }>(
  b: Omit<RmpBookingClock, 'startMin' | 'endMin'> & { reservation_time?: string | null; reservation_end_time?: string | null },
  days: readonly D[], rowsOf: (day: D) => readonly RmpZoneRow[],
): RmpBookingZones {
  const sd = rmpPlanDayOf(b.reservation_time, days), ed = rmpPlanDayOf(b.reservation_end_time, days)
  const sameDay = !ed || (sd != null && ed.date === sd.date)
  const atStart = rmpBookingZonesAt({ ...b, startMin: sd ? rmpOnDay(b.reservation_time, sd.date) : null, endMin: sd && sameDay ? rmpOnDay(b.reservation_end_time, sd.date) : null }, sd ? rowsOf(sd) : [], sd?.date ?? null)
  if (sameDay) return atStart
  const atEnd = rmpBookingZonesAt({ ...b, startMin: null, endMin: rmpOnDay(b.reservation_end_time, ed!.date) }, rowsOf(ed!), ed!.date ?? null)
  return { start: atStart.start, end: atEnd.end ?? atStart.start, endUnknown: atStart.endUnknown }
}

/** RMP (P5 R5, Sol 3; P6 R1, Neon 1; P6 R2, Astra 2, Sol 3): the LEGS a day's drawn route breaks at because a flight-like
 *  booking carries that leg's travelers: `[fromRowId, toRowId]` per path, so a row two paths share (a driver meeting the
 *  flyers at the airport) breaks only the flyers' edge into it and keeps the driver's road. Rows in one path
 *  (rmpRouteGroups) in order; the leg's travelers are the people on both rows, else the row that names people (a row for
 *  nobody in particular is everyone's). The planner's dayRoutePlan has the same rule; the share page gets these edges from
 *  the server (rmp_break_from), bookings shown or not. */
export function rmpFlightBreaks<R extends { id: number; minutes: number | null; who: number[] }>(rows: readonly R[], bookings: readonly RmpDayBooking[], dayDate: string | null | undefined, whoOf: (id: number) => number[]): [number, number][] {
  const out: [number, number][] = []
  const flights = bookings.filter(b => rmpIsFlightLike(b)).map(b => ({ at: rmpOnDay(b.reservation_time, dayDate) ?? rmpOnDay(b.reservation_end_time, dayDate), who: whoOf(Number(b.id)) })).filter(f => f.at != null) as { at: number; who: number[] }[]
  if (!flights.length) return out
  for (const path of rmpRouteGroups(rows.map(r => ({ kind: 'place', who: r.who, r })))) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1].r, b = path[i].r
      if (a.minutes == null || b.minutes == null) continue
      const legWho = a.who.length && b.who.length ? a.who.filter(u => b.who.includes(u)) : (a.who.length ? a.who : b.who)
      // A flight with nobody on it breaks only a leg with nobody on it: a booking saved before its people are picked must not
      // cut another group's tow 1,700 miles away (P6 R3, Fable F1). `check` names such a flight.
      if (flights.some(f => f.at >= a.minutes! && f.at <= b.minutes! && (f.who.length ? (!legWho.length || f.who.some(u => legWho.includes(u))) : !legWho.length))) {
        if (!out.some(e => e[0] === a.id && e[1] === b.id)) out.push([a.id, b.id])
      }
    }
  }
  return out
}

/** RMP (P6 R1, Sol 2): a row whose text gives one moment in several zones ("Pre-event call 20:30 ET / 18:30 MT / 17:30 PT")
 *  but whose own time is none of those clocks (retimed to 21:30): the diagnostic ("timed 21:30, written 20:30 ET / 18:30 MT /
 *  17:30 PT"), or null. Such a row gets no timed calendar alert, a ⚠ on every surface and this text in its editor, the
 *  day sheet and `rmp check`, until the time or the text is fixed. */
export function rmpClockConflict(text: string | null | undefined, date: string | null | undefined, atMinutes: number | null | undefined): string | null {
  if (!date || atMinutes == null || !rmpOneInstant(text, date)) return null
  const norm = ((atMinutes % 1440) + 1440) % 1440
  const pairs = [...String(text ?? '').matchAll(/\b(\d{1,2}):(\d{2})\s*\(?\b(AKST|AKDT|AKT|EST|EDT|ET|CST|CDT|CT|MST|MDT|MT|PST|PDT|PT)\b\)?/g)]
  if (pairs.some(m => Number(m[1]) * 60 + Number(m[2]) === norm)) return null
  const hh = `${String(Math.floor(norm / 60)).padStart(2, '0')}:${String(norm % 60).padStart(2, '0')}`
  return `timed ${hh}, written ${pairs.map(m => `${m[1].padStart(2, '0')}:${m[2]} ${m[3]}`).join(' / ')}`
}

/** For each row of a day, its clock conflict (rmpClockConflict) or null. */
export function rmpRowClockConflicts(rows: readonly RmpZoneRow[], date?: string | null): (string | null)[] {
  return rows.map(r => rmpClockConflict(r.text, date, r.minutes))
}

/** RMP: the zone of the clock a row is timed with, when its text gives one moment in several zones and the row's time is
 *  one of those clocks ("Pre-event call 20:30 ET / 18:30 MT / 17:30 PT" timed 18:30 is Mountain); null otherwise. The
 *  feed, print, planner and share page read the row through rmpRowZones, so all four agree (P5 R5, Sol 2). */
export function rmpOneInstantZone(text: string | null | undefined, date: string | null | undefined, atMinutes: number | null | undefined): string | null {
  if (!date || atMinutes == null || !rmpOneInstant(text, date, atMinutes)) return null
  const norm = ((atMinutes % 1440) + 1440) % 1440
  const zoneOf: Record<string, string> = { E: 'America/New_York', C: 'America/Chicago', M: 'America/Denver', P: 'America/Los_Angeles', A: 'America/Anchorage' }
  for (const m of String(text ?? '').matchAll(/\b(\d{1,2}):(\d{2})\s*\(?\b(AKST|AKDT|AKT|EST|EDT|ET|CST|CDT|CT|MST|MDT|MT|PST|PDT|PT)\b\)?/g)) {
    if (Number(m[1]) * 60 + Number(m[2]) === norm) return zoneOf[m[3][0]] ?? null
  }
  return null
}

// RMP: a booking that reads as a flight, train, bus or ferry: the same rule as fill's transport_match (tools/fill-rules.json;
// test_fill.py checks the two agree). Written without inline (?i:) groups, which not every browser takes.
const RMP_TRANSPORT_WORDS = /\b(flight|fly|flies|flying|airlines?|train|amtrak|via rail|ferry|greyhound|bus)\b/i
// An airline code and number, one to four digits ("UA 5", "DL 4150"); road, stage and control numbers are excluded by their prefixes.
const RMP_FLIGHT_NO = /\b(?!(?:US|SS|TC|RZ|SR|CR|ST|RT|RD|HW|HY|OR|WA|ID|MI|ON|QC|ME|PM|AM|FR|NF|FH|RV|HQ)(?: ?\d))[A-Z]{2} ?\d{1,4}\b/
const RMP_AIRPORT_PAIR = /\b([A-Z]{3})\b[^→\n]*?(→|->|\b[Tt][Oo]\b)[^→\n]*?\b([A-Z]{3})\b/

/** Whether a booking is a flight-like leg nobody drives (an "Other" booking "DL 4150 MQT → MSP"; P5 R1, Sol: the flyers'
 *  road line ran from Michigan to Oregon). Transport types are flights by their type. */
export function rmpIsFlightLike(r: { type?: string | null; title?: string | null; location?: string | null } | null | undefined): boolean {
  if (!r) return false
  if (['flight', 'train', 'bus', 'ferry', 'cruise'].includes(String(r.type))) return true
  if (String(r.type) !== 'other') return false
  const text = `${r.title ?? ''} ${r.location ?? ''}`
  return RMP_TRANSPORT_WORDS.test(text) || RMP_FLIGHT_NO.test(text) || rmpAirportPair(text)
}

/** A pair of airport codes the app knows, either side of → or "to" ("MQT → MSP", "MQT to MSP"): a flight by itself. Two
 *  three-letter words are not ("Tow RRC → MTC" is a drive; P6 R1, Astra 2); a flight word or number still counts. */
export function rmpAirportPair(text: string): boolean {
  for (const m of text.matchAll(new RegExp(RMP_AIRPORT_PAIR.source, 'g'))) if (rmpAirportKnown(m[1]) && rmpAirportKnown(m[3])) return true
  return false
}


/** RMP (P7 R2, Neon 3): every booking code a booking carries: its own, then each leg's of a multi-leg flight
 *  (metadata.legs[i].confirmation_number), once each, joined by " · ". Null when it has none. The printout and the share
 *  page's Crew brief show this; a segment code (FL2R2A on the second leg) was blank on both. */
export function rmpBookingCodes(code: string | null | undefined, metadata: unknown): string | null {
  let meta: Record<string, unknown> = {}
  try { meta = typeof metadata === 'string' ? JSON.parse(metadata || '{}') : ((metadata as Record<string, unknown>) ?? {}) } catch { meta = {} }
  const legs = Array.isArray(meta?.legs) ? (meta.legs as { confirmation_number?: unknown }[]) : []
  const all = [code, ...legs.map(l => l?.confirmation_number)].map(c => (typeof c === 'string' ? c.trim() : '')).filter(Boolean)
  const unique = all.filter((c, i) => all.indexOf(c) === i)
  return unique.length ? unique.join(' · ') : null
}

/** RMP: a booking's metadata as an object, forgiving a string and the double-encoded string an older import wrote. */
export function rmpMeta(metadata: unknown): Record<string, unknown> {
  let m: unknown = metadata
  for (let i = 0; i < 2 && typeof m === 'string'; i++) { try { m = JSON.parse(m || '{}') } catch { m = {} } }
  return m && typeof m === 'object' && !Array.isArray(m) ? (m as Record<string, unknown>) : {}
}

/** One end of a flight leg on its civil date, with its zone (null when no zone is known). */
export interface RmpLegEnd { date: string; time: string; zone: string | null }
/** One leg of a multi-leg flight as every surface reads it (rmpLegCivil). */
export interface RmpLegCivil { index: number; from: string | null; to: string | null; dep: RmpLegEnd | null; arr: RmpLegEnd | null }

/**
 * RMP (P8 R1, Sol 1 / Opus 2 / Neon 1, 3): THE civil-leg reader. Each leg of a multi-leg flight on its CIVIL dates, for the
 * editor's seeding, the day plan's leg rows, the share page, the printout and the calendar feed alike. Legs are filed by
 * rally day (`dep_day_id`/`arr_day_id`), so a 01:05 arrival filed on Sunday happened on Monday. The date of each end is:
 * the leg's own `dep_date`/`arr_date` (the form writes them); else the endpoint's date for that airport when its clock is
 * the one in question (the first departure, a stop's departure, the last arrival); else the filing day's date, where a
 * night clock (00:00–03:59) that would come before the end before it (by its instant in its zone) is the next civil day. Zones are the leg's own (rmpLegZones). Null for a booking that is not a multi-leg flight.
 */
export function rmpLegCivil(
  r: { type?: string | null; metadata?: unknown; endpoints?: readonly { sequence?: number | null; role?: string | null; timezone?: string | null; lat?: number | null; lng?: number | null; local_date?: string | null; local_time?: string | null }[] | null } | null | undefined,
  dayDate: (dayId: number) => string | null | undefined,
  zoneOf: (lat: number, lng: number) => string | null,
): RmpLegCivil[] | null {
  if (!r || (r.type != null && r.type !== 'flight')) return null
  const meta = rmpMeta(r.metadata)
  const legs = Array.isArray(meta.legs) ? (meta.legs as Record<string, unknown>[]) : []
  if (legs.length < 2) return null
  const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  const isTime = (v: unknown): v is string => typeof v === 'string' && /^\d{2}:\d{2}/.test(v)
  const eps = [...(r.endpoints ?? [])].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
  const aligned = eps.length === legs.length + 1
  const epDate = (i: number, time: unknown): string | null => {
    const e = aligned ? eps[i] : undefined
    return e && isDate(e.local_date) && isTime(e.local_time) && isTime(time) && e.local_time.slice(0, 5) === time.slice(0, 5) ? e.local_date : null
  }
  const shift = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
  let prev = -Infinity
  const end = (explicit: string | null, filedDay: unknown, time: unknown, zone: string | null): RmpLegEnd | null => {
    if (!isTime(time)) return null
    const base = explicit ?? (filedDay == null || filedDay === '' ? null : dayDate(Number(filedDay)) ?? null)
    if (!base) return null
    const hm = time.slice(0, 5)
    const at = (x: string) => rmpWallUtc(zone ?? 'UTC', x, hm) ?? Date.parse(`${x}T${hm}:00Z`)
    let d = base
    // Only a night clock (00:00–03:59) filed on its rally day moves on: that is what rally filing does to a date. Anything
    // else out of order is the record's own (TREK's data), and stays as written.
    for (let k = 0; !explicit && isAfterMidnight(hm) && k < 1 && at(d) < prev; k++) d = shift(d, 1)
    prev = Math.max(prev, at(d))
    return { date: d, time: hm, zone }
  }
  return legs.map((leg, i) => {
    const l = leg ?? {}
    const [zFrom, zTo] = rmpLegZones({ endpoints: eps, metadata: meta }, { index: i, total: legs.length, from: l.from as string | null, to: l.to as string | null }, zoneOf)
    const dep = end((isDate(l.dep_date) ? l.dep_date : null) ?? epDate(i, l.dep_time), l.dep_day_id, l.dep_time, zFrom)
    const arr = end((isDate(l.arr_date) ? l.arr_date : null) ?? (i === legs.length - 1 ? epDate(i + 1, l.arr_time) : null), l.arr_day_id ?? l.dep_day_id, l.arr_time, zTo)
    return { index: i, from: (l.from as string) ?? null, to: (l.to as string) ?? null, dep, arr }
  })
}

/** RMP (P8 R1, Opus 5): a booking with its legs as anchors (rmpLegCivil), for the feed, the share page and the printout to
 *  anchor a connection's travelers leg by leg as the planner does. The booking as it was when it has no legs. */
export function rmpWithLegs<B extends RmpDayBooking>(b: B & { metadata?: unknown; endpoints?: unknown }, dayDate: (dayId: number) => string | null | undefined, zoneOf: (lat: number, lng: number) => string | null): B {
  const legs = rmpLegCivil({ type: b.type, metadata: b.metadata, endpoints: (Array.isArray(b.endpoints) ? b.endpoints : []) as NonNullable<Parameters<typeof rmpLegCivil>[0]>['endpoints'] }, dayDate, zoneOf)
  if (!legs) return b
  return { ...b, rmpLegs: legs.map(l => ({ dep: l.dep ? `${l.dep.date}T${l.dep.time}` : null, arr: l.arr ? `${l.arr.date}T${l.arr.time}` : null, fromZone: l.dep?.zone ?? null, toZone: l.arr?.zone ?? null })) }
}
