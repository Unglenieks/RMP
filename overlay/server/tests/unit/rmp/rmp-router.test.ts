// RMP (P7): the routing proxy's translation, with fixture Valhalla answers and no live router.
import { describe, expect, it } from 'vitest';
import { CHUNK_LOCATIONS, chunkQuestion, decodePolyline, decodePolyline6, encodePolyline, fromValhallaError, fromValhallaRoute, parseOsrmQuestion, stitchAnswers, toValhallaRoute } from '../../../src/rmp/router/translate';
import { RMP_ROUTER_ENV, RMP_ROUTER_FETCH, RmpRouterService } from '../../../src/rmp/router/rmp-router.service';
import { RateLimitService } from '../../../src/nest/common/rate-limit.service';
import { RmpRouterModule } from '../../../src/rmp/router/rmp-router.module';
import { RmpRouterController } from '../../../src/rmp/router/rmp-router.controller';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../../src/nest/app.module';
import { JwtAuthGuard } from '../../../src/nest/auth-core/jwt-auth.guard';

const coords = '-122.6,45.59;-122.82,45.86';
const query = { overview: 'full', geometries: 'geojson', annotations: 'distance,duration' };

describe('OSRM question → Valhalla', () => {
  it('parses the planner\'s path and query', () => {
    const q = parseOsrmQuestion('driving', coords, query)!;
    expect(q.points).toEqual([[45.59, -122.6], [45.86, -122.82]]);
    expect(q.overview).toBe('full'); expect(q.geometries).toBe('geojson');
    expect(toValhallaRoute(q)).toMatchObject({ costing: 'auto', format: 'osrm', shape_format: 'geojson', locations: [{ lat: 45.59, lon: -122.6, type: 'break' }, { lat: 45.86, lon: -122.82, type: 'break' }] });
    expect(toValhallaRoute(parseOsrmQuestion('foot', coords, {})!).costing).toBe('pedestrian');
    expect(toValhallaRoute(parseOsrmQuestion('bike', coords, {})!).costing).toBe('bicycle');
  });
  it('refuses what is not a route question', () => {
    expect(parseOsrmQuestion('transit', coords, {})).toBeNull();
    expect(parseOsrmQuestion('driving', '-122.6,45.59', {})).toBeNull();
    expect(parseOsrmQuestion('driving', 'x;y', {})).toBeNull();
    expect(parseOsrmQuestion('driving', '-200,45;-122,45', {})).toBeNull();
  });
});

