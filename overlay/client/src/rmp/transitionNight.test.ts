// RMP: one fall-back-night fixture, read by every surface (Panel FT3 R8, Sol and Astra: "test emitted events and
// rendered order with zero, one and both abbreviations"). Chicago, Sat 31 Oct 2026; the clocks go back at 02:00
// CDT on Sun 1 Nov, so 01:00–01:59 happens twice. The feed's instants (rmpRowStartUtc/rmpRowEndUtc, which patch
// 0022's calendar export calls), the planner and share order (dayMerge, patch 0024) and the printout order
// (printModel.dayRows) must agree.
import { describe, expect, it } from 'vitest'
import { rmpRowEndUtc, rmpRowStartUtc } from '@trek/shared'
import { useTripStore } from '../store/tripStore'
import { getMergedItems } from '../utils/dayMerge'
import { dayRows } from './printModel'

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
