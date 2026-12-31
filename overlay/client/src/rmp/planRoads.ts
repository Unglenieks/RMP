// RMP: saved trip roads for the whole-trip overview (patch 0035, moved here from TREK's tripRouteGeometry for Forgejo
// #12 / Panel 2 R1 Opus). The overview asks for every chunk of the plan; a saved drive answers without the router, a
// new one is saved, and each driving answer is classified (routed, ambiguous, coincident) so a doubtful road is drawn
// as a dashed estimate and left out of the totals.
import type { RouteSegment, RouteWithLegs } from '../types'
import { classifyDrive, openTripRoads } from './tripRoads'

export type RmpDriveStatus = ReturnType<typeof classifyDrive> | 'pending'
type Chunk = { waypoints: { lat: number; lng: number }[]; mode: string }
type Answer = { coordinates: [number, number][]; legs: RouteSegment[]; status?: RmpDriveStatus }

/** The trip's saved roads, ready and holding every drive of `chunks` it has; undefined with no driving or no book. */
export async function rmpPlanRoads(tripId: number | null, chunks: Chunk[], signal?: AbortSignal) {
  const book = tripId && chunks.some(c => c.mode === 'driving') ? openTripRoads(tripId) : undefined
  if (book) {
    await book.ready
    if (!signal?.aborted) await Promise.all(chunks.map(c => book.hydrate(c.waypoints, c.mode)))
  }
  return book
}

/** One chunk's answer, classified before folding via legs; a doubtful drive keeps no legs. */
export function rmpRecordDrive(chunk: Chunk, answer: RouteWithLegs, fold: (legs: RouteSegment[]) => RouteSegment[]): Answer {
  const status = chunk.mode === 'driving' ? classifyDrive(chunk.waypoints, answer) : 'routed'
  return { status, coordinates: answer.coordinates, legs: status === 'routed' ? fold(answer.legs) : [] }
}

/** A chunk's status in the drawn overview: no answer is unrouted. */
export function rmpChunkStatus(chunk: Chunk, raw: Answer | null | undefined): RmpDriveStatus {
  return !raw ? 'unrouted' : raw.status ?? (chunk.mode === 'driving' ? classifyDrive(chunk.waypoints, raw as never) : 'routed')
}

/** A day's leg counts: ambiguous and pending drives are not in its distance, like unrouted ones. */
export function rmpLegTally(legStatus: RmpDriveStatus[]) {
  const n = (s: RmpDriveStatus) => legStatus.filter(x => x === s).length
  return { legStatus, ambiguousLegs: n('ambiguous'), coincidentLegs: n('coincident'), unroutedLegs: n('ambiguous') + n('unrouted') + n('pending') }
}

type PlanChunk = Chunk & { stopAt: number[] }
type PlanDay = { day: { id: number }; runs: PlanChunk[][] }
/** TREK's pieces routeTripLegs uses, passed in so its pacing and limits stay its own. */
export interface RmpTripLegsDeps {
  route: (waypoints: Chunk['waypoints'], options: { signal: AbortSignal; profile: string; tripId: number | null; dayId: number }) => Promise<RouteWithLegs>
  fold: (legs: RouteSegment[], stopAt: number[]) => RouteSegment[]
  sleep: (ms: number, signal?: AbortSignal) => Promise<unknown>
  empty: () => (Answer | null)[][][]
  timeoutMs: number; cacheHitMs: number; spacingMs: number
}

/** routeTripLegs with saved trip roads: saved drives answer at once (painted before any router wait), missing ones are
 *  asked one at a time with TREK's pacing and saved as they come. A missing drive stays "pending" until its answer, then
 *  null (a straight line) if none came. Undefined when the trip has no saved roads: TREK routes it as before. */
export async function rmpRouteTripLegs(
  plan: PlanDay[],
  { tripId, signal, onAnswer, onProgress }: { tripId: number | null; signal?: AbortSignal; onAnswer?: (routed: (Answer | null)[][][]) => void; onProgress?: (done: number, total: number) => void },
  deps: RmpTripLegsDeps,
): Promise<(Answer | null)[][][] | undefined> {
  const routed = deps.empty()
  const book = await rmpPlanRoads(tripId, plan.flatMap(p => p.runs.flat()), signal)
  if (signal?.aborted) return routed
  if (!book) return undefined
  const tasks: (() => Promise<void>)[] = []
  plan.forEach(({ day, runs }, d) => runs.forEach((chunks, r) => chunks.forEach((chunk, c) => {
    const record = (answer: RouteWithLegs) => rmpRecordDrive(chunk, answer, legs => deps.fold(legs, chunk.stopAt))
    const hit = book.find(chunk.waypoints, chunk.mode)
    if (hit) { routed[d][r][c] = record(hit); return }
    routed[d][r][c] = { status: 'pending', coordinates: [], legs: [] }
    tasks.push(async () => {
      if (signal?.aborted) return
      const leg = new AbortController()
      const abortLeg = () => leg.abort()
      const timer = setTimeout(abortLeg, deps.timeoutMs)
      signal?.addEventListener('abort', abortLeg, { once: true })
      try {
        const answer = await deps.route(chunk.waypoints, { signal: leg.signal, profile: chunk.mode, tripId, dayId: day.id })
        if (leg.signal.aborted || signal?.aborted) return
        book.keep(chunk.waypoints, chunk.mode, answer)
        routed[d][r][c] = record(answer)
        onAnswer?.(routed)
      } catch {
        // Refused for good, timed out or aborted: the leg keeps its straight line.
      } finally {
        if (routed[d][r][c]?.status === 'pending') {
          routed[d][r][c] = null
          if (!signal?.aborted) onAnswer?.(routed)
        }
        clearTimeout(timer)
        signal?.removeEventListener('abort', abortLeg)
      }
    })
  })))
  // Paint every saved leg before waiting for a missing road.
  if (tasks.length) onAnswer?.(routed)
  onProgress?.(0, tasks.length)
  for (let i = 0; i < tasks.length; i++) {
    if (signal?.aborted) break
    const startedAt = performance.now()
    await tasks[i]()
    onProgress?.(i + 1, tasks.length)
    if (performance.now() - startedAt > deps.cacheHitMs && i < tasks.length - 1) await deps.sleep(deps.spacingMs, signal)
  }
  return routed
}
