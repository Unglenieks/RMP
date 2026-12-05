// RMP: a stage's own line on the map. TREK joined a stage's start and finish venues with a routed road leg, which
// is not where the stage runs (Panel FT2 M2: "the map still joins venue coordinates"). TREK already draws a place's
// track (places.route_geometry) and routes the day only up to its start and on from its end (dayTourProjection), so
// the stage's place just needs its track: the organiser's GPX/KML (or a GeoJSON line) attached here or by
// `rmp track`. Parsing stays in the browser; only the points are saved.
import { useRef, useState } from 'react'

type Pt = [number, number] | [number, number, number]
type Any = Record<string, any>

const num = (s: string | null | undefined) => (s == null || s.trim() === '' ? NaN : Number(s))
const okPt = (lat: number, lng: number) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180

/** The longest line in a GPX, KML or GeoJSON text, as [lat, lng(, ele)] points; null when none has 2 points. */
export function rmpParseTrack(text: string): Pt[] | null {
  const lines: Pt[][] = []
  const t = text.trim()
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const walk = (g: Any | null | undefined): void => {
        if (!g) return
        if (g.type === 'FeatureCollection') g.features?.forEach((f: Any) => walk(f.geometry))
        else if (g.type === 'Feature') walk(g.geometry)
        else if (g.type === 'LineString') lines.push(g.coordinates.map((c: number[]) => (c.length > 2 ? [c[1], c[0], c[2]] : [c[1], c[0]])))
        else if (g.type === 'MultiLineString') g.coordinates.forEach((l: number[][]) => lines.push(l.map(c => (c.length > 2 ? [c[1], c[0], c[2]] : [c[1], c[0]]) as Pt)))
      }
      walk(JSON.parse(t))
    } catch { return null }
  } else {
    const doc = new DOMParser().parseFromString(t, 'application/xml')
    if (doc.getElementsByTagName('parsererror').length) return null
    // GPX: each track segment and route, waypoints in order.
    for (const tag of ['trkseg', 'rte']) {
      for (const seg of Array.from(doc.getElementsByTagName(tag))) {
        const pts: Pt[] = []
        for (const p of Array.from(seg.getElementsByTagName(tag === 'rte' ? 'rtept' : 'trkpt'))) {
          const lat = num(p.getAttribute('lat')), lng = num(p.getAttribute('lon'))
          const ele = num(p.getElementsByTagName('ele')[0]?.textContent)
          if (okPt(lat, lng)) pts.push(Number.isFinite(ele) ? [lat, lng, ele] : [lat, lng])
        }
        lines.push(pts)
      }
    }
    // KML: LineString coordinates "lng,lat[,ele] …"; gx:Track gx:coord "lng lat ele".
    for (const ls of Array.from(doc.getElementsByTagName('LineString'))) {
      const c = ls.getElementsByTagName('coordinates')[0]?.textContent || ''
      lines.push(c.trim().split(/\s+/).map(s => s.split(',').map(Number)).filter(a => okPt(a[1], a[0]))
        .map(a => (Number.isFinite(a[2]) ? [a[1], a[0], a[2]] : [a[1], a[0]]) as Pt))
    }
    const coords = Array.from(doc.getElementsByTagName('gx:coord'))
    if (coords.length) lines.push(coords.map(c => (c.textContent || '').trim().split(/\s+/).map(Number)).filter(a => okPt(a[1], a[0])).map(a => [a[1], a[0], a[2]] as Pt))
  }
  const best = lines.filter(l => l.length >= 2).sort((a, b) => b.length - a.length)[0]
  return best ?? null
}

/** Length of a track in km (haversine). */
export function rmpTrackKm(pts: number[][]): number {
  const r = (d: number) => (d * Math.PI) / 180
  let m = 0
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]]
    const h = Math.sin(r(b[0] - a[0]) / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(r(b[1] - a[1]) / 2) ** 2
    m += 2 * 6371 * Math.asin(Math.sqrt(h))
  }
  return m
}

/** Attach, replace or remove a place's stage track (desktop inspector and phone place sheet). */
export function RmpStageTrack({ place, onUpdatePlace, canEdit = true, className = '' }: {
  place: Any
  onUpdatePlace?: (placeId: number, data: Any) => unknown
  canEdit?: boolean
  className?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  const [msg, setMsg] = useState<string | null>(null)
  if (!canEdit || !onUpdatePlace) return null
  const has = !!place?.route_geometry
  let km = 0
  try { if (has) km = rmpTrackKm(JSON.parse(place.route_geometry)) } catch { /* unreadable: shown as attached */ }

  const pick = async (f: File | undefined) => {
    if (!f) return
    const pts = rmpParseTrack(await f.text())
    if (!pts) { setMsg(`No line found in ${f.name}. Use the organiser's GPX or KML, or a GeoJSON line.`); return }
    await onUpdatePlace(place.id, { route_geometry: JSON.stringify(pts) })
    setMsg(`${f.name}: ${pts.length} points, ${rmpTrackKm(pts).toFixed(1)} km (${(rmpTrackKm(pts) / 1.609344).toFixed(1)} mi).`)
  }

  return (
    <div className={`rounded-[12px] border border-edge-faint px-3 py-2 text-[12px] ${className}`} data-rmp-stage-track>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Stage track</span>
        <span className="text-content-faint">
          {has ? `attached · ${km.toFixed(1)} km (${(km / 1.609344).toFixed(1)} mi) · drawn on the map in place of the road route` : 'none: the map joins the venues by road'}
        </span>
        <span className="ms-auto flex gap-2">
          <button type="button" className="underline" onClick={() => input.current?.click()}>{has ? 'Replace' : 'Attach GPX/KML'}</button>
          {has && <button type="button" className="underline" onClick={() => { void onUpdatePlace(place.id, { route_geometry: null }); setMsg('Track removed.') }}>Remove</button>}
        </span>
      </div>
      {msg && <div className="mt-1 text-content-faint" role="status">{msg}</div>}
      <input ref={input} type="file" accept=".gpx,.kml,.geojson,.json,application/gpx+xml,application/vnd.google-earth.kml+xml" className="hidden"
        onChange={e => { void pick(e.target.files?.[0]); e.target.value = '' }} />
    </div>
  )
}
