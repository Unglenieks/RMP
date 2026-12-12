/**
 * RMP (P7 R2, Sol 1–3 / 8, Astra 2): the EMITTED calendar feed for the flight cases the round-2 reviewers probed, through the
 * real CalendarService on an in-memory database (the TREK calendar harness). Adapter tests passed while the serializer took
 * the departure's zone for a metadata-only flight's arrival, gave an unknown arrival a timed end, put a red-eye connection's
 * arrivals a day early, and let a linked origin repeated in Location vouch for the arrival. These assert the VEVENT lines.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';

vi.mock('../../../src/db/database', async () => {
  const { createSnapshotTestDb } = await import('../../helpers/db-mock');
  const db = createSnapshotTestDb();
  return { db, closeDb: () => {}, reinitialize: () => {}, getPlaceWithTags: () => null };
});

import { db as testDb } from '../../../src/db/database';
import { resetTestDb } from '../../helpers/test-db';
import { createUser, createTrip, createReservation, createPlace, createDay, createDayAssignment, createDayNote } from '../../helpers/factories';
import { PermissionsService } from '../../../src/nest/permissions/permissions.service';
import { ReservationsService } from '../../../src/nest/reservations/reservations.service';
import { ReservationsReadService } from '../../../src/nest/reservations/reservations-read.service';
import { BudgetService } from '../../../src/nest/budget/budget.service';
import { ExchangeRatesService } from '../../../src/nest/budget/exchange-rates.service';
import { CalendarService } from '../../../src/nest/calendar/calendar.service';
import { notificationsStub } from '../../helpers/notifications';
import { createTestAddonsService } from '../../helpers/test-addons';
import { accommodationsOver } from '../../helpers/accommodations-service';
import { createTestUnitOfWork, createTestAppSettingsRepo, createTestReservationsRepo, createTestReservationEndpointsRepo, createTestReservationTravelersRepo, createTestReservationDayPositionsRepo, createTestDayAccommodationsRepo, createTestDaysRepo, createTestDayNotesRepo, createTestPlacesRepo, createTestDayAssignmentsRepo, createTestTripMembersRepo, createTestUsersRepo, createTestTripsRepo, sharedTestOrm } from '../../helpers/test-uow';
import { createTestBudgetItemsRepo } from '../../helpers/files-repos';
import { budgetRepoArgs } from '../../helpers/budget-repos';
import type { TestOrm } from '../../helpers/test-orm';
import { insertRow } from '../../helpers/factories/rows';
import { ReservationEndpoints } from '../../../src/db/entities/ReservationEndpoints.entity';
import { FakeRealtimeService } from '../../helpers/fake-realtime';

const realtime = new FakeRealtimeService();
let svc: CalendarService;
let orm: TestOrm;
beforeAll(async () => {
  const budgetSvc = new BudgetService(new PermissionsService(await createTestAppSettingsRepo(testDb), await createTestUnitOfWork(testDb)), new ExchangeRatesService(), realtime, await createTestUnitOfWork(testDb), ...(await budgetRepoArgs(testDb)));
  svc = new CalendarService(
    new ReservationsService(new PermissionsService(await createTestAppSettingsRepo(testDb), await createTestUnitOfWork(testDb)), budgetSvc, realtime, notificationsStub(), new ReservationsReadService(await createTestReservationsRepo(testDb), await createTestReservationEndpointsRepo(testDb), await createTestReservationTravelersRepo(testDb), await createTestReservationDayPositionsRepo(testDb)), await accommodationsOver(testDb, realtime), await createTestUnitOfWork(testDb), await createTestReservationsRepo(testDb), await createTestReservationEndpointsRepo(testDb), await createTestReservationTravelersRepo(testDb), await createTestReservationDayPositionsRepo(testDb), await createTestDayAccommodationsRepo(testDb), await createTestDaysRepo(testDb), await createTestPlacesRepo(testDb), await createTestDayAssignmentsRepo(testDb), await createTestTripMembersRepo(testDb), await createTestUsersRepo(testDb), await createTestTripsRepo(testDb), await createTestBudgetItemsRepo(testDb), await createTestAddonsService(testDb)),
    await createTestTripsRepo(testDb), await createTestDaysRepo(testDb), await createTestDayNotesRepo(testDb), await createTestReservationsRepo(testDb),
  );
});
beforeEach(async () => { resetTestDb(testDb); orm = await sharedTestOrm(testDb); });
afterAll(() => { testDb.close(); });

/** The VEVENTs of the feed, unfolded. */
async function events(tripId: number): Promise<string[]> {
  const ics = (await svc.exportICS(tripId)).ics.replace(/\r\n /g, '');
  return ics.split('BEGIN:VEVENT').slice(1).map((e) => e.split('END:VEVENT')[0]);
}
const byUid = (evs: string[], uid: string) => evs.find((e) => e.includes(`UID:${uid}@trek`)) ?? '';
/** Sets a booking's columns directly (the calendar reads the rows as stored). */
const setRes = (id: number, cols: Record<string, unknown>) => testDb.prepare(`UPDATE reservations SET ${Object.keys(cols).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(cols), id);
const line = (ev: string, prop: 'DTSTART' | 'DTEND') => (new RegExp(`^${prop}[;:].*$`, 'm').exec(ev)?.[0] ?? '').trim();

/** A rally weekend: Friday Nov 6 to Monday Nov 9, 2026. */
function weekend() {
  const { user } = createUser(testDb);
  const trip = createTrip(testDb, user.id, { title: 'Car 669', start_date: '2026-11-06', end_date: '2026-11-09' });
  // The trip's own days (createTrip makes one per date), by date.
  const rows = testDb.prepare('SELECT id, date FROM days WHERE trip_id = ?').all(trip.id) as { id: number; date: string }[];
  const day = Object.fromEntries(['2026-11-06', '2026-11-07', '2026-11-08', '2026-11-09'].map((date, i) => [date, rows.find((d) => d.date === date) ?? createDay(testDb, trip.id, { date, day_number: 100 + i })]));
  return { trip, day };
}

describe('emitted feed: a metadata-only Flight (Astra 2, Sol 1)', () => {
  it('reads its arrival in the stored arrival zone, not the departure zone', async () => {
    const { trip, day } = weekend();
    const r = createReservation(testDb, trip.id, { title: 'DL 4150', type: 'flight', day_id: day['2026-11-06'].id });
    setRes(r.id, { reservation_time: '2026-11-06T18:00', reservation_end_time: '2026-11-06T18:40', end_day_id: day['2026-11-06'].id,
      metadata: JSON.stringify({ airline: 'Delta', flight_number: 'DL 4150', departure_airport: 'MQT', departure_timezone: 'America/Detroit', arrival_airport: 'MSP', arrival_timezone: 'America/Chicago' }) });
    const ev = byUid(await events(trip.id), `trek-res-${r.id}`);
    expect(line(ev, 'DTSTART')).toBe('DTSTART;TZID=America/Detroit:20261106T180000');
    expect(line(ev, 'DTEND')).toBe('DTEND;TZID=America/Chicago:20261106T184000'); // 100 minutes, not 40
  });
});

describe('emitted feed: one timed departure endpoint and the arrival on the booking (Astra 2, Sol 1)', () => {
  async function flight(title: string) {
    const { trip, day } = weekend();
    const r = createReservation(testDb, trip.id, { title, type: 'flight', day_id: day['2026-11-06'].id });
    setRes(r.id, { reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', end_day_id: day['2026-11-06'].id });
    await insertRow(orm, ReservationEndpoints, { reservation: r.id, role: 'from', sequence: 0, name: 'Marquette (MQT)', code: 'MQT', lat: 46.35, lng: -87.4, timezone: 'America/Detroit', local_time: '06:00', local_date: '2026-11-06' });
    return (await events(trip.id)).find((e) => e.includes(title.split(' ')[0])) ?? '';
  }
  it('an unknown arrival gets no timed end', async () => {
    const ev = await flight('DL4150 MQT → Unlisted Field');
    expect(line(ev, 'DTSTART')).toBe('DTSTART;TZID=America/Detroit:20261106T060000');
    expect(line(ev, 'DTEND')).toBe('');
  });
  it('a known arrival airport ends in its own zone', async () => {
    const ev = await flight('DL4151 MQT → MSP');
    expect(line(ev, 'DTEND')).toBe('DTEND;TZID=America/Chicago:20261106T062500');
  });
});

describe('emitted feed: an overnight connection (Sol 2)', () => {
  // PDX 19:30 PT Sunday → MSP 01:05 CT Monday, MSP 01:50 CT → MQT 03:15 ET Monday, filed on Sunday's rally day.
  async function redEye(legDates: boolean) {
    const { trip, day } = weekend();
    const sun = day['2026-11-08'].id;
    const r = createReservation(testDb, trip.id, { title: 'Red-eye home', type: 'flight', day_id: sun });
    const legs = [
      { from: 'PDX', to: 'MSP', airline: 'Delta', flight_number: 'DL 1712', dep_day_id: sun, dep_time: '19:30', arr_day_id: sun, arr_time: '01:05', ...(legDates ? { dep_date: '2026-11-08', arr_date: '2026-11-09' } : {}) },
      { from: 'MSP', to: 'MQT', airline: 'Delta', flight_number: 'DL 3911', dep_day_id: sun, dep_time: '01:50', arr_day_id: sun, arr_time: '03:15', ...(legDates ? { dep_date: '2026-11-09', arr_date: '2026-11-09' } : {}) },
    ];
    setRes(r.id, { reservation_time: '2026-11-08T19:30', reservation_end_time: '2026-11-09T03:15', end_day_id: sun, metadata: JSON.stringify({ airline: 'Delta', flight_number: 'DL 1712', legs }) });
    await insertRow(orm, ReservationEndpoints, { reservation: r.id, role: 'from', sequence: 0, name: 'Portland (PDX)', code: 'PDX', lat: 45.59, lng: -122.6, timezone: 'America/Los_Angeles', local_time: '19:30', local_date: '2026-11-08' });
    await insertRow(orm, ReservationEndpoints, { reservation: r.id, role: 'stop', sequence: 1, name: 'Minneapolis (MSP)', code: 'MSP', lat: 44.88, lng: -93.22, timezone: 'America/Chicago', local_time: '01:50', local_date: '2026-11-09' });
    await insertRow(orm, ReservationEndpoints, { reservation: r.id, role: 'to', sequence: 2, name: 'Marquette (MQT)', code: 'MQT', lat: 46.35, lng: -87.4, timezone: 'America/Detroit', local_time: '03:15', local_date: '2026-11-09' });
    const evs = await events(trip.id);
    return [byUid(evs, `trek-res-leg1-${r.id}`), byUid(evs, `trek-res-leg2-${r.id}`)];
  }
  for (const legDates of [false, true]) {
    it(`each arrival on its civil date, after the leg's departure (${legDates ? 'civil dates on the legs' : 'rally-day leg ids only'})`, async () => {
      const [leg1, leg2] = await redEye(legDates);
      expect(line(leg1, 'DTSTART')).toBe('DTSTART;TZID=America/Los_Angeles:20261108T193000');
      expect(line(leg1, 'DTEND')).toBe('DTEND;TZID=America/Chicago:20261109T010500');
      expect(line(leg2, 'DTSTART')).toBe('DTSTART;TZID=America/Chicago:20261109T015000');
      expect(line(leg2, 'DTEND')).toBe('DTEND;TZID=America/Detroit:20261109T031500');
    });
  }
  it('a leg without endpoint rows takes its airports\' zones, not the booking\'s outer pair (Neon 2)', async () => {
    const { trip, day } = weekend();
    const fri = day['2026-11-06'].id;
    const r = createReservation(testDb, trip.id, { title: 'Outbound', type: 'flight', day_id: fri });
    setRes(r.id, { reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T10:00', end_day_id: fri, metadata: JSON.stringify({ departure_timezone: 'America/Detroit', arrival_timezone: 'America/Los_Angeles', legs: [
      { from: 'MQT', to: 'MSP', dep_day_id: fri, dep_time: '06:00', arr_day_id: fri, arr_time: '06:25' },
      { from: 'MSP', to: 'PDX', dep_day_id: fri, dep_time: '08:10', arr_day_id: fri, arr_time: '10:00' }] }) });
    const evs = await events(trip.id);
    expect(line(byUid(evs, `trek-res-leg1-${r.id}`), 'DTEND')).toBe('DTEND;TZID=America/Chicago:20261106T062500');
    expect(line(byUid(evs, `trek-res-leg2-${r.id}`), 'DTSTART')).toBe('DTSTART;TZID=America/Chicago:20261106T081000');
  });
});

