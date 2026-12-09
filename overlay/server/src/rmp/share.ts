// RMP: what the share page's payload carries beyond TREK's (patch 0021 calls in with one-line hooks; P6 R1, Neon 5: the
// logic used to sit inline in share.service.ts). Each day's row zones, the rows a flight breaks the drawn line before, each
// booking's two clock zones, the stage lines for the map, the stays' room titles, and the Crew brief's names and codes.
// `rmpShareEnrich` is pure: it takes loaded data and marks the payload objects, so the parity test runs the real adapter.
import type { EntityManager } from '@mikro-orm/core';
import tzlookup from 'tz-lookup';
import { rmpBookingCodes, rmpStructuredZones, rmpWithLegs } from '@trek/shared';
import { rmpNoteIds, rmpNoteNames, rmpTripPeople } from './people';
import { rallyClock, rmpBookingZonesAt, rmpDayAnchors, rmpFlightBreaks, rmpOnDay, rmpRouteGroups, rmpRowClockConflicts, rmpRowMixedZones, rmpRowZones, type RmpDayBooking, type RmpZoneRow } from '@trek/shared';

type Conn = { execute: (sql: string, params?: unknown[], method?: 'all' | 'get' | 'run') => Promise<unknown> };
/** A place's zone from its coordinates, as the calendar's resolveTimeZone reads it (tz-lookup); null without them. Kept
 *  here, not imported from the server's timezoneService, so the client parity test can run this adapter. */
const resolveTimeZone = (lat: unknown, lng: unknown): string | null => {
  const la = Number(lat), ln = Number(lng);
  if (lat == null || lng == null || !Number.isFinite(la) || !Number.isFinite(ln)) return null;
  try { return tzlookup(la, ln); } catch { return null; }
};
/** A read that fails leaves the payload as TREK made it: every RMP field is an addition. */
async function rows<T>(em: EntityManager, sql: string, params: unknown[]): Promise<T[]> {
  try { return (await (em.getConnection() as unknown as Conn).execute(sql, params, 'all')) as T[]; } catch { return []; }
}

/** The stored stage lines of a trip's venues (places.route_geometry), drawn on the shared map from what is stored: no
 *  routing request for an anonymous visitor (Panel FT3 R1, Astra). */
export async function rmpShareTracks(em: EntityManager, tripId: number): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  for (const r of await rows<{ id: number; route_geometry: string }>(em, 'select id, route_geometry from places where trip_id = ? and route_geometry is not null', [tripId])) out.set(Number(r.id), r.route_geometry);
  return out;
}

/** The trip's people by name when the owner shares the Crew brief; null otherwise (Panel FT2 F5). */
export async function rmpSharePeople(em: EntityManager, tripId: number, brief: boolean): Promise<Map<number, string> | null> {
  if (!brief) return null;
  try { return await rmpTripPeople(em, tripId); } catch { return null; }
}

/** A public day note with its people's names, under the brief; without it, no names. */
export function rmpShareNote<N extends object>(pub: N, raw: { rmp_people?: string | null }, people: Map<number, string> | null): N {
  return people ? { ...pub, rmp_people: rmpNoteNames(raw.rmp_people, people) } : pub;
}

/** The trip's calendar feed token, when its owner turned the feed on, for the brief's "Add to calendar" (field test 4, F5). */
export async function rmpShareFeedToken(em: EntityManager, tripId: number): Promise<string | null> {
  const r = await rows<{ feed_token: string | null }>(em, 'select feed_token from trips where id = ?', [tripId]);
  return r[0]?.feed_token || null;
}

/** With the Crew brief: who each booking is for, by name, and its code (field test 3 F12, field test 4 B8). The owner
 *  turns the brief on knowing it carries phone numbers and codes. */