describe('Valhalla answer → OSRM shape', () => {
  const q = parseOsrmQuestion('driving', coords, query)!;
  it('passes a GeoJSON answer through with metres, seconds and snapped waypoints', () => {
    const fixture = { code: 'Ok', routes: [{ distance: 39400, duration: 2820, geometry: { type: 'LineString', coordinates: [[-122.6, 45.59], [-122.7, 45.7], [-122.82, 45.86]] }, legs: [{ distance: 39400, duration: 2820, summary: 'US-30', steps: [] }] }], waypoints: [{ name: 'Airport Way', location: [-122.6001, 45.5901], distance: 3.2 }, { name: 'US-30', location: [-122.82, 45.86], distance: 0 }] };
    const out = fromValhallaRoute(fixture, q) as { code: string; routes: { legs: { distance: number }[]; geometry: { coordinates: number[][] } }[]; waypoints: { location: number[] }[] };
    expect(out.code).toBe('Ok');
    expect(out.routes[0].legs[0].distance).toBe(39400);
    expect(out.routes[0].geometry.coordinates).toHaveLength(3);
    expect(out.waypoints[0].location).toEqual([-122.6001, 45.5901]);
  });
  it('decodes a polyline6 geometry into GeoJSON when the planner asked for GeoJSON', () => {
    // The two-point line (45.59, -122.6) → (45.86, -122.82), precision 6.
    const encoded = encode([[45.59, -122.6], [45.86, -122.82]]);
    expect(decodePolyline6(encoded).map(([lng, lat]) => [Number(lat.toFixed(5)), Number(lng.toFixed(5))])).toEqual([[45.59, -122.6], [45.86, -122.82]]);
    const out = fromValhallaRoute({ code: 'Ok', routes: [{ distance: 1, duration: 1, geometry: encoded, legs: [{ distance: 1, duration: 1 }] }] }, q) as { routes: { geometry: { type: string; coordinates: number[][] } }[]; waypoints: { location: number[] }[] };
    expect(out.routes[0].geometry.type).toBe('LineString');
    expect(out.routes[0].geometry.coordinates).toHaveLength(2);
    expect(out.waypoints.map((w) => w.location)).toEqual([[-122.6, 45.59], [-122.82, 45.86]]); // no snapping reported: the asked points
  });
  it('a body that is not a route answer is RouterUnavailable, never NoRoute (P7 R1, Sol 8)', () => {
    expect(fromValhallaRoute(null, q)).toMatchObject({ code: 'RouterUnavailable' });
    expect(fromValhallaRoute('<html>502 Bad Gateway</html>', q)).toMatchObject({ code: 'RouterUnavailable' });
    expect(fromValhallaRoute({ hello: 'world' }, q)).toMatchObject({ code: 'RouterUnavailable' });
    expect(fromValhallaRoute({ code: 'NoRoute', message: 'No path' }, q)).toMatchObject({ code: 'NoRoute' });
  });
  it('an Ok with no routes is RouterUnavailable (P9, Sol 2); Valhalla\'s "no path" 400 is NoRoute; a refusal is RouterUnavailable', () => {
    // P9 (Sol 2): an Ok with no routes is no answer; Valhalla's own no-road answer stays NoRoute.
    const line = { type: 'LineString', coordinates: [[-122.6, 45.59], [-122.82, 45.86]] };
    expect(fromValhallaRoute({ code: 'Ok', routes: [] }, q)).toMatchObject({ code: 'RouterUnavailable' });
    expect(fromValhallaRoute({ code: 'NoRoute' }, q)).toMatchObject({ code: 'NoRoute' });
    // A geometry object that is not a LineString, and a null waypoint beside a good route.
    expect(fromValhallaRoute({ code: 'Ok', routes: [{ distance: 1, duration: 1, legs: [{ distance: 1, duration: 1 }], geometry: { type: 'Polygon', coordinates: line.coordinates } }] }, q)).toMatchObject({ code: 'RouterUnavailable' });
    const withNull = fromValhallaRoute({ code: 'Ok', routes: [{ distance: 1, duration: 1, legs: [{ distance: 1, duration: 1 }], geometry: line }], waypoints: [null, { location: [-122.82, 45.86] }] }, q) as { code: string; waypoints: { location: number[] }[] };
    expect(withNull.code).toBe('Ok');
    expect(withNull.waypoints.map((w) => w.location)).toEqual([[-122.6, 45.59], [-122.82, 45.86]]);
    expect(fromValhallaError(400, { error_code: 442, error: 'No path could be found for input' })).toMatchObject({ status: 200, body: { code: 'NoRoute' } });
    expect(fromValhallaError(400, { error_code: 120, error: 'Insufficient locations' })).toMatchObject({ status: 400, body: { code: 'InvalidQuery' } });
    expect(fromValhallaError(503, {})).toMatchObject({ status: 503, body: { code: 'RouterUnavailable' } });
  });
});

