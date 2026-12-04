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
