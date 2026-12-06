// RMP: the calendar feed's people (patch 0022 calls in): who each row and booking is for, as ATTENDEE lines and a
// "Who:" line, and whether booking references go out. The public feed names people, and shows codes, only when the
// owner shares the Crew brief, as the share page does (Panel FT2; field test 4 B8). Each row's people as ids go out
// to the zone rule brief or not: a place-less row's zone is where its people are (field test 5 B1). Kept here, not in
// the upstream calendar service, so the patch stays a hook (P5 R1, Opus F10).
import type { EntityManager } from '@mikro-orm/core';
import { rmpBriefShared, rmpTripPeople } from './people';
import { rallyClock, rmpBookingZonesAt, rmpDayAnchors, rmpOnDay, type RmpBookingZones, type RmpDayBooking, type RmpZoneRow } from '@trek/shared';


type Conn = { execute: (sql: string, params?: unknown[], method?: 'all' | 'get' | 'run') => Promise<unknown> };
const conn = (em: EntityManager): Conn => em.getConnection() as unknown as Conn;

export interface RmpFeedPeople {
  /** Booking references in the feed: always in a member's own download, in the public feed only with the brief. */
  showCodes: boolean;
  /** user id → public name, when names may go out; null otherwise. */
  people: Map<number, string> | null;
  /** reservation id → "id|name" of its travelers (names only with the brief). */
  bookingPeople: Map<number, string[]>;
  /** assignment id → "id|name" of its participants (names only with the brief). */
  stopPeople: Map<number, string[]>;
  /** assignment id → participant ids, brief or not (for the zone rule). */
  stopIds: Map<number, number[]>;
  /** reservation id → traveler ids, brief or not (a booking with no zone of its own is read where they are). */
  bookingIds: Map<number, number[]>;
}

/** Everything the feed needs about people, loaded once. A lookup that fails leaves the calendar as it was. */
export async function rmpFeedPeople(em: EntityManager, tripId: number, stopIds: number[], isPublic: boolean): Promise<RmpFeedPeople> {
  const out: RmpFeedPeople = { showCodes: !isPublic, people: null, bookingPeople: new Map(), stopPeople: new Map(), stopIds: new Map(), bookingIds: new Map() };
  try {
    const brief = isPublic ? await rmpBriefShared(em, tripId) : true;
    out.showCodes = brief;
    out.people = brief ? await rmpTripPeople(em, tripId) : null;
  } catch { out.people = null; }
  const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => m.set(k, [...(m.get(k) ?? []), v]);
  try {
    const rows = (await conn(em).execute('select rt.reservation_id, rt.user_id from reservation_travelers rt join reservations r on r.id = rt.reservation_id where r.trip_id = ?', [tripId], 'all')) as { reservation_id: number; user_id: number }[];
    for (const r of rows) {
      push(out.bookingIds, Number(r.reservation_id), Number(r.user_id));
      const n = out.people?.get(Number(r.user_id)); if (n) push(out.bookingPeople, Number(r.reservation_id), `${r.user_id}|${n}`);
    }
  } catch { /* people are an addition */ }
  if (stopIds.length) {
    try {
      const rows = (await conn(em).execute(`select assignment_id, user_id from assignment_participants where assignment_id in (${stopIds.map(() => '?').join(',')})`, stopIds, 'all')) as { assignment_id: number; user_id: number }[];
      for (const r of rows) {
        push(out.stopIds, Number(r.assignment_id), Number(r.user_id));
        const n = out.people?.get(Number(r.user_id));
        if (n) push(out.stopPeople, Number(r.assignment_id), `${r.user_id}|${n}`);
      }
    } catch { /* people are an addition */ }
  }
  return out;
}

/** "id|name" people as ATTENDEE lines and a "Who:" line. The attendee's address carries the person's id, so one person
 *  is the same attendee on every event (Panel FT3 R1, Sol), and holds no e-mail address. */
export function rmpAttendees(people: string[] | undefined, tripId: number): { lines: string; desc: string } {
  if (!people?.length) return { lines: '', desc: '' };
  const split = people.map((p) => { const k = p.indexOf('|'); return k > 0 ? [p.slice(0, k), p.slice(k + 1)] : ['', p]; });
  const lines = split.map(([id, n]) => `ATTENDEE;CN="${n.replace(/["\r\n;:,]/g, ' ').trim()}";CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=FALSE:urn:x-rmp:trip-${tripId}:person-${id || encodeURIComponent(n.toLowerCase().replace(/\s+/g, '-'))}\r\n`).join('');
  return { lines, desc: `Who: ${split.map(([, n]) => n).join(', ')}` };
}

