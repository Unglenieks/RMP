// RMP: the calendar feed's people (patch 0022 calls in): who each row and booking is for, as ATTENDEE lines and a
// "Who:" line, and whether booking references go out. The public feed names people, and shows codes, only when the
// owner shares the Crew brief, as the share page does (Panel FT2; field test 4 B8). Each row's people as ids go out
// to the zone rule brief or not: a place-less row's zone is where its people are (field test 5 B1). Kept here, not in
// the upstream calendar service, so the patch stays a hook (P5 R1, Opus F10).
import type { EntityManager } from '@mikro-orm/core';
import { rmpBriefShared, rmpTripPeople } from './people';
import { rallyClock, rmpBookingAnchors, rmpTravelerZone, type RmpZoneRow } from '@trek/shared';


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

const nextDate = (d: string) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
const prevDate = (d: string) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };

/** A dated clock's rally minutes on a plan day, or null when it belongs to another day (00:00–03:59 is the night before). */
export function rmpOnDay(iso: unknown, dayDate: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d\d:\d\d)/.exec(String(iso ?? '')); if (!m) return null;
  const c = rallyClock(m[2]) as number;
  return m[1] === dayDate ? (c >= 1440 ? null : c) : m[1] === nextDate(dayDate) && c >= 1440 ? c : null;
}

/** The day's bookings' known ends as places their travelers are at (rmpBookingAnchors), for the zone rule. */
export function rmpDayBookingAnchors(bookings: { id: number; title?: string | null; location?: string | null; reservation_time?: string | null; reservation_end_time?: string | null }[], dayDate: string, bookingIds: Map<number, number[]>): RmpZoneRow[] {
  return bookings.flatMap((r) => rmpBookingAnchors({ title: r.title, location: r.location, startMin: rmpOnDay(r.reservation_time, dayDate), endMin: rmpOnDay(r.reservation_end_time, dayDate), who: bookingIds.get(Number(r.id)) ?? [] }));
}

/** The DESCRIPTION line for a row read in two zones, or ''. */
export function rmpMixedZonesNote(zones: string[], dayDate: string): string {
  if (zones.length < 2) return '';
  const short = (z: string) => { try { return new Intl.DateTimeFormat('en-US', { timeZone: z, timeZoneName: 'short' }).formatToParts(new Date(`${dayDate}T12:00:00Z`)).find((x) => x.type === 'timeZoneName')?.value ?? z; } catch { return z; } };
  return `Times differ by group (${zones.map(short).join(' / ')}): this one clock is read in ${zones.length} zones.`;
}

/** The zone a booking's end is read in when it writes none for it: its own place's, else its travelers' zone at the end's
 *  day and clock (P5 R3, Astra). `stopRowsOfDay` gives a plan day's timed place rows for the zone rule. */
export function rmpBookingEndZone(
  r: { id: number; reservation_end_time?: string | null },
  ctx: { written: string | null; ownPlace: string | null; days: { id: number; date?: string | null }[]; bookingIds: Map<number, number[]>; stopRowsOfDay: (dayId: number) => RmpZoneRow[] },
): string | null {
  if (ctx.written) return ctx.written;
  if (ctx.ownPlace) return ctx.ownPlace;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d\d:\d\d)/.exec(String(r.reservation_end_time ?? '')); if (!m) return null;
  const dayDate = (rallyClock(m[2]) as number) >= 1440 && ctx.days.some((d) => d.date === prevDate(m[1])) ? prevDate(m[1]) : m[1];
  const day = ctx.days.find((d) => d.date === dayDate); if (!day) return null;
  return rmpTravelerZone(rallyClock(m[2]), ctx.bookingIds.get(Number(r.id)) ?? [], ctx.stopRowsOfDay(Number(day.id)), dayDate);
}
