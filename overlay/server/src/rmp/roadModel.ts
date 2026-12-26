// Shared wire format (transforms/40-road-model.py). The cache is a projection of
// driving requests. Never include a URL, auth information, labels or instructions.
export type Point = [number, number] // latitude, longitude
export type Source = 'public' | 'local'
export interface Road {
  source: Source
  points: Point[]
  coordinates: Point[]
  /** Original local part boundaries in the joined line, excluding the two ends. */
  rmpChunkCuts?: number[]
  snapped?: { asked: Point, at: Point }[]
  legs: { distance: number, duration: number }[]
}
export type CrewLeg = { day: number, path: Point[], routed: boolean, ambiguous?: boolean, coincident?: boolean }
export const roadKey = (r: Pick<Road, 'points' | 'source'>) =>
  JSON.stringify(['drive-v1', r.source, r.points])

export function point(p: unknown): p is Point {
  return Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])
    && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180
}

export type DriveStatus = 'routed' | 'ambiguous' | 'unrouted' | 'coincident'
const same = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1]

// The local proxy splits a long question into 20-stop parts overlapping by
// one stop. Its vertex indices are evidence, not guessed from nearest pins.
export const LOCAL_CHUNK_STOPS = 20
type Drive = Omit<Road,'source'> & { source?: Source }

function validCuts(cuts: number[], input: Drive) {
  const stride = LOCAL_CHUNK_STOPS - 1
  return input.source === 'local' && Array.isArray(cuts) && cuts.length > 0 &&
    cuts.length === Math.floor((input.points.length - 2) / stride) &&
    cuts.every((cut,i) => Number.isSafeInteger(cut) && cut > (i ? cuts[i-1] : 0) &&
      cut < input.coordinates.length-1)
}

// Find the first vertex reachable from the indicated end, consuming edges
// in order. Earlier arrival leaves all subsequent choices available.
function reach(line: Point[], snaps: NonNullable<Road['snapped']>, legs: Road['legs'],
               stop: number, step: 1 | -1): number {
  let vertex = step === 1 ? 0 : line.length-1
  for (let i = step === 1 ? 0 : snaps.length-1; i !== stop; i += step) {
    const start = line[vertex]
    const leg = legs[step === 1 ? i : i-1]
    if (leg.distance > 0 || leg.duration > 0) {
      while (line[vertex] && same(line[vertex],start)) vertex += step
    }
    while (line[vertex] && !same(line[vertex],snaps[i+step].at)) vertex += step
    if (!line[vertex]) return -1
  }
  return vertex
}

export function driveStatus(input: Drive): DriveStatus {
  const state = partStatus(input)
  if (state !== 'routed' && state !== 'coincident') return state
  const { source, points, coordinates, legs, snapped, rmpChunkCuts } = input
  const stride = LOCAL_CHUNK_STOPS - 1
  // Keep recorded and inferred boundaries on the same validation path.
  // A reachable cut may still leave a same-pin part with a loop and no distance.
  function checkParts(cuts: number[]): DriveStatus {
    if (!snapped) return 'ambiguous'
    let vertex = 0, stop = 0
    for (const end of [...cuts,coordinates.length-1]) {
      const next = Math.min(stop + stride, points.length-1)
      const part = partStatus({
        points: points.slice(stop,next+1), coordinates: coordinates.slice(vertex,end+1),
        legs: legs.slice(stop,next), snapped: snapped.slice(stop,next+1),
      })
      if (part !== 'routed' && part !== 'coincident') return part
      vertex = end
      stop = next
    }
    return state
  }
  if (rmpChunkCuts !== undefined) {
    return validCuts(rmpChunkCuts,input) ? checkParts(rmpChunkCuts) : 'ambiguous'
  }
  if (source !== 'local' || points.length <= LOCAL_CHUNK_STOPS) return state
  // A saved line (at most 32 stops) lost at most one join. More than one
  // unknown join, or no snap to identify it, cannot establish either part.
  if (!snapped || points.length > 2*stride+1) return 'ambiguous'
  const lo = reach(coordinates,snapped,legs,stride,1)
  const hi = reach(coordinates,snapped,legs,stride,-1)
  if (lo < 0 || hi < 0) return 'unrouted'

  // Among matching vertices inside [lo, hi], ordered travel is already
  // possible on both sides. Endpoints, pins, snaps and metrics are fixed.
  // Only whether each side is flat can still change partStatus. Check the
  // first cut of each such class, so a long run of repeated vertices stays
  // linear. A cut outside that interval is evidence against the legacy line.
  const last = coordinates.length-1
  let firstChange = 1, lastChange = last-1
  while (firstChange <= last && same(coordinates[firstChange],coordinates[0])) firstChange++
  while (lastChange >= 0 && same(coordinates[lastChange],coordinates[last])) lastChange--
  let supported = false, unsupported = false
  const checked = new Set<string>()
  for (let i = 1; i < last; i++) {
    if (!same(coordinates[i],snapped[stride].at)) continue
    if (i < lo || i > hi) unsupported = true
    else {
      const shape = (i < firstChange ? 'flat' : 'moving') + '/' + (i > lastChange ? 'flat' : 'moving')
      if (checked.has(shape)) continue
      checked.add(shape)
      const part = checkParts([i])
      if (part === 'routed' || part === 'coincident') supported = true
      else unsupported = true
    }
    if (supported && unsupported) return 'ambiguous'
  }
  return supported ? state : 'unrouted'
}

