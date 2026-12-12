// RMP (P8 R1, Sol 1, 2 / Opus 1, 2): an unchanged save leaves the stored record identical, on both editor shells, for every
// legacy shape the reviewers seeded (their probe records, verbatim): the persisted payload's schedule equals the stored one,
// and what the feed (its leg reader) and the printout read from it is what they read before. A changed save reads each
// end on its civil date through the same shared reader.
import { describe, expect, it } from 'vitest'
import { buildDay, buildReservation } from '../../tests/helpers/factories'
import type { Reservation } from '../types'
import { buildTransportPayload, readTransportMeta, seedTransportRoute, transportFieldsFrom, transportTypeOf, type TransportPayloadOptions } from '../components/Planner/transportEndpoints'
import { rmpFollowDay, rmpFollowWaypoints, rmpLegOrderProblem, rmpTransportFormMissing } from './transportDates'
import { rmpLegClocks } from '../../../server/src/rmp/feed'
import { appendixLegs } from './printModel'
import { rmpMeta } from '@trek/shared'

// Car 669's plan days (Thu Nov 5 – Mon Nov 9), Sunday = 9 as in the reviewers' instance.
const days = [5, 6, 7, 8, 9].map((d, i) => buildDay({ id: 5 + i, date: `2026-11-0${d}`, day_number: i + 1 }))
const SUN = 8, FRI = 6
const ep = (role: string, sequence: number, code: string, tz: string, local_date: string | null, local_time: string | null) =>
  ({ id: 100 + sequence, reservation_id: 1, role, sequence, name: `${code} airport (${code})`, code, lat: 45, lng: -100, timezone: tz, local_date, local_time })

/** Sol's legacy overnight connection: dated outer endpoints, Sunday filing, no civil dates on the legs. */
const solOvernight = () => buildReservation({ id: 21, type: 'flight', title: 'P8 legacy overnight connection', day_id: SUN, end_day_id: SUN, reservation_time: '2026-11-08T19:30', reservation_end_time: '2026-11-09T03:15', confirmation_number: 'R2PROBE',
  metadata: { legs: [
    { from: 'PDX', to: 'MSP', dep_day_id: SUN, arr_day_id: SUN, dep_time: '19:30', arr_time: '01:05', flight_number: 'DL 901', confirmation_number: 'P8LEGONE' },
    { from: 'MSP', to: 'MQT', dep_day_id: SUN, arr_day_id: SUN, dep_time: '01:45', arr_time: '03:15', flight_number: 'DL 902', confirmation_number: 'P8LEGTWO' }] } as never,
  endpoints: [ep('from', 0, 'PDX', 'America/Los_Angeles', '2026-11-08', '19:30'), ep('stop', 1, 'MSP', 'America/Chicago', '2026-11-09', '01:05'), ep('to', 2, 'MQT', 'America/Detroit', '2026-11-09', '03:15')] as never })
/** Sol's flight dated two days before the plan: dated endpoints, no day links. */
const solUnfiled = () => buildReservation({ id: 22, type: 'flight', title: 'P8 Metro flight prior to plan', day_id: null as never, end_day_id: null as never, reservation_time: '2026-11-03T18:00', reservation_end_time: '2026-11-03T18:40', metadata: {} as never,
  endpoints: [ep('from', 0, 'MQT', 'America/Detroit', '2026-11-03', '18:00'), ep('to', 1, 'MSP', 'America/Chicago', '2026-11-03', '18:40')] as never })
/** Opus's #12: a connection with its airports in metadata only (the agent/import shape). */
const opusMetaOnly = () => buildReservation({ id: 12, type: 'flight', title: 'Red-eye home MD-only (test)', day_id: SUN, end_day_id: SUN, reservation_time: '2026-11-08T19:30', reservation_end_time: '2026-11-09T03:15', confirmation_number: 'REDEYE1',
  metadata: { airline: 'Delta', flight_number: 'DL 1700', departure_airport: 'PDX', arrival_airport: 'MQT', departure_timezone: 'America/Los_Angeles', arrival_timezone: 'America/Detroit', legs: [
    { from: 'PDX', to: 'MSP', airline: 'Delta', flight_number: 'DL 1700', dep_day_id: SUN, dep_time: '19:30', arr_day_id: SUN, arr_time: '01:05' },
    { from: 'MSP', to: 'MQT', airline: 'Delta', flight_number: 'DL 3900', dep_day_id: SUN, dep_time: '02:10', arr_day_id: SUN, arr_time: '03:15' }] } as never, endpoints: [] as never })
