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
const abbr = (codes: string) => new RegExp(`\\((?:${codes})\\)|\\d{1,2}:\\d{2}\\s*(?:${codes})\\b`)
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
  return found.sort((a, b) => a[0] - b[0]).map(f => f[1])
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
    return zones.size > 1 ? [...zones] : []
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

/** The zones a booking writes, start first: a complete pair wins (two in the title, else two in the location), then a
 *  single zone (field test 5 B2; Panel FT3 R10, Sol). The calendar feed and the printout both read it. */
export function rmpBookingZones(title: string | null | undefined, location: string | null | undefined, type?: string | null): string[] {
  const sides = rmpBookingZoneSides(title, location, type)
  if (sides) {
    // Each end of an arrow on its own side: "MQT 06:00 → MSP 06:25 (CT)" is Detroit then Chicago, never Chicago for both
    // (P5 R2, Sol). An end that names neither a zone nor a known airport takes the other end's (the form says so).
    const [a, b] = sides
    return a || b ? [a ?? (b as string), b ?? (a as string)] : []
  }
  const t = zonesFromText(title ?? ''), l = zonesFromText(location ?? '')
  const written = t.length > 1 ? t : l.length > 1 ? l : t.length ? t : l
  if (written.length > 1) return written
  const airports = rmpAirportZones(`${title ?? ''} ${location ?? ''}`)
  if (airports.length > 1) return written.length ? [written[0], airports[airports.length - 1]] : airports
  return written.length ? written : airports
}

/** For a booking written with an arrow ("A → B" in its title or location): the zone of each end from its own side, its
 *  written zone first, else its airport; null for an end neither says. Null when nothing has an arrow.
 *  When neither side names one, a zone written in the field WITHOUT an arrow covers both ends of a local booking ("depot →
 *  service park" at "Depot (Pacific)": Pacific, P5 R5, Astra 2); for a flight it stays unknown (the arrow says the ends
 *  differ, and one zone can't say which end it belongs to). `type` as the booking's type; omitted, the text decides. */
