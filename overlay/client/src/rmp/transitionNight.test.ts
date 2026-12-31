// RMP: one fall-back-night fixture, read by every surface (Panel FT3 R8, Sol and Astra: "test emitted events and
// rendered order with zero, one and both abbreviations"). Chicago, Sat 31 Oct 2026; the clocks go back at 02:00
// CDT on Sun 1 Nov, so 01:00–01:59 happens twice. The feed's instants (rmpRowStartUtc/rmpRowEndUtc, which patch
// 0022's calendar export calls), the planner and share order (dayMerge, patch 0024) and the printout order
// (printModel.dayRows) must agree.
import { describe, expect, it } from 'vitest'
import { rmpIsFallBackNight, rmpRowEndUtc, rmpRowStartUtc } from '@trek/shared'
import { useTripStore } from '../store/tripStore'
import { getMergedItems } from '../utils/dayMerge'
import { dayHeadZone, dayRows } from './printModel'
import { rmpTimeCell } from './printClock'
import type { MergedItem } from '../utils/dayMerge'
const tagOf = (m: MergedItem[], type: string, id: number, end = false) => { const it = m.find(i => i.type === type && i.data.id === id); return (end ? it?.rmpTag?.end : it?.rmpTag?.start) ?? '' }

const DAY = 4031
const CHI = { lat: 41.88, lng: -87.63 } // America/Chicago
const Z = (iso: string) => Date.parse(iso)

type Row = { id: number; time: string; text: string; place: boolean }
const fixtures: Record<string, Row[]> = {
  // No abbreviation: an ambiguous clock is its first occurrence (CDT), as calendars read it.
  zero: [{ id: 1, time: '00:55', text: 'Collect radios', place: true }, { id: 2, time: '01:50', text: 'First radio pickup', place: true }],
  // One: only the dispatch names CST (07:10Z), after the untagged pickup (06:50Z) (Astra's two-row plan).
  one: [{ id: 2, time: '01:50', text: 'First radio pickup', place: true }, { id: 3, time: '01:10', text: 'Second radio dispatch (CST)', place: false }],
  // Both: CDT and CST written (Sol's mixed rows).
  both: [{ id: 1, time: '00:55', text: 'Handoff', place: false }, { id: 4, time: '01:50', text: 'Check (CDT)', place: false },
    { id: 3, time: '01:10', text: 'Release (CST)', place: false }, { id: 5, time: '02:15', text: 'Bed', place: true }],
}
const instants: Record<number, string> = {
  1: '2026-11-01T05:55:00Z', 2: '2026-11-01T06:50:00Z', 3: '2026-11-01T07:10:00Z', 4: '2026-11-01T06:50:00Z', 5: '2026-11-01T08:15:00Z',
}

function day(rows: Row[]) {
  return {
    id: DAY, date: '2026-10-31',
    assignments: rows.filter(r => r.place).map((r, i) => ({ id: r.id, order_index: i, notes: r.text, place: { id: 100 + r.id, name: `Venue ${r.id}`, place_time: r.time, ...CHI } })),
    notes_items: rows.filter(r => !r.place).map((r, i) => ({ id: r.id, sort_order: i, time: r.time, text: r.text })),
  }
}
const byInstant = (rows: Row[]) => [...rows].sort((a, b) => Z(instants[a.id]) - Z(instants[b.id]) || a.id - b.id).map(r => r.id)

describe('the fall-back night reads the same on every surface', () => {
  useTripStore.setState({ days: [{ id: DAY, date: '2026-10-31' }] } as never)
  for (const [name, rows] of Object.entries(fixtures)) {
    it(`${name} abbreviation(s): feed instants, planner/share order and print order agree`, () => {
      // Feed: each row's start, and a 15 real-minute default end.
      for (const r of rows) {
        const start = rmpRowStartUtc('2026-11-01', r.time, 'America/Chicago', r.text)
        // Outside the repeated hour the feed keeps its ordinary TZID start (null here).
        if (!r.time.startsWith('01:')) { expect([r.id, start]).toEqual([r.id, null]); continue }
        expect([r.id, start]).toEqual([r.id, Z(instants[r.id])])
        expect(rmpRowEndUtc(start as number, null, 'America/Chicago', '2026-11-01', r.text) - (start as number)).toBe(15 * 60000)
      }
      const want = byInstant(rows)
      // Planner and share page.
      const d = day(rows)
      const merged = getMergedItems({ dayAssignments: d.assignments, dayNotes: d.notes_items, dayTransports: [], dayId: DAY })
      expect(merged.map(i => i.data.id)).toEqual(want)
      // Printout.
      const printed = dayRows(d, new Map())
      expect(printed.map(r => (r.where ? Number(r.where.split(' ')[1]) : rows.find(x => r.what.startsWith(x.text))?.id))).toEqual(want)
    })
  }
})

