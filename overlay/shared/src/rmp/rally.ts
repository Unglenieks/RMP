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
const ZONE_TAGS: [RegExp, RegExp, string][] = [
  // [abbreviation (case-sensitive: "Mt Baker" is not a zone), name (any case), zone]
  [/\b(?:ET|EST|EDT)\b/, /\beastern time\b|\(eastern\)/i, 'America/New_York'],
  [/\b(?:CT|CST|CDT)\b/, /\bcentral time\b|\(central\)/i, 'America/Chicago'],
  [/\b(?:MT|MST|MDT)\b/, /\bmountain time\b|\(mountain\)/i, 'America/Denver'],
  [/\b(?:PT|PST|PDT)\b/, /\bpacific time\b|\(pacific\)/i, 'America/Los_Angeles'],
  [/\b(?:AKT|AKST|AKDT)\b/, /\balaska time\b|\(alaska\)/i, 'America/Anchorage'],
];

export function zoneFromText(text: string | null | undefined): string | null {
  if (!text) return null;
  const iana = /\b((?:America|Europe|Pacific|Asia|Australia|Africa|Atlantic)\/[A-Za-z_]+(?:\/[A-Za-z_]+)?)\b/.exec(text);
  if (iana) return iana[1];
  for (const [abbr, name, zone] of ZONE_TAGS) if (abbr.test(text) || name.test(text)) return zone;
  return null;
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
