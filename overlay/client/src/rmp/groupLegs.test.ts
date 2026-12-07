// RMP (P6 R2, Opus M1/M1b): on a day whose rows split into groups, each group's legs show under their origin rows, on the
// phone (planTimelineModel through rmpGroupLegPairs) as on the desktop, adjacent on the list or not.
import { describe, expect, it } from 'vitest'
import { buildPlanRows } from '../mobile/screens/trip/plan/planTimelineModel'
import { rmpAddLeg, rmpGroupLegPairs, rmpLegTo } from './routeGroups'
import type { MergedItem } from '../utils/dayMerge'
import type { RouteSegment } from '../types'

const FLY = [{ user_id: 7 }, { user_id: 9 }], TOW = [{ user_id: 11 }, { user_id: 12 }]
const BOI: [number, number] = [43.6, -116.2], BAK: [number, number] = [44.77, -117.83], BIG: [number, number] = [45.66, -120.83], STH: [number, number] = [45.86, -122.82]
const PDX: [number, number] = [45.59, -122.6], FRED: [number, number] = [45.86, -122.8], NAPA: [number, number] = [45.87, -122.81]
const place = (id: number, name: string, at: [number, number], time: string, participants: { user_id: number }[]) =>
  ({ type: 'place', sortKey: id, data: { id, order_index: id, notes: name, participants, place: { id: id + 100, name, lat: at[0], lng: at[1], place_time: time } } })
const seg = (from: [number, number], to: [number, number], text: string) => ({ from, to, mid: from, distance: 1000, duration: 600, durationText: text, drivingText: text, walkingText: text, distanceText: '' }) as unknown as RouteSegment

describe('legs per group', () => {
  // Car 669's Friday as the planner lists it: the tow crew's Boise 05:00 → Baker City 07:00 → Biggs 12:00 → St Helens 16:15 and
  // the flyers' PDX 10:05 → Fred Meyer 11:30 → NAPA 12:30 interleave by time.
  const merged = [
    place(53, 'Boise', BOI, '05:00', TOW), place(54, 'Baker City', BAK, '07:00', TOW), place(56, 'PDX', PDX, '10:05', FLY),
    place(57, 'Fred Meyer', FRED, '11:30', FLY), place(55, 'Biggs Junction', BIG, '12:00', TOW), place(58, 'NAPA', NAPA, '12:30', FLY), place(59, 'St Helens', STH, '16:15', TOW),
  ] as unknown as MergedItem[]
  // What the route calc drew: one route per group (dayRoutePlan), so these legs exist and no cross-group leg does.
  const segments = [seg(BOI, BAK, 'Boise→Baker'), seg(BAK, BIG, 'Baker→Biggs'), seg(BIG, STH, 'Biggs→St Helens'), seg(PDX, FRED, 'PDX→Fred'), seg(FRED, NAPA, 'Fred→NAPA')]

  it('rmpGroupLegPairs gives each group its consecutive legs, across the other group\'s rows', () => {
    const rows = merged.map(m => ({ kind: 'place', who: (m.data as { participants: { user_id: number }[] }).participants.map(p => p.user_id), located: true }))
    expect(rmpGroupLegPairs(rows)).toEqual([[0, 1], [1, 4], [4, 6], [2, 3], [3, 5]])
    expect(rmpGroupLegPairs(rows.slice(0, 2))).toEqual([]) // one group: the day's list already pairs neighbours
  })

  it('the phone timeline shows Baker City → Biggs, Biggs → St Helens and Fred Meyer → NAPA under their origin rows (Opus M1b)', () => {
    const rows = buildPlanRows({ merged, reservations: [], routeSegments: segments, dayId: 606 })
    const under = (id: number) => { const i = rows.findIndex(r => r.kind === 'place' && r.assignment.id === id); return rows.slice(i + 1).filter((r, k, arr) => r.kind === 'conn' && !arr.slice(0, k).some(x => x.kind !== 'conn')).map(r => (r as { seg: RouteSegment }).seg.durationText) }
    expect(under(53)).toEqual(['Boise→Baker'])
    expect(under(54)).toEqual(['Baker→Biggs'])
    expect(under(55)).toEqual(['Biggs→St Helens'])
    expect(under(56)).toEqual(['PDX→Fred'])
    expect(under(57)).toEqual(['Fred→NAPA'])
    expect(under(58)).toEqual([]) // nothing leaves NAPA
    expect(rows.filter(r => r.kind === 'conn')).toHaveLength(5)
  })

  it('a row two groups share shows a chip per group, each named for where it goes (Opus M1)', () => {
    const ALL = [...FLY, ...TOW]
    const SVC: [number, number] = [45.86, -122.82], TC3: [number, number] = [45.9, -123.1], PARK: [number, number] = [45.861, -122.821]
    const day = [place(80, 'TC2C Service Out', SVC, '13:47', ALL), place(81, 'McCormick Park', PARK, '13:50', FLY), place(82, 'TC3 · SS3', TC3, '14:37', TOW)] as unknown as MergedItem[]
    const segs = [seg(SVC, PARK, '2 min'), seg(SVC, TC3, '46 min')]
    const rows = buildPlanRows({ merged: day, reservations: [], routeSegments: segs, dayId: 608 })
    const conns = rows.filter(r => r.kind === 'conn') as { seg: RouteSegment; toAssignmentId?: number }[]
    expect(conns.map(c => [c.toAssignmentId, c.seg.durationText, c.seg.noteText])).toEqual([[81, '2 min', '→ McCormick Park'], [82, '46 min', '→ TC3 · SS3']])
    expect(rmpLegTo({ noteText: 'towing' }, 'TC3').noteText).toBe('→ TC3 · towing')
  })

  it('the desktop keeps one chip per destination under a shared row, in list order, however many groups route the edge (P6 R3, Opus N10)', () => {
    const SVC: [number, number] = [45.86, -122.82], TC3: [number, number] = [45.9, -123.1], PARK: [number, number] = [45.861, -122.821]
    const legs: Record<number, { seg: RouteSegment; toId?: number }[]> = {}
    const order = new Map([[80, 0], [81, 1], [82, 2]])
    rmpAddLeg(legs, 80, { seg: seg(SVC, TC3, '46 min'), toId: 82 }, order)
    rmpAddLeg(legs, 80, { seg: seg(SVC, PARK, '2 min'), toId: 81 }, order)
    rmpAddLeg(legs, 80, { seg: seg(SVC, TC3, '46 min'), toId: 82 }, order) // a third group routed the same edge
    rmpAddLeg(legs, 80, { seg: seg(SVC, TC3, '46 min') }) // and a placeholder with no id for the same destination
    expect(legs[80].map(l => [l.toId, l.seg.durationText])).toEqual([[81, '2 min'], [82, '46 min']])
  })
})
