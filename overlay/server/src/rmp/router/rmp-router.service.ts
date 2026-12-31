// RMP (P7): the routing proxy behind /api/rmp/osrm. One Valhalla on the LAN (RMP_ROUTER_URL), asked on behalf of a
// signed-in user, with per-user allowance, a short memory of answers, a timeout, and errors in the shape the planner
// already turns into "router unreachable or busy" / "no road" on its chips.
import { Inject, Injectable, Optional } from '@nestjs/common';
import { RateLimitService } from '../../nest/common/rate-limit.service';
import { chunkQuestion, fromValhallaError, fromValhallaRoute, parseOsrmQuestion, stitchAnswers, toValhallaRoute, type OsrmQuestion } from './translate';

/** Questions one user may put a minute: a day of twenty legs routed twice over fits. */
const QUESTIONS_PER_MINUTE = 120;
/** Valhalla answers a 500 km leg in well under a second; a question past this is answered 504 and not repeated. */
const TIMEOUT_MS = 10_000;
/** Answers are kept a while: the planner re-asks the same legs on every redraw. */
const CACHE_MS = 15 * 60_000;
const CACHE_MAX = 2000;

export interface RmpRouteAnswer { status: number; body: Record<string, unknown>; retryAfter?: number; cached?: boolean }
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** Injection tokens for what the service reaches outside itself, so Nest has a token for each constructor argument
 *  (a type-only parameter such as `Fetcher` or `NodeJS.ProcessEnv` has none and broke the boot: "can't resolve
 *  dependencies of the RmpRouterService (RateLimitService, ?, Object)"). The module provides both; tests pass their own. */
export const RMP_ROUTER_FETCH = Symbol('RMP_ROUTER_FETCH');
export const RMP_ROUTER_ENV = Symbol('RMP_ROUTER_ENV');

@Injectable()
export class RmpRouterService {
  private readonly cache = new Map<string, { at: number; body: Record<string, unknown> }>();
  private readonly fetcher: Fetcher;
  private readonly env: NodeJS.ProcessEnv;
  constructor(
    private readonly rateLimit: RateLimitService,
    @Optional() @Inject(RMP_ROUTER_FETCH) fetcher?: Fetcher | null,
    @Optional() @Inject(RMP_ROUTER_ENV) env?: NodeJS.ProcessEnv | null,
  ) {
    this.fetcher = fetcher ?? ((u, i) => fetch(u, i));
    this.env = env ?? process.env;
  }

  /** The Valhalla base URL, or null when the image runs without a router of its own (the planner then asks public OSRM). */
  baseUrl(): string | null {
    const v = String(this.env.RMP_ROUTER_URL ?? '').trim().replace(/\/+$/, '');
    return /^https?:\/\//.test(v) ? v : null;
  }

  /** Whether the router can be reached right now (GET /status). */
  async status(): Promise<RmpRouteAnswer> {
    const base = this.baseUrl();
    if (!base) return { status: 404, body: { code: 'NoRouter', message: 'RMP_ROUTER_URL is not set' } };
    try {
      const r = await this.fetcher(`${base}/status`, { method: 'GET', signal: AbortSignal.timeout(4000) });
      return r.ok ? { status: 200, body: { ok: true, router: 'valhalla' } } : { status: 503, body: { code: 'RouterUnavailable', message: `Valhalla answered ${r.status}` }, retryAfter: 30 };
    } catch (e) {
      return { status: 503, body: { code: 'RouterUnavailable', message: `Valhalla unreachable: ${(e as Error).message}` }, retryAfter: 30 };
    }
  }

  /** An OSRM-shaped route question, answered from Valhalla in OSRM's shape. */
  async route(userId: number, profile: string, coords: string, query: Record<string, unknown>): Promise<RmpRouteAnswer> {
    const base = this.baseUrl();
    if (!base) return { status: 404, body: { code: 'NoRouter', message: 'RMP_ROUTER_URL is not set' } };
    const q = parseOsrmQuestion(profile, coords, query);
    if (!q) return { status: 400, body: { code: 'InvalidQuery', message: 'Expected /route/v1/<driving|foot|bike>/<lng,lat;lng,lat…>' } };
    const key = `${q.profile}|${q.overview}|${q.geometries}|${q.points.map((p) => p.join(',')).join(';')}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return { status: 200, body: hit.body, cached: true };
    if (!(await this.rateLimit.check('rmp-router', String(userId), QUESTIONS_PER_MINUTE, 60_000, Date.now()))) {
      return { status: 429, body: { code: 'TooManyRequests', message: 'Too many route questions this minute' }, retryAfter: 30 };
    }
    // Over Valhalla's location limit the question goes in overlapping chunks, stitched into one answer (P7 R1, Opus 5).
    const chunks = chunkQuestion(q);
    if (chunks.length === 1) return this.ask(base, q, key);
    const parts: Record<string, unknown>[] = [];
    for (const c of chunks) {
      const a = await this.ask(base, c, `${c.profile}|${c.overview}|${c.geometries}|${c.points.map((p) => p.join(',')).join(';')}`);
      if (a.status !== 200) return a;
      parts.push(a.body);
    }
    const body = stitchAnswers(parts, q);
    // A bad join is a provider failure, just like an unusable single answer.
    if (body.code === 'RouterUnavailable') return { status: 503, body, retryAfter: 30 };
    if (body.code === 'Ok') this.remember(key, body);
    return { status: 200, body };
  }

  private remember(key: string, body: Record<string, unknown>): void {
    if (this.cache.size >= CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
    this.cache.set(key, { at: Date.now(), body });
  }

  private async ask(base: string, q: OsrmQuestion, key: string): Promise<RmpRouteAnswer> {
    let r: Response;
    try {
      r = await this.fetcher(`${base}/route`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(toValhallaRoute(q)), signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      const timedOut = (e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError';
      return { status: timedOut ? 504 : 503, body: { code: 'RouterUnavailable', message: timedOut ? 'The router did not answer in time' : `Valhalla unreachable: ${(e as Error).message}` }, retryAfter: 30 };
    }
    let body: unknown = null;
    try { body = await r.json(); } catch { body = null; }
    if (!r.ok) return { ...fromValhallaError(r.status, body), ...(r.status >= 500 ? { retryAfter: 30 } : {}) };
    const answer = fromValhallaRoute(body, q);
    // A 200 whose body is not a route answer (HTML, empty, another service) is the router being unavailable, not "no
    // road": the planner draws an estimate and says so (P7 R1, Sol 8).
    if (answer.code === 'RouterUnavailable') return { status: 503, body: answer, retryAfter: 30 };
    if (answer.code === 'Ok') this.remember(key, answer);
    return { status: 200, body: answer };
  }
}
