// RMP: one route per group (field test 5, B8): the day route (dayRoutePlan) and the drive chips (tow.ts rmpLegSlack) pair
// rows by the same rule, so a chip always describes the leg the map draws (Panel FT3 R10, Sol).
// The rule itself lives in shared rally.ts, so the share page's server-side paths use it too (P5 R2, Sol).
export { rmpRouteGroups } from '@trek/shared'

// The flight rule lives in shared rally.ts (the feed uses it too); test_fill.py checks it against fill's transport_match.
export { rmpIsFlightLike } from '@trek/shared'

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
