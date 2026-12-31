import { driveStatus, LOCAL_CHUNK_STOPS, type Point } from '../roadModel';

// RMP (P7): the self-hosted router. The planner asks OSRM-shaped questions ("/route/v1/driving/<lng,lat;…>?overview=full&
// geometries=geojson"); the proxy puts them to a Valhalla server (RMP_ROUTER_URL) and answers in OSRM's shape, so the
// browser's parsing (RouteCalculator) is unchanged and no third-party router is asked. Pure functions, unit-tested with
// fixture answers and no live router.

export type OsrmProfile = 'driving' | 'foot' | 'bike';

export interface OsrmQuestion {
  profile: OsrmProfile;
  /** [lat, lng] in the order asked. */
  points: [number, number][];
  overview: 'full' | 'simplified' | 'false';
  geometries: 'geojson' | 'polyline' | 'polyline6';
}

const COSTING: Record<OsrmProfile, string> = { driving: 'auto', foot: 'pedestrian', bike: 'bicycle' };

/** The OSRM question in a request path and query; null when the path is not one (bad profile, fewer than two points). */
export function parseOsrmQuestion(profile: string, coords: string, query: Record<string, unknown>): OsrmQuestion | null {
  if (!(profile in COSTING)) return null;
  const points: [number, number][] = [];
  for (const pair of String(coords ?? '').split(';')) {
    const m = /^\s*(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\s*$/.exec(pair);
    if (!m) return null;
    const lng = Number(m[1]), lat = Number(m[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    points.push([lat, lng]);
  }
  if (points.length < 2 || points.length > 100) return null;
  const overview = String(query.overview ?? 'simplified');
  const geometries = String(query.geometries ?? 'polyline');
  return {
    profile: profile as OsrmProfile,
    points,
    overview: overview === 'full' || overview === 'false' ? overview : 'simplified',
    geometries: geometries === 'geojson' || geometries === 'polyline6' ? geometries : 'polyline',
  };
}

/** The Valhalla /route body for an OSRM question: Valhalla answers in OSRM's shape itself (format "osrm"). */
export function toValhallaRoute(q: OsrmQuestion): Record<string, unknown> {
  return {
    locations: q.points.map(([lat, lon]) => ({ lat, lon, type: 'break' })),
    costing: COSTING[q.profile],
    format: 'osrm',
    shape_format: q.geometries === 'geojson' ? 'geojson' : 'polyline6',
    directions_options: { units: 'kilometers' },
    // Valhalla's own request shaping: no turn-by-turn text, which the planner never reads.
    ...(q.overview === 'false' ? { directions_type: 'none' } : {}),
  };
}

/** Google/Valhalla polyline (precision 6) → [lng, lat] pairs, as GeoJSON orders them. */
export function decodePolyline6(encoded: string): [number, number][] {
  return decodePolyline(encoded, 6);
}

/** An encoded polyline at `precision` decimal places (5: OSRM's "polyline", 6: "polyline6") → [lng, lat] pairs. */
export function decodePolyline(encoded: string, precision: 5 | 6): [number, number][] {
  const factor = 10 ** precision;
  const out: [number, number][] = [];
  let index = 0, lat = 0, lng = 0;
  while (index < encoded.length) {
    for (const which of ['lat', 'lng'] as const) {
      let result = 0, shift = 0, byte: number;
      do { byte = encoded.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 'lat') lat += delta; else lng += delta;
    }
    out.push([lng / factor, lat / factor]);
  }
  return out;
}

/** [lng, lat] pairs → an encoded polyline at `precision` decimal places (the Google algorithm OSRM and Valhalla use). */
export function encodePolyline(coords: readonly [number, number][], precision: 5 | 6): string {
  const factor = 10 ** precision;
  let out = '', pLat = 0, pLng = 0;
  const put = (v: number) => {
    let x = v < 0 ? ~(v << 1) : v << 1;
    while (x >= 0x20) { out += String.fromCharCode((0x20 | (x & 0x1f)) + 63); x >>= 5; }
    out += String.fromCharCode(x + 63);
  };
  for (const [lng, lat] of coords) {
    const la = Math.round(lat * factor), ln = Math.round(lng * factor);
    put(la - pLat); put(ln - pLng);
    pLat = la; pLng = ln;
  }
  return out;
}

/** The precision of the encoded geometry a question asks for. */
const precisionOf = (q: OsrmQuestion): 5 | 6 => (q.geometries === 'polyline6' ? 6 : 5);

/** Valhalla's OSRM-format answer made into exactly what the planner reads: `code`, `routes[].geometry` as a GeoJSON
 *  LineString when asked for, `routes[].legs[].{distance,duration}` in metres and seconds, and `waypoints[].location`. */
export function fromValhallaRoute(answer: unknown, q: OsrmQuestion): Record<string, unknown> {
  // Not an OSRM-shaped answer at all (HTML, an empty body, a different service): the router is unavailable, which is not
  // "no road" (P7 R1, Sol 8). A real no-route answer carries its code.
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return { code: 'RouterUnavailable', message: 'The router answered with something that is not a route' };
  const a = answer as Record<string, unknown>;
  const routes = Array.isArray(a.routes) ? (a.routes as Record<string, unknown>[]) : [];
  // A route list with a member that is not an object is not an answer (P8 R2, Sol 6: a null member threw).
  if (routes.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) return { code: 'RouterUnavailable', message: 'The router answered with a route that is not one' };
  if (a.code && a.code !== 'Ok') return { code: String(a.code), message: String(a.message ?? '') };
  if (!a.code && !Array.isArray(a.routes)) return { code: 'RouterUnavailable', message: 'The router answered without a code or routes' };
  // An "Ok" with no routes is no answer (P9, Sol 2); a real no-road answer comes as Valhalla's 442/171 or its own code.
  if (!routes.length) return a.code === 'Ok' ? { code: 'RouterUnavailable', message: 'The router answered Ok without a route' } : { code: 'NoRoute', message: 'No route found between the points' };
  // A 200 "Ok" whose route is not a route (an empty object, legs missing or not numbers, no line when one was asked for) is
  // the router failing, not a zero-mile drive: unavailable, so the proxy neither answers nor caches it (P8 R1, Sol 6).
  const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  const rmpVerifiedWaypoints = Array.isArray(a.waypoints) && a.waypoints.length === q.points.length &&
    a.waypoints.every(w => {
      const loc = w?.location;
      return !Array.isArray(w) && Array.isArray(loc) && loc.length >= 2 &&
        Number.isFinite(loc[0]) && Math.abs(loc[0]) <= 180 && Number.isFinite(loc[1]) && Math.abs(loc[1]) <= 90;
    });
  const usable = (r: Record<string, unknown>) => {
    const legs = Array.isArray(r.legs) ? (r.legs as Record<string, unknown>[]) : null;
    if (!legs || legs.length !== q.points.length - 1) return false;
    if (!legs.every((l) => l && finite(l.duration) && finite(l.distance))) return false;
    if (!finite(r.duration) || !finite(r.distance)) return false;
    if (q.overview !== 'false') {
      // A line of at least two finite coordinate pairs, read as the planner will read it (an encoded "??" decodes to one
      // point at 0,0; P8 R2, Sol 6).
      const g = r.geometry as { type?: unknown; coordinates?: unknown[] } | string | undefined;
      if (g && typeof g === 'object' && g.type !== 'LineString') return false; // a Polygon label with valid pairs is no line (P9, Sol 2)
      const coords: unknown[] = typeof g === 'string' ? (() => { try { return decodePolyline6(g); } catch { return []; } })() : Array.isArray(g?.coordinates) ? g!.coordinates! : [];
      const pair = (c: unknown) => Array.isArray(c) && c.length >= 2 && finite(c[0]) && finite(c[1]) && Math.abs(c[0] as number) <= 180 && Math.abs(c[1] as number) <= 90;
      if (coords.length < 2 || !coords.every(pair)) return false;
      // The map reads GeoJSON as longitude/latitude. A third ordinate never
      // supplies an edge. A genuine same-location answer needs independent
      // ordered positions and zero totals as well as zero per-leg metrics.
      const xy = coords as number[][];
      const flat = xy.every(p => p[0] === xy[0][0] && p[1] === xy[0][1]);
      if (flat) {
        if (q.profile !== 'driving' || q.overview !== 'full' || q.geometries !== 'geojson' ||
            !rmpVerifiedWaypoints || r.distance !== 0 || r.duration !== 0) return false;
        const positions = a.waypoints as { location: number[] }[];
        return driveStatus({
          points: q.points,
          coordinates: xy.map(([lng, lat]): Point => [lat, lng]),
          legs: legs.map(l => ({ distance: Number(l.distance), duration: Number(l.duration) })),
          snapped: q.points.map((asked, i) => ({ asked, at: [positions[i].location[1], positions[i].location[0]] })),
        }) === 'coincident';
      }
    }
    return true;
  };
  if (!routes.every(usable)) return { code: 'RouterUnavailable', message: 'The router answered Ok without a usable route' };
  // Valhalla encodes at precision 6; OSRM's default "polyline" is precision 5, so that one is re-encoded (P7 R2, Opus 6).
  const toGeometry = (g: unknown): unknown => {
    if (typeof g !== 'string') return g;
    if (q.geometries === 'geojson') return { type: 'LineString', coordinates: decodePolyline6(g) };
    return q.geometries === 'polyline' ? encodePolyline(decodePolyline6(g), 5) : g;
  };
  const outRoutes = routes.map((r) => ({
    distance: Number(r.distance ?? 0),
    duration: Number(r.duration ?? 0),
    weight: Number(r.weight ?? r.duration ?? 0),
    weight_name: String(r.weight_name ?? 'duration'),
    geometry: toGeometry(r.geometry),
    legs: (Array.isArray(r.legs) ? (r.legs as Record<string, unknown>[]) : []).map((l) => ({
      distance: Number(l.distance ?? 0),
      duration: Number(l.duration ?? 0),
      weight: Number(l.weight ?? l.duration ?? 0),
      summary: String(l.summary ?? ''),
      steps: [],
      ...(l.annotation ? { annotation: l.annotation } : {}),
    })),
  }));
  // Waypoints read against the requested points: one per point, a missing or malformed one is the point asked (P9, Sol 2:
  // a null waypoint threw).
  const waypoints = Array.isArray(a.waypoints) && a.waypoints.length === q.points.length && (a.waypoints as unknown[]).every((w) => w && typeof w === 'object' && !Array.isArray(w))
    ? (a.waypoints as Record<string, unknown>[]).map((w, i) => ({
        name: String(w.name ?? ''),
        location: Array.isArray(w.location) && w.location.length >= 2 ? [Number(w.location[0]), Number(w.location[1])] : [q.points[i]?.[1], q.points[i]?.[0]],
        distance: Number(w.distance ?? 0),
      }))
    : q.points.map(([lat, lng]) => ({ name: '', location: [lng, lat], distance: 0 }));
  return { code: 'Ok', routes: outRoutes, waypoints, rmpVerifiedWaypoints };
}

/** Valhalla's error body → the OSRM answer the planner understands. 442/171 "no path" is a route question answered "no",
 *  not a failure; anything else is the planner's InvalidQuery. */
export function fromValhallaError(status: number, body: unknown): { status: number; body: Record<string, unknown> } {
  const b = (body ?? {}) as Record<string, unknown>;
  const code = Number(b.error_code ?? 0);
  if (status === 400 && (code === 442 || code === 171 || /no path|could not be found/i.test(String(b.error ?? '')))) {
    return { status: 200, body: { code: 'NoRoute', message: String(b.error ?? 'No route found') } };
  }
  if (status >= 400 && status < 500) return { status: 400, body: { code: 'InvalidQuery', message: String(b.error ?? `Valhalla answered ${status}`) } };
  return { status: 503, body: { code: 'RouterUnavailable', message: String(b.error ?? `Valhalla answered ${status}`) } };
}

/** Valhalla answers at most this many locations in one /route question (its default service limit); the planner may ask
 *  for a whole rally day with more stops. The proxy asks in overlapping chunks and stitches the answers (P7 R1, Opus 5). */
export const CHUNK_LOCATIONS = LOCAL_CHUNK_STOPS;

/** The chunks of a question: each at most CHUNK_LOCATIONS points, consecutive chunks sharing their junction point. */
export function chunkQuestion(q: OsrmQuestion): OsrmQuestion[] {
  if (q.points.length <= CHUNK_LOCATIONS) return [q];
  const out: OsrmQuestion[] = [];
  for (let i = 0; i < q.points.length - 1; i += CHUNK_LOCATIONS - 1) {
    out.push({ ...q, points: q.points.slice(i, i + CHUNK_LOCATIONS) });
  }
  return out;
}

/** The OSRM-shaped answers of a question's chunks as the one answer the planner asked for: legs in order, the geometry
 *  joined at the shared junction points, waypoints once each, distances and durations summed. */
export function stitchAnswers(parts: Record<string, unknown>[], q: OsrmQuestion): Record<string, unknown> {
  const validateParts = q.profile === 'driving' && q.overview === 'full' &&
    q.geometries === 'geojson' && q.points.length > CHUNK_LOCATIONS;
  const chunks = validateParts ? chunkQuestion(q) : [];
  const cuts: number[] = [];
  if (validateParts && parts.length !== chunks.length) {
    return { code: 'RouterUnavailable', message: 'Incomplete local driving route' };
  }
  if (parts.length === 1) return parts[0];
  const bad = parts.find((p) => p.code !== 'Ok');
  if (bad) return bad;
  const routes = parts.map((p) => ((p.routes as Record<string, unknown>[])?.[0] ?? {}) as Record<string, unknown>);
  const legs = routes.flatMap((r) => (Array.isArray(r.legs) ? (r.legs as unknown[]) : []));
  // Each chunk's line as coordinates: an encoded one is decoded at the precision asked for (each chunk's deltas start from
  // zero, so encoded strings cannot be joined as text; P7 R2, Astra 3 / Opus 6 / Neon 5). The junction point is the previous
  // chunk's last and this chunk's first, so it is kept once; an encoded answer is encoded again once, at that precision.
  const coords: [number, number][] = [];
  let encoded = false;
  let disconnected = false;
  const junction = (part: Record<string, unknown>, end: boolean): number[] | undefined => {
    const list = part.waypoints;
    if (!Array.isArray(list)) return;
    const at = list[end ? list.length - 1 : 0]?.location;
    return Array.isArray(at) && Number.isFinite(at[0]) && Number.isFinite(at[1]) ? at : undefined;
  };
  const matches = (a?: number[], b?: number[]) => !!a && !!b && a[0] === b[0] && a[1] === b[1];
  routes.forEach((r, i) => {
    const g = r.geometry as { type?: string; coordinates?: [number, number][] } | string | undefined;
    const c = typeof g === 'string' ? decodePolyline(g, precisionOf(q)) : g?.coordinates ?? [];
    if (typeof g === 'string') encoded = true;
    const tail = coords[coords.length - 1];
    if (i) {
      // Check both overlapping waypoints before dropping the second copy.
      const prev = parts[i-1], next = parts[i];
      const left = junction(prev, true), right = junction(next, false);
      if (q.overview !== 'false' && !matches(tail, c[0])) disconnected = true;
      if (prev.rmpVerifiedWaypoints && next.rmpVerifiedWaypoints && !matches(left, right)) disconnected = true;
      if (q.overview === 'full' && q.geometries === 'geojson') {
        if (prev.rmpVerifiedWaypoints && !matches(left, tail)) disconnected = true;
        if (next.rmpVerifiedWaypoints && !matches(right, c[0])) disconnected = true;
      }
    }
    if (validateParts) {
      // Validate while both original endpoints and the entire part still
      // exist. Equal junction snaps alone cannot tell which part owns a loop.
      const points = chunks[i].points;
      const raw = parts[i].waypoints;
      if (parts[i].rmpVerifiedWaypoints !== true || !Array.isArray(raw) ||
          raw.length !== points.length || !Array.isArray(r.legs)) {
        disconnected = true;
        return;
      }
      const status = driveStatus({
        points, coordinates: c.map(([lng,lat]): Point => [lat,lng]),
        legs: r.legs, snapped: points.map((asked,k) => ({
          asked, at: [raw[k]?.location?.[1], raw[k]?.location?.[0]],
        })),
      });
      if (status !== 'coincident' && status !== 'routed') {
        disconnected = true;
        return;
      }
      if (i) cuts.push(coords.length-1);
    }
    coords.push(...(i === 0 ? c : c.slice(1)));
  });
  if (disconnected) return { code: 'RouterUnavailable', message: 'Inconsistent router chunk or junction' };
  const waypoints = parts.flatMap((p, i) => { const w = Array.isArray(p.waypoints) ? (p.waypoints as unknown[]) : []; return i === 0 ? w : w.slice(1); });
  const sum = (k: string) => routes.reduce((t, r) => t + Number(r[k] ?? 0), 0);
  return {
    code: 'Ok',
    routes: [{
      distance: sum('distance'), duration: sum('duration'), weight: sum('weight'), weight_name: String(routes[0].weight_name ?? 'duration'),
      geometry: encoded && q.geometries !== 'geojson' ? encodePolyline(coords, precisionOf(q)) : { type: 'LineString', coordinates: coords },
      legs,
    }],
    waypoints,
    ...(validateParts ? { rmpChunkCuts: cuts } : {}),
    rmpVerifiedWaypoints: parts.every(p => p.rmpVerifiedWaypoints === true),
  };
}
