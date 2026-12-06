// RMP (P5 R5, Opus R5-1, Astra 1–3, Neon 1–2): ONE booking-zone rule. One fixture trip (car 669's flyers and tow crew) is
// run through every surface that shows a booking's clocks: the printed day sheet (printModel.dayRows), the calendar
// feed's helper (server rmp/feed.ts rmpBookingFeedZones, which patch 0022 calls), the share page's construction (shared
// rmpDayAnchors + rmpBookingZonesAt, as patch 0021 builds it), the planner's day tags (dayMerge → rmp/dayZones) and the
// booking cards (rmpBookingCardTags). They must give the same zone for every clock, and the hint must say what they do.
import { describe, expect, it } from 'vitest'
import { rmpBookingZonesAt, rmpDayAnchors, rmpFlightBreaks, rmpOnDay, rmpRowZones, type RmpZoneRow } from '@trek/shared'
import { rmpBookingFeedZones } from '../../../server/src/rmp/feed'
import { useTripStore } from '../store/tripStore'
import { getMergedItems } from '../utils/dayMerge'
import { rmpBookingCardTags, rmpBookingZoneHint } from './bookingClock'
import { dayRows, placeZone } from './printModel'
import { rmpTimeCell } from './printClock'

const ET = 'America/New_York', DET = 'America/Detroit', CT = 'America/Chicago', MT = 'America/Boise', PT = 'America/Los_Angeles'
const MQT = { lat: 46.35, lng: -87.4 }, BOI = { lat: 43.6, lng: -116.2 }, PDX = { lat: 45.59, lng: -122.6 }, STH = { lat: 45.86, lng: -122.82 }
const FLY = [7, 9], TOW = [11, 12]
const who = (ids: number[]) => ids.map(user_id => ({ user_id }))

