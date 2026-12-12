// RMP (P5 R5, Opus R5-1, Astra 1–3, Neon 1–2; P6 R1, Sol 1, Fable F1, Opus N3): ONE booking-zone rule through the REAL
// adapters. One fixture trip (car 669's flyers and tow crew) is run through every surface that shows a booking's clocks:
// the share page's adapter (server rmp/share.ts rmpShareEnrich, the function patch 0021 calls, with the data its loader
// gives it), the calendar feed's adapter (server rmp/feed.ts rmpBookingFeedZones, which patch 0022 calls), the printed day
// sheet (printModel.dayRows), the planner's day tags (dayMerge → rmp/dayZones) and the signed-in booking cards
// (rmpBookingCardTags reading the plan from the store). They must give the same zone for every clock, a Boise-linked
// booking included, and the hint must say what they do.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { rmpBookingZonesAt, rmpDayAnchors, rmpFlightBreaks, rmpOnDay, rmpRowZones, rmpStructuredZones, type RmpZoneRow } from '@trek/shared'
import { rmpBookingFeedZones } from '../../../server/src/rmp/feed'
import { rmpShareEnrich, type RmpShareData } from '../../../server/src/rmp/share'
import { useTripStore } from '../store/tripStore'
import { getMergedItems } from '../utils/dayMerge'
import { rmpBookingCardTags, rmpBookingZoneHint, rmpBookingZonesInPlan } from './bookingClock'
import { dayRows, placeZone } from './printModel'
import { rmpTimeCell } from './printClock'

const ET = 'America/New_York', DET = 'America/Detroit', CT = 'America/Chicago', MT = 'America/Boise', PT = 'America/Los_Angeles'
const MQT = { lat: 46.35, lng: -87.4 }, BOI = { lat: 43.6, lng: -116.2 }, PDX = { lat: 45.59, lng: -122.6 }, STH = { lat: 45.86, lng: -122.82 }
const BAK = { lat: 44.77, lng: -117.83 }, BIG = { lat: 45.66, lng: -120.83 }
const FLY = [7, 9], TOW = [11, 12]
const who = (ids: number[]) => ids.map(user_id => ({ user_id }))