// The request pins and the router's ordered road positions are different facts.
// Two close pins can both be within range in either direction, even when the
// line hits both pins exactly. Never choose a direction by nearest endpoint.
function partStatus({ points, coordinates, legs, snapped }: Drive): DriveStatus {
  if (!Array.isArray(points) || points.length < 2 || !points.every(point) ||
      !Array.isArray(coordinates) || coordinates.length < 2 || !coordinates.every(point) ||
      !Array.isArray(legs) || legs.length !== points.length - 1 ||
      !legs.every(l => l && Number.isFinite(l.distance) && l.distance >= 0 &&
        Number.isFinite(l.duration) && l.duration >= 0)) return 'unrouted'
  const first = coordinates[0], last = coordinates[coordinates.length-1]
  const from = points[0], to = points[points.length-1]
  if (km(from, first) > 3 || km(to, last) > 3) return 'unrouted'
  const onePin = points.every(p => same(p, from))
  const collapsed = coordinates.every(p => same(p, first))
  if (collapsed && !onePin) return 'unrouted'

  if (snapped !== undefined) {
    if (!Array.isArray(snapped) || snapped.length !== points.length) return 'ambiguous'
    let cursor = 0
    for (let i = 0; i < points.length; i++) {
      const snap = snapped[i]
      if (!snap || !point(snap.asked) || !point(snap.at) ||
          !same(snap.asked, points[i]) || km(snap.asked, snap.at) > 3) return 'ambiguous'
      if (i === 0 && !same(first, snap.at)) return 'ambiguous'
      if (i === points.length-1 && !same(last, snap.at)) return 'ambiguous'
      // Vias must occur in order. Consecutive co-located stops may share a vertex.
      while (cursor < coordinates.length && !same(coordinates[cursor], snap.at)) cursor++
      if (cursor === coordinates.length) return 'ambiguous'
    }
  }
  if (onePin && collapsed) {
    if (legs.some(l => l.distance !== 0 || l.duration !== 0)) return 'unrouted'
    return snapped || same(first, from) ? 'coincident' : 'ambiguous'
  }
  if (snapped) {
    // Earliest arrival at the last snap can extend to the fixed last vertex.
    if (reach(coordinates,snapped,legs,points.length-1,1) < 0) return 'unrouted'
    if (onePin && !legs.some(l => l.distance > 0)) return 'unrouted'
  }
  if (!snapped && (points.length > 2 || (km(from, last) <= 3 && km(to, first) <= 3))) return 'ambiguous'
  return 'routed'
}

export function canSaveDrive(road: Road) {
  const status = driveStatus(road)
  return status === 'routed' || status === 'coincident'
}

export function snapMeters({ asked, at }: { asked: Point, at: Point }) {
  return km(asked, at) * 1000
}

function km(a: Point, b: Point) {
  const rad = Math.PI / 180
  const h = Math.sin((a[0]-b[0])*rad/2)**2 + Math.cos(a[0]*rad)*Math.cos(b[0]*rad)*Math.sin((a[1]-b[1])*rad/2)**2
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)))
}

