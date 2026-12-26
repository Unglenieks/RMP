import { apiClient } from '../api/client'
import { useAuthStore } from '../store/authStore'
import { useSettingsStore } from '../store/settingsStore'
import { routeEngineFor } from '../components/Map/RouteCalculator'
import { storedRoute } from '../components/Map/routeStore'
import { formatDuration, getDistanceUnit, legSegment } from '../components/Map/routeText'
import type { RouteWithLegs, Waypoint } from '../types'
import { rmpRouterBase, rmpRouterEnabled } from './routerClient'
import { canSaveDrive, driveStatus, snapMeters, readRoad, roadKey, type Road, type Source, type Point } from './roadModel'

const pointsOf = (waypoints: Waypoint[]): Point[] => waypoints.map(p => [p.lat,p.lng])
type ChunkEvidence = Pick<Road,'rmpChunkCuts'>
export function classifyDrive(waypoints: Waypoint[], answer: Pick<RouteWithLegs,'coordinates'|'legs'|'snapped'|'engine'> & ChunkEvidence) {
  // Custom providers, plugins and multi-stop non-OSRM requests have their own contracts.
  if (answer.engine && (answer.engine !== 'osrm' || !tripDriving('driving'))) {
    return answer.coordinates.length < 2 ? 'unrouted' : 'routed'
  }
  return driveStatus({ source: sourceNow(), rmpChunkCuts: answer.rmpChunkCuts,
    points: pointsOf(waypoints), coordinates: answer.coordinates, legs: answer.legs, snapped: answer.snapped })
}
const sourceNow = (): Source => rmpRouterEnabled() ? 'local' : 'public'

// Keep the existing custom provider, avoid, plugin, and walking/cycling routes
// entirely outside the shared driving cache.
export function tripDriving(mode: string) {
  return mode === 'driving' && !useSettingsStore.getState().settings.routing_base_url?.trim() &&
    routeEngineFor(mode, []) === 'osrm'
}

export class RoadBook {
  private roads = new Map<string, Road>()
  private pending = new Set<string>()
  private saved = new Set<string>()
  private writable = true
  private writes = Promise.resolve()
  readonly ready: Promise<void>
  constructor(readonly trip: number, readonly user: number, readonly source: Source) {
    this.ready = this.load()
  }
  private live() {
    return current === this && this.user === useAuthStore.getState().user?.id && this.source === sourceNow()
  }
  private async load() {
    try {
      const { data } = await apiClient.get('/trips/' + this.trip + '/roads', { timeout: 3500 })
      if (!this.live() || !Array.isArray(data?.roads)) return
      for (const item of data.roads.slice(0,256)) {
        const road = readRoad(item)
        if (!road || road.source !== this.source) continue
        this.roads.set(roadKey(road), road)
        this.saved.add(roadKey(road))
      }
    } catch { /* an offline trip can still read the original device cache */ }
  }
  async hydrate(waypoints: Waypoint[], mode: string) {
    if (!this.live() || !tripDriving(mode)) return
    const key = roadKey({source:this.source, points:pointsOf(waypoints)})
    // A readable trip hit wins even if it will draw as an estimate. Opening
    // the map must not replace it with a same-key answer from this device.
    if (this.roads.has(key)) return
    // Same key as RouteCalculator. A device may already hold this road after a
    // failed sync, or before the trip store existed. Resolve it before drawing.
    const base = rmpRouterBase('driving')
    const coords = waypoints.map(p => p.lng + ',' + p.lat).join(';')
    const local = await storedRoute((base ? ':verified-snaps:' + base : '') + 'driving:' + getDistanceUnit() + ':' + coords)
    if (local?.engine === 'osrm' && !this.roads.has(key)) this.keep(waypoints,mode,local)
  }
  find(waypoints: Waypoint[], mode: string): RouteWithLegs | undefined {
    if (!this.live() || !tripDriving(mode)) return
    const road = this.roads.get(roadKey({ source: this.source, points: pointsOf(waypoints) }))
    if (!road) return
    this.persist(road)
    return {
      coordinates: road.coordinates,
      ...(road.rmpChunkCuts ? { rmpChunkCuts: [...road.rmpChunkCuts] } : {}),
      ...(road.snapped ? { snapped: road.snapped.map(s => ({ ...s, meters: snapMeters(s) })) } : {}),
      distance: road.legs.reduce((sum,l) => sum + l.distance, 0),
      duration: road.legs.reduce((sum,l) => sum + l.duration, 0),
      legs: road.legs.map((l,i) => ({ ...legSegment(l,i,waypoints), durationText: formatDuration(l.duration) })),
      engine: 'osrm',
    }
  }
  keep(waypoints: Waypoint[], mode: string, result: RouteWithLegs & ChunkEvidence) {
    if (!this.live() || !tripDriving(mode) || result.engine !== 'osrm' || result.vias?.length) return
    const road = readRoad({ source: this.source, rmpChunkCuts: result.rmpChunkCuts,
      points: pointsOf(waypoints), coordinates: result.coordinates, legs: result.legs, snapped: result.snapped })
    if (!road || !canSaveDrive(road)) return
    if (this.roads.size >= 256 && !this.roads.has(roadKey(road))) {
      const first = this.roads.keys().next().value
      if (first !== undefined) { this.roads.delete(first); this.saved.delete(first) }
    }
    this.roads.set(roadKey(road), road)
    this.persist(road)
  }
  // Keep network writes out of the draw path. Do not retry failures in a loop
  // or let an unsent request cross accounts. A future map open may sync again.
  private persist(road: Road) {
    const key = roadKey(road)
    if (!this.writable || this.saved.has(key) || this.pending.has(key) || this.pending.size >= 256) return
    this.pending.add(key)
    this.writes = this.writes.then(async () => {
      try {
        if (!this.live() || !this.writable || this.saved.has(key)) return
        const { data } = await apiClient.put('/trips/' + this.trip + '/roads', road, { timeout: 5000 })
        if (data?.saved) this.saved.add(key)
      } catch (error) {
        if ((error as { response?: { status?: number } })?.response?.status === 403) this.writable = false
      } finally { this.pending.delete(key) }
    })
  }
}

