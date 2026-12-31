import type { RouteSegment } from '../components/Map/mapViewContract'
import type { RmpLegStatus } from './routeGroups'

export default function RoadStatus({ segments }: { segments?: RouteSegment[] | null }) {
  if (!segments?.length) return null
  const statuses = segments.map(s => (s as RouteSegment & { rmpStatus?: RmpLegStatus }).rmpStatus)
  const pending = statuses.filter(s => s === 'pending').length
  const missing = statuses.filter(s => s === 'unrouted' || s === 'unreachable').length
  const ambiguous = statuses.filter(s => s === 'ambiguous').length
  const coincident = statuses.filter(s => s === 'coincident').length
  const routed = segments.length - pending - missing - ambiguous - coincident
  return <div role="status" className="flex max-w-full flex-wrap gap-x-2 rounded-xl px-3 py-2 text-xs font-semibold shadow" data-rmp-legend style={{ color: '#0f172a', backgroundColor: 'rgba(255,255,255,.96)' }}>
    {!!routed && <span>Routed drives · {routed}</span>}
    {!!pending && <span>Waiting for route · {pending}</span>}
    {/* Only when nothing else is drawn, as on the crew map: beside routed legs it reads as a broken day (R4/R5 Neon). */}
    {!!coincident && !routed && !pending && !ambiguous && !missing && <span>Same place, no drive · {coincident}</span>}
    {!!ambiguous && <span>Direction unverified · {ambiguous}</span>}
    {!!missing && <span>No route found · {missing}</span>}
    {!!(missing + ambiguous + pending) && <span>┄ Estimated drives</span>}
  </div>
}
