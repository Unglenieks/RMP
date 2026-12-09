// RMP: the calendar feed's people (patch 0022 calls in): who each row and booking is for, as ATTENDEE lines and a
// "Who:" line, and whether booking references go out. The public feed names people, and shows codes, only when the
// owner shares the Crew brief, as the share page does (Panel FT2; field test 4 B8). Each row's people as ids go out
// to the zone rule brief or not: a place-less row's zone is where its people are (field test 5 B1). Kept here, not in
// the upstream calendar service, so the patch stays a hook (P5 R1, Opus F10).
import type { EntityManager } from '@mikro-orm/core';
import { rmpBriefShared, rmpTripPeople } from './people';
import { rallyClock, rmpBookingZonesOnDays, rmpDayAnchors, rmpLegZones, rmpOnDay, rmpStructuredZones, rmpWallUtc, type RmpBookingZones, type RmpDayBooking, type RmpZoneRow } from '@trek/shared';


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
export function rmpTypedBooking<B extends RmpDayBooking>(b: B, ctx: Pick<RmpFeedZoneCtx, 'bookings' | 'endpointsOf' | 'zoneOf'>): B {
  const full = (ctx.bookings.find((x) => Number(x.id) === Number(b.id)) ?? b) as B & { endpoints?: RmpEndpoint[] | null; metadata?: unknown };
  const endpoints = (b as B & { endpoints?: RmpEndpoint[] | null }).endpoints ?? full.endpoints ?? ctx.endpointsOf?.(Number(b.id)) ?? [];
  const [fromZone, toZone] = rmpStructuredZones({ endpoints, metadata: (b as B & { metadata?: unknown }).metadata ?? full.metadata }, ctx.zoneOf ?? (() => null));
  return fromZone || toZone ? { ...b, fromZone, toZone } : b;
}

/** Every booking of the plan with its structured zones: the anchors of the note-zone rule read these, so a place-less
 *  reminder after a typed flight is read where the flight landed its people (P7 R1, Sol 2). */
export function rmpTypedBookings<B extends RmpDayBooking>(bookings: readonly B[], ctx: Pick<RmpFeedZoneCtx, 'bookings' | 'endpointsOf' | 'zoneOf'>): B[] {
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
export interface RmpLegClock { date: string; time: string; zone: string | null }

/** RMP (P7 R2, Sol 2 / Neon 2): each leg's departure and arrival of a multi-leg flight, for its per-leg events. The date of
 *  each end is its CIVIL date: the leg's own (dep_date/arr_date, written by the form), else the endpoint's for that
 *  airport when its clock is the one in question, else the date of the day the leg is filed on. Filing is by rally day, so
 *  a red-eye's 01:05 arrival filed on Sunday is Monday: an end that would come before the end before it is moved on a day
 *  (PDX 19:30 PT → MSP 01:05 CT → MQT 03:15 ET exported its arrivals before the first departure). Each end's zone is the
 *  leg's own (rmpLegZones: its endpoint, else its airport code), never the booking's outer pair. Null for a leg without a
 *  dated departure clock: the booking then keeps its single event. */
export function rmpLegClocks(
  legs: readonly Record<string, unknown>[],
  endpoints: readonly { sequence?: number | null; role?: string | null; timezone?: string | null; lat?: number | null; lng?: number | null; local_date?: string | null; local_time?: string | null }[],
  metadata: unknown,
  dayDate: (dayId: number) => string | undefined,
  zoneOf: (lat: number, lng: number) => string | null,
): { dep: RmpLegClock; arr: RmpLegClock | null }[] | null {
  const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const isTime = (v: unknown): v is string => typeof v === 'string' && /^\d{2}:\d{2}/.test(v);
  const eps = [...endpoints].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
  const aligned = eps.length === legs.length + 1;
  const epDate = (i: number, time: unknown): string | null => {
    const e = aligned ? eps[i] : undefined;
    return e && isDate(e.local_date) && isTime(e.local_time) && isTime(time) && e.local_time.slice(0, 5) === time.slice(0, 5) ? e.local_date : null;
  };
  const shift = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  let prev = -Infinity;
  const inOrder = (date: string, time: string, zone: string | null, fixed: boolean): string => {
    let d = date;
    const at = (x: string) => rmpWallUtc(zone ?? 'UTC', x, time.slice(0, 5)) ?? Date.parse(`${x}T${time.slice(0, 5)}:00Z`);
    for (let k = 0; !fixed && k < 2 && at(d) < prev; k++) d = shift(d, 1);
    prev = Math.max(prev, at(d));
    return d;
  };
  const out: { dep: RmpLegClock; arr: RmpLegClock | null }[] = [];
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i] ?? {};
    const [zFrom, zTo] = rmpLegZones({ endpoints: eps, metadata }, { index: i, total: legs.length, from: leg.from as string | null, to: leg.to as string | null }, zoneOf);
    const depExplicit = (isDate(leg.dep_date) ? leg.dep_date : null) ?? epDate(i, leg.dep_time);
    const depBase = depExplicit ?? dayDate(Number(leg.dep_day_id));
    if (!depBase || !isTime(leg.dep_time)) return null;
    const dep = { date: inOrder(depBase, leg.dep_time, zFrom, !!depExplicit), time: leg.dep_time, zone: zFrom };
    const arrExplicit = (isDate(leg.arr_date) ? leg.arr_date : null) ?? (i === legs.length - 1 ? epDate(i + 1, leg.arr_time) : null);
    const arrBase = arrExplicit ?? dayDate(Number(leg.arr_day_id ?? leg.dep_day_id));
    const arr = arrBase && isTime(leg.arr_time) ? { date: inOrder(arrBase, leg.arr_time, zTo, !!arrExplicit), time: leg.arr_time, zone: zTo } : null;
    out.push({ dep, arr });
  }
  return out;
}