/** Opus's #11: one leg in metadata only, stored double-encoded by an older import. */
const opusDoubleEncoded = () => buildReservation({ id: 11, type: 'flight', title: 'MD-only DL 2001 MQT → MSP (test)', status: 'confirmed', day_id: FRI + 1, end_day_id: FRI + 1, reservation_time: '2026-11-06T07:00', reservation_end_time: '2026-11-06T07:30', confirmation_number: 'MDONLY1',
  metadata: JSON.stringify(JSON.stringify({ airline: 'Delta', flight_number: 'DL 2001', departure_airport: 'MQT', arrival_airport: 'MSP', departure_timezone: 'America/Detroit', arrival_timezone: 'America/Chicago' })) as never, endpoints: [] as never })
/** Neon's red-eye #12 as the P7 R2 form saved it: civil dates on the legs. */
const neonRedEye = () => buildReservation({ id: 13, type: 'flight', title: 'DL 9001/9002', day_id: SUN, end_day_id: SUN, reservation_time: '2026-11-08T19:30', reservation_end_time: '2026-11-09T03:15',
  metadata: { legs: [
    { from: 'PDX', to: 'MSP', flight_number: 'DL 9001', dep_day_id: SUN, dep_time: '19:30', arr_day_id: SUN, arr_time: '01:05', dep_date: '2026-11-08', arr_date: '2026-11-09' },
    { from: 'MSP', to: 'MQT', flight_number: 'DL 9002', dep_day_id: SUN, dep_time: '01:55', arr_day_id: SUN, arr_time: '03:15', dep_date: '2026-11-09', arr_date: '2026-11-09' }] } as never,
  endpoints: [ep('from', 0, 'PDX', 'America/Los_Angeles', '2026-11-08', '19:30'), ep('stop', 1, 'MSP', 'America/Chicago', '2026-11-09', '01:55'), ep('to', 2, 'MQT', 'America/Detroit', '2026-11-09', '03:15')] as never })

const SHELLS = { desktop: { stop: false, anchor: false }, phone: { stop: true, anchor: true } } as const

/** The form as a shell opens it on a saved booking (useTransportForm.seed, then its follow rules), unchanged. */
function opened(r: Reservation, shell: keyof typeof SHELLS) {
  const type = transportTypeOf(r.type, 'flight')
  const form = transportFieldsFrom(r, days, type)
  const route = seedTransportRoute(r, readTransportMeta(r), type, days, { isEdit: true, stopDaysFromEndpoints: SHELLS[shell].stop })
  return { form: { ...form, end_day_id: rmpFollowDay(form.start_day_id, form.end_day_id) }, waypoints: rmpFollowWaypoints(route.waypoints), trainWaypoints: route.trainWaypoints, fromPick: route.fromPick, toPick: route.toPick, carStops: route.carStops }
}
const saveOpts = (r: Reservation, shell: keyof typeof SHELLS): TransportPayloadOptions => ({ reservation: r, prefill: null, budgetEnabled: false, anchorOnStations: SHELLS[shell].anchor, ...(shell === 'desktop' ? { url: '' } : {}) })
const stripEp = (e: Record<string, unknown>) => ({ role: e.role, sequence: e.sequence, name: e.name, code: e.code ?? null, lat: e.lat, lng: e.lng, timezone: e.timezone ?? null, local_date: e.local_date ?? null, local_time: e.local_time ?? null })
const dayDate = (id: number) => days.find(d => d.id === id)?.date ?? undefined
/** What the feed's per-leg events read from a record (the feed's rmpLegClocks, over the shared reader). */
const feedLegs = (rec: { metadata?: unknown; endpoints?: unknown }) => {
  const m = rmpMeta(rec.metadata)
  const legs = Array.isArray(m.legs) ? (m.legs as Record<string, unknown>[]) : []
  return legs.length < 2 ? null : rmpLegClocks(legs, (rec.endpoints ?? []) as never, m, dayDate, () => null)?.map(l => [`${l.dep.date} ${l.dep.time}`, l.arr ? `${l.arr.date} ${l.arr.time}` : null])
}

