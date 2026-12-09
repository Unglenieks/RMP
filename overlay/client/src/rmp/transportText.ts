// RMP (P7 R1, Sol 4 / Astra 3 / Fable F4 / Neon 6): a typed Flight or Rental car keeps its places in its endpoints and its
// number in its metadata, not in the location text; the paper needs them written out. One reading for the day sheet and
// the bookings appendix.
import { orderedEndpoints, parseReservationMetadata } from '../utils/flightLegs'

type Transportish = { type?: string | null; endpoints?: unknown; metadata?: unknown; location?: string | null }

export interface RmpTransportEnds { from: string | null; to: string | null; /** "DL 4150", "Delta DL 4150" or "Delta" */ number: string | null }

const label = (e: { code?: string | null; name?: string | null } | undefined, flight: boolean): string | null =>
  e ? ((flight ? e.code : null) || e.name || e.code || null) : null

/** Each end of a typed Flight (airport codes) or Rental car (pickup and return venue names), and the flight's number. */
export function rmpTransportEnds(r: Transportish | null | undefined): RmpTransportEnds {
  if (!r) return { from: null, to: null, number: null }
  const flight = r.type === 'flight'
  let meta: Record<string, unknown> = {}
  try { meta = parseReservationMetadata(r as { metadata?: unknown } as Parameters<typeof parseReservationMetadata>[0]) } catch { meta = {} }
  const eps = orderedEndpoints(r as Parameters<typeof orderedEndpoints>[0])
  const from = label(eps.find(e => e.role === 'from') ?? (eps.length > 1 ? eps[0] : undefined), flight) ?? (flight && typeof meta.departure_airport === 'string' ? meta.departure_airport : null)
  const to = label(eps.find(e => e.role === 'to') ?? (eps.length > 1 ? eps[eps.length - 1] : undefined), flight) ?? (flight && typeof meta.arrival_airport === 'string' ? meta.arrival_airport : null)
  const airline = typeof meta.airline === 'string' ? meta.airline.trim() : ''
  const no = typeof meta.flight_number === 'string' ? meta.flight_number.trim() : ''
  const number = flight ? ([airline, no].filter(Boolean).join(' ') || null) : null
  return { from, to, number }
}

/** "MQT → MSP" or "Portland International Airport → Boise Airport", for a Where cell with nothing written. */
export function rmpTransportWhere(r: Transportish | null | undefined): string {
  const { from, to } = rmpTransportEnds(r)
  return [from, to].filter(Boolean).join(' → ')
}

/** RMP (P7 R2, Fable 5): the plan's venues that match what is typed stay at the top of the pickup/return picker at any
 *  length ("Edw" and on kept the Edwards race shop off the list), the public search after them, without a result that
 *  repeats a venue's place. */
export function rmpWithPlanVenues<T extends { lat?: unknown; lng?: unknown }, P extends { lat: number; lng: number }>(venues: readonly P[], results: readonly T[], matches: (p: P) => boolean): (T | P)[] {
  const mine = venues.filter(matches)
  const near = (r: T) => mine.some(p => Math.abs(Number(r.lat) - p.lat) < 1e-4 && Math.abs(Number(r.lng) - p.lng) < 1e-4)
  return [...mine, ...results.filter(r => !near(r))]
}
