// RMP: a stage's own line on the map. TREK joined a stage's start and finish venues with a routed road leg, which
// is not where the stage runs (Panel FT2 M2: "the map still joins venue coordinates"). TREK already draws a place's
// track (places.route_geometry) and routes the day only up to its start and on from its end (dayTourProjection), so
// the stage's place just needs its track: the organiser's GPX/KML (or a GeoJSON line) attached here or by
// `rmp track`. Parsing stays in the browser; only the points are saved.
import { useRef, useState } from 'react'
import { apiClient } from '../api/client'
import { useTripStore } from '../store/tripStore'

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

/** The first .kml inside a KMZ (a zip), as text; null when there is none. Organisers export KMZ from Google Earth
 *  and Gaia (field test 4, B2). Reads the zip's central directory; stored and deflated entries only. */
export async function rmpKmzText(buf: ArrayBuffer): Promise<string | null> {
  const v = new DataView(buf), u8 = new Uint8Array(buf)
  let eocd = -1
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) return null
  const count = v.getUint16(eocd + 10, true)
  let p = v.getUint32(eocd + 16, true)
  for (let k = 0; k < count && v.getUint32(p, true) === 0x02014b50; k++) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true)
    const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true)
    const local = v.getUint32(p + 42, true)
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen))
    p += 46 + nlen + xlen + clen
    if (!/\.kml$/i.test(name)) continue
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true)
    const data = u8.subarray(start, start + size)
    if (method === 0) return new TextDecoder().decode(data)
    if (method !== 8) return null
    const out = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
    return await new Response(out).text()
  }
  return null
}

/** A track file's text: KMZ unzipped, anything else as written. */
export async function rmpTrackFileText(f: File): Promise<string | null> {
  const buf = await f.arrayBuffer()
  const u8 = new Uint8Array(buf)
  return u8[0] === 0x50 && u8[1] === 0x4b ? rmpKmzText(buf) : new TextDecoder().decode(u8)
}

/** Points whose elevation is all one value (a KML drawn flat, every point 0 m) carry no elevation: TREK's track
 *  stats would otherwise show tens of thousands of feet of climb (field test 4, F10). */
export function rmpDropFlatElevation(pts: Pt[]): Pt[] {
  const eles = pts.map(p => p[2]).filter((e): e is number => e !== undefined)
  // Also a line whose altitude is mostly missing, written as 0 between real samples (the Charlevoix KMZ: 710 of 781
  // points at 0 gave 50,000 ft of "climb"; Panel FT3 R1, Astra): an organiser's road line, not a profile.
  const zeros = eles.filter(e => e === 0).length
  const flat = eles.length > 0 && (eles.every(e => e === eles[0]) || (zeros > 0 && zeros < eles.length && zeros / eles.length > 0.2))
  return flat ? pts.map(p => [p[0], p[1]] as Pt) : pts
}

/** What the server now holds for a place's line: read back after a write, so the sheet reports the outcome, not the
 *  attempt (field test 4, B1; Panel FT3 R1, Astra: a failed phone replace said "saved"). */
