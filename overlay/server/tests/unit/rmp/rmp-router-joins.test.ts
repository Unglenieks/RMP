// Local driving chunks. Real translator and service, synthetic fetch responses.
import { describe, expect, it } from 'vitest';
import { CHUNK_LOCATIONS, chunkQuestion, parseOsrmQuestion, stitchAnswers } from '../../../src/rmp/router/translate';
import { RmpRouterService } from '../../../src/rmp/router/rmp-router.service';
import { RateLimitService } from '../../../src/nest/common/rate-limit.service';

const coords = '-122.6,45.59;-122.82,45.86';
const query = { overview: 'full', geometries: 'geojson', annotations: 'distance,duration' };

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
    }, { RMP_ROUTER_URL: 'http://router.invalid' } as NodeJS.ProcessEnv);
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
    expect(a.body.rmpChunkCuts).toEqual([19]);
    // Asked again, both chunks come from memory.
    const b = await svc.route(1, 'driving', pts.map(([la, ln]) => `${ln},${la}`).join(';'), query);
    expect(b.status).toBe(200); expect(asked).toHaveLength(2);
  });
  it('reports inconsistent part ownership as unavailable even when the merged line has a loop', async () => {
    const stops = [...pts.slice(0,18), pts[18], pts[18], pts[20]];
    const route = stops.map(([lat,lng]) => [lng,lat].join(',')).join(';');
    for (const valid of [false,true]) {
      let calls = 0;
      const svc = new RmpRouterService(new RateLimitService(), async (_url, init) => {
        const body = JSON.parse(String(init.body)) as { locations: { lat: number; lon: number }[] };
        const pins = body.locations.map(p => [p.lon,p.lat]);
        const left = calls++ === 0;
        const loop = [pts[19][1],pts[19][0]];
        // In both cases the joined tail is A,A,B,A,C and all legs are
        // positive. Only a loop in the first part can pay for its A to A.
        const line = left
          ? valid ? [...pins,loop,pins[pins.length-1]] : pins
          : valid ? pins : [pins[0],loop,...pins];
        const metrics = { distance: 1200, duration: 90 };
        return new Response(JSON.stringify({ code: 'Ok',
          routes: [{ distance: (pins.length-1)*1200, duration: (pins.length-1)*90,
            geometry: { type: 'LineString', coordinates: line }, legs: pins.slice(1).map(() => metrics) }],
          waypoints: pins.map(location => ({ location })) }));
      }, { RMP_ROUTER_URL: 'http://router.invalid' } as NodeJS.ProcessEnv);
      const result = await svc.route(1,'driving',route,query);
      expect(calls).toBe(2);
      expect(result).toMatchObject(valid
        ? { status: 200, body: { code: 'Ok', rmpChunkCuts: [21] } }
        : { status: 503, body: { code: 'RouterUnavailable' }, retryAfter: 30 });
    }
  });
  it('a chunk that fails fails the question the same way', async () => {
    let n = 0;
    const svc = new RmpRouterService(new RateLimitService(), async () => { n++; return new Response('<html>Bad Gateway</html>', { status: 200, headers: { 'content-type': 'text/html' } }); }, { RMP_ROUTER_URL: 'http://router.invalid' } as NodeJS.ProcessEnv);
    const a = await svc.route(1, 'driving', pts.map(([la, ln]) => `${ln},${la}`).join(';'), query);
    expect(a).toMatchObject({ status: 503, body: { code: 'RouterUnavailable' } });
    expect(n).toBe(1);
  });
  it('stitchAnswers joins the geometry at the junction once', () => {
    const part = (c: number[][]) => ({ code: 'Ok', routes: [{ distance: 1, duration: 1, geometry: { type: 'LineString', coordinates: c }, legs: [{ distance: 1, duration: 1 }] }], waypoints: c.map((x) => ({ location: x })) });
    const pair = [part([[0, 0], [1, 1]]), part([[1, 1], [2, 2]])];
    expect(stitchAnswers(pair, big).code).toBe('RouterUnavailable');
    const out = stitchAnswers(pair, parseOsrmQuestion('driving', '0,0;1,1;2,2', query)!) as { routes: { geometry: { coordinates: number[][] }; legs: unknown[] }[]; waypoints: unknown[] };
    expect(out.routes[0].geometry.coordinates).toEqual([[0, 0], [1, 1], [2, 2]]);
    expect(out.routes[0].legs).toHaveLength(2); expect(out.waypoints).toHaveLength(3);
  });
  it('checks the final co-located pair before caching a long day', async () => {
    const stops = [...pts.slice(0,20),pts[19]];
    const request = stops.map(([lat,lng]) => [lng,lat].join(',')).join(';');
    for (const loop of [true,false]) {
      let calls = 0;
      const service = new RmpRouterService(new RateLimitService(), async (_url,init) => {
        const {locations} = JSON.parse(String(init.body)) as { locations: { lat:number; lon:number }[] };
        const first = locations.length === 20;
        const pins = locations.map(({lat,lon}) => [lon,lat]);
        const line = first || !loop ? pins : [pins[0],[pts[20][1],pts[20][0]],pins[1]];
        const leg = first ? {distance:120,duration:10} : {distance:0,duration:0};
        calls++;
        return new Response(JSON.stringify({code:'Ok',waypoints:pins.map(location=>({location})),
          routes:[{distance:(pins.length-1)*leg.distance,duration:(pins.length-1)*leg.duration,
            legs:pins.slice(1).map(()=>leg),geometry:{type:'LineString',coordinates:line}}]}));
      }, {RMP_ROUTER_URL:'http://router.invalid'} as NodeJS.ProcessEnv);
      const answer = await service.route(1,'driving',request,query);
      expect(calls).toBe(2);
      if (loop) {
        expect(answer).toMatchObject({status:503,body:{code:'RouterUnavailable'},retryAfter:30});
        expect(answer.body).not.toHaveProperty('routes');
      } else {
        expect(answer).toMatchObject({status:200,body:{code:'Ok',rmpChunkCuts:[19],
          routes:[{distance:2280,duration:190}]}});
        const again = await service.route(1,'driving',request,query);
        expect(again).toMatchObject({cached:true,body:answer.body});
        expect(calls).toBe(2);
      }
    }
  });
});
