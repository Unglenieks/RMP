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
  if (points.length < 2 || points.length > 25) return null;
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
  const out: [number, number][] = [];
  let index = 0, lat = 0, lng = 0;
  while (index < encoded.length) {
    for (const which of ['lat', 'lng'] as const) {
      let result = 0, shift = 0, byte: number;
      do { byte = encoded.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 'lat') lat += delta; else lng += delta;
    }
    out.push([lng / 1e6, lat / 1e6]);
  }
  return out;
}

/** Valhalla's OSRM-format answer made into exactly what the planner reads: `code`, `routes[].geometry` as a GeoJSON
 *  LineString when asked for, `routes[].legs[].{distance,duration}` in metres and seconds, and `waypoints[].location`. */
export function fromValhallaRoute(answer: unknown, q: OsrmQuestion): Record<string, unknown> {
  const a = (answer ?? {}) as Record<string, unknown>;
  const routes = Array.isArray(a.routes) ? (a.routes as Record<string, unknown>[]) : [];
  if (a.code && a.code !== 'Ok') return { code: String(a.code), message: String(a.message ?? '') };
  if (!routes.length) return { code: 'NoRoute', message: 'No route found between the points' };
  const toGeometry = (g: unknown): unknown => {
    if (q.geometries !== 'geojson') return g;
    if (typeof g === 'string') return { type: 'LineString', coordinates: decodePolyline6(g) };
    return g;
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
  const waypoints = Array.isArray(a.waypoints)
    ? (a.waypoints as Record<string, unknown>[]).map((w, i) => ({
        name: String(w.name ?? ''),
        location: Array.isArray(w.location) && w.location.length >= 2 ? [Number(w.location[0]), Number(w.location[1])] : [q.points[i]?.[1], q.points[i]?.[0]],
        distance: Number(w.distance ?? 0),
      }))
    : q.points.map(([lat, lng]) => ({ name: '', location: [lng, lat], distance: 0 }));
  return { code: 'Ok', routes: outRoutes, waypoints };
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
