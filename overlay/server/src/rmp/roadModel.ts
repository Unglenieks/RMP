// Shared wire format (transforms/40-road-model.py). The cache is a projection of
// driving requests. Never include a URL, auth information, labels or instructions.
export type Point = [number, number] // latitude, longitude
export type Source = 'public' | 'local'
export interface Road {
  source: Source
  points: Point[]
  coordinates: Point[]
  legs: { distance: number, duration: number }[]
}
export type CrewLeg = { day: number, path: Point[], routed: boolean }
export const roadKey = (r: Pick<Road, 'points' | 'source'>) =>
  JSON.stringify(['drive-v1', r.source, r.points])

export function point(p: unknown): p is Point {
  return Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])
    && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180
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
  const { source, points, coordinates, legs } = input as Road
  if ((source !== 'local' && source !== 'public') ||
      !Array.isArray(points) || points.length < 2 || points.length > 32 || !points.every(point) ||
      !Array.isArray(coordinates) || coordinates.length < 2 || coordinates.length > 6000 || !coordinates.every(point) ||
      !Array.isArray(legs) || legs.length !== points.length - 1 ||
      !legs.every(l => l && Number.isFinite(l.distance) && l.distance >= 0 && l.distance <= 6e6 &&
        Number.isFinite(l.duration) && l.duration >= 0 && l.duration <= 1e6) ||
      km(points[0], coordinates[0]) > 3 || km(points[points.length-1], coordinates[coordinates.length-1]) > 3) return null
  const clean = { source, points, coordinates, legs: legs.map(({ distance, duration }) => ({ distance, duration })) }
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
  const byKey = new Map(roads.map(r => [roadKey(r), r.coordinates]))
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
        const path = rule?.mode === 'driving' ? byKey.get(roadKey({ source, points: [from,...via,to] })) : undefined
        const routed = !!path && path.length <= remaining
        if (routed) remaining -= path!.length
        output.push({ day: Number(id), routed, path: routed ? path! : [from,to] })
      }
    }
  }
  return output
}