export async function rmpShareBookingBrief<R extends { id: number }>(em: EntityManager, tripId: number, reservations: R[], byRes: Map<number, string[]>): Promise<(R & { rmp_people: string[]; rmp_code: string | null })[]> {
  const codes = new Map<number, string>();
  // Each leg's own code too (P7 R2, Neon 3: a multi-leg flight's segment code was missing from the brief).
  for (const r of await rows<{ id: number; confirmation_number: string | null; metadata: unknown }>(em, 'select id, confirmation_number, metadata from reservations where trip_id = ?', [tripId])) { const c = rmpBookingCodes(r.confirmation_number, r.metadata); if (c) codes.set(Number(r.id), c); }
  return reservations.map((r) => ({ ...r, rmp_people: byRes.get(Number(r.id)) ?? [], rmp_code: codes.get(Number(r.id)) ?? null }));
}

/** A stay's room title from its booking ("Best Western · room 1 (crew)"), so the share page's day pills can name the rooms
 *  as the planner's do (P6 R1, Neon 3). Room names are not private; the brief switch covers names and codes only. */
export function rmpShareStayTitles<A extends { id: number }>(accommodations: A[], reservations: readonly { accommodation_id?: number | null; title?: string | null }[]): (A & { rmp_title?: string | null })[] {
  return accommodations.map((a) => {
    const r = reservations.find((x) => x.accommodation_id != null && Number(x.accommodation_id) === Number(a.id));
    return r?.title ? { ...a, rmp_title: String(r.title) } : a;
  });
}

/** What the zone work needs about a trip, loaded once: each row's people, every booking (anchors by date, flight breaks)
 *  with its travelers and its own place's zone. */
export interface RmpShareData {
  who: Map<number, number[]>;
  /** Every booking, with a typed Flight/Rental's own endpoint zones (fromZone/toZone) for anchors and clocks. */
  bookings: (RmpDayBooking & { place_id?: number | null })[];
  travelers: Map<number, number[]>;
  placeZone: Map<number, string | null>;
  /** place id → name, for the linked-origin rule (P7 R1, Sol 3). */
  placeName?: Map<number, string | null>;
}

export async function rmpShareLoad(em: EntityManager, tripId: number, assignmentIds: number[]): Promise<RmpShareData> {
  const who = new Map<number, number[]>();
  if (assignmentIds.length) {
    for (const r of await rows<{ assignment_id: number; user_id: number }>(em, `select assignment_id, user_id from assignment_participants where assignment_id in (${assignmentIds.map(() => '?').join(',')})`, assignmentIds)) who.set(Number(r.assignment_id), [...(who.get(Number(r.assignment_id)) ?? []), Number(r.user_id)]);
  }
  // Every booking of the plan, whether or not the link shows bookings: hiding them must not change a row's zone (P5 R3, Sol).
  // The metadata stays in this loader: a booking saved with departure/arrival zones but no endpoint rows still has its
  // ends (P7 R1, Astra 2); the public payload gets rmp_zone_* only, never the metadata.
  const bookings = await rows<RmpDayBooking & { place_id: number | null; metadata?: unknown }>(em, 'select id, title, location, type, reservation_time, reservation_end_time, place_id, metadata from reservations where trip_id = ?', [tripId]);
  // A typed Flight or Rental's endpoints (P7): each end's own zone, by its airport's zone or its coordinates.
  const eps = await rows<{ reservation_id: number; role: string | null; timezone: string | null; lat: number | null; lng: number | null; sequence: number | null; local_date: string | null; local_time: string | null }>(em, 'select e.reservation_id, e.role, e.timezone, e.lat, e.lng, e.sequence, e.local_date, e.local_time from reservation_endpoints e join reservations r on r.id = e.reservation_id where r.trip_id = ?', [tripId]);
  const dayRows = await rows<{ id: number; date: string | null }>(em, 'select id, date from days where trip_id = ?', [tripId]);
  const byRes = new Map<number, typeof eps>();
  for (const e of eps) byRes.set(Number(e.reservation_id), [...(byRes.get(Number(e.reservation_id)) ?? []), e]);
  for (const b of bookings) {
    const [fromZone, toZone] = rmpStructuredZones({ endpoints: byRes.get(Number(b.id)) ?? [], metadata: b.metadata }, resolveTimeZone); if (fromZone || toZone) { b.fromZone = fromZone; b.toZone = toZone; }
    // A multi-leg flight anchors its people leg by leg, as the planner and the feed (P8 R1, Opus 5).
    b.rmpLegs = rmpWithLegs({ ...b, endpoints: byRes.get(Number(b.id)) ?? [] }, (id) => dayRows.find((d) => Number(d.id) === id)?.date ?? null, resolveTimeZone).rmpLegs ?? null;
    delete b.metadata;
  }
  const travelers = new Map<number, number[]>();
  for (const r of await rows<{ reservation_id: number; user_id: number }>(em, 'select rt.reservation_id, rt.user_id from reservation_travelers rt join reservations r on r.id = rt.reservation_id where r.trip_id = ?', [tripId])) travelers.set(Number(r.reservation_id), [...(travelers.get(Number(r.reservation_id)) ?? []), Number(r.user_id)]);
  // The booking's own linked place, as the feed and the printout read it (P6 R1, Sol 1: a Boise-linked booking was Mountain
  // in the feed and Pacific on the share page).
  const placeZone = new Map<number, string | null>();
  const placeName = new Map<number, string | null>();
  for (const p of await rows<{ id: number; name: string | null; lat: number | null; lng: number | null }>(em, 'select id, name, lat, lng from places where trip_id = ?', [tripId])) { placeZone.set(Number(p.id), resolveTimeZone(p.lat, p.lng)); placeName.set(Number(p.id), p.name ?? null); }
  return { who, bookings, travelers, placeZone, placeName };
}