// Days: Thursday the crews leave, Friday the flyers fly MQT → MSP → PDX, Monday they fly home via MSP.
const days = [
  { id: 605, date: '2026-11-05', assignments: [
    { id: 51, order_index: 0, notes: 'Pack', participants: who(FLY), place: { id: 151, name: 'RRC shop', place_time: '16:30', ...MQT } },
    { id: 52, order_index: 1, notes: 'Hitch up', participants: who(TOW), place: { id: 152, name: 'Client shop', place_time: '17:30', ...BOI } }], notes_items: [] },
  { id: 606, date: '2026-11-06', assignments: [
    { id: 61, order_index: 0, notes: 'Leave for MQT', participants: who(FLY), place: { id: 151, name: 'RRC shop', place_time: '05:00', ...MQT } },
    { id: 62, order_index: 1, notes: 'Leave towing', participants: who(TOW), place: { id: 152, name: 'Client shop', place_time: '05:00', ...BOI } },
    { id: 63, order_index: 2, notes: 'Land, rental pickup', participants: who(FLY), place: { id: 153, name: 'PDX', place_time: '10:05', ...PDX } }], notes_items: [] },
  { id: 609, date: '2026-11-09', assignments: [
    { id: 91, order_index: 0, notes: 'Rental return', participants: who(FLY), place: { id: 153, name: 'PDX', place_time: '04:00', ...PDX } },
    { id: 92, order_index: 1, notes: 'Tow home', participants: who(TOW), place: { id: 154, name: 'St Helens', place_time: '07:00', ...STH } },
    { id: 93, order_index: 2, notes: 'Unload', participants: who(FLY), place: { id: 151, name: 'RRC shop', place_time: '18:30', ...MQT } }], notes_items: [] },
]
const bookings = [
  // Friday: both zones written; a layover breakfast at MSP between them (Astra 1); a local transfer whose written zone sits
  // in the location while the title has an arrow (Astra 2).
  { id: 1, type: 'other', day_id: 606, end_day_id: 606, title: 'DL 4150 MQT 06:00 (ET) → MSP 06:25 (CT)', location: '', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', travelers: who(FLY) },
  { id: 2, type: 'other', day_id: 606, end_day_id: 606, title: 'Lounge breakfast', location: 'MSP Delta Sky Club', reservation_time: '2026-11-06T07:15', reservation_end_time: '2026-11-06T07:45', travelers: who(FLY) },
  { id: 3, type: 'other', day_id: 606, end_day_id: 606, title: 'DL 2387 MSP 08:15 (CT) → PDX 10:05 (PT)', location: '', reservation_time: '2026-11-06T08:15', reservation_end_time: '2026-11-06T10:05', travelers: who(FLY) },
  { id: 4, type: 'other', day_id: 606, end_day_id: 606, title: 'Panel downtown depot → service park', location: 'Depot (Pacific)', reservation_time: '2026-11-06T11:15', reservation_end_time: '2026-11-06T11:45', travelers: who(TOW) },
  // Monday: a city-only departure after a flight that landed the flyers at MSP (Opus R5-1), and an unassigned flight whose
  // departure airport is unknown (Neon 2).
  { id: 5, type: 'other', day_id: 609, end_day_id: 609, title: 'DL 1712 PDX 05:55 (PT) → MSP 11:25 (CT)', location: '', reservation_time: '2026-11-09T05:55', reservation_end_time: '2026-11-09T11:25', travelers: who(FLY) },
  { id: 6, type: 'other', day_id: 609, end_day_id: 609, title: 'DL 3911 Minneapolis 13:10 → MQT 15:30 (ET)', location: 'Minneapolis → Marquette Sawyer (MQT, Eastern)', reservation_time: '2026-11-09T13:10', reservation_end_time: '2026-11-09T15:30', travelers: who(FLY) },
  { id: 7, type: 'other', day_id: 609, end_day_id: 609, title: 'UA 5 UIN 13:10 → MQT 16:40 (ET)', location: '', reservation_time: '2026-11-09T13:10', reservation_end_time: '2026-11-09T16:40', travelers: [] },
]
const travelers = new Map(bookings.map(b => [b.id, b.travelers.map(t => t.user_id)]))
const whoOf = (id: number) => travelers.get(id) ?? []

/** What every surface should say: [start zone, end zone]. */
const expected: Record<number, [string | null, string | null]> = {
  1: [ET, CT], 2: [CT, CT], 3: [CT, PT], 4: [PT, PT], 5: [PT, CT], 6: [CT, ET],
  // Nobody on it: where the crew is, by the latest row or landing before 13:10 (the flyers' MSP landing); the arrival as written.
  7: [CT, ET],
}

// The share page's inputs, as patch 0021 builds them: the day's venue rows plus every booking's known ends.
const shareRows = (day: typeof days[number]): RmpZoneRow[] => [
  ...day.assignments.map(a => ({ minutes: Number(a.place.place_time.slice(0, 2)) * 60 + Number(a.place.place_time.slice(3)), text: a.notes, placeZone: placeZone(a.place), hasPlace: true, who: a.participants.map(p => p.user_id) })),
  ...rmpDayAnchors(bookings, day.date, whoOf),
]

describe('one booking-zone rule across the surfaces', () => {
  const feedCtx = {
    days, bookings, bookingIds: travelers, ownPlace: null,
    stopRowsOfDay: (dayId: number) => (days.find(d => d.id === dayId)?.assignments ?? []).map(a => ({ minutes: Number(a.place.place_time.slice(0, 2)) * 60 + Number(a.place.place_time.slice(3)), text: '', placeZone: placeZone(a.place), hasPlace: true, who: a.participants.map(p => p.user_id) })),
  }
  for (const b of bookings) {
    it(`${b.title}: feed, share, print, planner and cards agree (${expected[b.id].join(' → ')})`, () => {
      const day = days.find(d => d.id === b.day_id)!
      const [s, e] = expected[b.id]
      // Feed (patch 0022 → rmp/feed.ts → shared rule)
      const feed = rmpBookingFeedZones(b, feedCtx)
      expect([feed.start, feed.end], 'feed').toEqual([s, e])
      // Share page (patch 0021: rmpDayAnchors + rmpBookingZonesAt)
      const all = shareRows(day)
      const share = rmpBookingZonesAt({ id: b.id, title: b.title, location: b.location, type: b.type, who: whoOf(b.id), startMin: rmpOnDay(b.reservation_time, day.date), endMin: rmpOnDay(b.reservation_end_time, day.date) }, all, day.date)
      expect([share.start, share.end], 'share').toEqual([s, e])
      // Printed day sheet
      const row = dayRows(day, new Map(), () => '', bookings).find(r => r.resId === b.id)!
      expect([row.zone, row.endZone], 'print').toEqual([s, e])
      // Planner / phone / share-page day tags (dayMerge → dayZones), from the rows alone
      useTripStore.setState({ days: days.map(d => ({ id: d.id, date: d.date })) } as never)
      const m = getMergedItems({ dayAssignments: day.assignments, dayNotes: [], dayTransports: bookings.filter(x => x.day_id === day.id), dayId: day.id })
      const it_ = m.find(i => i.type === 'transport' && i.data.id === b.id)!
      const short = (z: string | null) => (z ? new Intl.DateTimeFormat('en-US', { timeZone: z, timeZoneName: 'short' }).formatToParts(new Date(`${day.date}T12:00:00Z`)).find(x => x.type === 'timeZoneName')!.value.replace(/^([A-Z])[SD]T$/, '$1T') : '')
      expect([it_.rmpTag?.start ?? '', it_.rmpTag?.end ?? ''], 'planner tags').toEqual([short(s), short(e)])
      // Booking cards with the share page's answer carry the same tags
      expect(rmpBookingCardTags({ ...b, rmp_zone_start: share.start, rmp_zone_end: share.end }), 'cards').toEqual([short(s), short(e)])
    })
  }

  it('the day sheet prints the Minneapolis departure in Central, the layover breakfast in Central and the depot run in Pacific', () => {
    const mon = dayRows(days[2], new Map(), () => '', bookings)
    expect(rmpTimeCell(mon.find(r => r.resId === 6)!, '2026-11-09', false, PT).map(p => p.text).join('')).toBe('1310 CT–1530 ET')
    const fri = dayRows(days[1], new Map(), () => '', bookings)
    expect(rmpTimeCell(fri.find(r => r.resId === 2)!, '2026-11-06', false, PT).map(p => p.text).join('')).toBe('0715–0745 CT')
    expect(rmpTimeCell(fri.find(r => r.resId === 4)!, '2026-11-06', false, PT).map(p => p.text).join('')).toBe('1115–1145')
    // The rows around them are untouched: a venue row keeps its place's zone.
    expect(rmpRowZones(shareRows(days[1]), '2026-11-06').slice(0, 3)).toEqual([DET, MT, PT])
  })

  it('the editor hint says what the surfaces do, by the booking type (Neon 1, Astra 3)', () => {
    expect(rmpBookingZoneHint('DL 9999 MQT (ET) → Mystery', '', '2026-11-06T07:00', 'other')).toMatch(/"\?".*leaves it out/)
    expect(rmpBookingZoneHint('UA 5 UIN 13:10 → MQT 16:40 (ET)', '', '2026-11-09T13:10', 'other')).toMatch(/reads it where its travelers are; the end is ET/)
    expect(rmpBookingZoneHint('Shuttle MSP (Central) → hotel', '', '2026-11-06T07:00', 'other')).toBe('The end\'s zone isn\'t written: the calendar uses CT for both ends. Write it, e.g. "MSP (Central)".')
    expect(rmpBookingZoneHint('Panel downtown depot → service park', 'Depot (Pacific)', '2026-11-06T11:15', 'other')).toMatch(/^Calendar: PT at both ends/)
    expect(rmpBookingZoneHint('DL 4150 Marquette, MI → Minneapolis, MN', '', '2026-11-06T06:00', 'other')).toMatch(/^Neither end's zone is written and no airport is known/)
    // The cards: a shuttle's arrival takes the written start (Astra 3); an unknown flight end stays "zone?".
    expect(rmpBookingCardTags({ type: 'other', title: 'Shuttle MSP (Central) → hotel', reservation_time: '2026-11-06T07:00' })).toEqual(['CT', 'CT'])
    expect(rmpBookingCardTags({ type: 'other', title: 'UA 5 UIN 13:10 → MQT 16:40 (ET)', reservation_time: '2026-11-09T13:10' })).toEqual(['zone?', 'ET'])
    expect(rmpBookingCardTags({ type: 'other', title: 'DL 9999 MQT (ET) → Mystery', reservation_time: '2026-11-06T07:00' })).toEqual(['ET', 'zone?'])
  })

  it('the share map breaks the flyers\' line at their flights, not the tow crew\'s (P5 R5, Sol 3)', () => {
    const fri = days[1]
    const rows = fri.assignments.map(a => ({ id: a.id, minutes: Number(a.place.place_time.slice(0, 2)) * 60 + Number(a.place.place_time.slice(3)), who: a.participants.map(p => p.user_id) }))
    // Shop 05:00 → (DL 4150 06:00, DL 2387 08:15) → PDX 10:05: the line breaks before PDX; the tow crew's row is untouched.
    expect([...rmpFlightBreaks(rows, bookings, fri.date, whoOf)]).toEqual([63])
    // Without the flights (bookings hidden would not matter: the server passes every booking) no break.
    expect(rmpFlightBreaks(rows, bookings.filter(b => b.id === 2 || b.id === 4), fri.date, whoOf).size).toBe(0)
    // A flight for nobody in particular breaks every path.
    expect([...rmpFlightBreaks(rows, [{ id: 99, type: 'other', title: 'DL 1 MQT → MSP', reservation_time: '2026-11-06T06:00' }], fri.date, () => [])]).toEqual([63])
  })

  it('a booking never reads its own ends; a multi-day end is read on its own day (feed)', () => {
    // A loan picked up in Oregon, returned at the Marquette shop on Monday 18:30: Pacific at the start, the shop's Eastern at the end.
    const loan = { id: 8, type: 'other', title: 'Loan truck', location: 'Portland yard', reservation_time: '2026-11-06T11:00', reservation_end_time: '2026-11-09T18:30', travelers: who(FLY) }
    const ctx = { ...feedCtx, bookings: [...bookings, loan], bookingIds: new Map([...travelers, [8, FLY]]) }
    expect(rmpBookingFeedZones(loan, ctx)).toEqual({ start: PT, end: DET, endUnknown: false })
    // Its own written arrival must not anchor its departure: a flight with the arrival before the departure (a typo) still
    // reads the departure where the travelers are.
    const odd = { id: 9, type: 'other', title: 'DL 1234 Minneapolis 13:10 → MQT 09:00 (ET)', location: '', reservation_time: '2026-11-09T13:10', reservation_end_time: '2026-11-09T09:00', travelers: who(FLY) }
    expect(rmpBookingZonesAt({ ...odd, who: FLY, startMin: 13 * 60 + 10, endMin: 9 * 60 }, [...shareRows(days[2]), ...rmpDayAnchors([odd], '2026-11-09', () => FLY)], '2026-11-09').start).toBe(CT)
  })
})
