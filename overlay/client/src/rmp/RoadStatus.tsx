import type { RouteSegment } from '../components/Map/mapViewContract'
import type { RmpLegStatus } from './routeGroups'

export default function RoadStatus({ segments }: { segments?: RouteSegment[] | null }) {
  if (!segments?.length) return null
  const statuses = segments.map(s => (s as RouteSegment & { rmpStatus?: RmpLegStatus }).rmpStatus)
  const pending = statuses.filter(s => s === 'pending').length
  const missing = statuses.filter(s => s === 'unrouted' || s === 'unreachable').length
  const routed = segments.length - pending - missing
  return <div role="status" className="flex max-w-full flex-wrap gap-x-2 rounded-xl bg-white/95 px-3 py-2 text-xs font-semibold text-slate-900 shadow">
    {!!routed && <span>Routed · {routed}</span>}
    {!!pending && <span>Pending · {pending}</span>}
    {!!missing && <span>Unavailable · {missing}</span>}
    {!!(missing + pending) && <span>┄ Estimated drives</span>}
  </div>
}