/** The payload objects rmpShareEnrich marks. Assignments and notes as TREK's public shapes; reservations as listed. */
export interface RmpShareInput {
  days: readonly { id: number; date?: string | null }[];
  /** day id → the day's public assignments ({ id, notes, place: { id, lat, lng, place_time } }). */
  assignments: Record<number, any[]>;
  /** day id → the day's public notes ({ id, time, text }). */
  notes: Record<number, any[]>;
  /** The raw notes, for their people (day_notes.rmp_people). */
  rawNotes: readonly { id: number; rmp_people?: string | null }[];
  /** The bookings the page shows (zones are written on these). */
  reservations: any[];
  data: RmpShareData;
}

/**
 * RMP: the share payload's zones, paths, breaks and booking clocks, by the ONE rule the feed and printout use (shared
 * rally.ts): each row's zone (rmpRowZones over the day's venue rows, its notes and every booking's known ends,
 * rmpDayAnchors), rows read in two zones (rmp_mixed), a retimed call's clock conflict (rmp_conflict), the path each row
 * is on when the day splits into groups (rmp_paths), the legs a flight breaks the drawn line at (rmp_break_from on the row
 * the leg enters: the ids of the rows it may not be joined from, per path; P6 R2, Astra 2, Sol 3), and each
 * shown booking's two clock zones (rmp_zone_start/end, rmpBookingZonesAt with the booking's own place). Only zones and
 * numbers go out, never the people (Panel FT3 R10, Astra; P5 R2, Sol). Pure: it marks the objects it is given.
 */
