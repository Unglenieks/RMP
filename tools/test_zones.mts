// Print/feed zone parity (Panel FT2 R5, Sol and Astra): the printout and the calendar feed take every row's zone
// from one function, rmpRowZones (overlay/shared/src/rmp/rally.ts), and this checks that function on the cases that
// split them before, and that both surfaces still call it.
//   node --experimental-strip-types tools/test_zones.mts
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { rmpWrittenOffsetToUse, rmpDayHasBothTags, rmpExplicitOffset, rmpExplicitOffsets, rmpFallBackShift, rmpRowZones, type RmpZoneRow } from '../overlay/shared/src/rmp/rally.ts'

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

// A row that writes its daylight/standard abbreviation is an exact instant (the second 01:30 on fall-back night).
assert.equal(rmpExplicitOffset('Leave for Shop 01:30 (CST)'), -360)
assert.equal(rmpExplicitOffset('01:30 CDT leave'), -300)
assert.equal(rmpExplicitOffset('Call 09:00 (CT)'), null)
assert.equal(rmpExplicitOffset('Costs: 5 EST'), null)
assert.deepEqual(rmpExplicitOffsets('Watch 01:30 (CDT) to 02:30 (CST)'), [-300, -360])

// Fall-back night: a day naming both CDT and CST orders those rows by instant; a summer CDT row is left alone.
const both = rmpDayHasBothTags(['Radio check 01:50 (CDT)', 'Release 01:10 (CST)'])
assert.equal(both, true)
assert.ok(1440 + 110 + rmpFallBackShift('Radio check 01:50 (CDT)', both) < 1440 + 70 + rmpFallBackShift('Release 01:10 (CST)', both))
assert.equal(rmpFallBackShift('Call 09:00 (CDT)', rmpDayHasBothTags(['Call 09:00 (CDT)'])), 0)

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
assert.match(feed, /^\+.*rmpRowZones\(zoneRows\)/m, 'the calendar feed uses rmpRowZones')
assert.match(feed, /^\+.*rmpExplicitOffsets\(text\)/m, 'the calendar feed exports a written offset as UTC')
assert.match(feed, /^\+.*rmpWrittenOffsetToUse\(/m, 'only in the repeated hour')
console.log('zones: all checks passed')