// ---- Zones for the feed: pure helpers the calendar service calls (P5 R3, Opus R3-4: logic out of patch 0022). ----

const prevDate = (d: string) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };

export { rmpOnDay };

/** The day's bookings' known ends as places their travelers are at (shared rmpDayAnchors), for the zone rule. */
export function rmpDayBookingAnchors(bookings: readonly RmpDayBooking[], dayDate: string, bookingIds: Map<number, number[]>): RmpZoneRow[] {
  return rmpDayAnchors(bookings, dayDate, (id) => bookingIds.get(id) ?? []);
}

/** The DESCRIPTION line for a row read in two zones, or ''. */
export function rmpMixedZonesNote(zones: string[], dayDate: string): string {
  if (zones.length < 2) return '';
  const short = (z: string) => { try { return new Intl.DateTimeFormat('en-US', { timeZone: z, timeZoneName: 'short' }).formatToParts(new Date(`${dayDate}T12:00:00Z`)).find((x) => x.type === 'timeZoneName')?.value ?? z; } catch { return z; } };
  return `Times differ by group (${zones.map(short).join(' / ')}): this one clock is read in ${zones.length} zones.`;
}

/** What the feed knows for the booking-zone rule: the plan's days, every booking of the plan (anchors by date), each
 *  booking's travelers, a day's timed venue rows, and the booking's own place's zone. */
export interface RmpFeedZoneCtx {
  days: readonly { id: number; date?: string | null }[];
  bookings: readonly RmpDayBooking[];
  bookingIds: Map<number, number[]>;
  stopRowsOfDay: (dayId: number) => RmpZoneRow[];
  ownPlace: string | null;
}

/** The plan day a dated clock belongs to (00:00–03:59 is the night before's, when the plan has that day). */
function planDayOf(iso: unknown, days: RmpFeedZoneCtx['days']): { id: number; date: string } | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d\d:\d\d)/.exec(String(iso ?? '')); if (!m) return null;
  const date = (rallyClock(m[2]) as number) >= 1440 && days.some((d) => d.date === prevDate(m[1])) ? prevDate(m[1]) : m[1];
  const day = days.find((d) => d.date === date);
  return day ? { id: Number(day.id), date } : null;
}

/** The zones a booking's two clocks are read in, by the one shared rule (rmpBookingZonesAt in shared rally.ts, the
 *  function the printout, the share page and the cards call), each clock on its own plan day with that day's venue rows
 *  and the other bookings' known ends (P5 R5, Opus R5-1, Astra 1: the feed read venue rows only). A clock on no plan day
 *  gets only what the booking writes or its place says. */
export function rmpBookingFeedZones(r: RmpDayBooking, ctx: RmpFeedZoneCtx): RmpBookingZones {
  const who = ctx.bookingIds.get(Number(r.id)) ?? [];
  const rowsOf = (day: { id: number; date: string } | null): RmpZoneRow[] =>
    day ? [...ctx.stopRowsOfDay(day.id), ...rmpDayBookingAnchors(ctx.bookings, day.date, ctx.bookingIds)] : [];
  const sd = planDayOf(r.reservation_time, ctx.days), ed = planDayOf(r.reservation_end_time, ctx.days);
  const base = { id: Number(r.id), title: r.title, location: r.location, type: r.type, who, placeZone: ctx.ownPlace };
  const atStart = rmpBookingZonesAt({ ...base, startMin: sd ? rmpOnDay(r.reservation_time, sd.date) : null, endMin: ed && sd && ed.date === sd.date ? rmpOnDay(r.reservation_end_time, sd.date) : null }, rowsOf(sd), sd?.date ?? null);
  if (!ed || (sd && ed.date === sd.date)) return atStart;
  // The end on another plan day (a loan returned days later): read where its travelers are THAT day.
  const atEnd = rmpBookingZonesAt({ ...base, startMin: null, endMin: rmpOnDay(r.reservation_end_time, ed.date) }, rowsOf(ed), ed.date);
  return { start: atStart.start, end: atEnd.end ?? atStart.start, endUnknown: atStart.endUnknown };
}