// Venues (the plan's places): the Boise race shop is the tow crew's, linked by one booking (Sol 1).
const places = [
  { id: 151, name: 'RRC shop', ...MQT }, { id: 152, name: 'Client shop (Boise)', ...BOI }, { id: 153, name: 'PDX', ...PDX }, { id: 154, name: 'St Helens', ...STH },
  { id: 155, name: 'Baker City', ...BAK }, { id: 156, name: 'Biggs Junction', ...BIG }, { id: 157, name: 'Best Western', ...STH },
  { id: 158, name: 'Sawyer (MQT)', ...MQT }, // the departure airport as a venue (P7 R1, Sol 3)
]
const P = (id: number, place_time: string) => ({ ...places.find(p => p.id === id)!, place_time })
// Days: Thursday the crews leave, Friday the flyers fly MQT → MSP → PDX while the tow crew drives Boise → Baker City →
// Biggs Junction → Best Western (all-team meeting there), Monday the flyers fly home via MSP.
const days = [
  { id: 605, date: '2026-11-05', assignments: [
    { id: 51, order_index: 0, notes: 'Pack', participants: who(FLY), place: P(151, '16:30') },
    { id: 52, order_index: 1, notes: 'Hitch up', participants: who(TOW), place: P(152, '17:30') }], notes_items: [] },
  { id: 606, date: '2026-11-06', assignments: [
    { id: 61, order_index: 0, notes: 'Leave for MQT', participants: who(FLY), place: P(151, '05:00') },
    { id: 62, order_index: 1, notes: 'Leave towing', participants: who(TOW), place: P(152, '05:00') },
    { id: 64, order_index: 2, notes: 'Fuel', participants: who(TOW), place: P(155, '07:00') },
    { id: 63, order_index: 3, notes: 'Land, rental pickup', participants: who(FLY), place: P(153, '10:05') },
    { id: 65, order_index: 4, notes: 'Lunch', participants: who(TOW), place: P(156, '12:00') },
    { id: 66, order_index: 5, notes: 'All-team meeting', participants: [], place: P(157, '16:30') }], notes_items: [] },
  { id: 609, date: '2026-11-09', assignments: [
    { id: 91, order_index: 0, notes: 'Rental return', participants: who(FLY), place: P(153, '04:00') },
    { id: 92, order_index: 1, notes: 'Tow home', participants: who(TOW), place: P(154, '07:00') },
    { id: 93, order_index: 2, notes: 'Unload', participants: who(FLY), place: P(151, '18:30') }], notes_items: [] },
]
const bookings = [
  // Friday: both zones written; a layover breakfast at MSP between them (Astra 1); a local transfer whose written zone sits
  // in the location while the title has an arrow (Astra 2); the same flight written with "to" (P6 R1, Astra 1).
  { id: 1, type: 'other', day_id: 606, end_day_id: 606, title: 'DL 4150 MQT 06:00 (ET) → MSP 06:25 (CT)', location: '', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', travelers: who(FLY) },
  { id: 2, type: 'other', day_id: 606, end_day_id: 606, title: 'Lounge breakfast', location: 'MSP Delta Sky Club', reservation_time: '2026-11-06T07:15', reservation_end_time: '2026-11-06T07:45', travelers: who(FLY) },
  { id: 3, type: 'other', day_id: 606, end_day_id: 606, title: 'DL 2387 MSP 08:15 (CT) → PDX 10:05 (PT)', location: '', reservation_time: '2026-11-06T08:15', reservation_end_time: '2026-11-06T10:05', travelers: who(FLY) },
  { id: 4, type: 'other', day_id: 606, end_day_id: 606, title: 'Panel downtown depot → service park', location: 'Depot (Pacific)', reservation_time: '2026-11-06T11:15', reservation_end_time: '2026-11-06T11:45', travelers: who(TOW) },
  { id: 8, type: 'other', day_id: 606, end_day_id: 606, title: 'DL 4150 MQT to MSP (CT)', location: '', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', travelers: who(FLY) },
  // Thursday: a booking linked to the Boise race shop with nothing written: its place's zone, Mountain, on every surface (Sol 1).
  { id: 9, type: 'other', day_id: 605, end_day_id: 605, place_id: 152, title: 'Trailer lights check', location: '', reservation_time: '2026-11-05T18:00', reservation_end_time: '2026-11-05T18:30', travelers: who(TOW) },
  // Monday: a city-only departure after a flight that landed the flyers at MSP (Opus R5-1), an unassigned flight whose departure
  // airport is unknown (Neon 2), and an arrival unknown after "to" (P6 R1, Sol 2).
  { id: 5, type: 'other', day_id: 609, end_day_id: 609, title: 'DL 1712 PDX 05:55 (PT) → MSP 11:25 (CT)', location: '', reservation_time: '2026-11-09T05:55', reservation_end_time: '2026-11-09T11:25', travelers: who(FLY) },
  { id: 6, type: 'other', day_id: 609, end_day_id: 609, title: 'DL 3911 Minneapolis 13:10 → MQT 15:30 (ET)', location: 'Minneapolis → Marquette Sawyer (MQT, Eastern)', reservation_time: '2026-11-09T13:10', reservation_end_time: '2026-11-09T15:30', travelers: who(FLY) },
  { id: 7, type: 'other', day_id: 609, end_day_id: 609, title: 'UA 5 UIN 13:10 → MQT 16:40 (ET)', location: '', reservation_time: '2026-11-09T13:10', reservation_end_time: '2026-11-09T16:40', travelers: [] },
  { id: 10, type: 'other', day_id: 609, end_day_id: 609, title: 'Flight out of MSP 13:10 (CT)', location: 'MSP to UIN', reservation_time: '2026-11-09T13:10', reservation_end_time: '2026-11-09T15:30', travelers: who(FLY) },
  // P6 R2 (Astra 1, Sol 2): the word separator in capitals, prose before an arrow, and no separator at all.
  { id: 11, type: 'other', day_id: 606, end_day_id: 606, title: 'DL 4150 MQT TO MSP (CT)', location: '', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', travelers: who(FLY) },
  { id: 12, type: 'other', day_id: 606, end_day_id: 606, title: 'DL 4150 · flight to Minneapolis · MQT → MSP (CT)', location: '', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', travelers: who(FLY) },
  { id: 13, type: 'other', day_id: 609, end_day_id: 609, title: 'DL 3911 MSP 13:10 (CT), arrival ABE 15:30', location: '', reservation_time: '2026-11-09T13:10', reservation_end_time: '2026-11-09T15:30', travelers: who(FLY) },
  // P6 R2 (Fable F1): a booking at the Boise shop for the two flyers, who are in Marquette that day: the venue's zone.
  { id: 14, type: 'other', day_id: 605, end_day_id: 605, place_id: 152, title: 'Call the Boise shop', location: '', reservation_time: '2026-11-05T15:00', reservation_end_time: '2026-11-05T15:30', travelers: who(FLY) },
  // P7 (Astra 1a): a lone zone after the arrival clause belongs to the arrival only.
  { id: 16, type: 'other', day_id: 606, end_day_id: 606, title: 'DL 4150 MQT 06:00, arrives MSP 06:25 (CT)', location: '', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', travelers: who(FLY) },
  // P7 (Astra 1b): MQT (America/Detroit) and "(ET)" (America/New_York) are one zone, not two ends: the arrival is unknown.
  { id: 17, type: 'other', day_id: 606, end_day_id: 606, title: 'DL 4150 MQT 06:00 (ET), arrives Unlisted Field 06:25', location: '', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', travelers: who(FLY) },
  // P7 (Sol 1c): a repeated origin airport in the location gives the arrival nothing.
  { id: 18, type: 'other', day_id: 609, end_day_id: 609, title: 'DL 3911 MSP 13:10 (CT), arrival ABE 15:30', location: 'MSP Terminal 1', reservation_time: '2026-11-09T13:10', reservation_end_time: '2026-11-09T15:30', travelers: who(FLY) },
  // P7 (Sol 1d): an explicit arrival zone in the location is honoured when the title splits.
  { id: 19, type: 'other', day_id: 609, end_day_id: 609, title: 'DL 3911 MSP 13:10 (CT) → ABE 15:30', location: 'Lehigh Valley International Airport (ABE, ET)', reservation_time: '2026-11-09T13:10', reservation_end_time: '2026-11-09T15:30', travelers: who(FLY) },
  // P7 (Sol 2, Neon 2): an arrival with no text basis but a linked venue (the Marquette shop): the venue's zone everywhere.
  { id: 20, type: 'other', day_id: 609, end_day_id: 609, place_id: 151, title: 'DL 3911 MSP 13:10 (CT), arrival ABE 15:30', location: '', reservation_time: '2026-11-09T13:10', reservation_end_time: '2026-11-09T15:30', travelers: who(FLY) },
  // P7 (Flight type): the structured ends win over a title that says nothing: MQT's zone from its endpoint, MSP's from its coordinates.
  { id: 21, type: 'flight', day_id: 606, end_day_id: 606, title: 'DL 4150', location: 'MSP Terminal 1', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', travelers: who(FLY), endpoints: [{ role: 'from', code: 'MQT', timezone: DET, sequence: 0 }, { role: 'to', code: 'MSP', lat: 44.88, lng: -93.22, timezone: null, sequence: 1 }] },
  // P7 (Rental type): pickup at PDX (coordinates), return at a Central-zone branch (its zone): each end its own zone; the text has none.
  { id: 22, type: 'car', day_id: 606, end_day_id: 606, title: 'Hertz · conf. H123', location: '', reservation_time: '2026-11-06T10:30', reservation_end_time: '2026-11-06T18:00', travelers: who(FLY), endpoints: [{ role: 'from', lat: 45.59, lng: -122.6, timezone: null, sequence: 0 }, { role: 'to', timezone: CT, sequence: 1 }] },
]
// P7 R1 (Sol 3): linked to its ORIGIN airport, a flight's unknown arrival stays unknown on every surface.
bookings.push({ id: 23, type: 'other', day_id: 606, end_day_id: 606, place_id: 158, title: 'DL 4150 MQT 06:00 (ET) → Unlisted Field 06:25', location: '', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', travelers: who(FLY) } as typeof bookings[number])
// P7 R1 (Astra 1): the title's arrival clause with an arrow in the location: each field splits on its own.
bookings.push({ id: 24, type: 'other', day_id: 606, end_day_id: 606, title: 'DL 4150 MQT 06:00, arrives MSP 06:25 (CT)', location: 'Marquette → Minneapolis', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', travelers: who(FLY) } as typeof bookings[number])
// P7 R2 (Sol 3): the linked origin repeated in Location still gives the unknown arrival nothing; a genuine linked destination
// (positive control) still gives it the venue's zone; a Flight saved with its zones in metadata only (Astra 2).
bookings.push({ id: 25, type: 'other', day_id: 606, end_day_id: 606, place_id: 158, title: 'DL 4150 MQT 06:00 (ET) → Unlisted Field 06:25', location: 'Sawyer International Airport (MQT)', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', travelers: who(FLY) } as typeof bookings[number])
bookings.push({ id: 26, type: 'other', day_id: 609, end_day_id: 609, place_id: 151, title: 'DL 3911 MSP 13:10 (CT) → Unlisted Field 15:30', location: 'RRC shop, Marquette', reservation_time: '2026-11-09T13:10', reservation_end_time: '2026-11-09T15:30', travelers: who(FLY) } as typeof bookings[number])
bookings.push({ id: 27, type: 'flight', day_id: 606, end_day_id: 606, title: 'Outbound', location: '', reservation_time: '2026-11-06T06:00', reservation_end_time: '2026-11-06T06:25', travelers: who(FLY), endpoints: [],
  metadata: JSON.stringify({ departure_airport: 'MQT', departure_timezone: DET, arrival_airport: 'MSP', arrival_timezone: CT }) } as typeof bookings[number])
const typedZones = (b: object) => rmpStructuredZones(b as Parameters<typeof rmpStructuredZones>[0], (la, ln) => placeZone({ lat: la, lng: ln }))
// P6 R2 (Sol 1): a cross-day booking: Friday 10:30 at PDX, returned Monday 13:00 after the flyers' MSP landing: PT → CT.
const crossDay = { id: 15, type: 'other', day_id: 606, end_day_id: 609, title: 'Equipment handoff', location: '', reservation_time: '2026-11-06T10:30', reservation_end_time: '2026-11-09T13:00', travelers: who(FLY) }
const travelers = new Map(bookings.map(b => [b.id, b.travelers.map(t => t.user_id)]))
const whoOf = (id: number) => travelers.get(id) ?? []

/** What every surface should say: [start zone, end zone]; null is an unknown end ("?", no calendar time). */
const expected: Record<number, [string | null, string | null]> = {
  1: [ET, CT], 2: [CT, CT], 3: [CT, PT], 4: [PT, PT], 8: [DET, CT], 9: [MT, MT], 5: [PT, CT], 6: [CT, ET],
  // Nobody on it: where the crew is, by the latest row or landing before 13:10 (the flyers' MSP landing); the arrival as written.
  7: [CT, ET],
  10: [CT, null],
  11: [DET, CT], 12: [DET, CT], 13: [CT, null], 14: [MT, MT],
  16: [DET, CT], 17: [ET, null], 18: [CT, null], 19: [CT, ET], 20: [CT, DET],
  21: [DET, CT], 22: [PT, CT],
  23: [ET, null], 24: [DET, CT],
  25: [ET, null], 26: [CT, DET], 27: [DET, CT],
}

// ---- the share adapter, with the data its loader gives it (rmpShareLoad), on copies of the payload objects
const shareData: RmpShareData = {
  who: new Map(days.flatMap(d => d.assignments.map(a => [a.id, a.participants.map(p => p.user_id)] as [number, number[]]))),
  // The loader's rows, a typed booking's endpoint zones included (rmpShareLoad reads reservation_endpoints the same way).
  bookings: [...bookings, crossDay].map(b => ({ id: b.id, title: b.title, location: b.location, type: b.type, reservation_time: b.reservation_time, reservation_end_time: b.reservation_end_time, place_id: (b as { place_id?: number }).place_id ?? null, fromZone: typedZones(b)[0], toZone: typedZones(b)[1] })),
  travelers: new Map([...travelers, [crossDay.id, FLY]]),
  placeZone: new Map(places.map(p => [p.id, placeZone(p)])),
  placeName: new Map(places.map(p => [p.id, p.name])),
}
function runShare() {
  const assignments = Object.fromEntries(days.map(d => [d.id, d.assignments.map(a => ({ id: a.id, notes: a.notes, place: { ...a.place } }))]))
  const notes = Object.fromEntries(days.map(d => [d.id, [] as unknown[]]))
  const reservations = [...bookings, crossDay].map(b => ({ ...b }))
  rmpShareEnrich({ days, assignments, notes, rawNotes: [], reservations, data: shareData })
  return { assignments, reservations }
}

const feedCtx = {
  days, bookings: [...bookings, crossDay], bookingIds: new Map([...travelers, [crossDay.id, FLY]]), ownPlace: null as string | null,
  zoneOf: (la: number, ln: number) => placeZone({ lat: la, lng: ln }), // the calendar service passes tz-lookup the same way
  stopRowsOfDay: (dayId: number) => (days.find(d => d.id === dayId)?.assignments ?? []).map(a => ({ minutes: Number(a.place.place_time.slice(0, 2)) * 60 + Number(a.place.place_time.slice(3)), text: '', placeZone: placeZone(a.place), hasPlace: true, who: a.participants.map(p => p.user_id) })),
}
const short = (z: string | null, date: string) => (z ? new Intl.DateTimeFormat('en-US', { timeZone: z, timeZoneName: 'short' }).formatToParts(new Date(`${date}T12:00:00Z`)).find(x => x.type === 'timeZoneName')!.value.replace(/^([A-Z])[SD]T$/, '$1T') : '?')

describe('one booking-zone rule through the real adapters', () => {
  beforeEach(() => {
    // The signed-in plan, as the store holds it: the cards and the day tags read this.
    useTripStore.setState({ days: days.map(d => ({ id: d.id, date: d.date })), assignments: Object.fromEntries(days.map(d => [String(d.id), d.assignments])), reservations: [...bookings, crossDay], places } as never)
  })
  afterEach(() => { useTripStore.setState({ days: [], assignments: {}, reservations: [], places: [] } as never) })

  const shared = runShare()
  for (const b of bookings) {
    it(`${b.title}${(b as { place_id?: number }).place_id ? ' (linked to a venue)' : ''}: share, feed, print, planner tags and cards agree (${expected[b.id].map(z => z ?? '?').join(' → ')})`, () => {
      const day = days.find(d => d.id === b.day_id)!
      const [s, e] = expected[b.id]
      // Share page (rmp/share.ts rmpShareEnrich → rmp_zone_start/end)
      const sr = shared.reservations.find(r => r.id === b.id) as { rmp_zone_start?: string | null; rmp_zone_end?: string | null }
      expect([sr.rmp_zone_start ?? null, sr.rmp_zone_end ?? null], 'share').toEqual([s, e])
      // Feed (rmp/feed.ts rmpBookingFeedZones, with the booking's own place as patch 0022 passes it)
      const feed = rmpBookingFeedZones(b, { ...feedCtx, ownPlace: (b as { place_id?: number }).place_id ? placeZone(places.find(p => p.id === (b as { place_id?: number }).place_id)) : null, ownPlaceName: places.find(p => p.id === (b as { place_id?: number }).place_id)?.name ?? null })
      expect([feed.start, feed.end], 'feed').toEqual([s, e])
      // Printed day sheet
      const row = dayRows(day, new Map(places.map(p => [p.id, p])), () => '', bookings).find(r => r.resId === b.id)!
      expect([row.zone, row.endZone], 'print').toEqual([s, e])
      // Planner / phone day tags (dayMerge → dayZones)
      const m = getMergedItems({ dayAssignments: day.assignments, dayNotes: [], dayTransports: bookings.filter(x => x.day_id === day.id), dayId: day.id })
      const it_ = m.find(i => i.type === 'transport' && i.data.id === b.id)!
      expect([it_.rmpTag?.start ?? '', it_.rmpTag?.end ?? ''], 'planner tags').toEqual([short(s, day.date), e == null ? '?' : short(e, day.date)])
      // The signed-in cards, from the store (no server fields)
      expect(rmpBookingCardTags(b), 'cards (signed in)').toEqual([short(s, day.date), short(e, day.date)])
      expect(rmpBookingZonesInPlan(b), 'cards: the computed result').toEqual({ start: s, end: e, endUnknown: e == null })
      // The share page's cards, from the server's fields only
      useTripStore.setState({ days: [], assignments: {}, reservations: [], places: [] } as never)
      expect(rmpBookingCardTags({ ...b, rmp_zone_start: sr.rmp_zone_start, rmp_zone_end: sr.rmp_zone_end }), 'cards (share page)').toEqual([short(s, day.date), short(e, day.date)])
    })
  }

  it('the day sheet prints the Minneapolis departure in Central, the layover breakfast in Central and the depot run in Pacific', () => {
    const mon = dayRows(days[2], new Map(), () => '', bookings)
    expect(rmpTimeCell(mon.find(r => r.resId === 6)!, '2026-11-09', false, PT).map(p => p.text).join('')).toBe('1310 CT–1530 ET')
    expect(rmpTimeCell(mon.find(r => r.resId === 10)!, '2026-11-09', false, PT).map(p => p.text).join('')).toBe('1310 CT–1530 ?')
    const fri = dayRows(days[1], new Map(), () => '', bookings)
    expect(rmpTimeCell(fri.find(r => r.resId === 2)!, '2026-11-06', false, PT).map(p => p.text).join('')).toBe('0715–0745 CT')
    expect(rmpTimeCell(fri.find(r => r.resId === 8)!, '2026-11-06', false, PT).map(p => p.text).join('')).toBe('0600 ET–0625 CT')
    expect(rmpTimeCell(fri.find(r => r.resId === 4)!, '2026-11-06', false, PT).map(p => p.text).join('')).toBe('1115–1145')
    // The rows around them are untouched: a venue row keeps its place's zone.
    const rows: RmpZoneRow[] = days[1].assignments.map(a => ({ minutes: Number(a.place.place_time.slice(0, 2)) * 60 + Number(a.place.place_time.slice(3)), text: a.notes, placeZone: placeZone(a.place), hasPlace: true, who: a.participants.map(p => p.user_id) }))
    expect(rmpRowZones([...rows, ...rmpDayAnchors(bookings, '2026-11-06', whoOf)], '2026-11-06').slice(0, 2)).toEqual([DET, MT])
  })

  it('signed out, the card shows the server\'s resolved arrival for a linked flight, never "?" (P6 R3, Sol 2, Neon 2)', () => {
    const b = bookings.find(x => x.id === 20)!
    const sr = shared.reservations.find(r => r.id === 20) as { rmp_zone_start?: string | null; rmp_zone_end?: string | null }
    expect([sr.rmp_zone_start, sr.rmp_zone_end]).toEqual([CT, DET])
    useTripStore.setState({ days: [], assignments: {}, reservations: [], places: [] } as never)
    expect(rmpBookingCardTags({ ...b, rmp_zone_start: sr.rmp_zone_start, rmp_zone_end: sr.rmp_zone_end })).toEqual(['CT', 'ET'])
    // The share page's day tags take the server's end too.
    const m = getMergedItems({ dayAssignments: [], dayNotes: [], dayTransports: [{ ...b, rmp_zone_start: sr.rmp_zone_start, rmp_zone_end: sr.rmp_zone_end }], dayId: 609 })
    useTripStore.setState({ days: days.map(d => ({ id: d.id, date: d.date })) } as never)
    const m2 = getMergedItems({ dayAssignments: [], dayNotes: [], dayTransports: [{ ...b, rmp_zone_start: sr.rmp_zone_start, rmp_zone_end: sr.rmp_zone_end }], dayId: 609 })
    expect(m2.find(i => i.type === 'transport')!.rmpTag).toEqual({ start: 'CT', end: 'ET' })
    expect(m.length).toBe(1)
    // The editor hint, given the linked venue's zone, says where the arrival is read.
    expect(rmpBookingZoneHint(b.title, b.location, b.reservation_time, 'other', DET)).toBe('Calendar: starts in CT, ends at the linked venue (ET).')
    expect(rmpBookingZoneHint('DL 3911 MSP 13:10 (CT) → ABE 15:30', '', b.reservation_time, 'other', DET)).toBe('Calendar: starts in CT, ends at the linked venue (ET).')
  })

  it('the editor hint says what the surfaces do, by the booking type (Neon 1, Astra 3)', () => {
    expect(rmpBookingZoneHint('DL 9999 MQT (ET) → Mystery', '', '2026-11-06T07:00', 'other')).toMatch(/"\?".*leaves it out/)
    expect(rmpBookingZoneHint('UA 5 UIN 13:10 → MQT 16:40 (ET)', '', '2026-11-09T13:10', 'other')).toMatch(/reads it where its travelers are; the end is ET/)
    expect(rmpBookingZoneHint('Shuttle MSP (Central) → hotel', '', '2026-11-06T07:00', 'other')).toBe('The end\'s zone isn\'t written: the calendar uses CT for both ends. Write it, e.g. "MSP (Central)".')
    expect(rmpBookingZoneHint('Panel downtown depot → service park', 'Depot (Pacific)', '2026-11-06T11:15', 'other')).toMatch(/^Calendar: PT at both ends/)
    expect(rmpBookingZoneHint('DL 4150 Marquette, MI → Minneapolis, MN', '', '2026-11-06T06:00', 'other')).toMatch(/^Neither end's zone is written and no airport is known/)
    expect(rmpBookingZoneHint('DL 4150 MQT to MSP (CT)', '', '2026-11-06T06:00', 'other')).toBe('Calendar: starts in ET, ends in CT.')
    expect(rmpBookingZoneHint('Flight out of MSP 13:10 (CT)', 'MSP to UIN', '2026-11-09T13:10', 'other')).toMatch(/"\?".*leaves it out/)
    // The cards: a shuttle's arrival takes the written start (Astra 3); an end nobody can resolve reads "?" (Opus N3), never "zone?".
    useTripStore.setState({ days: [] } as never)
    expect(rmpBookingCardTags({ type: 'other', title: 'Shuttle MSP (Central) → hotel', reservation_time: '2026-11-06T07:00' })).toEqual(['CT', 'CT'])
    expect(rmpBookingCardTags({ type: 'other', title: 'UA 5 UIN 13:10 → MQT 16:40 (ET)', reservation_time: '2026-11-09T13:10' })).toEqual(['?', 'ET'])
    expect(rmpBookingCardTags({ type: 'other', title: 'DL 9999 MQT (ET) → Mystery', reservation_time: '2026-11-06T07:00' })).toEqual(['ET', '?'])
    expect(rmpBookingCardTags({ type: 'other', title: 'Tow RRC → MTC', reservation_time: '2026-11-08T08:50' })).toEqual(['?', '?'])
  })

  it('the share map breaks the flyers\' line at their flights and keeps the tow crew\'s 329-mile line (P6 R1, Neon 1; P5 R5, Sol 3)', () => {
    // Car 669's Friday: the tow crew's Boise → Baker City → Biggs Junction → Best Western path ends at the all-team row; the
    // flyers' two flights fall between those rows' clocks but carry none of the tow crew. Breaks are legs (P6 R2): the
    // flyers' shop → PDX edge only.
    const fri = shared.assignments[606] as { id: number; rmp_break_from?: number[]; rmp_paths?: number[] }[]
    expect(fri.filter(a => a.rmp_break_from).map(a => [a.id, a.rmp_break_from])).toEqual([[63, [61]]])
    expect(fri.find(a => a.id === 64)!.rmp_break_from).toBeUndefined()
    expect(fri.find(a => a.id === 65)!.rmp_break_from).toBeUndefined()
    const rows = days[1].assignments.map(a => ({ id: a.id, minutes: Number(a.place.place_time.slice(0, 2)) * 60 + Number(a.place.place_time.slice(3)), who: a.participants.map(p => p.user_id) }))
    expect(rmpFlightBreaks(rows, bookings, '2026-11-06', whoOf)).toEqual([[61, 63]])
    // A tow between three-letter places is no flight (Astra 2); a flight with nobody on it breaks only a leg with nobody on
    // it (P6 R3, Fable F1: a booking saved before its people are picked must not cut the tow crew's line).
    expect(rmpFlightBreaks(rows, [{ id: 99, type: 'other', title: 'Tow RRC → MTC', reservation_time: '2026-11-06T06:00' }], '2026-11-06', () => [])).toEqual([])
    expect(rmpFlightBreaks(rows, [{ id: 98, type: 'other', title: 'DL 1 MQT → MSP', reservation_time: '2026-11-06T06:00' }], '2026-11-06', () => [])).toEqual([])
    const nobody = [{ id: 81, minutes: 5 * 60, who: [] as number[] }, { id: 82, minutes: 10 * 60, who: [] as number[] }]
    expect(rmpFlightBreaks(nobody, [{ id: 98, type: 'other', title: 'DL 1 MQT → MSP', reservation_time: '2026-11-06T06:00' }], '2026-11-06', () => [])).toEqual([[81, 82]])
  })

  it('a driver meeting the flyers at PDX keeps the road in: the break is the flyers\' leg, through the real share adapter (P6 R2, Astra 2, Sol 3)', () => {
    // One arrival row (PDX 10:05) shared by the two flyers and one driver (13) who drove up from St Helens.
    const day = { id: 616, date: '2026-11-06', assignments: [
      { id: 71, notes: 'Leave for MQT', participants: who(FLY), place: P(151, '05:00') },
      { id: 72, notes: 'Drive to PDX', participants: who([13]), place: P(154, '08:30') },
      { id: 73, notes: 'Meet at PDX', participants: who([7, 9, 13]), place: P(153, '10:05') },
      { id: 74, notes: 'Shop', participants: who([7, 9, 13]), place: P(157, '12:00') }] }
    const assignments = { 616: day.assignments.map(a => ({ id: a.id, notes: a.notes, place: { ...a.place } })) }
    const data: RmpShareData = { ...shareData, who: new Map(day.assignments.map(a => [a.id, a.participants.map(p => p.user_id)])) }
    rmpShareEnrich({ days: [day], assignments, notes: { 616: [] }, rawNotes: [], reservations: [], data })
    const rows = assignments[616] as { id: number; rmp_break_from?: number[]; rmp_paths?: number[] }[]
    expect(rows.find(a => a.id === 73)!.rmp_break_from).toEqual([71]) // the flyers' leg 71 → 73 breaks; the driver's 72 → 73 does not
    expect(rows.filter(a => a.rmp_break_from).map(a => a.id)).toEqual([73])
    // Drawn as SharedPlanView draws it (the same rows, the same order): per path, a new line only at the marked edge.
    const draw = (path: typeof rows) => path.reduce<{ segs: number[][]; prev: number | null }>((acc, a) => { const broken = acc.prev != null && (a.rmp_break_from ?? []).includes(acc.prev); if (!acc.segs.length || broken) acc.segs.push([a.id]); else acc.segs[acc.segs.length - 1].push(a.id); return { segs: acc.segs, prev: a.id } }, { segs: [], prev: null }).segs
    const pathIds = [...new Set(rows.flatMap(a => a.rmp_paths ?? []))]
    const lines = pathIds.flatMap(id => draw(rows.filter(a => (a.rmp_paths ?? [id]).includes(id)))).filter(s => s.length > 1)
    expect(lines).toEqual([[73, 74], [72, 73, 74]]) // the flyers: PDX → shop only; the driver: St Helens → PDX → shop intact
  })

  it('a cross-day booking resolves each clock on its own day, on the chief\'s card too (P6 R2, Sol 1)', () => {
    // Friday 10:30 at PDX (Pacific) → Monday 13:00, after DL 1712 landed the flyers at MSP (Central).
    const sr = shared.reservations.find(r => r.id === crossDay.id) as { rmp_zone_start?: string | null; rmp_zone_end?: string | null }
    expect([sr.rmp_zone_start, sr.rmp_zone_end], 'share').toEqual([PT, CT])
    expect(rmpBookingFeedZones(crossDay, feedCtx), 'feed').toEqual({ start: PT, end: CT, endUnknown: false })
    expect(rmpBookingZonesInPlan(crossDay), 'cards: the computed result').toEqual({ start: PT, end: CT, endUnknown: false })
    expect(rmpBookingCardTags(crossDay), 'cards (signed in)').toEqual(['PT', 'CT'])
    const fri = dayRows(days[1], new Map(places.map(p => [p.id, p])), () => '', [...bookings, crossDay]).find(r => r.resId === crossDay.id)!
    const mon = dayRows(days[2], new Map(places.map(p => [p.id, p])), () => '', [...bookings, crossDay]).find(r => r.resId === crossDay.id)!
    expect([fri.zone, mon.zone], 'print: starts on Friday, ends on Monday').toEqual([PT, CT])
  })

  it('a clock conflict is marked by the share adapter, the planner tags and the print (P6 R1, Sol 2)', () => {
    const call = { id: 701, text: 'Pre-event call 20:30 ET / 18:30 MT / 17:30 PT', time: '21:30', rmp_people: '[7,9,11,12]' }
    const assignments = { 605: days[0].assignments.map(a => ({ id: a.id, notes: a.notes, place: { ...a.place } })) }
    const notes = { 605: [{ ...call }] }
    rmpShareEnrich({ days: [days[0]], assignments, notes, rawNotes: [call], reservations: [], data: shareData })
    expect((notes[605][0] as { rmp_conflict?: string }).rmp_conflict).toBe('timed 21:30, written 20:30 ET / 18:30 MT / 17:30 PT')
    expect((notes[605][0] as { rmp_mixed?: string[] }).rmp_mixed).toBeUndefined()
    const m = getMergedItems({ dayAssignments: days[0].assignments, dayNotes: [call], dayTransports: [], dayId: 605 })
    expect(m.find(i => i.type === 'note')!.rmpTag?.start).toBe('⚠ time ≠ text')
    const printed = dayRows({ ...days[0], notes_items: [call] }, new Map(), () => '', [])
    const row = printed.find(r => r.what.startsWith('Pre-event call'))!
    expect(row.conflict).toBe('timed 21:30, written 20:30 ET / 18:30 MT / 17:30 PT')
    expect(rmpTimeCell(row, '2026-11-05', false, PT).map(p => p.text).join('')).toBe('2130 ⚠')
    // Timed with one of its clocks: no conflict, and the 18:30 clock is Mountain.
    const ok = { ...call, time: '18:30' }
    const m2 = getMergedItems({ dayAssignments: days[0].assignments, dayNotes: [ok], dayTransports: [], dayId: 605 })
    expect(m2.find(i => i.type === 'note')!.rmpTag?.start ?? '').toBe('MT')
  })

  it('the share adapter names the rooms on a stay and the feed token stays off (P6 R1, Neon 3)', async () => {
    const { rmpShareStayTitles } = await import('../../../server/src/rmp/share')
    const acc = rmpShareStayTitles([{ id: 3 }, { id: 4 }, { id: 5 }], [{ accommodation_id: 3, title: 'Best Western · room 1 (crew)' }, { accommodation_id: 4, title: 'Best Western · room 2 (drivers)' }])
    expect(acc.map(a => a.rmp_title ?? null)).toEqual(['Best Western · room 1 (crew)', 'Best Western · room 2 (drivers)', null])
  })

  it('a booking never reads its own ends; a multi-day end is read on its own day (feed)', () => {
    // A loan picked up in Oregon, returned at the Marquette shop on Monday 18:30: Pacific at the start, the shop's Eastern at the end.
    const loan = { id: 80, type: 'other', title: 'Loan truck', location: 'Portland yard', reservation_time: '2026-11-06T11:00', reservation_end_time: '2026-11-09T18:30', travelers: who(FLY) }
    const ctx = { ...feedCtx, bookings: [...bookings, loan], bookingIds: new Map([...travelers, [80, FLY]]) }
    expect(rmpBookingFeedZones(loan, ctx)).toEqual({ start: PT, end: DET, endUnknown: false })
    // Its own written arrival must not anchor its departure: a flight with the arrival before the departure (a typo) still
    // reads the departure where the travelers are.
    const odd = { id: 81, type: 'other', title: 'DL 1234 Minneapolis 13:10 → MQT 09:00 (ET)', location: '', reservation_time: '2026-11-09T13:10', reservation_end_time: '2026-11-09T09:00', travelers: who(FLY) }
    const monRows: RmpZoneRow[] = days[2].assignments.map(a => ({ minutes: Number(a.place.place_time.slice(0, 2)) * 60 + Number(a.place.place_time.slice(3)), text: a.notes, placeZone: placeZone(a.place), hasPlace: true, who: a.participants.map(p => p.user_id) }))
    expect(rmpBookingZonesAt({ ...odd, who: FLY, startMin: 13 * 60 + 10, endMin: 9 * 60 }, [...monRows, ...rmpDayAnchors([...bookings, odd], '2026-11-09', id => id === 81 ? FLY : whoOf(id))], '2026-11-09').start).toBe(CT)
    expect(rmpOnDay('2026-11-10T03:15', '2026-11-09')).toBe(1440 + 195)
  })
})
