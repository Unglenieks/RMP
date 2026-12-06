// Print/feed zone parity (Panel FT2 R5, Sol and Astra): the printout and the calendar feed take every row's zone
// from one function, rmpRowZones (overlay/shared/src/rmp/rally.ts), and this checks that function on the cases that
// split them before, and that both surfaces still call it.
//   node --experimental-strip-types tools/test_zones.mts
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { rmpRowMixedZones, zonesFromText, rmpClockTags, rmpWrittenOffsetFor, rmpWrittenOffsetToUse, rmpDayHasBothTags, rmpExplicitOffset, rmpExplicitOffsets, rmpInstantKey, rmpIsFallBackNight, rmpRowEndUtc, rmpRowStartUtc, rmpRowZones, rmpBookingEndWritten, rmpBookingZonesKnown, type RmpZoneRow } from '../overlay/shared/src/rmp/rally.ts'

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
  // P5 R4 (Sol 2): retimed to 21:30 while the text still says 20:30 ET: a conflict, marked like a split.
  assert.equal(rmpRowMixedZones([{ ...call, minutes: 21 * 60 + 30 }], '2026-11-05')[0].length, 3, 'a row time matching none of its written clocks is flagged')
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
assert.match(feed, /^\+.*rmpRowMixedZones\(zoneRows, day\.date\)/m, 'the feed marks a row read in two zones')
assert.match(feed, /^\+.*const rmpEndZone = /m, 'a booking end with no zone is read at its own day and travelers (P5 R3, Astra)')
assert.match(feed, /^\+.*rmpBookingEndUnknown\(/m, 'the feed exports no guessed arrival')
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
console.log('zones: all checks passed')