// The same night on a transfer day: loaded in Chicago, at Detroit service by 16:00. The place-less radio issue at
// 16:10 is in Detroit (where the crew is then, rmpRowZones), so it sorts before the 16:40 departure on every
// surface (Panel FT3 R9, Astra: it was read as 16:10 Chicago time, after 16:40 Detroit time).
describe('a cross-zone transfer on the fall-back night', () => {
  const DET = { lat: 42.33, lng: -83.05 } // America/Detroit
  const d = {
    id: DAY, date: '2026-10-31',
    assignments: [
      { id: 1, order_index: 0, notes: 'Load the trailer', place: { id: 101, name: 'Venue 1', place_time: '08:00', ...CHI } },
      { id: 2, order_index: 1, notes: 'Arrive at service', place: { id: 102, name: 'Venue 2', place_time: '16:00', ...DET } },
      { id: 4, order_index: 2, notes: 'Depart for parc ferme', place: { id: 104, name: 'Venue 4', place_time: '16:40', ...DET } },
    ],
    notes_items: [{ id: 3, sort_order: 0, time: '16:10', text: 'Issue the radios' }],
  }
  it('planner/share and print put the radio issue between arrival and departure', () => {
    useTripStore.setState({ days: [{ id: DAY, date: '2026-10-31' }] } as never)
    const merged = getMergedItems({ dayAssignments: d.assignments, dayNotes: d.notes_items, dayTransports: [], dayId: DAY })
    expect(merged.map(i => i.data.id)).toEqual([1, 2, 3, 4])
    const printed = dayRows(d, new Map())
    expect(printed.map(r => r.what)).toEqual(['Load the trailer', 'Arrive at service', 'Issue the radios', 'Depart for parc ferme'])
    expect(printed[2].zone).toBe('America/Detroit')
  })
})