describe('a question over the location limit', () => {
  const pts: [number, number][] = Array.from({ length: 30 }, (_, i) => [45 + i * 0.01, -122 - i * 0.01]);
  const big = parseOsrmQuestion('driving', pts.map(([la, ln]) => `${ln},${la}`).join(';'), query)!;
  it('is cut into overlapping chunks of at most CHUNK_LOCATIONS points', () => {
    const chunks = chunkQuestion(big);
    expect(chunks.map((c) => c.points.length)).toEqual([20, 11]);
    expect(chunks[1].points[0]).toEqual(chunks[0].points[19]); // the junction point is in both
    expect(chunks.flatMap((c, i) => (i === 0 ? c.points : c.points.slice(1)))).toEqual(pts);
    expect(chunkQuestion(parseOsrmQuestion('driving', coords, query)!)).toHaveLength(1);
    expect(CHUNK_LOCATIONS).toBe(20);
  });
  it('30 points: the service asks Valhalla twice and answers one route with 29 legs, a joined line and 30 waypoints', async () => {
    const asked: { locations: { lat: number; lon: number }[] }[] = [];
    const svc = new RmpRouterService(new RateLimitService(), async (_url, init) => {
      const body = JSON.parse(String(init.body)) as { locations: { lat: number; lon: number }[] };
      asked.push(body);
      const locs = body.locations;
      return new Response(JSON.stringify({ code: 'Ok', routes: [{ distance: 1000 * (locs.length - 1), duration: 60 * (locs.length - 1), geometry: { type: 'LineString', coordinates: locs.map((l) => [l.lon, l.lat]) }, legs: locs.slice(1).map(() => ({ distance: 1000, duration: 60 })) }], waypoints: locs.map((l) => ({ name: '', location: [l.lon, l.lat], distance: 0 })) }), { status: 200, headers: { 'content-type': 'application/json' } });
    }, { RMP_ROUTER_URL: 'http://10.33.0.71:8002' } as NodeJS.ProcessEnv);
    const a = await svc.route(1, 'driving', pts.map(([la, ln]) => `${ln},${la}`).join(';'), query);
    expect(a.status).toBe(200);
    expect(asked.map((b) => b.locations.length)).toEqual([20, 11]);
    const body = a.body as { code: string; routes: { distance: number; duration: number; legs: unknown[]; geometry: { coordinates: number[][] } }[]; waypoints: unknown[] };
    expect(body.code).toBe('Ok');
    expect(body.routes[0].legs).toHaveLength(29);
    expect(body.routes[0].distance).toBe(29000);
    expect(body.routes[0].duration).toBe(29 * 60);
    expect(body.routes[0].geometry.coordinates).toHaveLength(30);
    expect(body.routes[0].geometry.coordinates[19]).toEqual([pts[19][1], pts[19][0]]);
    expect(body.waypoints).toHaveLength(30);
    // Asked again, both chunks come from memory.
    const b = await svc.route(1, 'driving', pts.map(([la, ln]) => `${ln},${la}`).join(';'), query);
    expect(b.status).toBe(200); expect(asked).toHaveLength(2);
  });
  it('a chunk that fails fails the question the same way', async () => {
    let n = 0;
    const svc = new RmpRouterService(new RateLimitService(), async () => { n++; return new Response('<html>Bad Gateway</html>', { status: 200, headers: { 'content-type': 'text/html' } }); }, { RMP_ROUTER_URL: 'http://10.33.0.71:8002' } as NodeJS.ProcessEnv);
    const a = await svc.route(1, 'driving', pts.map(([la, ln]) => `${ln},${la}`).join(';'), query);
    expect(a).toMatchObject({ status: 503, body: { code: 'RouterUnavailable' } });
    expect(n).toBe(1);
  });
  it('stitchAnswers joins the geometry at the junction once', () => {
    const part = (c: number[][]) => ({ code: 'Ok', routes: [{ distance: 1, duration: 1, geometry: { type: 'LineString', coordinates: c }, legs: [{ distance: 1, duration: 1 }] }], waypoints: c.map((x) => ({ location: x })) });
    const out = stitchAnswers([part([[0, 0], [1, 1]]), part([[1, 1], [2, 2]])], big) as { routes: { geometry: { coordinates: number[][] }; legs: unknown[] }[]; waypoints: unknown[] };
    expect(out.routes[0].geometry.coordinates).toEqual([[0, 0], [1, 1], [2, 2]]);
    expect(out.routes[0].legs).toHaveLength(2); expect(out.waypoints).toHaveLength(3);
  });
  // P7 R2 (Astra 3, Opus 6, Neon 5): an encoded line's deltas start again in each chunk, so the chunks are decoded, joined at
  // the junction once and encoded again once, at the precision the caller asked for.
  it('stitchAnswers joins encoded chunks by their points, at the precision asked for', () => {
    const a: [number, number][] = [[-122.6, 45.59], [-122.7, 45.7]], b: [number, number][] = [[-122.7, 45.7], [-122.82, 45.86]];
    for (const [geometries, precision] of [['polyline6', 6], ['polyline', 5]] as const) {
      const q = { ...big, geometries };
      const part = (c: [number, number][]) => ({ code: 'Ok', routes: [{ distance: 1, duration: 1, geometry: encodePolyline(c, precision), legs: [{ distance: 1, duration: 1 }] }], waypoints: c.map((x) => ({ location: x })) });
      const out = stitchAnswers([part(a), part(b)], q) as { routes: { geometry: string }[] };
      expect(typeof out.routes[0].geometry).toBe('string');
      expect(decodePolyline(out.routes[0].geometry, precision)).toEqual([a[0], a[1], b[1]]);
    }
    // The fixture encoder of this file and the translator agree (precision 6).
    expect(encodePolyline([[-122.6, 45.59], [-122.82, 45.86]], 6)).toBe(encode([[45.59, -122.6], [45.86, -122.82]]));
  });
  // P8 R1 (Sol 6): a 200 "Ok" whose route is not a route is the router failing: unavailable, never a zero-mile drive.
  it('an Ok answer with an empty route, missing legs or no line is RouterUnavailable', () => {
    const q = parseOsrmQuestion('driving', '-122.6,45.59;-122.82,45.86', { overview: 'full', geometries: 'geojson' })!;
    const line = { type: 'LineString', coordinates: [[-122.6, 45.59], [-122.82, 45.86]] };
    for (const routes of [[{}], [{ distance: 1, duration: 1, legs: [], geometry: line }], [{ distance: 1, duration: 1, legs: [{ distance: 'x', duration: 1 }], geometry: line }], [{ distance: 1, duration: 1, legs: [{ distance: 1, duration: 1 }] }]]) {
      expect(fromValhallaRoute({ code: 'Ok', routes }, q)).toMatchObject({ code: 'RouterUnavailable' });
    }
    expect(fromValhallaRoute({ code: 'Ok', routes: [{ distance: 1, duration: 1, legs: [{ distance: 1, duration: 1 }], geometry: line }] }, q)).toMatchObject({ code: 'Ok' });
    // P9 (Sol 2): an Ok with no routes is no answer; Valhalla's own no-road answer stays NoRoute.
    expect(fromValhallaRoute({ code: 'Ok', routes: [] }, q)).toMatchObject({ code: 'RouterUnavailable' });
    expect(fromValhallaRoute({ code: 'NoRoute' }, q)).toMatchObject({ code: 'NoRoute' });
    // A geometry object that is not a LineString, and a null waypoint beside a good route.
    expect(fromValhallaRoute({ code: 'Ok', routes: [{ distance: 1, duration: 1, legs: [{ distance: 1, duration: 1 }], geometry: { type: 'Polygon', coordinates: line.coordinates } }] }, q)).toMatchObject({ code: 'RouterUnavailable' });
    const withNull = fromValhallaRoute({ code: 'Ok', routes: [{ distance: 1, duration: 1, legs: [{ distance: 1, duration: 1 }], geometry: line }], waypoints: [null, { location: [-122.82, 45.86] }] }, q) as { code: string; waypoints: { location: number[] }[] };
    expect(withNull.code).toBe('Ok');
    expect(withNull.waypoints.map((w) => w.location)).toEqual([[-122.6, 45.59], [-122.82, 45.86]]);
    // P8 R2 (Sol 6): a null member, an encoded line of one point ("??"), coordinates that are not pairs.
    const leg = [{ distance: 100, duration: 20 }];
    expect(fromValhallaRoute({ code: 'Ok', routes: [null] }, q)).toMatchObject({ code: 'RouterUnavailable' });
    expect(fromValhallaRoute({ code: 'Ok', routes: [{ distance: 100, duration: 20, legs: leg, geometry: '??' }] }, q)).toMatchObject({ code: 'RouterUnavailable' });
    expect(fromValhallaRoute({ code: 'Ok', routes: [{ distance: 100, duration: 20, legs: leg, geometry: { coordinates: [{}, {}] } }] }, q)).toMatchObject({ code: 'RouterUnavailable' });
  });
  it('an OSRM "polyline" answer is precision 5, re-encoded from Valhalla\'s precision 6', () => {
    const pts: [number, number][] = [[-122.6, 45.59], [-122.82, 45.86]];
    const q = parseOsrmQuestion('driving', '-122.6,45.59;-122.82,45.86', { overview: 'full', geometries: 'polyline' })!;
    const out = fromValhallaRoute({ code: 'Ok', routes: [{ distance: 1, duration: 1, geometry: encodePolyline(pts, 6), legs: [{ distance: 1, duration: 1 }] }] }, q) as { routes: { geometry: string }[] };
    expect(decodePolyline(out.routes[0].geometry, 5)).toEqual(pts);
    const q6 = { ...q, geometries: 'polyline6' as const };
    expect((fromValhallaRoute({ code: 'Ok', routes: [{ distance: 1, duration: 1, geometry: encodePolyline(pts, 6), legs: [{ distance: 1, duration: 1 }] }] }, q6) as { routes: { geometry: string }[] }).routes[0].geometry).toBe(encodePolyline(pts, 6));
  });
});