export function rmpShareEnrich(input: RmpShareInput): void {
  const { data } = input;
  const whoOf = (id: number) => data.travelers.get(id) ?? [];
  const clock = (s: unknown): number | null => { const m = /^(\d{1,2}):(\d{2})/.exec(typeof s === 'string' ? s.trim() : ''); return m ? rallyClock(`${m[1].padStart(2, '0')}:${m[2]}`) : null; };
  const rawNotes = new Map(input.rawNotes.map((n) => [Number(n.id), n] as const));
  for (const day of input.days) {
    const date = String(day.date ?? '') || null;
    const as = input.assignments[Number(day.id)] ?? [], ns = input.notes[Number(day.id)] ?? [];
    if (!as.length && !ns.length) continue;
    const zoneRows: RmpZoneRow[] = [
      ...as.map((a) => ({ minutes: clock(a.place?.place_time), text: String(a.notes ?? ''), placeZone: resolveTimeZone(a.place?.lat, a.place?.lng), hasPlace: true, who: data.who.get(Number(a.id)) ?? [] })),
      ...ns.map((n) => ({ minutes: clock(n.time), text: `${n.text ?? ''} ${n.time ?? ''}`, placeZone: null, hasPlace: false, who: rmpNoteIds(rawNotes.get(Number(n.id))?.rmp_people) })),
    ];
    const all = [...zoneRows, ...rmpDayAnchors(data.bookings, date, whoOf)];
    const zs = rmpRowZones(all, date), mixed = rmpRowMixedZones(all, date).slice(0, zoneRows.length) /* with the bookings' anchors, as the clock (P8 R1, Sol 3) */, conflicts = rmpRowClockConflicts(zoneRows, date);
    const mark = (o: any, i: number) => { o.rmp_zone = zs[i]; if (mixed[i].length) o.rmp_mixed = mixed[i]; if (conflicts[i]) o.rmp_conflict = conflicts[i]; };
    as.forEach((a, i) => mark(a, i));
    ns.forEach((n, i) => mark(n, as.length + i));
    // Which path (group) each row is on, when the day splits into groups, as numbers only: the share map draws one line
    // per path without being sent anyone's people (P5 R2, Sol).
    // The stops the share view draws, in its order: located, on the route, not a stay's own stop (SharedPlanView's lineRows),
    // so the paths and breaks marked here are the ones it joins (P6 R2, Sol 3).
    const located = as.filter((a) => a.place?.lat != null && a.accommodation_id == null && !a.route_excluded);
    const paths = rmpRouteGroups(located.map((a) => ({ kind: 'place', who: data.who.get(Number(a.id)) ?? [], a })));
    if (paths.length > 1) paths.forEach((g, gi) => g.forEach((e) => { (e.a.rmp_paths ??= []).push(gi); }));
    // The legs a flight-like booking breaks the day's line at (shared rmpFlightBreaks: the planner's rule, per leg and its
    // own travelers), bookings shown or not (P5 R5, Sol 3; P6 R1, Neon 1). Marked on the row the leg enters as the rows it
    // may not be joined from, so a row two paths share keeps the other path's road in (P6 R2, Astra 2, Sol 3).
    const breaks = rmpFlightBreaks(located.map((a) => ({ id: Number(a.id), minutes: clock(a.place?.place_time), who: data.who.get(Number(a.id)) ?? [] })), data.bookings, date, whoOf);
    for (const [from, to] of breaks) { const b = as.find((a) => Number(a.id) === to); if (b) (b.rmp_break_from ??= []).push(from); }
    for (const r of input.reservations) {
      const s = rmpOnDay(r.reservation_time, date), e = rmpOnDay(r.reservation_end_time, date);
      if (s == null && e == null) continue;
      const typed = data.bookings.find((b) => Number(b.id) === Number(r.id));
      const zz = rmpBookingZonesAt({ id: Number(r.id), title: r.title, location: r.location, type: r.type, startMin: s, endMin: e, who: whoOf(Number(r.id)), placeZone: r.place_id != null ? data.placeZone.get(Number(r.place_id)) ?? null : null, placeName: r.place_id != null ? data.placeName?.get(Number(r.place_id)) ?? null : null, fromZone: typed?.fromZone, toZone: typed?.toZone }, all, date);
      if (s != null) r.rmp_zone_start = zz.start;
      if (e != null && !zz.endUnknown) r.rmp_zone_end = zz.end; // no guessed arrival
    }
  }
}

/** Load, then enrich: the one call patch 0021 makes before the payload is assembled. */
export async function rmpShareEnrichLoaded(em: EntityManager, tripId: number, input: Omit<RmpShareInput, 'data'>, assignmentIds: number[]): Promise<void> {
  try {
    rmpShareEnrich({ ...input, data: await rmpShareLoad(em, tripId, assignmentIds) });
  } catch { /* the zones are an addition */ }
}
