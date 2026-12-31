// RMP: one request at a time to the public OSRM router. It allows about one request a second and
// answers 429 above that; the route overview of a rally plan asks for dozens of legs at once, so
// most days came back as straight lines and "0 mi" (Panel FT round 2). Requests to a self-hosted
// router (Settings → routing base URL) are not held back.
const PUBLIC_HOSTS = ['routing.openstreetmap.de', 'router.project-osrm.org']
const GAP_MS = 1100

let chain: Promise<unknown> = Promise.resolve()
let last = 0

const wait = (ms: number, signal?: AbortSignal | null) => new Promise<void>((resolve) => {
  if (ms <= 0 || signal?.aborted) return resolve()
  const t = setTimeout(resolve, ms)
  signal?.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
})

// A route answer for the same legs doesn't change: keep the public router's answers in this browser, so a reload or
// another day's view draws its roads at once instead of straight lines for 5–16 s (P5 R1, Fable F-7, Sol, Opus F11).
const CACHE_KEY = 'rmp:route-cache:v1'
const CACHE_MAX = 200
type Cache = { order: string[]; body: Record<string, string> }
const readCache = (): Cache => { try { const c = JSON.parse(localStorage.getItem(CACHE_KEY) || ''); return c && Array.isArray(c.order) ? c : { order: [], body: {} } } catch { return { order: [], body: {} } } }
const writeCache = (c: Cache) => {
  for (let tries = 0; tries < 4; tries++) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); return } catch {
      const drop = c.order.splice(0, Math.max(1, Math.floor(c.order.length / 2)))
      for (const k of drop) delete c.body[k]
    }
  }
}
export function rmpCachedRoute(url: string): string | null { return readCache().body[url] ?? null }
function rememberRoute(url: string, text: string) {
  const c = readCache()
  if (!c.body[url]) c.order.push(url)
  c.body[url] = text
  while (c.order.length > CACHE_MAX) delete c.body[c.order.shift() as string]
  writeCache(c)
}

export function rmpGatedFetch(url: string, init?: RequestInit): Promise<Response> {
  let host = ''
  try { host = new URL(url).host } catch { /* relative URL: not a public host */ }
  if (!PUBLIC_HOSTS.includes(host)) return fetch(url, init)
  const hit = (init?.method ?? 'GET') === 'GET' ? rmpCachedRoute(url) : null
  if (hit) return Promise.resolve(new Response(hit, { status: 200, headers: { 'Content-Type': 'application/json' } }))
  const run = chain.then(async () => {
    // A second surface may have queued the same drive before the first completed.
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const arrived = (init?.method ?? 'GET') === 'GET' ? rmpCachedRoute(url) : null
    if (arrived) return new Response(arrived, { status: 200, headers: { 'Content-Type': 'application/json' } })
    await wait(last + GAP_MS - Date.now(), init?.signal)
    last = Date.now()
    const res = await fetch(url, init)
    if (res.ok && (init?.method ?? 'GET') === 'GET') {
      try { const text = await res.clone().text(); if (/"code"\s*:\s*"Ok"/.test(text)) rememberRoute(url, text) } catch { /* the cache is an addition */ }
    }
    return res
  })
  chain = run.catch(() => undefined)
  return run
}