describe('the proxy service', () => {
  const ok = { code: 'Ok', routes: [{ distance: 39400, duration: 2820, geometry: { type: 'LineString', coordinates: [[-122.6, 45.59], [-122.82, 45.86]] }, legs: [{ distance: 39400, duration: 2820 }] }], waypoints: [] };
  const fetcher = (answer: () => Response) => { const calls: string[] = []; return { calls, f: async (url: string) => { calls.push(url); return answer(); } }; };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  it('is off without RMP_ROUTER_URL', async () => {
    const svc = new RmpRouterService(new RateLimitService(), async () => json(200, ok), {} as NodeJS.ProcessEnv);
    expect(svc.baseUrl()).toBeNull();
    expect((await svc.route(1, 'driving', coords, query)).status).toBe(404);
  });
  it('asks Valhalla once per question and answers the second from memory', async () => {
    const { calls, f } = fetcher(() => json(200, ok));
    const svc = new RmpRouterService(new RateLimitService(), f, { RMP_ROUTER_URL: 'http://10.33.0.71:8002/' } as NodeJS.ProcessEnv);
    const a = await svc.route(1, 'driving', coords, query);
    expect(a.status).toBe(200); expect((a.body as { code: string }).code).toBe('Ok');
    expect(calls).toEqual(['http://10.33.0.71:8002/route']);
    const b = await svc.route(1, 'driving', coords, query);
    expect(b.cached).toBe(true); expect(calls).toHaveLength(1);
  });
  // P9 (Sol 2): malformed successes are a 503 and never enter the cache: asked again, the router is asked again.
  it('answers a malformed success 503 and does not cache it', async () => {
    for (const body of [{ code: 'Ok', routes: [] }, { code: 'Ok', routes: [null] }, { code: 'Ok', routes: [{ ...ok.routes[0], geometry: { type: 'Polygon', coordinates: ok.routes[0].geometry.coordinates } }] }]) {
      const { calls, f } = fetcher(() => json(200, body));
      const svc = new RmpRouterService(new RateLimitService(), f, { RMP_ROUTER_URL: 'http://10.33.0.71:8002/' } as NodeJS.ProcessEnv);
      expect(await svc.route(1, 'driving', coords, query)).toMatchObject({ status: 503, body: { code: 'RouterUnavailable' } });
      const again = await svc.route(1, 'driving', coords, query);
      expect(again.status).toBe(503); expect(again.cached).toBeFalsy(); expect(calls).toHaveLength(2);
    }
  });
  it('maps an unreachable router to 503 with Retry-After, a slow one to 504, and a refusal to 503', async () => {
    const down = new RmpRouterService(new RateLimitService(), async () => { throw new TypeError('fetch failed'); }, { RMP_ROUTER_URL: 'http://10.33.0.71:8002' } as NodeJS.ProcessEnv);
    expect(await down.route(1, 'driving', coords, query)).toMatchObject({ status: 503, retryAfter: 30, body: { code: 'RouterUnavailable' } });
    const slow = new RmpRouterService(new RateLimitService(), async () => { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }, { RMP_ROUTER_URL: 'http://10.33.0.71:8002' } as NodeJS.ProcessEnv);
    expect((await slow.route(1, 'driving', coords, query)).status).toBe(504);
    const refused = new RmpRouterService(new RateLimitService(), async () => json(503, { error: 'busy' }), { RMP_ROUTER_URL: 'http://10.33.0.71:8002' } as NodeJS.ProcessEnv);
    expect(await refused.route(1, 'driving', coords, query)).toMatchObject({ status: 503, retryAfter: 30 });
    const html = new RmpRouterService(new RateLimitService(), async () => new Response('<html>Bad Gateway</html>', { status: 200, headers: { 'content-type': 'text/html' } }), { RMP_ROUTER_URL: 'http://10.33.0.71:8002' } as NodeJS.ProcessEnv);
    expect(await html.route(1, 'driving', coords, query)).toMatchObject({ status: 503, body: { code: 'RouterUnavailable' } }); // never "no road" (Sol 8)
    expect((await down.status()).status).toBe(503);
  });
  it('limits one user\'s questions a minute', async () => {
    const { f } = fetcher(() => json(200, ok));
    const svc = new RmpRouterService(new RateLimitService(), f, { RMP_ROUTER_URL: 'http://10.33.0.71:8002' } as NodeJS.ProcessEnv);
    let last = 200;
    for (let i = 0; i < 125; i++) last = (await svc.route(7, 'driving', `-122.${600 + i},45.59;-122.82,45.86`, query)).status;
    expect(last).toBe(429);
    expect((await svc.route(8, 'driving', coords, query)).status).toBe(200); // another user is not held back
  });
});