// What the paper says in the time cell, from the row's own zone (no HQ typed: the plan has no event zone).
describe('printed time cells on the fall-back night', () => {
  const cells = (rows: Row[], eventZone: string | null) => {
    const printed = dayRows(day(rows), new Map())
    const fallBack = printed.some(r => rmpIsFallBackNight(r.zone, '2026-10-31'))
    return printed.map(r => rmpTimeCell(r, '2026-10-31', fallBack, eventZone).map(p => p.text).join(''))
  }
  it('names the occurrence of each repeated clock', () => {
    expect(cells(fixtures.one, null)).toEqual(['0150 +1 CDT', '0110 +1 CST'])
    expect(cells(fixtures.one, 'America/Chicago')).toEqual(['0150 +1 CDT', '0110 +1 CST'])
    expect(cells(fixtures.both, 'America/Chicago')).toEqual(['0055 +1', '0150 +1 CDT', '0110 +1 CST', '0215 +1'])
  })
  it('puts a tag after each clock of a range across the change', () => {
    const r = { time: '01:30', end: '01:15', zone: 'America/Chicago', what: 'Watch 01:30 (CDT) to 01:15 (CST)' }
    expect(rmpTimeCell(r, '2026-10-31', true, 'America/Chicago').map(p => p.text).join('')).toBe('0130 +1 CDT–0115 +1 CST') // both night clocks say +1 (P9 R2, Opus 5)
  })
  it('a range that ends after midnight marks its end clock +1, as its start (P6 R3, Fable F5)', () => {
    const cell = (r: Parameters<typeof rmpTimeCell>[0]) => rmpTimeCell(r, '2026-11-07', false, 'America/Chicago').map(p => p.text).join('')
    expect(cell({ time: '23:30', end: '01:15', endNextDay: true, zone: 'America/Chicago', what: 'Night service' })).toBe('2330–0115 +1')
    expect(cell({ time: '02:45', end: '03:15', zone: 'America/Chicago', what: 'Wake and leave' })).toBe('0245 +1–0315 +1') // on each clock (P9 R2, Opus 5: said once, the end read as the night's own date)
    expect(cell({ time: '08:00', end: '09:00', zone: 'America/Chicago', what: 'Breakfast' })).toBe('0800–0900')
  })
  it('an untagged range across the change tags each end as the feed reads it (Opus R9-1)', () => {
    const cell = (time: string, end: string) => rmpTimeCell({ time, end, zone: 'America/Chicago', what: 'Watch' }, '2026-10-31', true, 'America/Chicago').map(p => p.text).join('')
    expect(cell('01:50', '01:10')).toBe('0150 +1 CDT–0110 +1 CST')
    expect(cell('01:30', '02:15')).toBe('0130 +1 CDT–0215 +1 CST')
    expect(cell('00:45', '01:20')).toBe('0045 +1 CDT–0120 +1 CDT')
    expect(cell('22:00', '23:00')).toBe('2200–2300')
    // A single tag after the end clock (Astra R10).
    const one = rmpTimeCell({ time: '00:50', end: '01:10', zone: 'America/Chicago', what: 'Radio watch 00:50 to 01:10 (CST)' }, '2026-10-31', true, 'America/Chicago')
    expect(one.map(p => p.text).join('')).toBe('0050 +1 CDT–0110 +1 CST')
  })
  it('an ordinary day prints no occurrence', () => {
    const r = { time: '01:30', zone: 'America/Chicago', what: 'Radio check' }
    expect(rmpTimeCell(r, '2026-10-24', false, 'America/Chicago').map(p => p.text).join('')).toBe('0130 +1')
  })
})

// A booking's own endpoint zone on that night: a Detroit shuttle at the first 01:10 (05:10Z) comes before a 00:50
// check in Chicago (05:50Z) (Panel FT3 R9, Sol: it took the first venue's zone).
describe('a zoned booking in another zone on the fall-back night', () => {
  it('sorts by its endpoint zone', () => {
    useTripStore.setState({ days: [{ id: DAY, date: '2026-10-31' }] } as never)
    const shuttle = {
      id: 7, type: 'bus', day_id: DAY, end_day_id: DAY, title: 'Shuttle',
      reservation_time: '2026-11-01T01:10', reservation_end_time: '2026-11-01T01:40',
      metadata: JSON.stringify({ departure_timezone: 'America/Detroit', arrival_timezone: 'America/Detroit' }),
    }
    const check = { id: 8, order_index: 0, notes: 'Radio check', place: { id: 108, name: 'Venue 8', place_time: '00:50', ...CHI } }
    const merged = getMergedItems({ dayAssignments: [check], dayNotes: [], dayTransports: [shuttle], dayId: DAY })
    expect(merged.map(i => `${i.type}:${i.data.id}`)).toEqual(['transport:7', 'place:8'])
  })
})

// The occurrence on screen: the order code records it, the planner, phone and share rows print it beside the clock.
describe('on-screen occurrence tags', () => {
  it('records CDT/CST for repeated clocks and nothing for others', async () => {
    useTripStore.setState({ days: [{ id: DAY, date: '2026-10-31' }] } as never)
    const d = day(fixtures.both)
    let m = getMergedItems({ dayAssignments: d.assignments, dayNotes: d.notes_items, dayTransports: [], dayId: DAY })
    expect([tagOf(m, 'note', 1), tagOf(m, 'note', 4), tagOf(m, 'note', 3), tagOf(m, 'place', 5)]).toEqual(['', 'CDT', 'CST', ''])
    // An ordinary night has none.
    useTripStore.setState({ days: [{ id: DAY, date: '2026-10-24' }] } as never)
    m = getMergedItems({ dayAssignments: d.assignments, dayNotes: d.notes_items, dayTransports: [], dayId: DAY })
    expect([tagOf(m, 'note', 4), tagOf(m, 'note', 3)]).toEqual(['', ''])
  })
})

