// RMP: which days the whole-trip route overview draws. A rally plan starts and ends with
// long drives to and from the event (shop → lodging, lodging → home); drawn next to the
// stage and service days they shrink the event to a dot, so the overview leaves them out.
// Selecting such a day still draws its own route.
//
// A day is a travel day when its title says "Travel", or when most of its stops are more
// than RMP_TRAVEL_RADIUS_KM from the event centre (the Rally HQ / Service park places,
// else the middle of all places). On the days it draws, the overview routes only the stops
// near the event: one far-off errand or airport doesn't turn a competition day into a
// continent-wide line.
import { useMemo } from 'react'

type Any = Record<string, any>

export const RMP_TRAVEL_RADIUS_KM = 120

const EVENT_TYPES = /^(rally hq|service park)$/i

export function km(a: [number, number], b: [number, number]): number {
  const r = Math.PI / 180
  const dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h))
}

const median = (xs: number[]) => { const s = [...xs].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] }
export const pt = (p: Any | undefined): [number, number] | null => (p && p.lat != null && p.lng != null ? [Number(p.lat), Number(p.lng)] : null)

export function eventCentre(places: Any[]): [number, number] | null {
  const anchors = places.filter(p => EVENT_TYPES.test(String(p.category?.name ?? p.category_name ?? ''))).map(pt).filter(Boolean) as [number, number][]
  const pts = anchors.length ? anchors : places.map(pt).filter(Boolean) as [number, number][]
  if (!pts.length) return null
  return [median(pts.map(p => p[0])), median(pts.map(p => p[1]))]
}

export function isTravelDay(day: Any, dayAssignments: Any[], placeById: Map<number, Any>, centre: [number, number] | null): boolean {
  if (/\btravel\b/i.test(String(day.title || ''))) return true
  if (!centre) return false
  const located = dayAssignments.map(a => pt(a.place) || pt(placeById.get(a.place_id))).filter((p): p is [number, number] => p != null)
  const far = located.filter(p => km(p, centre) > RMP_TRAVEL_RADIUS_KM).length
  return located.length > 0 && far * 2 > located.length
}

/** What the overview draws: all but the travel days (all days if that would leave none), and on those days
 *  only the stops near the event. */
export function rmpOverview<D extends Any, A extends Record<string, Any[]>>(days: D[], assignments: A, places: Any[]): { days: D[]; assignments: A } {
  const placeById = new Map<number, Any>(places.map(p => [p.id, p]))
  const centre = eventCentre(places)
  const kept = days.filter(d => !isTravelDay(d, assignments[String(d.id)] || [], placeById, centre))
  if (!kept.length || !centre) return { days, assignments }
  const near = (a: Any) => { const p = pt(a.place) || pt(placeById.get(a.place_id)); return p == null || km(p, centre) <= RMP_TRAVEL_RADIUS_KM }
  const out: Record<string, Any[]> = { ...assignments }
  for (const d of kept) out[String(d.id)] = (assignments[String(d.id)] || []).filter(near)
  return { days: kept, assignments: out as A }
}

export function useRmpOverview<D extends Any, A extends Record<string, Any[]>>(days: D[], assignments: A, places: Any[]): { days: D[]; assignments: A } {
  return useMemo(() => rmpOverview(days, assignments, places), [days, assignments, places])
}

/** The places a whole-trip map should frame: the ones near the event (all of them if none are). */
export function rmpEventPlaces<P extends Any>(places: P[]): P[] {
  const centre = eventCentre(places)
  if (!centre) return places
  const near = places.filter(p => { const a = pt(p); return a != null && km(a, centre) <= RMP_TRAVEL_RADIUS_KM })
  return near.length ? near : places
}