describe('the module as the app boots it', () => {
  // The image built from 4d27e31 did not boot: Nest had no token for the service's fetcher and env parameters. This
  // compiles the real module (imports as in app.module.ts) and resolves the controller, so boot-time DI is covered.
  it('compiles RmpRouterModule and resolves its controller and service', async () => {
    // The guard is TREK's and takes the ORM's EntityManager from the app's global MikroORM module; alone, the module
    // has no ORM, so the guard is stood in for here and resolved for real in the AppModule case below.
    const moduleRef = await Test.createTestingModule({ imports: [RmpRouterModule] }).overrideGuard(JwtAuthGuard).useValue({ canActivate: () => true }).compile();
    expect(moduleRef.get(RmpRouterController)).toBeInstanceOf(RmpRouterController);
    const svc = moduleRef.get(RmpRouterService);
    expect(svc).toBeInstanceOf(RmpRouterService);
    expect(typeof moduleRef.get(RMP_ROUTER_FETCH, { strict: false })).toBe('function');
    expect(moduleRef.get(RMP_ROUTER_ENV, { strict: false })).toBe(process.env);
    // Without RMP_ROUTER_URL in the real environment the proxy says so.
    if (!process.env.RMP_ROUTER_URL) expect(svc.baseUrl()).toBeNull();
    await moduleRef.close();
  });
  it('the module\'s service answers from an overridden fetcher and env', async () => {
    const ok = { code: 'Ok', routes: [{ distance: 1, duration: 1, geometry: { type: 'LineString', coordinates: [[-122.6, 45.59], [-122.82, 45.86]] }, legs: [{ distance: 1, duration: 1 }] }], waypoints: [] };
    const moduleRef = await Test.createTestingModule({ imports: [RmpRouterModule] })
      .overrideGuard(JwtAuthGuard).useValue({ canActivate: () => true })
      .overrideProvider(RMP_ROUTER_FETCH).useValue(async () => new Response(JSON.stringify(ok), { status: 200, headers: { 'content-type': 'application/json' } }))
      .overrideProvider(RMP_ROUTER_ENV).useValue({ RMP_ROUTER_URL: 'http://10.33.0.71:8002' })
      .compile();
    const svc = moduleRef.get(RmpRouterService);
    expect(svc.baseUrl()).toBe('http://10.33.0.71:8002');
    expect((await svc.route(1, 'driving', coords, query)).status).toBe(200);
    await moduleRef.close();
  });
  it('boots inside the whole AppModule, guard included, as the server does', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    expect(moduleRef.get(RmpRouterController)).toBeInstanceOf(RmpRouterController);
    expect(moduleRef.get(RmpRouterService)).toBeInstanceOf(RmpRouterService);
    await moduleRef.close();
  });
});

/** A tiny polyline6 encoder for the fixture (the mirror of decodePolyline6). */
function encode(points: [number, number][]): string {
  let out = '', plat = 0, plng = 0;
  const enc = (v: number) => { let s = ''; v = v < 0 ? ~(v << 1) : v << 1; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  for (const [lat, lng] of points) { const la = Math.round(lat * 1e6), ln = Math.round(lng * 1e6); out += enc(la - plat) + enc(ln - plng); plat = la; plng = ln; }
  return out;
}