// Field test 5, B1/B9: crew in Marquette, client in Boise on the same day. Each row on screen says its zone, and a
// place-less row is where its own people are.
describe('zone tags on a day spanning zones', () => {
  it('tags every timed row with its zone; a single-zone day tags nothing', async () => {
    const D2 = 4105
    useTripStore.setState({ days: [{ id: D2, date: '2026-11-05' }] } as never)
    const MQT = { lat: 46.35, lng: -87.4 }, BOI = { lat: 43.6, lng: -116.2 }
    const assignments = [
      { id: 61, order_index: 0, participants: [{ user_id: 7 }, { user_id: 9 }], place: { id: 161, name: 'RRC shop', place_time: '16:30', ...MQT } },
      { id: 62, order_index: 1, participants: [{ user_id: 11 }], place: { id: 162, name: 'Client shop', place_time: '17:30', ...BOI } },
    ]
    const notes = [{ id: 63, sort_order: 0, time: '03:50', text: 'Wake up', rmp_people: '[7,9]' }]
    let m = getMergedItems({ dayAssignments: assignments, dayNotes: notes, dayTransports: [], dayId: D2 })
    expect([tagOf(m, 'place', 61), tagOf(m, 'place', 62), tagOf(m, 'note', 63)]).toEqual(['ET', 'MT', 'ET'])
    m = getMergedItems({ dayAssignments: [assignments[0]], dayNotes: notes, dayTransports: [], dayId: D2 })
    expect([tagOf(m, 'place', 61), tagOf(m, 'note', 63)]).toEqual(['', ''])
  })
  it('on the share page, the zone from the server wins: no people are sent with the brief off (Astra R10)', async () => {
    const D3 = 4106
    useTripStore.setState({ days: [{ id: D3, date: '2026-11-05' }] } as never)
    const MQT = { lat: 46.35, lng: -87.4 }, BOI = { lat: 43.6, lng: -116.2 }
    const assignments = [
      { id: 71, order_index: 0, rmp_zone: 'America/Detroit', place: { id: 171, name: 'RRC shop', place_time: '16:30', ...MQT } },
      { id: 72, order_index: 1, rmp_zone: 'America/Boise', place: { id: 172, name: 'Client shop', place_time: '17:30', ...BOI } },
    ]
    const notes = [{ id: 73, sort_order: 0, time: '03:50', text: 'Wake up', rmp_zone: 'America/Detroit' }]
    const m = getMergedItems({ dayAssignments: assignments, dayNotes: notes, dayTransports: [], dayId: D3 })
    expect([tagOf(m, 'place', 71), tagOf(m, 'place', 72), tagOf(m, 'note', 73)]).toEqual(['ET', 'MT', 'ET'])
  })
})

// P5 R5 (Opus R4-7): a day sheet's TIME header names the day's own zone, not the event's over a sheet of other-zone rows.
describe('the day sheet header zone', () => {
  it('is the zone most timed rows are in; the event zone breaks a tie or stands in', () => {
    const DET = 'America/Detroit', BOI = 'America/Boise', PT = 'America/Los_Angeles'
    const rows = [{ time: '16:30', zone: DET }, { time: '17:00', zone: DET }, { time: '17:30', zone: BOI }, { time: null, zone: PT }]
    expect(dayHeadZone(rows, PT, '2026-11-05')).toBe(DET)
    expect(dayHeadZone([{ time: '16:30', zone: DET }, { time: '17:30', zone: PT }], PT, '2026-11-05')).toBe(PT)
    expect(dayHeadZone([{ time: '16:30', zone: 'America/New_York' }, { time: '17:30', zone: DET }], PT, '2026-11-05')).toBe('America/New_York') // ET twice, as the crew reads it
    expect(dayHeadZone([], PT, '2026-11-05')).toBe(PT)
  })
})

