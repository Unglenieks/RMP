// RMP (P5 R1, Fable F-7): public router answers are kept in the browser; a repeat draws at once, without a request.
import { describe, expect, it, vi } from 'vitest'
import { rmpCachedRoute, rmpGatedFetch } from './routeGate'

describe('route cache', () => {
  it('answers a repeated public route from the cache', async () => {
    const url = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/-87.39,46.35;-87.4,46.5?overview=full'
    const body = '{"code":"Ok","routes":[{"distance":1000,"duration":60}]}'
    const f = vi.fn(async () => new Response(body, { status: 200 }))
    vi.stubGlobal('fetch', f)
    const a = await rmpGatedFetch(url)
    expect(await a.text()).toBe(body)
    expect(rmpCachedRoute(url)).toBe(body)
    const b = await rmpGatedFetch(url)
    expect(await b.text()).toBe(body)
    expect(f).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })
  it('coalesces successful concurrent overview and day requests', async () => {
    const url = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/4,5;6,7?overview=full'
    const f = vi.fn(async () => new Response('{"code":"Ok","routes":[{}]}'))
    vi.stubGlobal('fetch', f)
    try {
      const responses = await Promise.all([rmpGatedFetch(url),rmpGatedFetch(url)])
      expect(await responses[0].text()).toEqual(await responses[1].text())
      expect(f).toHaveBeenCalledTimes(1)
    } finally { vi.unstubAllGlobals() }
  })
  it('does not keep an error answer', async () => {
    const url = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/1,1;2,2'
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"code":"NoRoute"}', { status: 200 })))
    await rmpGatedFetch(url)
    expect(rmpCachedRoute(url)).toBeNull()
    vi.unstubAllGlobals()
  })
})