describe('an unchanged Update leaves the stored record identical (P8 R1, Sol 1, 2 / Opus 1)', () => {
  const shapes: [string, () => Reservation][] = [['Sol legacy overnight connection', solOvernight], ['Sol unfiled flight before the plan', solUnfiled], ['Opus metadata-only connection', opusMetaOnly], ['Opus double-encoded metadata', opusDoubleEncoded], ['Neon red-eye with civil leg dates', neonRedEye]]
  for (const [name, make] of shapes) {
    for (const shell of ['desktop', 'phone'] as const) {
      it(`${name}, ${shell}: persisted payload = stored record; feed and print read the same`, () => {
        const r = make()
        const p = buildTransportPayload(opened(r, shell), days, saveOpts(r, shell))
        expect(rmpTransportFormMissing(opened(r, shell).form, opened(r, shell).waypoints, {}, {}, r, days)).toBeNull() // Update is not held back
        expect([p.day_id, p.end_day_id, p.reservation_time, p.reservation_end_time]).toEqual([r.day_id ?? null, r.end_day_id ?? null, r.reservation_time, r.reservation_end_time])
        expect(p.endpoints).toEqual((r.endpoints ?? []).map(e => stripEp(e as never)))
        expect(p.metadata).toEqual(rmpMeta(r.metadata))
        // The stored record read again: the feed's legs and the printed legs are what they were.
        const persisted = { ...r, ...p }
        expect(feedLegs(persisted)).toEqual(feedLegs(r))
        expect(appendixLegs(persisted, days)).toEqual(appendixLegs(r, days))
      })
    }
  }

  it('the legacy overnight connection reads its MSP clocks on Monday (feed, print and the editor\'s pickers)', () => {
    const r = solOvernight()
    expect(feedLegs(r)).toEqual([['2026-11-08 19:30', '2026-11-09 01:05'], ['2026-11-09 01:45', '2026-11-09 03:15']])
    expect(appendixLegs(r, days)[0]).toContain('Mon, Nov 9 01:05')
    for (const shell of ['desktop', 'phone'] as const) {
      const msp = opened(r, shell).waypoints[1]
      expect([msp.arrDayId, msp.depDayId]).toEqual([9, 9]) // Monday's picker, as the feed reads them
    }
  })

  it('a title-only edit of the legacy connection keeps every clock and date; a code edit reaches its leg', () => {
    const r = solOvernight()
    const d = opened(r, 'phone')
    const p = buildTransportPayload({ ...d, form: { ...d.form, title: 'Red-eye home' }, waypoints: d.waypoints.map((w, i) => (i === 1 ? { ...w, confirmation_number: 'NEWCODE' } : w)) }, days, saveOpts(r, 'phone'))
    expect([p.title, p.reservation_time, p.reservation_end_time, p.day_id, p.end_day_id]).toEqual(['Red-eye home', r.reservation_time, r.reservation_end_time, SUN, SUN])
    const legs = (p.metadata as { legs: Record<string, unknown>[] }).legs
    expect(legs.map(l => [l.dep_day_id, l.dep_time, l.arr_day_id, l.arr_time])).toEqual([[SUN, '19:30', SUN, '01:05'], [SUN, '01:45', SUN, '03:15']])
    expect(legs[1].confirmation_number).toBe('NEWCODE')
  })

  it('a changed connection departure is saved on its civil Monday and filed on Sunday', () => {
    const r = solOvernight()
    const d = opened(r, 'desktop')
    const p = buildTransportPayload({ ...d, waypoints: d.waypoints.map((w, i) => (i === 1 ? { ...w, depTime: '01:50' } : w)) }, days, saveOpts(r, 'desktop'))
    const legs = (p.metadata as { legs: Record<string, unknown>[] }).legs
    expect(legs.map(l => [l.dep_date, l.arr_date, l.dep_day_id, l.arr_day_id])).toEqual([['2026-11-08', '2026-11-09', SUN, SUN], ['2026-11-09', '2026-11-09', SUN, SUN]])
    expect(feedLegs(p as never)).toEqual([['2026-11-08 19:30', '2026-11-09 01:05'], ['2026-11-09 01:50', '2026-11-09 03:15']])
  })

  it('the unfiled flight edited in its clocks keeps its Nov 3 date (blank pickers left as they opened)', () => {
    const r = solUnfiled()
    const d = opened(r, 'phone')
    expect([d.waypoints[0].depDayId, d.waypoints[1].arrDayId]).toEqual(['', ''])
    const p = buildTransportPayload({ ...d, waypoints: d.waypoints.map((w, i) => (i === 1 ? { ...w, arrTime: '18:45' } : w)) }, days, saveOpts(r, 'phone'))
    expect([p.reservation_time, p.reservation_end_time, p.day_id, p.end_day_id]).toEqual(['2026-11-03T18:00', '2026-11-03T18:45', null, null])
    expect((p.endpoints as { local_date: string }[]).map(e => e.local_date)).toEqual(['2026-11-03', '2026-11-03'])
  })

  it('the metadata-only connection edited in a clock keeps both legs and DL 3900', () => {
    const r = opusMetaOnly()
    const d = opened(r, 'desktop')
    expect(d.waypoints).toHaveLength(3)
    const p = buildTransportPayload({ ...d, waypoints: d.waypoints.map((w, i) => (i === 1 ? { ...w, depTime: '02:20' } : w)) }, days, saveOpts(r, 'desktop'))
    const m = p.metadata as { legs: Record<string, unknown>[]; departure_airport: string; arrival_airport: string }
    expect([m.departure_airport, m.arrival_airport]).toEqual(['PDX', 'MQT'])
    expect(m.legs.map(l => [l.from, l.to, l.flight_number, l.dep_time])).toEqual([['PDX', 'MSP', 'DL 1700', '19:30'], ['MSP', 'MQT', 'DL 3900', '02:20']])
  })
})

