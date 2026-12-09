// Print/feed zone parity (Panel FT2 R5, Sol and Astra): the printout and the calendar feed take every row's zone
// from one function, rmpRowZones (overlay/shared/src/rmp/rally.ts), and this checks that function on the cases that
// split them before, and that both surfaces still call it.
//   node --experimental-strip-types tools/test_zones.mts
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { rmpRowMixedZones, zonesFromText, rmpClockTags, rmpWrittenOffsetFor, rmpWrittenOffsetToUse, rmpDayHasBothTags, rmpExplicitOffset, rmpExplicitOffsets, rmpInstantKey, rmpIsFallBackNight, rmpRowEndUtc, rmpRowStartUtc, rmpRowZones, rmpBookingEndWritten, rmpBookingEndUnknown, rmpBookingZonesKnown, rmpBookingZonesAt, rmpDayAnchors, rmpOnDay, rmpOneInstantZone, rmpClockConflict, rmpBoundZones, rmpFlightBreaks, rmpIsFlightLike, rmpBookingZonesOnDays, rmpPlanDayOf, rmpSameZone, rmpLinkedPlaceIsOrigin, rmpBookingZones, type RmpZoneRow } from '../overlay/shared/src/rmp/rally.ts'

const CT = 'America/Chicago', ET = 'America/New_York'
const place = (minutes: number, text: string, zone: string): RmpZoneRow => ({ minutes, text, placeZone: zone, hasPlace: true })
const note = (minutes: number | null, text: string): RmpZoneRow => ({ minutes, text, placeZone: null, hasPlace: false })

// Astra R5: Rockford IL, a 15:20 venue row written in ET, then a place-less 15:25 reminder: Central, on both.
let z = rmpRowZones([place(15 * 60 + 20, 'Call the shop 15:20 (ET)', CT), note(15 * 60 + 25, 'Reminder: fuel the truck')])
assert.deepEqual(z, [ET, CT], 'a zone written on a venue row stays on that row')

// Sol R5: Saturday night, a 01:10 courthouse row tagged ET, then an unzoned 01:20 call (rally minutes past 24:00).
z = rmpRowZones([place(1440 + 70, 'Courthouse 01:10 (ET)', CT), note(1440 + 80, 'Call time')])
assert.deepEqual(z, [ET, CT], 'after midnight too')

// A note before any place row takes the first place's zone; after the crew moves, the later place's.
z = rmpRowZones([note(6 * 60, 'Wake'), place(8 * 60, 'Leave Marquette', ET), place(14 * 60, 'Arrive Rockford', CT), note(15 * 60, 'Dinner')])
assert.deepEqual(z, [ET, ET, CT, CT])

// A note's own written zone wins; an untimed place-less row has none.
z = rmpRowZones([place(8 * 60, 'HQ', CT), note(9 * 60, 'Call home 09:00 ET'), note(null, 'Bring the jugs')])
assert.deepEqual(z, [CT, ET, null])

// Field test 5, B1: two groups in two states. The Marquette crew's 03:50 (+1) wake-up is where THEY are (their 16:30
// shop row), not at the Boise crew's 17:30 shop; a row for everyone still reads the latest place; a person with no
// place row of their own reads anyone's.
const MT = 'America/Boise'
const pw = (minutes: number, text: string, zone: string, who: number[]): RmpZoneRow => ({ ...place(minutes, text, zone), who })
const nw = (minutes: number, text: string, who: number[]): RmpZoneRow => ({ ...note(minutes, text), who })
z = rmpRowZones([pw(16 * 60 + 30, 'RRC shop', ET, [7, 9]), pw(17 * 60 + 30, 'Client shop', MT, [11, 12]),
  nw(1440 + 230, 'Wake up', [7, 9]), nw(20 * 60, 'Call', [7, 9, 11, 12]), nw(20 * 60, 'Call', []), nw(20 * 60, 'Phone in', [10])])
assert.deepEqual(z, [ET, MT, ET, MT, MT, MT], 'a place-less row is where its own people are')
// A place row with nobody on it is everyone's.
z = rmpRowZones([pw(8 * 60, 'Shop', ET, [7]), pw(9 * 60, 'Airport', CT, []), nw(10 * 60, 'Coffee', [7])])
assert.deepEqual(z, [ET, CT, CT], 'a row for nobody in particular anchors everyone')

// Field test 5, B2: a flight entered as "Other" writes its zones in the location; a name counts in brackets only.
assert.deepEqual(zonesFromText('Marquette Sawyer (MQT, Eastern) → Minneapolis–St Paul (MSP, Central)'), [ET, CT])
assert.deepEqual(zonesFromText('MSP (Central) → Portland (PDX, Pacific)'), [CT, 'America/Los_Angeles'])
assert.deepEqual(zonesFromText('Lunch at Central Park (east gate)'), [])
assert.deepEqual(zonesFromText('Meet at the Eastern Market'), [])

