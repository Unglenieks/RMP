// RMP: which days the whole-trip route overview draws. A rally plan starts and ends with
// long drives to and from the event (shop → lodging, lodging → home); drawn next to the
// stage and service days they shrink the event to a dot, so the overview leaves them out.
// Selecting such a day still draws its own route.
//
// A day is a travel day when its title says "Travel", or when one of its stops is more
// than RMP_TRAVEL_RADIUS_KM from the event centre (the Rally HQ / Service park places,
// else the middle of all places).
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
  return dayAssignments.some(a => {
    const p = pt(a.place) || pt(placeById.get(a.place_id))
    return p != null && km(p, centre) > RMP_TRAVEL_RADIUS_KM
  })
}

/** The days the overview draws: all but the travel days (all days if that would leave none). */
export function rmpOverviewDays<D extends Any>(days: D[], assignments: Record<string, Any[]>, places: Any[]): D[] {
  const placeById = new Map<number, Any>(places.map(p => [p.id, p]))
  const centre = eventCentre(places)
  const kept = days.filter(d => !isTravelDay(d, assignments[String(d.id)] || [], placeById, centre))
  return kept.length ? kept : days
}

export function useRmpOverviewDays<D extends Any>(days: D[], assignments: Record<string, Any[]>, places: Any[]): D[] {
  return useMemo(() => rmpOverviewDays(days, assignments, places), [days, assignments, places])
}

/** The places a whole-trip map should frame: the ones near the event (all of them if none are). */
export function rmpEventPlaces<P extends Any>(places: P[]): P[] {
  const centre = eventCentre(places)
  if (!centre) return places
  const near = places.filter(p => { const a = pt(p); return a != null && km(a, centre) <= RMP_TRAVEL_RADIUS_KM })
  return near.length ? near : places
}