describe('leg order (P8 R1, Opus 2)', () => {
  const rows = (stopArr: number, stopDep: number) => [
    { airport: { tz: 'America/Los_Angeles' }, depDayId: SUN, depTime: '19:30', arrDayId: '', arrTime: '' },
    { airport: { tz: 'America/Chicago' }, arrDayId: stopArr, arrTime: '01:05', depDayId: stopDep, depTime: '02:10' },
    { airport: { tz: 'America/Detroit' }, arrDayId: 9, arrTime: '03:15', depDayId: '', depTime: '' },
  ] as never
  it('a connection that departs before the leg into it lands is refused, with the reason', () => {
    expect(rmpLegOrderProblem(rows(9, SUN), days)).toBe("Leg 2 departs before leg 1 lands: check the stop's departure day.")
    expect(rmpLegOrderProblem(rows(9, 9), days)).toBeNull()
  })
})

// ---- P8 R2 (Sol 1): Sol's connection moved onto the LAST rally night: Mon Nov 9 19:30 PT → Tue Nov 10 01:05/01:45 CT →
// 03:15 ET, filed on Monday (the plan's last day). Tuesday is no plan day.
const MON = 9
const solLastNight = () => buildReservation({ id: 31, type: 'flight', title: 'P8 return connection on final rally night', day_id: MON, end_day_id: MON, reservation_time: '2026-11-09T19:30', reservation_end_time: '2026-11-10T03:15', confirmation_number: 'R2PROBE',
  metadata: { legs: [
    { from: 'PDX', to: 'MSP', dep_day_id: MON, arr_day_id: MON, dep_time: '19:30', arr_time: '01:05', flight_number: 'DL 901', confirmation_number: 'P8LEGONE' },
    { from: 'MSP', to: 'MQT', dep_day_id: MON, arr_day_id: MON, dep_time: '01:45', arr_time: '03:15', flight_number: 'DL 902', confirmation_number: 'P8LEGTWO' }] } as never,
  endpoints: [ep('from', 0, 'PDX', 'America/Los_Angeles', '2026-11-09', '19:30'), ep('stop', 1, 'MSP', 'America/Chicago', '2026-11-10', '01:05'), ep('to', 2, 'MQT', 'America/Detroit', '2026-11-10', '03:15')] as never })

describe('a connection after the last plan day can be updated (P8 R2, Sol 1)', () => {
  for (const shell of ['desktop', 'phone'] as const) {
    it(`${shell}: opens without an order error, an unchanged Update keeps the record, the feed and paper read Tuesday`, () => {
      const r = solLastNight()
      const d = opened(r, shell)
      expect(rmpTransportFormMissing(d.form, d.waypoints, {}, {}, r, days)).toBeNull()
      const p = buildTransportPayload(d, days, saveOpts(r, shell))
      expect([p.day_id, p.end_day_id, p.reservation_time, p.reservation_end_time]).toEqual([MON, MON, r.reservation_time, r.reservation_end_time])
      expect(p.endpoints).toEqual((r.endpoints ?? []).map(e => stripEp(e as never)))
      expect(p.metadata).toEqual(rmpMeta(r.metadata))
      expect(feedLegs({ ...r, ...p } as never)).toEqual([['2026-11-09 19:30', '2026-11-10 01:05'], ['2026-11-10 01:45', '2026-11-10 03:15']])
      expect(appendixLegs({ ...r, ...p }, days)[1]).toContain('Tue, Nov 10 01:45')
    })
    it(`${shell}: a title edit and a changed connection clock keep Tuesday`, () => {
      const r = solLastNight()
      const d = opened(r, shell)
      const p = buildTransportPayload({ ...d, form: { ...d.form, title: 'Return' }, waypoints: d.waypoints.map((w, i) => (i === 1 ? { ...w, depTime: '01:50' } : w)) }, days, saveOpts(r, shell))
      expect(p.title).toBe('Return')
      expect(rmpTransportFormMissing(d.form, d.waypoints.map((w, i) => (i === 1 ? { ...w, depTime: '01:50' } : w)), {}, {}, r, days)).toBeNull()
      expect(feedLegs(p as never)).toEqual([['2026-11-09 19:30', '2026-11-10 01:05'], ['2026-11-10 01:50', '2026-11-10 03:15']])
      expect([p.reservation_end_time, p.end_day_id]).toEqual(['2026-11-10T03:15', MON])
      expect((p.endpoints as { local_date: string }[]).map(e => e.local_date)).toEqual(['2026-11-09', '2026-11-10', '2026-11-10'])
    })
  }
})