describe('emitted feed: a linked venue and the arrival (Sol 3)', () => {
  async function linked(title: string, location: string, place: { name: string; lat: number; lng: number }) {
    const { trip, day } = weekend();
    const p = createPlace(testDb, trip.id, place);
    const r = createReservation(testDb, trip.id, { title, type: 'other', day_id: day['2026-11-06'].id });
    setRes(r.id, { reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T07:25', end_day_id: day['2026-11-06'].id, location, place_id: p.id });
    return (await events(trip.id)).find((e) => e.includes('DL 4150') || e.includes('DL 3911')) ?? '';
  }
  it('a linked origin repeated in Location does not vouch for an unknown arrival', async () => {
    const ev = await linked('DL 4150 MQT 06:00 (ET) → Unlisted Field 07:25', 'Sawyer International Airport (MQT)', { name: 'Sawyer International Airport (MQT)', lat: 46.35, lng: -87.4 });
    expect(line(ev, 'DTSTART')).toBe('DTSTART;TZID=America/New_York:20261106T060000');
    expect(line(ev, 'DTEND')).toBe('');
  });
  it('a genuine linked destination still gives the arrival its zone', async () => {
    const ev = await linked('DL 3911 MSP 06:00 (CT) → Unlisted Field 07:25', 'RRC shop, Marquette', { name: 'RRC shop', lat: 46.54, lng: -87.4 });
    expect(line(ev, 'DTSTART')).toBe('DTSTART;TZID=America/Chicago:20261106T060000');
    expect(line(ev, 'DTEND')).toBe('DTEND;TZID=America/Detroit:20261106T072500');
  });
});

describe('emitted feed: the P8 R1 shapes (Sol 1, 2, 3 / Opus 1, 5)', () => {
  it('a flight dated before the plan (no day links) exports on its own date', async () => {
    const { trip } = weekend();
    const r = createReservation(testDb, trip.id, { title: 'P8 Metro flight prior to plan', type: 'flight' });
    setRes(r.id, { reservation_time: '2026-11-03T18:00', reservation_end_time: '2026-11-03T18:40', metadata: '{}' });
    await insertRow(orm, ReservationEndpoints, { reservation: r.id, role: 'from', sequence: 0, name: 'MQT', code: 'MQT', lat: 46.35, lng: -87.4, timezone: 'America/Detroit', local_time: '18:00', local_date: '2026-11-03' });
    await insertRow(orm, ReservationEndpoints, { reservation: r.id, role: 'to', sequence: 1, name: 'MSP', code: 'MSP', lat: 44.88, lng: -93.22, timezone: 'America/Chicago', local_time: '18:40', local_date: '2026-11-03' });
    const ev = byUid(await events(trip.id), `trek-res-${r.id}`);
    expect([line(ev, 'DTSTART'), line(ev, 'DTEND')]).toEqual(['DTSTART;TZID=America/Detroit:20261103T180000', 'DTEND;TZID=America/Chicago:20261103T184000']);
  });
  it('a connection with its airports in metadata only exports both legs on their civil dates (Opus #12)', async () => {
    const { trip, day } = weekend();
    const sun = day['2026-11-08'].id;
    const r = createReservation(testDb, trip.id, { title: 'Red-eye home MD-only (test)', type: 'flight', day_id: sun });
    setRes(r.id, { reservation_time: '2026-11-08T19:30', reservation_end_time: '2026-11-09T03:15', end_day_id: sun, metadata: JSON.stringify({ airline: 'Delta', flight_number: 'DL 1700', departure_airport: 'PDX', arrival_airport: 'MQT', departure_timezone: 'America/Los_Angeles', arrival_timezone: 'America/Detroit', legs: [
      { from: 'PDX', to: 'MSP', airline: 'Delta', flight_number: 'DL 1700', dep_day_id: sun, dep_time: '19:30', arr_day_id: sun, arr_time: '01:05' },
      { from: 'MSP', to: 'MQT', airline: 'Delta', flight_number: 'DL 3900', dep_day_id: sun, dep_time: '02:10', arr_day_id: sun, arr_time: '03:15' }] }) });
    const evs = await events(trip.id);
    const l1 = byUid(evs, `trek-res-leg1-${r.id}`), l2 = byUid(evs, `trek-res-leg2-${r.id}`);
    expect([line(l1, 'DTSTART'), line(l1, 'DTEND')]).toEqual(['DTSTART;TZID=America/Los_Angeles:20261108T193000', 'DTEND;TZID=America/Chicago:20261109T010500']);
    expect([line(l2, 'DTSTART'), line(l2, 'DTEND')]).toEqual(['DTSTART;TZID=America/Chicago:20261109T021000', 'DTEND;TZID=America/Detroit:20261109T031500']);
  });
  it('a row for two people after one of them flew is marked as read in two zones (Sol 3)', async () => {
    const { user } = createUser(testDb);
    const { user: other } = createUser(testDb);
    const trip = createTrip(testDb, user.id, { title: 'Split crew', start_date: '2026-11-05', end_date: '2026-11-06' });
    const thu = (testDb.prepare('SELECT id FROM days WHERE trip_id = ? AND date = ?').get(trip.id, '2026-11-05') as { id: number }).id;
    const shop = createPlace(testDb, trip.id, { name: 'RRC shop', lat: 46.54, lng: -87.4 });
    const a = createDayAssignment(testDb, thu, shop.id, { notes: 'Pack' });
    testDb.prepare('UPDATE day_assignments SET assignment_time = ? WHERE id = ?').run('16:00', a.id);
    for (const u of [user.id, other.id]) testDb.prepare('INSERT INTO assignment_participants (assignment_id, user_id) VALUES (?, ?)').run(a.id, u);
    const f = createReservation(testDb, trip.id, { title: 'DL 4150', type: 'flight', day_id: thu });
    setRes(f.id, { reservation_time: '2026-11-05T18:00', reservation_end_time: '2026-11-05T18:40', end_day_id: thu, metadata: '{}' });
    await insertRow(orm, ReservationEndpoints, { reservation: f.id, role: 'from', sequence: 0, name: 'MQT', code: 'MQT', lat: 46.35, lng: -87.4, timezone: 'America/Detroit', local_time: '18:00', local_date: '2026-11-05' });
    await insertRow(orm, ReservationEndpoints, { reservation: f.id, role: 'to', sequence: 1, name: 'MSP', code: 'MSP', lat: 44.88, lng: -93.22, timezone: 'America/Chicago', local_time: '18:40', local_date: '2026-11-05' });
    testDb.prepare('INSERT INTO reservation_travelers (reservation_id, user_id) VALUES (?, ?)').run(f.id, other.id);
    const n = createDayNote(testDb, thu, trip.id, { text: 'Gear check with both crew', time: '19:00' });
    testDb.prepare('UPDATE day_notes SET rmp_people = ? WHERE id = ?').run(JSON.stringify([user.id, other.id]), n.id);
    const ev = byUid(await events(trip.id), `trek-note-${n.id}`);
    expect(ev).toContain('Times differ by group');
  });
});

describe('emitted feed: the metadata-only connection after the last plan day, as the editor saves it (P9, Sol 1)', () => {
  it('each leg arrives after it departs and the connection leaves after the first leg lands', async () => {
    const { trip, day } = weekend();
    const mon = day['2026-11-09'].id;
    const r = createReservation(testDb, trip.id, { title: 'Red-eye home MD-only (last night)', type: 'flight', day_id: mon });
    setRes(r.id, { reservation_time: '2026-11-09T19:30', reservation_end_time: '2026-11-10T03:15', end_day_id: mon, metadata: JSON.stringify({ airline: 'Delta', flight_number: 'DL 1700', departure_airport: 'PDX', arrival_airport: 'MQT', departure_timezone: 'America/Los_Angeles', arrival_timezone: 'America/Detroit', legs: [
      { from: 'PDX', to: 'MSP', airline: 'Delta', flight_number: 'DL 1700', dep_day_id: mon, dep_time: '19:30', arr_day_id: mon, arr_time: '01:05', dep_date: '2026-11-09', arr_date: '2026-11-10' },
      { from: 'MSP', to: 'MQT', airline: 'Delta', flight_number: 'DL 3900', dep_day_id: mon, dep_time: '01:50', arr_day_id: mon, arr_time: '03:15', dep_date: '2026-11-10', arr_date: '2026-11-10' }] }) });
    const evs = await events(trip.id);
    const l1 = byUid(evs, `trek-res-leg1-${r.id}`), l2 = byUid(evs, `trek-res-leg2-${r.id}`);
    expect([line(l1, 'DTSTART'), line(l1, 'DTEND')]).toEqual(['DTSTART;TZID=America/Los_Angeles:20261109T193000', 'DTEND;TZID=America/Chicago:20261110T010500']);
    expect([line(l2, 'DTSTART'), line(l2, 'DTEND')]).toEqual(['DTSTART;TZID=America/Chicago:20261110T015000', 'DTEND;TZID=America/Detroit:20261110T031500']);
  });
});