// Copy only the numeric fields we use. Never round endpoints when matching legs.
// Reject oversized or malformed answers, including wrong direction or wildly off-road snaps.
export function readRoad(input: unknown): Road | null {
  if (!input || typeof input !== 'object') return null
  const { source, points, coordinates, legs, snapped, rmpChunkCuts } = input as Road
  if ((source !== 'local' && source !== 'public') ||
      !Array.isArray(points) || points.length < 2 || points.length > 32 || !points.every(point) ||
      !Array.isArray(coordinates) || coordinates.length < 2 || coordinates.length > 6000 || !coordinates.every(point) ||
      !Array.isArray(legs) || legs.length !== points.length - 1 ||
      !legs.every(l => l && Number.isFinite(l.distance) && l.distance >= 0 && l.distance <= 6e6 &&
        Number.isFinite(l.duration) && l.duration >= 0 && l.duration <= 1e6) ||
      km(points[0], coordinates[0]) > 3 || km(points[points.length-1], coordinates[coordinates.length-1]) > 3) return null
  if (snapped !== undefined && (!Array.isArray(snapped) || snapped.length !== points.length ||
      !snapped.every(s => s && point(s.asked) && point(s.at)))) return null
  if (rmpChunkCuts !== undefined && (!snapped || !validCuts(rmpChunkCuts,input as Road))) return null
  const clean = { source, points, coordinates,
    ...(rmpChunkCuts ? { rmpChunkCuts: [...rmpChunkCuts] } : {}),
    ...(snapped ? { snapped: snapped.map(({ asked, at }) => ({ asked, at })) } : {}),
    legs: legs.map(({ distance, duration }) => ({ distance, duration })) }
  return JSON.stringify(clean).length <= 96000 ? clean : null
}

interface PublicRow {
  id: number
  notes?: string | null
  order_index?: number
  route_excluded?: boolean
  accommodation_id?: number | null
  rmp_paths?: number[]
  rmp_break_from?: number[]
  place?: { id: number, lat: number, lng: number, route_geometry?: string | null } | null
}
export interface LegPolicy {
  mode: string
  via: Point[]
  nextId?: number
}
function end(row: PublicRow, outgoing: boolean): Point {
  const p = row.place!
  const pin: Point = [p.lat, p.lng]
  if (p.route_geometry) {
    try {
      const raw = JSON.parse(p.route_geometry)
      const line = Array.isArray(raw) ? raw.map(q => Array.isArray(q) ? q.slice(0,2) : null) : null
      if (Array.isArray(line) && line.length >= 2 && line.every(point)) {
        const first = line[0], last = line[line.length-1]
        if (km(pin, first) > 0.5 && km(pin, last) < km(pin, first) / 2) return pin
        return outgoing ? last : first
      }
    } catch { /* invalid track, use the pin */ }
  }
  return pin
}

// Derive the allowlist from the *final* shared rows. No cached waypoints, hidden
// paths, old assignments, author data or raw cache entries leave the server.
export function crewLegs(rows: Record<string, PublicRow[]>, roads: Road[], rules: Map<number, LegPolicy>, source: Source): CrewLeg[] {
  const byKey = new Map(roads.map(r => [roadKey(r), r]))
  const output: CrewLeg[] = []
  let remaining = 180000
  for (const [id, list] of Object.entries(rows)) {
    const visible = list.filter(a => a.accommodation_id == null && !a.route_excluded && a.place &&
      point([a.place.lat, a.place.lng])).sort((a,b) => (a.order_index ?? 0)-(b.order_index ?? 0))
    const groups = [...new Set(visible.flatMap(a => a.rmp_paths ?? []))]
    const seen = new Set<string>()
    for (const group of groups.length ? groups : [null]) {
      let prior: PublicRow | undefined
      let pass: string | undefined
      for (const b of visible) {
        if (group != null && b.rmp_paths && !b.rmp_paths.includes(group)) continue
        const a = prior
        prior = b
        const nextPass = /\bSS\s?0*(\d+)\b/i.exec(b.notes ?? '')?.[1]
        const same = a && a.place!.id === b.place!.id
        const repeated = same && pass && nextPass && nextPass !== pass && b.place?.route_geometry
        pass = same ? nextPass ?? pass : nextPass
        if (!a || (same && !repeated) || b.rmp_break_from?.includes(a.id)) continue
        const edge = a.id + '/' + b.id
        if (seen.has(edge)) continue
        seen.add(edge)
        const from = end(a, true), to = end(b, false)
        if (km([a.place!.lat,a.place!.lng], [b.place!.lat,b.place!.lng]) > 1300) continue
        const rule = rules.get(a.id)
        const via = rule?.nextId === b.id ? rule.via : []
        const road = rule?.mode === 'driving' ? byKey.get(roadKey({ source, points: [from,...via,to] })) : undefined
        const status = road && driveStatus(road)
        const path = status === 'routed' ? road?.coordinates : undefined
        const routed = !!path && path.length <= remaining
        if (routed) remaining -= path!.length
        output.push({ day: Number(id), routed, path: routed ? path! : [from,to],
          ...(status === 'ambiguous' ? { ambiguous: true } : {}),
          ...(status === 'coincident' ? { coincident: true } : {}) })
      }
    }
  }
  return output
}
