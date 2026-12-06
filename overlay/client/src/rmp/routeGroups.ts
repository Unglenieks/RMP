// RMP: one route per group (field test 5, B8): the day route (dayRoutePlan) and the drive chips (tow.ts rmpLegSlack) pair
// rows by the same rule, so a chip always describes the leg the map draws (Panel FT3 R10, Sol).
/** RMP: a day's route entries, one list per person's own path when two neighbouring place rows share nobody (the crew
 *  flying from Marquette, the client towing from Boise): each person's rows plus the rows for nobody in particular and
 *  the bookings, the same list once. Any other day is one list, as before. */
export function rmpRouteGroups<E extends { kind: string; who?: number[] }>(entries: E[]): E[][] {
  const places = entries.filter(e => e.kind === 'place')
  const split = places.some((e, i) => i > 0 && (e.who || []).length > 0 && (places[i - 1].who || []).length > 0
    && !(e.who || []).some(u => (places[i - 1].who || []).includes(u)))
  if (!split) return [entries]
  const people = [...new Set(places.flatMap(e => e.who || []))]
  const seen = new Map<string, E[]>()
  for (const u of people) {
    const list = entries.filter(e => !(e.who || []).length || (e.who || []).includes(u))
    const key = list.map(e => entries.indexOf(e)).join(',')
    if (!seen.has(key)) seen.set(key, list)
  }
  return [...seen.values()]
}

// A booking that reads as a flight, train, bus or ferry: the same rule as fill's transport_match (tools/fill-rules.json;
// test_fill.py checks the two agree). Written without inline (?i:) groups, which not every browser takes.
const RMP_TRANSPORT_WORDS = /\b(flight|fly|flies|flying|airlines?|train|amtrak|via rail|ferry|greyhound|bus)\b/i
const RMP_FLIGHT_NO = /\b(?!(?:US|SS|TC|RZ|SR|CR|ST|RT|RD|HW|HY|OR|WA|ID|MI|ON|QC|ME|PM|AM)(?: ?\d))[A-Z]{2} ?\d{2,4}\b/
const RMP_AIRPORT_PAIR = /\b[A-Z]{3}\b[^→\n]*(→|->)[^→\n]*\b[A-Z]{3}\b/

/** Whether a booking is a flight-like leg nobody drives (an "Other" booking "DL 4150 MQT → MSP"; P5 R1, Sol: the flyers'
 *  road line ran from Michigan to Oregon). Transport types are flights by their type. */
export function rmpIsFlightLike(r: { type?: string | null; title?: string | null; location?: string | null } | null | undefined): boolean {
  if (!r) return false
  if (['flight', 'train', 'bus', 'ferry', 'cruise'].includes(String(r.type))) return true
  if (String(r.type) !== 'other') return false
  const text = `${r.title ?? ''} ${r.location ?? ''}`
  return RMP_TRANSPORT_WORDS.test(text) || RMP_FLIGHT_NO.test(text) || RMP_AIRPORT_PAIR.test(text)
}

/** The people a booking takes (its travelers), as ids. */
export const rmpTravelerIds = (r: { travelers?: { user_id?: number; id?: number }[] } | null | undefined): number[] =>
  (r?.travelers || []).map(t => Number(t.user_id ?? t.id)).filter(Number.isFinite)

/** Two consecutive venues no one drives between on one plan day (over 1,300 km apart in a straight line): the route
 *  breaks there instead of drawing a cross-country road, whatever the bookings say (P5 R1, Neon). */
export function rmpTooFarToDrive(a: { lat: number; lng: number } | null | undefined, b: { lat: number; lng: number } | null | undefined): boolean {
  if (!a || !b) return false
  const r = (d: number) => (d * Math.PI) / 180
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(h)) > 1300
}
