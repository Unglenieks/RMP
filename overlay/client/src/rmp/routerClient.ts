// RMP: the self-hosted router (P7). When the server advertises its routing proxy (app-config `rmp_router`), the browser
// routes through `/api/rmp/osrm/...` on this origin, which the server answers from the LAN Valhalla (RMP_ROUTER_URL) in
// OSRM's shape, so RouteCalculator's parsing is unchanged and no third-party router is asked. Without it the public OSRM
// hosts are used as before, so the image runs without a router of its own.
let advertised: boolean | null = null

/** Remember what the server said about its router (read once from /api/auth/app-config by whoever loads it). */
export function rmpSetRouterAdvertised(on: boolean | null | undefined): void {
  advertised = !!on
}

/** Whether the server's routing proxy is on. Unknown (config not loaded yet) counts as off. */
export const rmpRouterEnabled = (): boolean => advertised === true

const PROXY_BASE = '/api/rmp/osrm'
const PROFILE_PATH: Record<'driving' | 'walking' | 'cycling', string> = { driving: 'driving', walking: 'foot', cycling: 'bike' }

/** The OSRM-shaped route base for a profile on the server's proxy (`<base>/route/v1/<profile>`), or null when off. */
export function rmpRouterBase(profile: 'driving' | 'walking' | 'cycling'): string | null {
  return advertised ? `${PROXY_BASE}/route/v1/${PROFILE_PATH[profile]}` : null
}

/** A tiny request that tells whether the router can be reached at all: the proxy's status when it is on, else the public
 *  host's own route endpoint with no coordinates (answers 400 when up). */
export function rmpRouterProbeUrl(): string {
  return advertised ? `${PROXY_BASE}/status` : 'https://routing.openstreetmap.de/routed-car/route/v1/driving/'
}
