// RMP (P7): the routing proxy's translation, with fixture Valhalla answers and no live router.
import { describe, expect, it } from 'vitest';
import { decodePolyline6, fromValhallaError, fromValhallaRoute, parseOsrmQuestion, toValhallaRoute } from '../../../src/rmp/router/translate';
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
  it('an empty answer is NoRoute; Valhalla\'s "no path" 400 is NoRoute too; a refusal is RouterUnavailable', () => {
    expect(fromValhallaRoute({ code: 'Ok', routes: [] }, q)).toMatchObject({ code: 'NoRoute' });
    expect(fromValhallaError(400, { error_code: 442, error: 'No path could be found for input' })).toMatchObject({ status: 200, body: { code: 'NoRoute' } });
    expect(fromValhallaError(400, { error_code: 120, error: 'Insufficient locations' })).toMatchObject({ status: 400, body: { code: 'InvalidQuery' } });
    expect(fromValhallaError(503, {})).toMatchObject({ status: 503, body: { code: 'RouterUnavailable' } });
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
  it('maps an unreachable router to 503 with Retry-After, a slow one to 504, and a refusal to 503', async () => {
    const down = new RmpRouterService(new RateLimitService(), async () => { throw new TypeError('fetch failed'); }, { RMP_ROUTER_URL: 'http://10.33.0.71:8002' } as NodeJS.ProcessEnv);
    expect(await down.route(1, 'driving', coords, query)).toMatchObject({ status: 503, retryAfter: 30, body: { code: 'RouterUnavailable' } });
    const slow = new RmpRouterService(new RateLimitService(), async () => { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }, { RMP_ROUTER_URL: 'http://10.33.0.71:8002' } as NodeJS.ProcessEnv);
    expect((await slow.route(1, 'driving', coords, query)).status).toBe(504);
    const refused = new RmpRouterService(new RateLimitService(), async () => json(503, { error: 'busy' }), { RMP_ROUTER_URL: 'http://10.33.0.71:8002' } as NodeJS.ProcessEnv);
    expect(await refused.route(1, 'driving', coords, query)).toMatchObject({ status: 503, retryAfter: 30 });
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
