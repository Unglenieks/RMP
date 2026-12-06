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
const ZONE_TAGS: [RegExp, RegExp, string][] = [
  [abbr('ET|EST|EDT'), /\beastern time\b|\(eastern\)/i, 'America/New_York'],
  [abbr('CT|CST|CDT'), /\bcentral time\b|\(central\)/i, 'America/Chicago'],
  [abbr('MT|MST|MDT'), /\bmountain time\b|\(mountain\)/i, 'America/Denver'],
  [abbr('PT|PST|PDT'), /\bpacific time\b|\(pacific\)/i, 'America/Los_Angeles'],
  [abbr('AKT|AKST|AKDT'), /\balaska time\b|\(alaska\)/i, 'America/Anchorage'],
];

export function zoneFromText(text: string | null | undefined): string | null {
  return zonesFromText(text)[0] ?? null
}

/**
 * The zone a place-less row happens in: the zone of the place row at or before it that day
 * (where the crew is), else the next place row after it. Stops are [rally minutes, zone].
 */
export function zoneAtTime(minutes: number | null, stops: [number, string | null][]): string | null {
  const known = stops.filter((s): s is [number, string] => s[1] != null).sort((a, b) => a[0] - b[0]);
  if (!known.length) return null;
  if (minutes == null) return known[0][1];
  const before = known.filter(s => s[0] <= minutes);
  return before.length ? before[before.length - 1][1] : known[0][1];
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

/** One row of a day for zone purposes: its rally minutes, its text, and the zone of its place by
 *  coordinates (null for a row without a place). */
export interface RmpZoneRow { minutes: number | null; text: string; placeZone: string | null; hasPlace: boolean }

/**
 * The zone every row of a day is shown in, by one rule the printout and the calendar feed both call
 * (Panel FT2 R5, Sol and Astra: they fed zoneAtTime different inputs and printed an hour apart):
 * a zone written in the row wins; else a place row is in its place's zone; else a place-less row is
 * where the crew is, taken from the place rows' own zones by coordinates. A zone written on a place
 * row covers that row only: it never leaks into the rows after it. An untimed place-less row has no zone.
 */
export function rmpRowZones(rows: RmpZoneRow[]): (string | null)[] {
  const anchors: [number, string | null][] = rows.filter(r => r.hasPlace && r.minutes != null).map(r => [r.minutes as number, r.placeZone])
  return rows.map(r => zoneFromText(r.text) ?? (r.hasPlace ? r.placeZone : r.minutes == null ? null : zoneAtTime(r.minutes, anchors)))
}

/** The fixed UTC offset (minutes) a row names when it writes a daylight or standard abbreviation itself ("01:30 (CST)"
 *  is -360, "(CDT)" -300); null for a generic "CT" or none. On the night the clocks go back such a row means one of
 *  the two 01:30s, and the calendar exports exactly that instant (Panel FT3 R5, Sol). */
export function rmpExplicitOffset(text: string | null | undefined): number | null {
  const m = /\((EST|EDT|CST|CDT|MST|MDT|PST|PDT|AKST|AKDT)\)|\d{1,2}:\d{2}\s*(EST|EDT|CST|CDT|MST|MDT|PST|PDT|AKST|AKDT)\b/.exec(String(text || ''))
  if (!m) return null
  const hours: Record<string, number> = { EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7, AKST: -9, AKDT: -8 }
  return hours[m[1] || m[2]] * 60
}
