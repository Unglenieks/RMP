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

export function rmpGatedFetch(url: string, init?: RequestInit): Promise<Response> {
  let host = ''
  try { host = new URL(url).host } catch { /* relative URL: not a public host */ }
  if (!PUBLIC_HOSTS.includes(host)) return fetch(url, init)
  const run = chain.then(async () => {
    await wait(last + GAP_MS - Date.now(), init?.signal)
    last = Date.now()
    return fetch(url, init)
  })
  chain = run.catch(() => undefined)
  return run
}