// Astra R10: a tag written after a clock belongs to that clock. "00:50 to 01:10 (CST)" ends at the second 01:10 (07:10Z);
// the untagged 00:50 start is not CST. A tag after no clock keeps its old meaning (start; the last of two for the end).
assert.deepEqual(rmpClockTags('Radio watch 00:50 to 01:10 (CST)'), [{ clock: '01:10', off: -360 }])
assert.equal(rmpWrittenOffsetFor('Radio watch 00:50 to 01:10 (CST)', '00:50', 'start'), null)
assert.equal(rmpWrittenOffsetFor('Radio watch 00:50 to 01:10 (CST)', '01:10', 'end'), -360)
assert.equal(rmpWrittenOffsetFor('Release (CST)', '01:10', 'start'), -360)
assert.equal(rmpWrittenOffsetFor('Watch (CDT) until (CST)', '01:15', 'end'), -360)
{
  const s = rmpRowStartUtc('2026-11-01', '00:50', CT, 'Radio watch 00:50 to 01:10 (CST)') ?? Date.parse('2026-11-01T05:50:00Z')
  assert.equal(new Date(rmpRowEndUtc(s, '01:10', CT, '2026-11-01', 'Radio watch 00:50 to 01:10 (CST)')).toISOString(), '2026-11-01T07:10:00.000Z')
  assert.equal(rmpRowStartUtc('2026-11-01', '01:30', CT, 'Watch 01:30 to 01:10 (CST)'), Date.parse('2026-11-01T06:30:00Z'), 'the end tag is not the start\'s')
}

// P5 R1 (Sol): a row for the Marquette crew and the Boise crew reads one clock in two zones; one written zone decides.
{
  const rows = [pw(16 * 60 + 30, 'RRC shop', ET, [7, 9]), pw(17 * 60 + 30, 'Client shop', MT, [11, 12]),
    nw(18 * 60, 'Dinner at home', [7, 9, 11, 12]), nw(18 * 60, 'Dinner (ET)', [7, 9, 11, 12]), nw(18 * 60, 'Crew dinner', [7, 9])]
  assert.deepEqual(rmpRowMixedZones(rows).map(m => m.sort()), [[], [], [ET, MT].sort(), [], []])
  // P5 R2 (Sol): prose naming two zones is not one written zone: the row is read in both.
  assert.deepEqual(rmpRowMixedZones([nw(18 * 60, 'Dinner at home 18:00 Marquette crew eat on Eastern time, Boise crew on Mountain time.', [7, 9, 11, 12])]).map(m => m.sort()), [[ET, 'America/Denver'].sort()])
}

// P5 R3 (Sol): one call in three zones is one instant; flight ends ordered by instant.
{
  const call = nw(20 * 60 + 30, 'Pre-event call 20:30 ET / 18:30 MT / 17:30 PT', [7, 9, 11, 12])
  assert.deepEqual(rmpRowMixedZones([call], '2026-11-05'), [[]], 'one instant in three zones is not a split row')
  // P5 R4 (Sol 2) / P6 R1 (Sol 2): retimed to 21:30 while the text still says 20:30 ET: a clock conflict with its own
  // diagnostic (no timed calendar alert, ⚠ on every surface), not a split row.
  assert.deepEqual(rmpRowMixedZones([{ ...call, minutes: 21 * 60 + 30 }], '2026-11-05'), [[]], 'a clock conflict is not a split')
  assert.equal(rmpClockConflict(call.text, '2026-11-05', 21 * 60 + 30), 'timed 21:30, written 20:30 ET / 18:30 MT / 17:30 PT')
  assert.equal(rmpClockConflict(call.text, '2026-11-05', 17 * 60 + 30), null, 'one of the written clocks: no conflict')
  assert.equal(rmpClockConflict('Dinner 18:00 ET', '2026-11-05', 19 * 60), null, 'one clock is not a conflict (the written zone wins)')
  const { zoneAtTime } = await import('../overlay/shared/src/rmp/rally.ts')
  assert.equal(zoneAtTime(6 * 60 + 5, [[6 * 60, ET], [5 * 60 + 55, CT]], '2026-11-06'), CT, 'after a westbound arrival, by instant')
  assert.equal(zoneAtTime(6 * 60 + 5, [[6 * 60, ET], [5 * 60 + 55, CT]]), ET, 'without a date: wall minutes (unchanged)')
}

// A row that writes its daylight/standard abbreviation is an exact instant (the second 01:30 on fall-back night).
assert.equal(rmpExplicitOffset('Leave for Shop 01:30 (CST)'), -360)
assert.equal(rmpExplicitOffset('01:30 CDT leave'), -300)
assert.equal(rmpExplicitOffset('Call 09:00 (CT)'), null)
assert.equal(rmpExplicitOffset('Costs: 5 EST'), null)
assert.deepEqual(rmpExplicitOffsets('Watch 01:30 (CDT) to 02:30 (CST)'), [-300, -360])

// Fall-back night: a day naming both CDT and CST orders those rows by instant; a summer CDT row is left alone.
const both = rmpDayHasBothTags(['Radio check 01:50 (CDT)', 'Release 01:10 (CST)'])
assert.equal(both, true)
// Astra R7: 00:55 collect (untagged, CDT), 01:10 CDT release, 01:05 CST second call — the order they happen.
const k = (m: number, t: string) => rmpInstantKey(1440 + m, t, 'America/Chicago', '2026-10-31')
const order = [['Second call 01:05 (CST)', 65], ['Release spare radio 01:10 (CDT)', 70], ['Collect spare radio', 55]]
  .sort((a, b) => k(a[1] as number, a[0] as string) - k(b[1] as number, b[0] as string)).map(r => (r[0] as string).split(' ')[0])