let current: RoadBook | undefined
export function forgetTripRoads() { current = undefined }
export function openTripRoads(id: number | string | null | undefined) {
  const user = useAuthStore.getState().user?.id
  const trip = Number(id)
  if (!user || !Number.isSafeInteger(trip) || trip <= 0 || !tripDriving('driving')) return
  const source = sourceNow()
  if (!current || user !== current.user || trip !== current.trip || source !== current.source) {
    current = new RoadBook(trip, user, source)
  }
  return current
}

// One collector per run. Only join edges the router actually supplied.
// A dashed placeholder or the end of a different run never lends a vertex.
export function routeRun(lines: Point[][], dashed: boolean[]) {
  let last: Point[] | undefined
  return (coords: Point[], estimate: boolean) => {
    const part = coords.filter(([lat,lng],i) =>
      !i || lat !== coords[i-1][0] || lng !== coords[i-1][1])
    if (part.length < 2) {
      last = undefined
      return
    }
    const tail = last?.[last.length-1]
    if (last && tail && estimate === dashed[dashed.length-1] &&
        tail[0] === part[0][0] && tail[1] === part[0][1]) {
      for (let i = 1; i < part.length; i++) last.push(part[i])
    } else {
      lines.push(part)
      dashed.push(estimate)
      last = part
    }
  }
}

// The planner's day list asks for one leg at a time. Answer it from the trip's saved roads first, and save what
// the router gives back, so the day chips need no directions request for an unchanged drive and the crew map gets
// the roads of days only the list opened (Panel v1 R1 Astra 4, Opus F2).
export async function rmpSavedDayLeg(tripId: number | string | undefined, waypoints: Waypoint[], mode: string) {
  try {
    const book = openTripRoads(tripId)
    if (!book) return undefined
    await book.ready
    return book.find(waypoints, mode)
  } catch { return undefined } // never let the saved-road lookup stop the router path
}
export function rmpKeepDayLeg(tripId: number | string | undefined, waypoints: Waypoint[], mode: string, result: RouteWithLegs) {
  try { openTripRoads(tripId)?.keep(waypoints, mode, result) } catch { /* best effort, as the map's own saves */ }
}
