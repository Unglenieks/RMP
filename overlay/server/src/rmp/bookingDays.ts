// RMP: which plan day a booking is filed on (reservations.service resolveDayIdFromTime and update). Kept here, not in
// patch 0025, so the upstream file only calls in (P5 R3, Fable F9).
import { isAfterMidnight } from '@trek/shared';

/** The rally day a 00:00–03:59 time belongs to: the date before ("2026-11-08T01:30" → "2026-11-07"), as everywhere
 *  else in RMP (the CLI's check, the sort, the feed). Null for any other time: the civil date is the day. A 01:30
 *  Sunday pickup is the end of Saturday (Panel FT3 R3/R4). */
export function rmpNightDate(time: string | null | undefined): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T/.exec(String(time ?? ''));
  if (!m || !isAfterMidnight(time)) return null;
  const d = new Date(`${m[1]}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** A booking dated outside the event (an entry or permit paid weeks ahead) belongs to no day of the plan; TREK snapped it
 *  to the nearest day, which showed it on the crew's Monday (Panel FT3 R2, Astra). It keeps its own date. */
export const RMP_NO_DAY_CLAMP = true;

/** A value carrying a full date. Moving a booking to a date outside the event clears its stored day, and the same for
 *  its end (Panel FT3 R3, Astra: a registration moved back to October 20 kept its Monday); only a time-only or omitted
 *  value keeps the day it had. */
export const rmpHasDate = (v: string | null | undefined): boolean => !!v && /^\d{4}-\d{2}-\d{2}/.test(v);
