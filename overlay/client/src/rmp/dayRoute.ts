// RMP: the selected day's map route with saved trip roads (patch 0035, moved here from TREK's useRouteCalculation for
// Forgejo #12 / Panel 2 R1 Opus). The hook keeps its inputs and state; this draws the day:
// 1. bring the day's saved drives in from the trip's roads;
// 2. draw at once from saved roads only, a missing drive as a dashed estimate with a "pending" chip;
// 3. if anything was missing, ask the router in the same turn and draw again, saving each new drive.
// A saved drive owns one ordered pair (with its vias); other modes and providers keep TREK's multi-stop request.
// A straight stretch (pending, refused, no road) is dashed like a walked one, so the map tells a road from an estimate.
import type { RouteSegment, RouteVia, RouteWithLegs } from '../types'
import { classifyDrive, openTripRoads, routeRun, tripDriving } from './tripRoads'
import type { RmpLegStatus } from './routeGroups'

type Point = { lat: number; lng: number }
type Status = RmpLegStatus

export interface RmpDayRoute<P extends Point> {
  runs: P[][]
  tripId: number | null
  signal: AbortSignal
  /** The mode a leg travels in (TREK's resolveLegMode with the day's default). */
  legMode: (from: P, to: P) => string
  /** The request's waypoints for a stretch, bent through the day's vias, and where each stop sits in them. */
  vias: (chunk: P[], mode: string) => { waypoints: Point[]; stopAt: number[] }
  /** The router (TREK's calculateRouteWithRetries for this trip and day). */
  route: (waypoints: Point[], mode: string) => Promise<RouteWithLegs>
  /** TREK's per-connector segments for a routed stretch (vias folded, hotel bookends, stage pins). */
  legs: (answer: RouteWithLegs, chunk: P[], stopAt: number[], mode: string) => RouteSegment[]
  /** The chips for a stretch with no road yet, saying why. */
  placeholders: (chunk: P[], status: Status, mode: string) => RouteSegment[]
  /** Whether a failed request means the router could not be reached (else it found no road). */
  unreachable: (err: unknown) => boolean
  show: (lines: [number, number][][], dashed: boolean[], legs: RouteSegment[], vias: RouteVia[]) => void
}

export async function rmpDrawDayRoute<P extends Point>(d: RmpDayRoute<P>): Promise<void> {
  const { runs, signal } = d
  const book = openTripRoads(d.tripId)
  if (book) {
    await book.ready
    if (signal.aborted) return
    await Promise.all(runs.flatMap(run => run.slice(1).map((to, i) => {
      const mode = d.legMode(run[i], to)
      return book.hydrate(d.vias([run[i], to], mode).waypoints, mode)
    })))
  }
  if (signal.aborted) return
  let missing = false
  const draw = async (cachedOnly: boolean) => {
    const lines: [number, number][][] = []
    const dashed: boolean[] = []
    const legs: RouteSegment[] = []
    const vias: RouteVia[] = []
    for (const run of runs) {
      const push = routeRun(lines, dashed)
      let i = 0
      while (i < run.length - 1) {
        const mode = d.legMode(run[i], run[i + 1])
        let end = i + 1
        // Neighbouring legs in the same mode travel as one request (TREK), except saved drives: one pair each.
        while ((!book || !tripDriving(mode)) && end < run.length - 1 && d.legMode(run[end], run[end + 1]) === mode) end++
        const chunk = run.slice(i, end + 1)
        const straight = (): [number, number][] => chunk.map(p => [p.lat, p.lng] as [number, number])
        const { waypoints, stopAt } = d.vias(chunk, mode)
        const hit = book?.find(waypoints, mode)
        i = end
        if (!hit && cachedOnly) {
          missing = true
          push(straight(), true)
          legs.push(...d.placeholders(chunk, 'pending', mode))
          continue
        }
        try {
          // A busy router is waited out rather than left as straight lines until the next edit.
          const r = hit ?? await d.route(waypoints, mode)
          if (signal.aborted) return
          const status = mode === 'driving' ? classifyDrive(waypoints, r) : 'routed'
          if (status !== 'routed') {
            if (status === 'coincident' && !hit) book?.keep(waypoints, mode, r)
            push(straight(), true)
            legs.push(...d.placeholders(chunk, status, mode))
            continue
          }
          if (!hit) book?.keep(waypoints, mode, r)
          push(r.coordinates.length >= 2 ? r.coordinates : straight(), mode === 'walking' || r.coordinates.length < 2)
          legs.push(...d.legs(r, chunk, stopAt, mode))
          if (r.vias) vias.push(...r.vias)
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') throw err
          // No road for these legs: straight, dashed, and the chip says whether the router was reachable at all.
          push(straight(), true)
          legs.push(...d.placeholders(chunk, d.unreachable(err) ? 'unreachable' : 'unrouted', mode))
        }
      }
    }
    if (!signal.aborted) d.show(lines, dashed, legs, vias)
  }
  // The cache-only pass has no awaits. Start missing legs in this same turn.
  const first = draw(true)
  if (missing && !signal.aborted) await Promise.all([first, draw(false)])
  else await first
}

/** Whether a trip's day route goes through its saved roads (signed in, OSRM driving): RMP draws it, else TREK does. */
export const rmpDayRoads = (tripId: number | null | undefined) => !!openTripRoads(tripId)