assert.deepEqual(order, ['Collect', 'Release', 'Second'])
assert.ok(k(1310 - 1440, 'Dinner') < k(55, 'Collect'), 'evening before the night')
// Astra R8: one tag only. Untagged 01:50 pickup (first 01:50, 06:50Z) before 01:10 (CST) dispatch (07:10Z).
assert.equal(rmpIsFallBackNight('America/Chicago', '2026-10-31'), true)
assert.equal(rmpIsFallBackNight('America/Chicago', '2026-10-30'), false)
assert.ok(k(110, 'First radio pickup') < k(70, 'Second radio dispatch 01:10 (CST)'))
// What the feed exports (rmpRowStartUtc/rmpRowEndUtc): zero, one and two abbreviations on Chicago's fall-back night.
const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString().slice(11, 16))
const st0 = rmpRowStartUtc('2026-11-01', '01:50', 'America/Chicago', 'First radio pickup')
assert.equal(iso(st0), '06:50', 'untagged 01:50: first occurrence')
assert.equal(iso(rmpRowEndUtc(st0!, null, 'America/Chicago', '2026-11-01', 'First radio pickup')), '07:05', '15 real minutes')
assert.equal(iso(rmpRowStartUtc('2026-11-01', '01:10', 'America/Chicago', 'Dispatch 01:10 (CST)')), '07:10', 'one tag: CST')
const st2 = rmpRowStartUtc('2026-11-01', '01:50', 'America/Chicago', 'Watch 01:50 (CDT) to 01:10 (CST)')
assert.equal(iso(rmpRowEndUtc(st2!, '01:10', 'America/Chicago', '2026-11-01', 'Watch 01:50 (CDT) to 01:10 (CST)')), '07:10', 'two tags: 20 minutes')
assert.equal(rmpRowStartUtc('2026-10-30', '16:30', 'America/Chicago', 'Call home (CST)'), null, 'ordinary day: TZID export')
assert.equal(rmpRowStartUtc('2026-11-01', '23:50', 'America/Chicago', 'Late watch'), null)

// Opus R7-3 negatives: no shift outside the repeated hour.
const ny = (m: number, t: string, date: string) => rmpInstantKey(m, t, 'America/New_York', date)
assert.ok(ny(930, 'Fuel run', '2026-10-30') < ny(960, 'Radio check 16:00 (EDT)', '2026-10-30'), 'Friday 15:30 before 16:00 (EDT), with an EST row that day')
assert.ok(ny(1440 + 45, 'Fuel top-up', '2026-10-31') < ny(1440 + 90, 'Radio 01:30 (EDT)', '2026-10-31'), '00:45 before 01:30 (EDT)')
assert.ok(ny(1440 + 90, 'Release 01:30 (EST)', '2026-10-31') < ny(1440 + 135, 'Call', '2026-10-31'), '01:30 (EST) before 02:15')

// A written abbreviation decides the instant only in the repeated hour (Opus R6-1): Oct 30 rows keep their zone.
assert.equal(rmpWrittenOffsetToUse(-300, 'America/New_York', '2026-10-30', '09:00'), null, '09:00 EST in October is Eastern')
assert.equal(rmpWrittenOffsetToUse(-300, 'America/New_York', '2026-10-30', '16:00'), null)
assert.equal(rmpWrittenOffsetToUse(-360, 'America/Chicago', '2026-10-30', '16:30'), null)
assert.equal(rmpWrittenOffsetToUse(-300, 'America/New_York', '2027-01-15', '09:00'), null, 'January: the TZID already says EST')
assert.equal(rmpWrittenOffsetToUse(-300, 'America/Toronto', '2026-11-01', '01:30'), -300, 'fall-back 01:30 (EST)')
assert.equal(rmpWrittenOffsetToUse(-240, 'America/Toronto', '2026-11-01', '01:30'), -240, 'fall-back 01:30 (EDT)')
assert.equal(rmpWrittenOffsetToUse(-360, 'America/Toronto', '2026-11-01', '01:30'), null, 'CST is not one of Toronto\'s two')