// ---- P9 (Sol 1): the metadata-only connection (airports and legs in metadata, no airport rows) on the last rally night,
// one layover clock edited (01:45 → 01:50) on either shell: Tuesday stays Tuesday on the booking, both legs and the feed.
const metaLastNight = () => buildReservation({ id: 32, type: 'flight', title: 'Red-eye home MD-only (last night)', day_id: MON, end_day_id: MON, reservation_time: '2026-11-09T19:30', reservation_end_time: '2026-11-10T03:15', confirmation_number: 'REDEYE1',
  metadata: { airline: 'Delta', flight_number: 'DL 1700', departure_airport: 'PDX', arrival_airport: 'MQT', departure_timezone: 'America/Los_Angeles', arrival_timezone: 'America/Detroit', legs: [
    { from: 'PDX', to: 'MSP', airline: 'Delta', flight_number: 'DL 1700', dep_day_id: MON, dep_time: '19:30', arr_day_id: MON, arr_time: '01:05', dep_date: '2026-11-09', arr_date: '2026-11-10' },
    { from: 'MSP', to: 'MQT', airline: 'Delta', flight_number: 'DL 3900', dep_day_id: MON, dep_time: '01:45', arr_day_id: MON, arr_time: '03:15', dep_date: '2026-11-10', arr_date: '2026-11-10' }] } as never, endpoints: [] as never })
/** Instant of "YYYY-MM-DD HH:MM" in a zone (for chronology checks). */
const instant = (when: string, zone: string) => { const [d, t] = when.split(' '); const ms = Date.parse(`${d}T${t}:00Z`); const p = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(new Date(ms)).find(x => x.type === 'timeZoneName')!.value; const m = /GMT([+-])(\d{2}):(\d{2})/.exec(p)!; return ms - (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60000 }

describe('a metadata-only connection after the last plan day keeps Tuesday through a clock edit (P9, Sol 1)', () => {
  for (const shell of ['desktop', 'phone'] as const) {
    it(`${shell}: 01:45 → 01:50 saves Tuesday on the booking and both legs; the feed reads each leg in time order`, () => {
      const r = metaLastNight()
      const d = opened(r, shell)
      const rows = d.waypoints.map((w, i) => (i === 1 ? { ...w, depTime: '01:50' } : w))
      expect(rmpTransportFormMissing(d.form, rows, {}, {}, r, days)).toBeNull()
      const p = buildTransportPayload({ ...d, waypoints: rows }, days, saveOpts(r, shell))
      expect([p.reservation_time, p.reservation_end_time, p.day_id, p.end_day_id]).toEqual(['2026-11-09T19:30', '2026-11-10T03:15', MON, MON])
      const legs = (p.metadata as { legs: Record<string, unknown>[] }).legs
      expect(legs.map(l => [l.dep_date, l.dep_time, l.arr_date, l.arr_time, l.dep_day_id, l.arr_day_id])).toEqual([['2026-11-09', '19:30', '2026-11-10', '01:05', MON, MON], ['2026-11-10', '01:50', '2026-11-10', '03:15', MON, MON]])
      const feed = feedLegs(p as never)!
      expect(feed).toEqual([['2026-11-09 19:30', '2026-11-10 01:05'], ['2026-11-10 01:50', '2026-11-10 03:15']])
      // Each event's arrival after its departure, and the connection after the first landing (the feed's instants).
      expect(instant(feed[0][1]!, 'America/Chicago')).toBeGreaterThan(instant(feed[0][0], 'America/Los_Angeles'))
      expect(instant(feed[1][0], 'America/Chicago')).toBeGreaterThan(instant(feed[0][1]!, 'America/Chicago'))
      expect(instant(feed[1][1]!, 'America/Detroit')).toBeGreaterThan(instant(feed[1][0], 'America/Chicago'))
    })
  }
})