// Field test 5 (B2) / Panel FT3 R10 (Sol): a flight filed as "Other" prints in the day schedule, each end in its zone.
describe('a flight in the printed day schedule', () => {
  it('prints DL 4150 as 0600 ET–0625 CT on its day', () => {
    const day = { id: 506, date: '2026-11-06', assignments: [], notes_items: [] }
    const flight = { id: 9, type: 'other', title: 'DL 4150 MQT → MSP', location: 'Marquette Sawyer (MQT, Eastern) → Minneapolis–St Paul (MSP, Central)',
      reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', travelers: [{ user_id: 7 }] }
    const hotel = { id: 10, type: 'hotel', title: 'Best Western', reservation_time: '2026-11-06T15:00', accommodation_id: 3 }
    const rows = dayRows(day, new Map(), () => 'Rowan', [flight, hotel])
    expect(rows.map(r => r.what)).toEqual(['DL 4150 MQT → MSP'])
    expect(rmpTimeCell(rows[0], '2026-11-06', false, 'America/Los_Angeles').map(p => p.text).join('')).toBe('0600 ET–0625 CT')
    expect(rows[0].whoIds).toEqual([7])
  })
})

// On screen too (Opus R10-5, Sol R10-4): a range across the change tags its end; a booking in the repeated hour tags
// both clocks.
describe('end and booking tags on screen', () => {
  it('a service 01:50 to 01:10 shows CDT at the start and CST at the end; a Detroit shuttle shows EDT', () => {
    useTripStore.setState({ days: [{ id: DAY, date: '2026-10-31' }] } as never)
    const svc = { id: 81, order_index: 0, notes: 'Service', place: { id: 181, name: 'Venue 81', place_time: '01:50', end_time: '01:10', ...CHI } }
    const shuttle = { id: 82, type: 'bus', day_id: DAY, end_day_id: DAY, title: 'Shuttle',
      reservation_time: '2026-11-01T01:10', reservation_end_time: '2026-11-01T01:30',
      metadata: JSON.stringify({ departure_timezone: 'America/Detroit', arrival_timezone: 'America/Detroit' }) }
    const m = getMergedItems({ dayAssignments: [svc], dayNotes: [], dayTransports: [shuttle], dayId: DAY })
    expect([tagOf(m, 'place', 81), tagOf(m, 'place', 81, true)]).toEqual(['CDT', 'CST'])
    expect([tagOf(m, 'transport', 82), tagOf(m, 'transport', 82, true)]).toEqual(['EDT', 'EDT'])
  })
})

// P5 R1 (Astra): bookings on the printed day sheet by their filed day and own date; a rental prints its start and end.
describe('bookings on the printed day sheets', () => {
  const MQT = { lat: 46.35, lng: -87.4 }, PDX = { lat: 45.59, lng: -122.6 }
  it('01:30 on the first plan day is that morning: listed first, no +1', () => {
    const day = { id: 701, date: '2026-11-05', assignments: [{ id: 1, order_index: 0, notes: 'Shop', place: { id: 11, name: 'RRC shop', place_time: '16:30', ...MQT } }], notes_items: [] }
    const early = { id: 21, type: 'other', day_id: 701, end_day_id: 701, title: 'Early call', location: 'Shop (Eastern)', reservation_time: '2026-11-05T01:30', reservation_end_time: '2026-11-05T01:45' }
    const rows = dayRows(day, new Map(), () => '', [early])
    expect(rows.map(r => r.what)).toEqual(['Early call', 'Shop'])
    expect(rmpTimeCell(rows[0], day.date, false, 'America/Detroit').map(p => p.text).join('')).toBe('0130–0145')
  })
  it('a rental prints its start on its first day and its end on its last', () => {
    const fri = { id: 702, date: '2026-11-06', assignments: [{ id: 2, order_index: 0, notes: 'Land', place: { id: 12, name: 'PDX', place_time: '10:05', ...PDX } }], notes_items: [] }
    const sun = { id: 704, date: '2026-11-08', assignments: [{ id: 3, order_index: 0, notes: 'Bed', place: { id: 13, name: 'Hotel', place_time: '21:00', ...PDX } }], notes_items: [] }
    const rental = { id: 22, type: 'other', day_id: 702, end_day_id: 704, title: 'Enterprise PDX', location: 'PDX garage', reservation_time: '2026-11-06T10:30', reservation_end_time: '2026-11-09T04:00' }
    expect(dayRows(fri, new Map(), () => '', [rental]).map(r => r.what)).toEqual(['Land', 'Enterprise PDX · starts'])
    const s = dayRows(sun, new Map(), () => '', [rental])
    expect(s.map(r => r.what)).toEqual(['Bed', 'Enterprise PDX · ends'])
    expect(rmpTimeCell(s[1], sun.date, false, 'America/Los_Angeles').map(p => p.text).join('')).toBe('0400 +1')
  })
  it('a date-only pickup with a timed return prints the return on its day (P5 R2, Astra)', () => {
    const mon = { id: 705, date: '2026-11-09', assignments: [{ id: 4, order_index: 0, notes: 'Airport', place: { id: 14, name: 'PDX', place_time: '06:00', ...PDX } }], notes_items: [] }
    const loan = { id: 23, type: 'other', day_id: 702, end_day_id: 705, title: 'Loan truck', location: 'PDX (Pacific)', reservation_time: '2026-11-06', reservation_end_time: '2026-11-09T08:15' }
    const rows = dayRows(mon, new Map(), () => '', [loan])
    expect(rows.map(r => r.what)).toEqual(['Airport', 'Loan truck · ends'])
    expect(rmpTimeCell(rows[1], mon.date, false, 'America/Los_Angeles').map(p => p.text).join('')).toBe('0815')
    const fri = { id: 702, date: '2026-11-06', assignments: [], notes_items: [] }
    expect(dayRows(fri, new Map(), () => '', [loan]).map(r => r.what)).toEqual([])
  })
  it('a loan returned in Michigan reads Eastern on its return day, whatever the pickup day was (P5 R3, Astra)', () => {
    const MQT = { lat: 46.35, lng: -87.4 }
    const mon = { id: 706, date: '2026-11-09', assignments: [{ id: 5, order_index: 0, notes: 'Shop', participants: [{ user_id: 7 }], place: { id: 15, name: 'RRC shop', place_time: '16:00', ...MQT } }], notes_items: [] }
    const loan = { id: 24, type: 'other', day_id: 703, end_day_id: 706, title: 'Loan kit', location: '', reservation_time: '2026-11-07', reservation_end_time: '2026-11-09T17:00', travelers: [{ user_id: 7 }] }
    const rows = dayRows(mon, new Map(), () => '', [loan])
    const end = rows.find(r => r.resEnd)!
    expect([end.resId, end.zone]).toEqual([24, 'America/Detroit'])
  })
  it('on screen, an untagged rental on a mixed-zone day takes the zone where the crew is', () => {
    const D4 = 4107
    useTripStore.setState({ days: [{ id: D4, date: '2026-11-06' }] } as never)
    const BOI = { lat: 43.6, lng: -116.2 }
    const assignments = [
      { id: 91, order_index: 0, participants: [{ user_id: 11 }], place: { id: 191, name: 'Boise shop', place_time: '05:00', ...BOI } },
      { id: 92, order_index: 1, participants: [{ user_id: 7 }], place: { id: 192, name: 'PDX', place_time: '10:05', ...PDX } },
    ]
    const rental = { id: 93, type: 'car', day_id: D4, end_day_id: D4, title: 'Enterprise PDX', reservation_time: '2026-11-06T10:30', reservation_end_time: '2026-11-06T11:00' }
    const m = getMergedItems({ dayAssignments: assignments, dayNotes: [], dayTransports: [rental], dayId: D4 })
    expect(tagOf(m, 'transport', 93)).toBe('PT')
  })
})

// P5 R1 (Sol): one row for two groups in two zones says so, on screen and on paper.
describe('a row for people in two zones', () => {
  it('shows ET/MT', () => {
    const D5 = 4108
    useTripStore.setState({ days: [{ id: D5, date: '2026-11-05' }] } as never)
    const MQT = { lat: 46.35, lng: -87.4 }, BOI = { lat: 43.6, lng: -116.2 }
    const assignments = [
      { id: 101, order_index: 0, notes: 'RRC shop', participants: [{ user_id: 7 }], place: { id: 201, name: 'RRC shop', place_time: '16:30', ...MQT } },
      { id: 102, order_index: 1, notes: 'Client shop', participants: [{ user_id: 11 }], place: { id: 202, name: 'Client shop', place_time: '17:30', ...BOI } },
    ]
    const notes = [{ id: 103, sort_order: 0, time: '18:00', text: 'Dinner at home', rmp_people: '[7,11]' }]
    const m = getMergedItems({ dayAssignments: assignments, dayNotes: notes, dayTransports: [], dayId: D5 })
    expect(tagOf(m, 'note', 103)).toBe('ET/MT')
    const day = { id: D5, date: '2026-11-05', assignments: assignments.map(a => ({ ...a, participants: a.participants })), notes_items: notes }
    const printed = dayRows(day, new Map())
    const dinner = printed.find(r => r.what.startsWith('Dinner'))!
    expect(rmpTimeCell(dinner, day.date, false, 'America/Detroit').map(p => p.text).join('')).toBe('1800 ET/MT')
  })
})

// P5 R2 (Opus N1/N2): a booking with no zone of its own is read where its travelers are; a flight's known arrival is
// where its travelers are after it.
describe('bookings and the travelers zone', () => {
  const MQT = { lat: 46.35, lng: -87.4 }, BOI = { lat: 43.6, lng: -116.2 }
  const D6 = 4109
  const rows = [
    { id: 111, order_index: 0, notes: 'Airport', participants: [{ user_id: 7 }], place: { id: 211, name: 'MQT', place_time: '05:00', ...MQT } },
    { id: 112, order_index: 1, notes: 'Client shop', participants: [{ user_id: 11 }], place: { id: 212, name: 'Boise', place_time: '05:30', ...BOI } },
  ]
  it('a city-names-only flight is tagged in its travelers zone at the start and "?" at the arrival (P5 R3, Opus R3-1)', () => {
    useTripStore.setState({ days: [{ id: D6, date: '2026-11-06' }] } as never)
    const flight = { id: 113, type: 'other', day_id: D6, end_day_id: D6, title: 'DL 4150 Marquette, MI → Minneapolis, MN', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', travelers: [{ user_id: 7 }] }
    const m = getMergedItems({ dayAssignments: rows, dayNotes: [], dayTransports: [flight], dayId: D6 })
    expect([tagOf(m, 'transport', 113), tagOf(m, 'transport', 113, true)]).toEqual(['ET', '?'])
    const day = { id: D6, date: '2026-11-06', assignments: rows, notes_items: [] }
    const printed = dayRows(day, new Map(), () => '', [flight]).find(r => r.booking)!
    expect(rmpTimeCell(printed, day.date, false, 'America/Los_Angeles').map(p => p.text).join('')).toBe('0600 ET–0625 ?')
  })
  it('after a westbound flight that lands "before" it leaves, a reminder at the arrival airport is Central (P5 R3, Sol)', () => {
    useTripStore.setState({ days: [{ id: D6, date: '2026-11-06' }] } as never)
    const flight = { id: 116, type: 'other', day_id: D6, end_day_id: D6, title: 'DL 4150 MQT 06:00 (ET) → MSP 05:55 (CT)', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T05:55', travelers: [{ user_id: 7 }] }
    const notes = [{ id: 117, sort_order: 0, time: '06:05', text: 'Text the shop from MSP', rmp_people: '[7]' }]
    const m = getMergedItems({ dayAssignments: rows, dayNotes: notes, dayTransports: [flight], dayId: D6 })
    expect(tagOf(m, 'note', 117)).toBe('CT')
  })
  it('lunch after a flight lands at MSP is in Central time', () => {
    useTripStore.setState({ days: [{ id: D6, date: '2026-11-06' }] } as never)
    const flight = { id: 114, type: 'other', day_id: D6, end_day_id: D6, title: 'DL 4150 MQT → MSP', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', travelers: [{ user_id: 7 }] }
    const notes = [{ id: 115, sort_order: 0, time: '07:30', text: 'Breakfast between flights', rmp_people: '[7]' }]
    const m = getMergedItems({ dayAssignments: rows, dayNotes: notes, dayTransports: [flight], dayId: D6 })
    expect(tagOf(m, 'note', 115)).toBe('CT')
  })
})