async function storedTrack(place: Any): Promise<string | null | undefined> {
  const tripId = place?.trip_id ?? useTripStore.getState().trip?.id
  if (tripId == null) return undefined
  try {
    const r = await apiClient.get(`/trips/${tripId}/places/${place.id}`)
    return (r.data?.place?.route_geometry as string | null) ?? null
  } catch { return undefined }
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

/** [start km, end km] from the venue pin when the line's end is clearly nearer the pin than its start: the pin is the
 *  stage start, so the line runs finish → start (P5 R3, Fable F5; rmp track warns the same way). Else null. */
export function rmpTrackReversed(pin: [number, number] | null, pts: number[][]): [number, number] | null {
  if (!pin || pts.length < 2) return null
  const a = rmpTrackKm([pin, pts[0]]), z = rmpTrackKm([pin, pts[pts.length - 1]])
  return a > 0.5 && z < a / 2 ? [a, z] : null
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
  // Only a stage (or a venue that already has a line) offers it: the bridge or the shop doesn't (field test 4, F10).
  const cat = String(place?.category?.name ?? place?.category_name ?? '')
  if (!has && !/stage|recce|\bSS\s?\d/i.test(`${cat} ${place?.name ?? ''}`)) return null
  let km = 0
  let line: number[][] = []
  try { if (has) { line = JSON.parse(place.route_geometry); km = rmpTrackKm(line) } } catch { /* unreadable: shown as attached */ }
  const pin: [number, number] | null = place?.lat != null && place?.lng != null ? [Number(place.lat), Number(place.lng)] : null
  const reversed = has ? rmpTrackReversed(pin, line) : null
  const flip = async () => {
    const json = JSON.stringify([...line].reverse())
    try { await onUpdatePlace(place.id, { route_geometry: json }) } catch { /* the read-back decides */ }
    const now = await storedTrack(place)
    setMsg(now === json ? 'Track reversed: it now starts at the venue pin.' : now === undefined ? 'Sent; the server could not be reached to confirm.' : 'The track was not reversed. Try again.')
  }

  const pick = async (f: File | undefined) => {
    if (!f) return
    const text = await rmpTrackFileText(f).catch(() => null)
    const parsed = text ? rmpParseTrack(text) : null
    if (!parsed) { setMsg(`No line found in ${f.name}. Use the organiser's GPX, KML or KMZ, or a GeoJSON line.`); return }
    const pts = rmpDropFlatElevation(parsed)
    const json = JSON.stringify(pts)
    try { await onUpdatePlace(place.id, { route_geometry: json }) } catch { /* the read-back below decides */ }
    const now = await storedTrack(place)
    if (now === json) setMsg(`${f.name}: ${pts.length} points, ${rmpTrackKm(pts).toFixed(1)} km (${(rmpTrackKm(pts) / 1.609344).toFixed(1)} mi), saved.`)
    else if (now === undefined) setMsg(`${f.name}: sent, but the server could not be reached to confirm. Check the map before relying on it.`)
    else setMsg(`${f.name} was not saved; the venue still has ${now ? 'its previous line' : 'no line'}. Try again, or use rmp track.`)
  }

  return (
    <div className={`rounded-[12px] border border-edge-faint px-3 py-2 text-[12px] ${className}`} data-rmp-stage-track>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Stage track</span>
        <span className="text-content-faint">
          {has ? `attached · ${km.toFixed(1)} km (${(km / 1.609344).toFixed(1)} mi) · drawn on the map. ${reversed ? 'Until it is reversed, drives run via the venue pin (chips say "est. via stage pin")' : "Drives go to the line's start and leave from its finish"}; the day total adds its length` : 'none: the map joins the venues by road'}
        </span>
        <span className="ms-auto flex gap-2">
          <button type="button" className="underline" onClick={() => input.current?.click()}>{has ? 'Replace' : 'Attach GPX/KML/KMZ'}</button>
          {has && <button type="button" className="underline" onClick={() => { void (async () => {
            try { await onUpdatePlace(place.id, { route_geometry: null }) } catch { /* the read-back decides */ }
            const now = await storedTrack(place)
            setMsg(now === null ? 'Track removed.' : now === undefined ? 'Sent; the server could not be reached to confirm.' : 'The track was not removed. Try again.')
          })() }}>Remove</button>}
        </span>
      </div>
      {reversed && <div className="mt-1 text-warning" data-rmp-track-reversed>
        ⚠ The line ends {reversed[1].toFixed(1)} km from the venue pin and starts {reversed[0].toFixed(1)} km away: it runs finish → start.{' '}
        <button type="button" className="underline" onClick={() => { void flip() }}>Reverse it</button>
      </div>}
      {msg && <div className="mt-1 text-content-faint" role="status">{msg}</div>}
      <input ref={input} type="file" accept=".gpx,.kml,.kmz,.geojson,.json,application/gpx+xml,application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz" className="hidden"
        onChange={e => { void pick(e.target.files?.[0]); e.target.value = '' }} />
    </div>
  )
}