// Both surfaces call it (a regression would quietly re-split them).
const print = readFileSync(new URL('../overlay/client/src/rmp/printModel.ts', import.meta.url), 'utf8')
assert.match(print, /rmpRowZones\(/, 'printModel uses rmpRowZones')
assert.doesNotMatch(print, /zoneAtTime\(/, 'printModel has no zone rule of its own')
const dir = new URL('../patches/', import.meta.url)
const feed = readdirSync(dir).filter(f => f.endsWith('.patch')).map(f => readFileSync(new URL(f, dir), 'utf8')).join('\n')
assert.match(feed, /^\+.*rmpRowZones\(\[\.\.\.zoneRows/m, 'the calendar feed uses rmpRowZones')
assert.match(feed, /^\+.*rmpWrittenOffsetFor\(text, /m, 'the calendar feed exports a written offset as UTC, per clock')
assert.match(feed, /^\+.*rmpWrittenOffsetToUse\(/m, 'only in the repeated hour')
assert.match(feed, /^\+.*const writtenZones = /m, 'the feed reads a booking\'s zones from its title, else its location')
assert.match(feed, /^\+.*uid\(r\.id, 'res-end'\)/m, 'a date-only booking with a timed end gets its own end event in the feed (P5 R2, Astra)')
assert.match(feed, /^\+.*rmpRowMixedZones\(\[\.\.\.zoneRows, \.\.\.rmpAnchors\], day\.date\)/m, 'the feed marks a row read in two zones, with the bookings\' anchors (P8 R1, Sol 3)')
assert.match(feed, /^\+.*const rmpEndZone = /m, 'a booking end with no zone is read at its own day and travelers (P5 R3, Astra)')
assert.match(feed, /^\+.*!rmpZonesOf\(r\)\.endUnknown\) out \+= dtLine\('DTEND'/m, 'the feed exports no guessed arrival: DTEND only when the shared result knows the arrival')
// P5 R4 (Astra): one written zone covers both ends of a loan or a dispatch, not a flight's arrival.
assert.equal(rmpBookingEndWritten('Equipment loan', 'Depot (Pacific)', 'other'), 'America/Los_Angeles', 'a sole written zone is the return zone')
assert.equal(rmpBookingEndWritten('Dispatch', 'Marquette (Eastern)', 'other'), 'America/New_York', 'a dispatch ends in its written zone')
assert.equal(rmpBookingEndWritten('DL 2387 08:15 (CT)', '', 'other'), null, "a flight's one zone is its departure only")
assert.equal(rmpBookingEndWritten('UA 1 SEA 07:00 (PT) → MQT 18:05 (ET)', '', 'other'), 'America/New_York', 'the arrival zone of a pair')
// P5 R4 (Sol): a flight with an unknown departure is not read in the arrival's zone.
assert.deepEqual(rmpBookingZonesKnown('UA 5 UIN 13:10 → MQT 16:40 (ET)', '', 'other'), [null, 'America/New_York'], 'unknown departure stays unknown')
assert.deepEqual(rmpBookingZonesKnown('Shuttle Hotel → Depot (Pacific)', '', 'other'), ['America/Los_Angeles', 'America/Los_Angeles'], 'a shuttle takes the other end')
assert.deepEqual(rmpBookingZonesKnown('DL 4150 MQT → MSP 06:25 (CT)', '', 'other'), ['America/Detroit', 'America/Chicago'], 'both ends known')
assert.match(feed, /^\+.*rmpBookingEndWritten\(/m, 'the feed reads the end zone by the shared rule')

// P5 R5 (Opus R5-1, Astra 1): ONE booking-zone rule, rmpBookingZonesAt, with the day's venue rows and the other bookings'
// known ends (rmpDayAnchors). The feed (patch 0022 via rmp/feed.ts), the share page (patch 0021), the printout and the
// cards all call it; client/src/rmp/bookingZoneParity.test.ts runs one trip through all of them.
{
  const PT = 'America/Los_Angeles', MON = '2026-11-09', FLY = [7, 9]
  const monday = [pw(4 * 60, 'Rental return', PT, FLY), pw(7 * 60, 'Tow home', PT, [11, 12]), pw(18 * 60 + 30, 'Unload', 'America/Detroit', FLY)]
  const bookings = [
    { id: 5, type: 'other', title: 'DL 1712 PDX 05:55 (PT) → MSP 11:25 (CT)', location: '', reservation_time: `${MON}T05:55`, reservation_end_time: `${MON}T11:25` },
    { id: 6, type: 'other', title: 'DL 3911 Minneapolis 13:10 → MQT 15:30 (ET)', location: 'Minneapolis → Marquette Sawyer (MQT, Eastern)', reservation_time: `${MON}T13:10`, reservation_end_time: `${MON}T15:30` },
  ]
  const rows = [...monday, ...rmpDayAnchors(bookings, MON, () => FLY)]
  assert.equal(rmpOnDay(`${MON}T13:10`, MON), 13 * 60 + 10)
  assert.equal(rmpOnDay('2026-11-10T03:15', MON), 1440 + 195, 'the night after is the plan day, +1')
  assert.equal(rmpOnDay(`${MON}T03:15`, MON), null, "the plan day's own 03:15 is the night before's")
  const dl3911 = rmpBookingZonesAt({ id: 6, ...bookings[1], who: FLY, startMin: 13 * 60 + 10, endMin: 15 * 60 + 30 }, rows, MON)
  assert.deepEqual(dl3911, { start: CT, end: ET, endUnknown: false }, 'a city-only departure is read where DL 1712 landed the flyers (Central), not at their PDX row')
  assert.equal(rmpBookingZonesAt({ id: 6, ...bookings[1], who: FLY, startMin: 13 * 60 + 10, endMin: 15 * 60 + 30 }, monday, MON).start, PT, 'without the anchors it would be Pacific: the feed read venue rows only (R5-1)')
  // Astra 1: a layover breakfast between two flights is Central at both ends.
  const FRI = '2026-11-06'
  const friday = [pw(5 * 60, 'Leave for MQT', ET, FLY), pw(5 * 60, 'Leave towing', MT, [11, 12]), pw(10 * 60 + 5, 'Land', PT, FLY)]
  const legs = [
    { id: 1, type: 'other', title: 'DL 4150 MQT 06:00 (ET) → MSP 06:25 (CT)', location: '', reservation_time: `${FRI}T06:00`, reservation_end_time: `${FRI}T06:25` },
    { id: 3, type: 'other', title: 'DL 2387 MSP 08:15 (CT) → PDX 10:05 (PT)', location: '', reservation_time: `${FRI}T08:15`, reservation_end_time: `${FRI}T10:05` },
  ]
  const bf = rmpBookingZonesAt({ id: 2, type: 'other', title: 'Lounge breakfast', location: 'MSP Delta Sky Club', who: FLY, startMin: 7 * 60 + 15, endMin: 7 * 60 + 45 }, [...friday, ...rmpDayAnchors(legs, FRI, () => FLY)], FRI)
  assert.deepEqual(bf, { start: CT, end: CT, endUnknown: false }, 'the layover breakfast is Central at both ends')
  // Astra 2: a lone zone in the location covers a local transfer whose title has an arrow; a flight's stays unknown.
  assert.deepEqual(rmpBookingZonesKnown('Panel downtown depot → service park', 'Depot (Pacific)', 'other'), [PT, PT], 'the depot zone survives the title arrow')
  assert.deepEqual(rmpBookingZonesKnown('DL 3911 Minneapolis → Marquette', '(Eastern)', 'other'), [null, null], 'one zone cannot say which end of a flight it is')
  // Neon 2: an unknown departure takes no zone from its arrival, on any surface.
  const ua5 = rmpBookingZonesAt({ id: 7, type: 'other', title: 'UA 5 UIN 13:10 → MQT 16:40 (ET)', location: '', who: [], startMin: 13 * 60 + 10, endMin: 16 * 60 + 40 }, [], MON)
  assert.deepEqual(ua5, { start: null, end: ET, endUnknown: false }, 'with no rows the departure has no zone, never the arrival\'s')
  // Sol 1: a flight whose arrival is unknown ends nowhere.
  assert.deepEqual(rmpBookingZonesAt({ id: 8, type: 'other', title: 'DL 9999 MQT (ET) → Mystery', location: '', who: FLY, startMin: 7 * 60, endMin: 9 * 60 + 15 }, monday, MON), { start: ET, end: null, endUnknown: true })
  // A non-flight with one written zone, both ends; a booking at a venue reads its place.
  assert.deepEqual(rmpBookingZonesAt({ id: 9, type: 'other', title: 'Equipment loan', location: 'Depot (Pacific)', who: FLY, startMin: 9 * 60, endMin: null }, monday, MON), { start: PT, end: PT, endUnknown: false })
  assert.deepEqual(rmpBookingZonesAt({ id: 10, type: 'restaurant', title: 'Crew dinner', location: '', who: FLY, startMin: 20 * 60, endMin: 21 * 60, placeZone: CT }, monday, MON), { start: CT, end: CT, endUnknown: false })
  // The booking's own ends never anchor its own clocks.
  const typo = { id: 11, type: 'other', title: 'DL 1234 Minneapolis 13:10 → MQT 09:00 (ET)', location: '', reservation_time: `${MON}T13:10`, reservation_end_time: `${MON}T09:00` }
  assert.equal(rmpBookingZonesAt({ ...typo, who: FLY, startMin: 13 * 60 + 10, endMin: 9 * 60 }, [...rows, ...rmpDayAnchors([typo], MON, () => FLY)], MON).start, CT)
  // The feed and the share page read bookings through the shared rule (the share's adapter is overlay/server/src/rmp/share.ts;
  // patch 0021 only calls it: P6 R1, Neon 5).
  const share = readFileSync(new URL('../overlay/server/src/rmp/share.ts', import.meta.url), 'utf8')
  assert.match(feed, /^\+.*rmpBookingFeedZones\(/m, 'the feed reads every booking clock through rmp/feed.ts → rmpBookingZonesAt')
  assert.match(feed, /^\+.*rmpShareEnrichLoaded\(/m, 'the share page calls the overlay adapter')
  assert.match(share, /rmpBookingZonesAt\(/, 'the share adapter reads every booking clock through rmpBookingZonesAt')
  assert.match(share, /rmpDayAnchors\(/, 'the share adapter anchors each day with rmpDayAnchors')
  assert.match(share, /placeZone: r\.place_id != null/, "the share adapter passes the booking's own linked place (P6 R1, Sol 1)")
  assert.doesNotMatch(feed, /^\+.*rmpTravelerZone\(/m, 'no surface has a booking-zone rule of its own any more')
  assert.doesNotMatch(print, /rmpTravelerZone\(/, 'printModel has no booking-zone rule of its own')
  const p21 = readdirSync(dir).filter(f => f.startsWith('0021-')).map(f => readFileSync(new URL(f, dir), 'utf8')).join('\n')
  assert.doesNotMatch(p21, /^\+.*(rmpRowZones|rmpBookingZonesAt|rmpFlightBreaks|rmpRouteGroups)\(/m, 'the share patch computes nothing inline: it calls rmp/share.ts')
}

// P6 R1 (Astra 1, Sol 2): "to" separates a flight's ends like the arrow; an unknown arrival stays unknown either way.
{
  assert.deepEqual(rmpBookingZonesKnown('DL 4150 MQT to MSP (CT)', '', 'other'), ['America/Detroit', CT], '"MQT to MSP (CT)" is Detroit then Chicago')
  assert.deepEqual(rmpBookingZonesKnown('Flight out of MSP 13:10 (CT)', 'MSP to UIN', 'other'), [CT, null], 'an unknown arrival after "to"')
  assert.equal(rmpBookingEndUnknown('Flight out of MSP 13:10 (CT)', 'MSP to UIN', 'other'), true, 'no timed end for it')
  assert.deepEqual(rmpBookingZonesKnown('Tow to main time control', '', 'other'), [null, null], '"to" in a drive is not a separator')
  // P6 R1 (Astra 2): a pair of three-letter words is a flight only when both are airports the app knows.
  assert.equal(rmpIsFlightLike({ type: 'other', title: 'Tow RRC → MTC' }), false, 'a tow between two three-letter places is a drive')
  assert.equal(rmpIsFlightLike({ type: 'other', title: 'MQT to MSP' }), true)
  assert.equal(rmpIsFlightLike({ type: 'other', title: 'UA 5 UIN 13:10 → MQT 16:40 (ET)' }), true, 'an airline number of one digit still counts')
  assert.equal(rmpIsFlightLike({ type: 'other', title: 'US 30 to St Helens' }), false)
  // P6 R1 (Sol 2): a zone bound to the clock decides a row; one only mentioned in prose does not hide a split.
  assert.deepEqual(rmpBoundZones('Dinner 18:00 ET'), [ET]); assert.deepEqual(rmpBoundZones('Dinner (ET)'), [ET]); assert.deepEqual(rmpBoundZones('Marquette crew eat on Eastern time'), [])
  const split = [pw(16 * 60 + 30, 'RRC shop', ET, [7, 9]), pw(17 * 60 + 30, 'Client shop', MT, [11, 12]), nw(18 * 60, 'Dinner at home, Marquette crew eat on Eastern time', [7, 9, 11, 12]), nw(18 * 60, 'Dinner at home (ET)', [7, 9, 11, 12])]
  assert.deepEqual(rmpRowMixedZones(split).map(m => m.sort()), [[], [], [ET, MT].sort(), []], 'prose does not hide the split; a bound zone decides')
  // P6 R1 (Neon 1): a flight breaks only its own travelers' legs. Car 669's Friday: the tow crew's Boise → Baker City → Biggs
  // Junction line ends at the all-team hotel row; the flyers' two flights must not break it.
  const FRI = '2026-11-06', FLY = [7, 9], TOW = [11, 12]
  const rows = [{ id: 51, minutes: 5 * 60, who: FLY }, { id: 53, minutes: 5 * 60, who: TOW }, { id: 54, minutes: 7 * 60, who: TOW }, { id: 55, minutes: 12 * 60, who: TOW }, { id: 56, minutes: 10 * 60 + 5, who: FLY }, { id: 60, minutes: 16 * 60 + 30, who: [] as number[] }]
  const flights = [{ id: 1, type: 'other', title: 'DL 4150 MQT 06:00 (ET) → MSP 06:25 (CT)', reservation_time: `${FRI}T06:00`, reservation_end_time: `${FRI}T06:25` }, { id: 3, type: 'other', title: 'DL 2387 MSP 08:15 (CT) → PDX 10:05 (PT)', reservation_time: `${FRI}T08:15`, reservation_end_time: `${FRI}T10:05` }]
  // P6 R2 (Astra 2, Sol 3): breaks are LEGS, not rows: a driver (13) meeting the flyers at PDX keeps the road in; only the
  // flyers' leg into PDX breaks.
  const pdx = { id: 56, minutes: 10 * 60 + 5, who: [7, 9, 13] }
  const meet = [{ id: 51, minutes: 5 * 60, who: FLY }, { id: 57, minutes: 8 * 60, who: [13] }, pdx]
  assert.deepEqual(rmpFlightBreaks(meet, flights, FRI, () => FLY), [[51, 56]], 'the flyers\' edge into PDX breaks; the driver\'s edge 57 → 56 does not')
  assert.deepEqual(rmpFlightBreaks(rows, flights, FRI, () => FLY), [[51, 56]])
}

// P6 R2 (Astra 1, Sol 2): flight-title separators on neighbouring inputs, and the arrival's zone basis whatever the separator.
{
  const DET = 'America/Detroit'
  const K = (t: string, l = '') => rmpBookingZonesKnown(t, l, 'other'), U = (t: string, l = '') => rmpBookingEndUnknown(t, l, 'other')
  assert.deepEqual(K('DL 4150 MQT to MSP (CT)'), [DET, CT]); assert.deepEqual(K('DL 4150 MQT TO MSP (CT)'), [DET, CT], 'the word separator is case-insensitive')
  assert.deepEqual(K('DL 4150 MQT To MSP (CT)'), [DET, CT]); assert.deepEqual(K('DL 4150 mqt to msp (CT)'), [null, CT], 'airport codes stay uppercase')
  assert.deepEqual(K('DL 4150 · flight to Minneapolis · MQT → MSP (CT)'), [DET, CT], 'an explicit arrow wins over a word separator in the prose')
  assert.deepEqual(K('DL 4150 · flight to Minneapolis · MQT -> MSP (CT)'), [DET, CT])
  assert.deepEqual(K('DL 3911 MSP 13:10 (CT), arrival ABE 15:30'), [CT, null], 'no separator: an arrival with no zone basis is unknown'); assert.equal(U('DL 3911 MSP 13:10 (CT), arrival ABE 15:30'), true)
  assert.deepEqual(K('DL 2387 08:15 (CT)'), [CT, null], 'one zone, one end'); assert.equal(U('DL 2387 08:15 (CT)'), true)
  assert.deepEqual(K('DL 1 MSP 13:10 (CT)'), [CT, null], 'a zone and the airport of the same zone describe one end'); assert.equal(U('DL 1 MSP 13:10 (CT)'), true)
  assert.deepEqual(K('DL 4150 MQT MSP'), [DET, CT], 'two known airports, no separator'); assert.equal(U('DL 4150 MQT MSP'), false)
  assert.deepEqual(K('DL 1 08:00 (CT) MQT 10:30'), [CT, DET], 'a zone and an airport in different zones: the two ends in text order')
  assert.deepEqual(K('DL 1 MQT 06:00 to 08:30 (CT)'), [DET, CT])
  assert.deepEqual(K('DL 4150', 'Marquette Sawyer (MQT, Eastern) → Minneapolis–St Paul (MSP, Central)'), [ET, CT], 'the location-only pair still works')
  assert.deepEqual(K('DL 4150 MQT → MSP 06:25 (CT)'), [DET, CT]); assert.deepEqual(K('UA 5 UIN 13:10 → MQT 16:40 (ET)'), [null, ET])
  assert.deepEqual(K('Flight MSP to Marquette'), [CT, null]); assert.equal(U('Flight MSP to Marquette'), true)
  assert.deepEqual(K('DL 3911 Minneapolis 13:10 to Marquette 15:30'), [null, null], 'city-only with "to": both ends from the travelers / unknown'); assert.equal(U('DL 3911 Minneapolis 13:10 to Marquette 15:30'), true)
  assert.deepEqual(K('Tow to main time control'), [null, null], '"to" in a drive is no separator'); assert.equal(U('Tow to main time control'), false)
  assert.deepEqual(K('Tow RRC to MTC'), [null, null]); assert.equal(rmpIsFlightLike({ type: 'other', title: 'Tow RRC TO MTC' }), false, 'two words are no airports, in any case')
  assert.deepEqual(K('Shuttle MSP (Central) → hotel'), [CT, CT]); assert.deepEqual(K('Shuttle to the hotel', 'MSP (Central)'), [CT, CT], 'a shuttle\'s one zone covers both ends, "to" or not')
  assert.deepEqual(K('Equipment loan', 'Depot (Pacific)'), ['America/Los_Angeles', 'America/Los_Angeles'])
  // The linked place is a basis for the arrival: no "?" for a flight at a venue.
  assert.equal(rmpBookingEndUnknown('DL 2387 08:15 (CT)', '', 'other', true), false)
  assert.deepEqual(rmpBookingZonesAt({ id: 1, type: 'other', title: 'DL 2387 08:15 (CT)', location: '', who: [], startMin: 8 * 60 + 15, endMin: 10 * 60, placeZone: 'America/Los_Angeles' }, [], '2026-11-06'), { start: CT, end: 'America/Los_Angeles', endUnknown: false })
  assert.equal(rmpIsFlightLike({ type: 'other', title: 'FR 3080 to the stage' }), false, 'a Forest Road is not a flight (P6 R2, Fable F2)'); assert.equal(rmpIsFlightLike({ type: 'other', title: 'UA 5 to PDX' }), true)
}

// P7 (Astra 1, Sol 1): each end of a flight resolves its zone only from its own evidence.
{
  const DET = 'America/Detroit'
  const K = (t: string, l = '') => rmpBookingZonesKnown(t, l, 'other'), U = (t: string, l = '') => rmpBookingEndUnknown(t, l, 'other')
  assert.deepEqual(K('DL 4150 MQT 06:00, arrives MSP 06:25 (CT)'), [DET, CT], '(a) a lone zone after the arrival clause is the arrival\'s')
  assert.deepEqual(K('DL 4150 MQT 06:00 lands MSP 06:25 (CT)'), [DET, CT]); assert.deepEqual(K('DL 4150 MQT 06:00, arr. MSP 06:25 (CT)'), [DET, CT])
  assert.deepEqual(K('DL 4150 MQT 06:00 (ET), arrives Unlisted Field 06:25'), [ET, null], '(b) Detroit and New York are one zone: the arrival has no basis'); assert.equal(U('DL 4150 MQT 06:00 (ET), arrives Unlisted Field 06:25'), true)
  assert.deepEqual(K('DL 4150 MQT 06:00 America/New_York'), [DET, null], '(b) two IANA names of one zone are one end')
  assert.deepEqual(K('DL 3911 MSP 13:10 (CT), arrival ABE 15:30', 'MSP Terminal 1'), [CT, null], '(c) a repeated origin in the location gives the arrival nothing'); assert.equal(U('DL 3911 MSP 13:10 (CT), arrival ABE 15:30', 'MSP Terminal 1'), true)
  assert.deepEqual(K('DL 1712 PDX 05:55 (PT) → MSP 11:25 (CT)', 'MSP Terminal 1'), ['America/Los_Angeles', CT], '(c) the arrival code repeated in the location stays the arrival')
  assert.deepEqual(K('DL 3911 MSP 13:10 (CT) → ABE 15:30', 'Lehigh Valley International Airport (ABE, ET)'), [CT, ET], '(d) an arrival zone written in the location is honoured when the title splits')
  assert.deepEqual(K('DL 3911 MSP 13:10 (CT), arrival ABE 15:30', 'Lehigh Valley International Airport (ABE, ET)'), [CT, ET], '(d) with an arrival clause too')
  assert.deepEqual(K('DL 3911 MSP 13:10 (CT) → ABE 15:30', 'Minneapolis–St Paul (MSP, Central)'), [CT, null], 'a location naming the departure airport lends the departure only')
  assert.deepEqual(rmpBookingZonesAt({ id: 1, type: 'other', title: 'DL 3911 MSP 13:10 (CT), arrival ABE 15:30', location: '', who: [], startMin: 13 * 60 + 10, endMin: 15 * 60 + 30, placeZone: DET }, [], '2026-11-09'), { start: CT, end: DET, endUnknown: false }, '(e) a linked venue is the arrival\'s basis')
  assert.ok(rmpSameZone('America/Detroit', 'America/New_York') && rmpSameZone('America/Toronto', 'America/New_York') && !rmpSameZone('America/Chicago', 'America/New_York') && !rmpSameZone('America/Phoenix', 'America/Denver'))
}

// P6 R2 (Sol 1): each clock of a cross-day booking on its own day (rmpBookingZonesOnDays, the feed's and the cards' rule).
{
  const PT = 'America/Los_Angeles'
  const days = [{ id: 606, date: '2026-11-06' }, { id: 609, date: '2026-11-09' }]
  const rowsOf = (d: { id: number }) => d.id === 606 ? [pw(10 * 60 + 5, 'Land PDX', PT, [7, 9])] : [pw(4 * 60, 'PDX', PT, [7, 9]), pw(11 * 60 + 25, 'Land MSP', CT, [7, 9])]
  const loan = { id: 80, type: 'other', title: 'Equipment handoff', location: '', who: [7, 9], reservation_time: '2026-11-06T10:30', reservation_end_time: '2026-11-09T13:00' }
  assert.deepEqual(rmpBookingZonesOnDays(loan, days, rowsOf), { start: PT, end: CT, endUnknown: false }, 'Friday 10:30 PT → Monday 13:00 CT')
  assert.equal(rmpPlanDayOf('2026-11-10T03:15', days)?.id, 609, 'the night after Monday is Monday\'s'); assert.equal(rmpPlanDayOf('2026-11-07T09:00', days), null)
}

// P5 R5 (Sol 2): a one-instant call timed with one of its written clocks is in THAT clock's zone.
{
  const text = 'Pre-event call 20:30 ET / 18:30 MT / 17:30 PT'
  assert.equal(rmpOneInstantZone(text, '2026-11-05', 18 * 60 + 30), 'America/Denver')
  assert.equal(rmpOneInstantZone(text, '2026-11-05', 17 * 60 + 30), 'America/Los_Angeles')
  assert.equal(rmpOneInstantZone(text, '2026-11-05', 20 * 60 + 30), 'America/New_York')
  assert.equal(rmpOneInstantZone(text, '2026-11-05', 21 * 60 + 30), null, 'a time matching no clock: the conflict rule (rmpRowMixedZones) marks it')
  assert.deepEqual(rmpRowZones([nw(18 * 60 + 30, text, [7, 9, 11, 12])], '2026-11-05'), ['America/Denver'], 'the feed, print and share read the 18:30 clock as Mountain, one instant with 20:30 ET')
  assert.deepEqual(rmpRowZones([nw(20 * 60 + 30, text, [7, 9, 11, 12])], '2026-11-05'), [ET])
  assert.deepEqual(rmpRowMixedZones([nw(18 * 60 + 30, text, [7, 9, 11, 12])], '2026-11-05'), [[]], 'not a split')
}
// P7 R1 (Astra 1): each field splits on its own; (Sol 3): a linked origin venue is no arrival evidence.
{
  const DET = 'America/Detroit'
  assert.deepEqual(rmpBookingZonesKnown('DL 4150 MQT 06:00, arrives MSP 06:25 (CT)', 'Marquette → Minneapolis', 'other'), [DET, CT], 'paired fields: a clause in the title with an arrow in the location keeps both ends')
  assert.equal(rmpLinkedPlaceIsOrigin('DL 4150 MQT 06:00 (ET) → Unlisted Field 06:25', '', 'other', 'Sawyer/MQT'), true, 'the departure airport as a venue is the origin')
  assert.equal(rmpLinkedPlaceIsOrigin('DL 3911 MSP 13:10 (CT) → MQT 15:30', '', 'other', 'RRC shop (MQT)'), false, 'the destination venue is not the origin')
  // P7 R2 (Sol 3): each field on its own, as tools/rmp.py linked_place_is_origin (test_fill.py has the same three rows).
  assert.equal(rmpLinkedPlaceIsOrigin('DL 4150 MQT 06:00 (ET) → Unlisted Field 06:25', 'Sawyer International Airport (MQT)', 'other', 'Sawyer International Airport (MQT)'), true, 'the origin repeated in Location')
  assert.equal(rmpLinkedPlaceIsOrigin('DL 3911 MSP 13:10 (CT) → Unlisted Field 15:30', 'RRC shop, Marquette', 'other', 'RRC shop'), false, 'a genuine linked destination')
  assert.equal(rmpLinkedPlaceIsOrigin('DL 3911 MSP 13:10 (CT) → MQT 15:30', 'Sawyer (MQT)', 'other', 'Sawyer (MQT)'), false, 'an arrival code in an unsplit Location')
  const at = rmpBookingZonesAt({ title: 'DL 4150 MQT 06:00 (ET) → Unlisted Field 06:25', location: '', type: 'other', startMin: 360, endMin: 385, who: [], placeZone: DET, placeName: 'Sawyer/MQT' }, [], '2026-11-06')
  assert.deepEqual(at, { start: ET, end: null, endUnknown: true }, 'a flight linked to its origin keeps an unknown arrival')
}

console.log('zones: all checks passed')
