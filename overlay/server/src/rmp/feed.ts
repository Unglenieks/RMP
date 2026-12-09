// RMP: the calendar feed's people (patch 0022 calls in): who each row and booking is for, as ATTENDEE lines and a
// "Who:" line, and whether booking references go out. The public feed names people, and shows codes, only when the
// owner shares the Crew brief, as the share page does (Panel FT2; field test 4 B8). Each row's people as ids go out
// to the zone rule brief or not: a place-less row's zone is where its people are (field test 5 B1). Kept here, not in
// the upstream calendar service, so the patch stays a hook (P5 R1, Opus F10).
import type { EntityManager } from '@mikro-orm/core';
import { rmpBriefShared, rmpTripPeople } from './people';
import { rallyClock, rmpBookingZonesOnDays, rmpDayAnchors, rmpLegCivil, rmpMeta, rmpWithLegs, rmpOnDay, rmpStructuredZones, type RmpBookingZones, type RmpLegEnd, type RmpDayBooking, type RmpZoneRow } from '@trek/shared';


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
  /** The booking's own linked place's name: a venue that is the flight's origin is no arrival evidence (P7 R1, Sol 3). */
  ownPlaceName?: string | null;
  /** A typed Flight/Rental's endpoints when the booking rows don't carry them (the calendar service loads them per trip). */
  endpointsOf?: (reservationId: number) => RmpEndpoint[] | undefined;
  /** The zone at coordinates (tz-lookup), for an endpoint that has coordinates but no zone of its own. */
  zoneOf?: (lat: number, lng: number) => string | null;
}
type RmpEndpoint = { role?: string | null; timezone?: string | null; lat?: number | null; lng?: number | null; sequence?: number | null };

/** The booking with a typed Flight/Rental's own endpoint zones (P7: structured fields win over the text). Its endpoint
 *  rows, else the stored departure/arrival zone metadata of a booking saved without them (P7 R1, Astra 2); the metadata is
 *  read from the full row in `ctx.bookings` when the caller passed a projection. */
export function rmpTypedBooking<B extends RmpDayBooking>(b: B, ctx: Pick<RmpFeedZoneCtx, 'bookings' | 'endpointsOf' | 'zoneOf'> & { days?: RmpFeedZoneCtx['days'] }): B {
  const full = (ctx.bookings.find((x) => Number(x.id) === Number(b.id)) ?? b) as B & { endpoints?: RmpEndpoint[] | null; metadata?: unknown };
  const endpoints = (b as B & { endpoints?: RmpEndpoint[] | null }).endpoints ?? full.endpoints ?? ctx.endpointsOf?.(Number(b.id)) ?? [];
  const metadata = (b as B & { metadata?: unknown }).metadata ?? full.metadata;
  const [fromZone, toZone] = rmpStructuredZones({ endpoints, metadata }, ctx.zoneOf ?? (() => null));
  // A multi-leg flight anchors its people leg by leg (P8 R1, Opus 5).
  const legged = ctx.days ? rmpWithLegs({ ...b, metadata, endpoints } as B & { metadata?: unknown }, (id) => ctx.days!.find((d) => Number(d.id) === id)?.date ?? null, ctx.zoneOf ?? (() => null)) : b;
  return fromZone || toZone ? { ...legged, fromZone, toZone } : legged;
}

/** Every booking of the plan with its structured zones: the anchors of the note-zone rule read these, so a place-less
 *  reminder after a typed flight is read where the flight landed its people (P7 R1, Sol 2). */
export function rmpTypedBookings<B extends RmpDayBooking>(bookings: readonly B[], ctx: Pick<RmpFeedZoneCtx, 'bookings' | 'endpointsOf' | 'zoneOf'> & { days?: RmpFeedZoneCtx['days'] }): B[] {
  return bookings.map((b) => rmpTypedBooking(b, ctx));
}

export function rmpBookingFeedZones(r: RmpDayBooking & { placeName?: string | null }, ctx: RmpFeedZoneCtx): RmpBookingZones {
  const who = ctx.bookingIds.get(Number(r.id)) ?? [];
  const days = ctx.days.filter((d): d is { id: number; date: string } => !!d.date);
  const b = rmpTypedBooking(r, ctx);
  const all = rmpTypedBookings(ctx.bookings, ctx);
  return rmpBookingZonesOnDays({ id: Number(b.id), title: b.title, location: b.location, type: b.type, who, placeZone: ctx.ownPlace, placeName: r.placeName ?? ctx.ownPlaceName ?? null, reservation_time: b.reservation_time, reservation_end_time: b.reservation_end_time, fromZone: b.fromZone, toZone: b.toZone },
    days, (day) => [...ctx.stopRowsOfDay(Number(day.id)), ...rmpDayBookingAnchors(all, day.date, ctx.bookingIds)]);
}

/** One leg of a multi-leg flight as the feed emits it: each end's civil date, clock and zone. */
export type RmpLegClock = RmpLegEnd;

/** The feed's per-leg events read THE shared civil-leg reader (rmpLegCivil in shared rally.ts; P8 R1, Sol 1): the same dates
 *  the editor seeds, the day plan's leg rows show and the printout lists. Null for a leg without a dated departure clock:
 *  the booking then keeps its single event. */
export function rmpLegClocks(
  legs: readonly Record<string, unknown>[],
  endpoints: readonly { sequence?: number | null; role?: string | null; timezone?: string | null; lat?: number | null; lng?: number | null; local_date?: string | null; local_time?: string | null }[],
  metadata: unknown,
  dayDate: (dayId: number) => string | undefined,
  zoneOf: (lat: number, lng: number) => string | null,
): { dep: RmpLegClock; arr: RmpLegClock | null }[] | null {
  const meta = { ...rmpMeta(metadata), legs };
  const civil = rmpLegCivil({ type: 'flight', metadata: meta, endpoints }, dayDate, zoneOf);
  if (!civil || civil.some((l) => !l.dep)) return null;
  return civil.map((l) => ({ dep: l.dep as RmpLegClock, arr: l.arr }));
}