export function rmpBookingZoneSides(title: string | null | undefined, location: string | null | undefined, type?: string | null): [string | null, string | null] | null {
  // "to" separates the ends of a flight-like booking too ("DL 4150 MQT to MSP (CT)", "MSP to UIN"), as the arrow does
  // (P6 R1, Astra 1, Sol 2: the pair was read as one text and both clocks came out Central). Only there: "Tow to main
  // time control" and "Shuttle to hotel" are one place-less booking.
  const flightLike = rmpIsFlightLike({ type: type ?? 'other', title, location })
  const split = (s: string | null | undefined): [string, string] | null => {
    const m = (flightLike ? /^(.*?)(?:→|->|\bto\b)(.*)$/s : /^(.*?)(?:→|->)(.*)$/s).exec(String(s ?? ''))
    return m ? [m[1], m[2]] : null
  }
  const tt = split(title), ll = split(location)
  if (!tt && !ll) return null
  const side = (i: 0 | 1): string | null => {
    for (const s of [tt?.[i], ll?.[i]]) { if (s) { const z = zonesFromText(s)[0]; if (z) return z } }
    for (const s of [tt?.[i], ll?.[i]]) { if (s) { const z = rmpAirportZones(s)[0]; if (z) return z } }
    return null
  }
  const a = side(0), b = side(1)
  if (a == null && b == null && !flightLike) {
    const lone = zonesFromText(`${tt ? '' : title ?? ''} ${ll ? '' : location ?? ''}`)
    if (lone.length) return [lone[0], lone[lone.length - 1]]
  }
  return [a, b]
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
export function rmpRouteGroups<E extends { kind: string; who?: number[] }>(entries: E[]): E[][] {
  const places = entries.filter(e => e.kind === 'place')
  const split = places.some((e, i) => i > 0 && (e.who || []).length > 0 && (places[i - 1].who || []).length > 0
    && !(e.who || []).some(u => (places[i - 1].who || []).includes(u)))
  if (!split) return [entries]
  const people = [...new Set(places.flatMap(e => e.who || []))]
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
export function rmpBookingAnchors(b: { id?: number | null; title?: string | null; location?: string | null; type?: string | null; startMin: number | null; endMin: number | null; who: number[] }): RmpZoneRow[] {
  // An end the booking doesn't name (an unknown airport) anchors nobody: its zone would only be a guess (P5 R3, Sol).
  // The ends as every surface shows them (rmpBookingZonesKnown), so an anchor never says what the booking's own row doesn't.
  const [zs, ze] = rmpBookingZonesKnown(b.title, b.location, b.type)
  const out: RmpZoneRow[] = []
  const id = b.id ?? null
  if (b.startMin != null && zs) out.push({ minutes: b.startMin, text: '', placeZone: zs, hasPlace: true, who: b.who, booking: id })
  if (b.endMin != null && ze && !rmpBookingEndUnknown(b.title, b.location, b.type)) out.push({ minutes: b.endMin, text: '', placeZone: ze, hasPlace: true, who: b.who, booking: id })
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
export interface RmpDayBooking { id: number; title?: string | null; location?: string | null; type?: string | null; reservation_time?: string | null; reservation_end_time?: string | null }

/** RMP: a plan day's bookings' known ends as places their travelers are at (rmpBookingAnchors), by the bookings' own dates.
 *  `whoOf` gives a booking's traveler ids. The feed, the share page and the printout all anchor a day with this. */
export function rmpDayAnchors(bookings: readonly RmpDayBooking[], dayDate: string | null | undefined, whoOf: (id: number) => number[]): RmpZoneRow[] {
  return bookings.flatMap(r => rmpBookingAnchors({ id: Number(r.id), title: r.title, location: r.location, type: r.type, startMin: rmpOnDay(r.reservation_time, dayDate), endMin: rmpOnDay(r.reservation_end_time, dayDate), who: whoOf(Number(r.id)) }))
}

/** What rmpBookingZonesAt needs about one booking on one plan day: its clocks as rally minutes on that day (null for a
 *  clock on another day), its travelers, and its own place's zone when it has one (a booking at a venue). */
export interface RmpBookingClock { id?: number | null; title?: string | null; location?: string | null; type?: string | null; startMin: number | null; endMin: number | null; who: number[]; placeZone?: string | null }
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
  const known = rmpBookingZonesKnown(b.title, b.location, b.type)
  const endUnknown = rmpBookingEndUnknown(b.title, b.location, b.type)
  const start = known[0] ?? b.placeZone ?? rmpTravelerZone(b.startMin, b.who, rows, date)
  const end = endUnknown ? null
    : rmpBookingEndWritten(b.title, b.location, b.type) ?? known[1] ?? b.placeZone ?? rmpTravelerZone(b.endMin, b.who, rows, date) ?? start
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

/** RMP: whether a booking written with an arrow leaves one end's zone unknown (no zone written, no known airport): the
 *  calendar then exports no arrival time it would have to guess (P5 R3, Sol). */
export function rmpBookingEndUnknown(title: string | null | undefined, location: string | null | undefined, type?: string | null): boolean {
  const s = rmpBookingZoneSides(title, location, type)
  if (!s || s[1] != null) return false
  // The arrival names no zone or known airport: unknown only for a flight-like booking (a city-names-only flight's start
  // still comes from its travelers; P5 R3, Opus R3-1). Anything else ends in its start's zone ("Shuttle MSP (Central) →
  // hotel"), the rule rmpBookingZonesKnown and the calendar use (P5 R4, Fable F5).
  return rmpIsFlightLike({ type, title, location })
}

/** RMP: the zone each end of a booking is written in, [start, end]; null for an end it doesn't say. A flight-like
 *  booking ("UIN → MQT (ET)") never lends one end's zone to the other: its unknown departure is read where its travelers
 *  are, like any booking with no zone written, not in the arrival's zone (P5 R4, Sol: 13:10 Central exported as Eastern).
 *  Anything else takes the other end's zone, as the form says. Shared by the day tags, print, share page and feed. */
export function rmpBookingZonesKnown(title: string | null | undefined, location: string | null | undefined, type?: string | null): [string | null, string | null] {
  const sides = rmpBookingZoneSides(title, location, type)
  if (sides && rmpIsFlightLike({ type, title, location }) && (sides[0] == null || sides[1] == null)) return sides
  const z = rmpBookingZones(title, location, type)
  return [z[0] ?? null, z[z.length - 1] ?? null]
}

/** RMP: the zone a booking writes for its END: the arrival's, when it names two (or an arrow's far side); its one written
 *  zone, when it names one and is not a flight, train, bus or ferry ("Depot (Pacific)": pickup and return both Pacific;
 *  P5 R4, Astra); else null (a flight's single zone is its departure; the arrival is resolved or marked unknown). The rule
 *  the calendar feed shares with the daily sheet, the appendix and the crew link. */
export function rmpBookingEndWritten(title: string | null | undefined, location: string | null | undefined, type?: string | null): string | null {
  const named = rmpBookingZones(title, location, type)
  if (named.length > 1) return named[named.length - 1]
  if (named.length === 1 && !rmpIsFlightLike({ type, title, location })) return named[0]
  return null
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

/** RMP (P5 R5, Sol 3): the rows a day's drawn route breaks BEFORE because a flight-like booking carries their people there
 *  (the planner's dayRoutePlan closes its run at such a booking; the share page gets the same breaks from the server, with
 *  or without the bookings shown). Rows in one path (rmpRouteGroups) in order; a flight timed between two neighbours whose
 *  travelers are the path's people (or nobody's) breaks the line at the second. Returns the ids of those rows. */
export function rmpFlightBreaks<R extends { id: number; minutes: number | null; who: number[] }>(rows: readonly R[], bookings: readonly RmpDayBooking[], dayDate: string | null | undefined, whoOf: (id: number) => number[]): Set<number> {
  const out = new Set<number>()
  const flights = bookings.filter(b => rmpIsFlightLike(b)).map(b => ({ at: rmpOnDay(b.reservation_time, dayDate) ?? rmpOnDay(b.reservation_end_time, dayDate), who: whoOf(Number(b.id)) })).filter(f => f.at != null) as { at: number; who: number[] }[]
  if (!flights.length) return out
  for (const path of rmpRouteGroups(rows.map(r => ({ kind: 'place', who: r.who, r })))) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1].r, b = path[i].r
      if (a.minutes == null || b.minutes == null) continue
      // The LEG's own travelers: the people on both rows, else the row that names people (a row for nobody in particular
      // is everyone's). Not the whole path's: the all-team hotel row at the end of the tow crew's path put the flyers on it,
      // and their flights broke the 329-mile Boise tow (P6 R1, Neon 1, Astra 2, Sol 3).
      const legWho = a.who.length && b.who.length ? a.who.filter(u => b.who.includes(u)) : (a.who.length ? a.who : b.who)
      if (flights.some(f => f.at >= a.minutes! && f.at <= b.minutes! && (!f.who.length || !legWho.length || f.who.some(u => legWho.includes(u))))) out.add(b.id)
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
const RMP_FLIGHT_NO = /\b(?!(?:US|SS|TC|RZ|SR|CR|ST|RT|RD|HW|HY|OR|WA|ID|MI|ON|QC|ME|PM|AM)(?: ?\d))[A-Z]{2} ?\d{1,4}\b/
const RMP_AIRPORT_PAIR = /\b([A-Z]{3})\b[^→\n]*?(→|->|\bto\b)[^→\n]*?\b([A-Z]{3})\b/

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

