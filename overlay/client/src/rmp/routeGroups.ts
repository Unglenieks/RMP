// RMP: one route per group (field test 5, B8): the day route (dayRoutePlan) and the drive chips (tow.ts rmpLegSlack) pair
// rows by the same rule, so a chip always describes the leg the map draws (Panel FT3 R10, Sol).
// The rule itself lives in shared rally.ts, so the share page's server-side paths use it too (P5 R2, Sol).
export { rmpRouteGroups } from '@trek/shared'
import { RMP_NOBODY, rmpRouteGroups, rmpRouteWho } from '@trek/shared'

// The flight rule lives in shared rally.ts (the feed uses it too); test_fill.py checks it against fill's transport_match.
export { rmpIsFlightLike } from '@trek/shared'

/** The people a booking takes (its travelers), as ids. */
export const rmpTravelerIds = (r: { travelers?: { user_id?: number; id?: number }[] } | null | undefined): number[] =>
  (r?.travelers || []).map(t => Number(t.user_id ?? t.id)).filter(Number.isFinite)

/** A booking's people for its drives and zone anchors: a typed Flight or Rental car with no travelers is nobody's
 *  (shared rmpRouteWho; P8 R1, Opus 7). */
/** A typed Flight or Rental car nobody is on: it joins no drive (P8 R2, Opus 1). */
export const rmpIsNobodys = (r: { type?: string | null; travelers?: { user_id?: number; id?: number }[] } | null | undefined): boolean => rmpRouteWhoOf(r)[0] === RMP_NOBODY

/** Whether a day's rows name people anywhere (a stop's participants or a booking's travelers). A day that names nobody keeps
 *  every booking everyone's; on a day that does, a Flight or Rental car nobody is on is no drive's end. One rule for the
 *  phone's legs (planTimelineModel) and the map's runs (dayRoutePlan) (P9, Opus 2 / Opus 5). */
export function rmpDayNamesPeople(rows: readonly { participants?: unknown[] | null; travelers?: unknown[] | null }[]): boolean {
  return rows.some(r => (r.participants || []).length > 0 || (r.travelers || []).length > 0)
}
/** A booking's route ends for the day: none for a Flight or Rental car nobody is on, on a day that names people. */
export function rmpRouteEnds<E>(res: { type?: string | null; travelers?: { user_id?: number; id?: number }[] } | null | undefined, namesPeople: boolean, ends: () => { from: E | null; to: E | null }): { from: E | null; to: E | null } {
  return namesPeople && rmpIsNobodys(res) ? { from: null, to: null } : ends()
}

export const rmpRouteWhoOf = (r: { type?: string | null; travelers?: { user_id?: number; id?: number }[] } | null | undefined): number[] => rmpRouteWho(r?.type, rmpTravelerIds(r))

/** Two consecutive venues no one drives between on one plan day (over 1,300 km apart in a straight line): the route
 *  breaks there instead of drawing a cross-country road, whatever the bookings say (P5 R1, Neon). */
export function rmpTooFarToDrive(a: { lat: number; lng: number } | null | undefined, b: { lat: number; lng: number } | null | undefined): boolean {
  if (!a || !b) return false
  const r = (d: number) => (d * Math.PI) / 180
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(h)) > 1300
}

// ── Stage tracks: drives go to the track's start and leave from its finish (P5 R3, Fable F4; field test 5, B7) ──
// The venue stays one point for its pin, sheet and print. Only the routing of the leg into a stage (to the line's first
// point) and out of it (from its last point) moves, and the day total adds the stage's own length. The legs keep the pin
// as their from/to, so the phone and desktop chips find them under the same rows as before. No tour projection: that
// turned a day with a stage run twice into straight lines on the phone (Panel FT3 R1, Opus R1-1).
type Pt = { lat: number; lng: number }
export interface RmpStageEnds { start: Pt; end: Pt; meters: number }
const endsCache = new Map<string, RmpStageEnds | null>()
function endsOf(geometry: unknown): RmpStageEnds | null {
  if (typeof geometry !== 'string' || !geometry) return null
  if (endsCache.has(geometry)) return endsCache.get(geometry)!
  let out: RmpStageEnds | null = null
  try {
    const raw = JSON.parse(geometry)
    const pts = (Array.isArray(raw) ? raw : []).filter((p: unknown) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
      .map((p: number[]) => ({ lat: Number(p[0]), lng: Number(p[1]) }))
    if (pts.length >= 2) {
      let m = 0
      for (let i = 1; i < pts.length; i++) m += 1000 * km(pts[i - 1], pts[i])
      out = { start: pts[0], end: pts[pts.length - 1], meters: m }
    }
  } catch { /* unreadable line: the venue pin is used */ }
  endsCache.set(geometry, out)
  return out
}
function km(a: Pt, b: Pt): number {
  const r = (d: number) => (d * Math.PI) / 180
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(h))
}
const samePt = (a: Pt, b: Pt) => Math.abs(a.lat - b.lat) < 1e-7 && Math.abs(a.lng - b.lng) < 1e-7

type Places = readonly { id?: number | null; lat?: number | null; lng?: number | null; route_geometry?: string | null }[] | null | undefined
/** What a route point's row says for stage routing: its venue (place id) and its stage pass ("SS2" → "2"). */
export type RmpStageRow = { place?: number | null; pass?: string | null }

/** The line of the venue at this pin: the row's own venue's when it has one; else the one tracked venue at the pin (a
 *  line left on a separate imported "… track" venue at the stage's pin still counts: P5 R5, Opus M-2); nothing when two
 *  tracked venues share the pin and the row's own has no line (Lac Plongeon and Lac au Sable Sud start at one point:
 *  they never borrow each other's; P5 R4, Opus R4-1 and Sol 3). */
function trackAt(pt: Pt, places: Places, placeId?: number | null): RmpStageEnds | null {
  if (!places) return null
  const at = places.filter(p => p.lat != null && p.lng != null && p.route_geometry && samePt(pt, { lat: Number(p.lat), lng: Number(p.lng) }))
  if (!at.length) return null
  const own = placeId != null ? at.find(x => Number(x.id) === Number(placeId)) : undefined
  const p = own ?? (at.length === 1 ? at[0] : undefined)
  return p ? endsOf(p.route_geometry) : null
}

/** Where drives meet a stage venue's line: its start and finish, or null to stay at the pin. Null too when the line runs
 *  toward the pin (the pin is the stage start; a line whose finish sits there was saved reversed): the drive is then an
 *  estimate via the pin until the chief reverses it (the stage sheet offers it; P5 R4, Sol 3). */
export function rmpStageEndsAt(pt: Pt | null | undefined, places: Places, placeId?: number | null): RmpStageEnds | null {
  if (!pt) return null
  const ends = trackAt(pt, places, placeId)
  if (!ends) return null
  const a = km(pt, ends.start), z = km(pt, ends.end)
  return a > 0.5 && z < a / 2 ? null : ends
}

/** A pin with a tracked venue whose line the drives can't use (shared pin without the row's venue, reversed line): legs
 *  there are estimates via the pin, and the chips say so. With the row's venue id the question is settled the way the
 *  route settles it (rmpStageEndsAt), so a leg routed by its own line is not called an estimate (P5 R5, Opus M-1, Sol 4). */
export function rmpStageUnresolved(pt: Pt | null | undefined, places: Places, placeId?: number | null): boolean {
  if (!pt || !places) return false
  const at = places.filter(p => p.lat != null && p.lng != null && p.route_geometry && samePt(pt, { lat: Number(p.lat), lng: Number(p.lng) }))
  if (!at.length) return false
  if (placeId != null) return !rmpStageEndsAt(pt, places, placeId)
  return at.length > 1 || !rmpStageEndsAt(pt, places, at[0].id ?? null)
}

/** Where a leg from `a` to `b` is routed: out of a stage from its finish, into a stage to its start. Two rows at the
 *  same stage venue keep the pins (start and finish control of one pass), unless they are two passes (SS1 → SS2: the
 *  transit from the finish back to the start). */
export function rmpStageLeg<A extends Pt, B extends Pt>(a: A, b: B, places: Places, rowOf?: (p: A | B) => RmpStageRow | null | undefined): [A, B] {
  const ra = rowOf?.(a), rb = rowOf?.(b)
  if (samePt(a, b) && !(ra?.pass && rb?.pass && ra.pass !== rb.pass)) return [a, b]
  const out = rmpStageEndsAt(a, places, ra?.place), into = rmpStageEndsAt(b, places, rb?.place)
  return [out ? { ...a, ...out.end } : a, into ? { ...b, ...into.start } : b]
}

export type RmpRoutePoint = Pt & { rmpPin?: [number, number] }

/** RMP (P6 R1, Sol 6): a leg's chip while the router works, or when it refused: a stand-in segment with the status as its
 *  text and no figures (duration 0, so no slack arithmetic; distance 0, so no total grows). `rmpStatus` marks it. */
export type RmpLegStatus = 'pending' | 'unrouted' | 'unreachable' | 'ambiguous' | 'coincident'
/** The chip text for a leg with no drive time: the router is still working, answered with no road, or could not be reached
 *  or was busy (P6 R2, Opus N8: "no road" read as if no road existed when the router was down). */
export const rmpLegStatusText = (status: RmpLegStatus): string =>
  status === 'ambiguous' ? 'direction unverified · no drive time' :
  status === 'coincident' ? 'same location · no drive needed' :
  status === 'pending' ? 'working out drive times…' : status === 'unreachable' ? 'router unreachable or busy: drive times will load when it answers' : 'no drive time: the router gave no road'
export function rmpPlaceholderLegs<P extends Pt & { rmpPin?: [number, number]; isPlace?: boolean }>(run: readonly P[], status: RmpLegStatus, mode: string, hotelBookendOf?: (a: P, b: P) => string | undefined): Record<string, unknown>[] {
  const text = rmpLegStatusText(status)
  const out: Record<string, unknown>[] = []
  for (let i = 0; i + 1 < run.length; i++) {
    const a = run[i], b = run[i + 1]
    const from = a.rmpPin ?? [a.lat, a.lng], to = b.rmpPin ?? [b.lat, b.lng]
    const hb = hotelBookendOf?.(a, b)
    out.push({ from, to, mid: [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2], distance: 0, duration: 0, walkingText: text, drivingText: text, durationText: text, distanceText: '', mode, rmpStatus: status, ...(hb ? { hotelBookend: hb } : {}) })
  }
  return out
}

/** The stage pass a row is about, from its own text: "TC2 · SS2 Nehalem Divide Reverse II ATC" and "SS2 … · 9.68 mi"
 *  are pass 2. A stage run several times a day at one venue (SS1/SS2, SS3/SS4) is one pass per number, joined by the
 *  transit from the finish back to the start (P5 R4, Astra). Null when the row names no stage number. */
export function rmpStagePass(text: string | null | undefined): string | null {
  const m = /\bSS\s?0*(\d+)\b/i.exec(String(text ?? ''))
  return m ? m[1] : null
}
/** Each planned row's venue and stage pass by its assignment id, from a day's (or a trip's) rows. */
export function rmpStageRows(rows: Iterable<{ id?: number | null; notes?: string | null; place_id?: number | null; place?: { id?: number | null } | null }>): Map<number, RmpStageRow> {
  const out = new Map<number, RmpStageRow>()
  for (const a of rows) if (a.id != null) out.set(Number(a.id), { place: a.place?.id ?? a.place_id ?? null, pass: rmpStagePass(a.notes) })
  return out
}

/** A day's route runs split at each stage venue with a usable line: the run so far ends at the line's start, the next
 *  one begins at its finish (the line itself is drawn by the place-track layer). Rows of one pass at the venue stay
 *  together at the finish. A moved point keeps its pin as `rmpPin`, for `rmpPinLeg`. A part left with one point goes. */
export function rmpSplitAtStages<T extends Pt>(runs: T[][], places: Places, rowOf?: (p: T) => RmpStageRow | null | undefined): (T & { rmpPin?: [number, number] })[][] {
  if (!places || !places.some(p => p.route_geometry)) return runs
  const out: (T & { rmpPin?: [number, number] })[][] = []
  for (const run of runs) {
    let cur: (T & { rmpPin?: [number, number] })[] = []
    let pass: string | null = null
    for (let i = 0; i < run.length; i++) {
      const p = run[i]
      const row = rowOf?.(p)
      const ends = rmpStageEndsAt(p, places, row?.place)
      if (!ends) { cur.push(p); continue }
      const pin: [number, number] = [p.lat, p.lng]
      const own = row?.pass ?? null
      const prevSame = i > 0 && samePt(run[i - 1], p)
      // A new pass: arriving at the venue, or the next stage number at it (SS1 → SS2: finish back to the start).
      const newPass = !prevSame || (own != null && pass != null && own !== pass)
      if (newPass) pass = own
      else if (pass == null) pass = own
      if (newPass) {
        cur.push({ ...p, ...ends.start, rmpPin: pin })
        if (cur.length >= 2) out.push(cur)
        cur = []
      }
      cur.push({ ...p, ...ends.end, rmpPin: pin })
    }
    if (cur.length >= 2) out.push(cur)
  }
  return out
}

/** RMP (P6 R2, Opus M1b): on a day whose rows split into groups (rmpRouteGroups), the legs each group drives: pairs of row
 *  indexes [from, to] for consecutive located venue rows WITHIN a path, adjacent on the day's list or not (the tow crew's
 *  Baker City → Biggs Junction with the flyers' PDX row between them). One path: nothing (the day's list already pairs
 *  neighbours). The phone timeline attaches each leg under its origin row, as the desktop does. */
export function rmpGroupLegPairs(rows: readonly { kind: string; who: number[]; located: boolean }[]): [number, number][] {
  const paths = rmpRouteGroups(rows.map((r, i) => ({ kind: r.kind, who: r.who, i, located: r.located })))
  if (paths.length < 2) return []
  const out: [number, number][] = []
  for (const path of paths) {
    const stops = path.filter(e => e.kind === 'place' && e.located)
    for (let k = 1; k < stops.length; k++) if (!out.some(p => p[0] === stops[k - 1].i && p[1] === stops[k].i)) out.push([stops[k - 1].i, stops[k].i])
  }
  return out
}

/** RMP (P6 R3, Opus N10): one leg per edge out of a row, however many groups share it, the row's legs in the day's order of
 *  their destinations (two legs to the same destination at the same pin are one). */
export function rmpAddLeg<L extends { seg: { to?: [number, number] }; toId?: number }>(legs: Record<number, L[]>, fromId: number, leg: L, order?: Map<number, number>): void {
  const list = (legs[fromId] ??= [])
  // The same destination: by row id when both legs name one, else by where the segment ends (a placeholder may lack the id).
  const same = (x: L) => (x.toId != null && leg.toId != null) ? x.toId === leg.toId : (x.seg.to?.[0] === leg.seg.to?.[0] && x.seg.to?.[1] === leg.seg.to?.[1])
  if (list.some(same)) return
  list.push(leg)
  if (order) list.sort((x, y) => (x.toId != null ? order.get(x.toId) ?? 1e9 : 1e9) - (y.toId != null ? order.get(y.toId) ?? 1e9 : 1e9))
}

/** RMP (P6 R3, Opus N11): whether the router can be reached at all right now: one tiny request, remembered for a minute,
 *  so a day of failed legs says "router unreachable" instead of "no road" on the desktop too. */
let routerProbe: { at: number; down: boolean } | null = null
export async function rmpRouterUnreachable(): Promise<boolean> {
  if (routerProbe && Date.now() - routerProbe.at < 60_000) return routerProbe.down
  let down = false
  try {
    const { rmpRouterProbeUrl } = await import('./routerClient')
    const r = await fetch(rmpRouterProbeUrl(), { method: 'GET', signal: AbortSignal.timeout(4000) })
    down = r.status >= 500 || r.status === 429
  } catch { down = true }
  routerProbe = { at: Date.now(), down }
  return down
}

/** A leg's chip named for where it goes, where a row has legs into two groups ("→ TC3 SS3 · 46 min"; P6 R2, Opus M1). */
export function rmpLegTo<S extends { noteText?: string }>(seg: S, name: string | null | undefined): S {
  return name ? { ...seg, noteText: [`→ ${name}`, seg.noteText].filter(Boolean).join(' · ') } : seg
}

/** A point as a drive arrives at it (a stage's line start) or leaves it (its finish), its pin kept as `rmpPin`. */
export function rmpStageIn<T extends Pt>(p: T, places: Places, row?: RmpStageRow | null): T & { rmpPin?: [number, number] } {
  const ends = rmpStageEndsAt(p, places, row?.place)
  return ends ? { ...p, ...ends.start, rmpPin: [p.lat, p.lng] } : p
}
export function rmpStageOut<T extends Pt>(p: T, places: Places, row?: RmpStageRow | null): T & { rmpPin?: [number, number] } {
  const ends = rmpStageEndsAt(p, places, row?.place)
  return ends ? { ...p, ...ends.end, rmpPin: [p.lat, p.lng] } : p
}

/** A routed leg between two (possibly moved) points, with the pins back as its from/to. */
export function rmpPinLeg<S extends { from?: [number, number]; to?: [number, number] }>(leg: S, a?: object, b?: object): S {
  const pa = (a as { rmpPin?: [number, number] } | undefined)?.rmpPin, pb = (b as { rmpPin?: [number, number] } | undefined)?.rmpPin
  if (!pa && !pb) return leg
  return { ...leg, ...(pa ? { from: pa } : {}), ...(pb ? { to: pb } : {}) }
}

/** The stage kilometres a day drives (in metres): each pass at a venue with its own line counts that line once (its
 *  length is known even when its direction is not). */
export function rmpDayStageMeters(rows: readonly { route_excluded?: unknown; notes?: string | null; place_id?: number | null; place?: { id?: number | null; lat?: number | null; lng?: number | null } | null }[], places: Places): number {
  let m = 0
  let last: Pt | null = null
  let pass: string | null = null
  for (const a of rows) {
    if (a.route_excluded || a.place?.lat == null || a.place?.lng == null) continue
    const pt = { lat: Number(a.place.lat), lng: Number(a.place.lng) }
    const ends = trackAt(pt, places, a.place.id ?? a.place_id ?? null)
    const own = rmpStagePass(a.notes)
    const same = !!last && samePt(last, pt)
    // Each pass counts once: a new venue, or the next stage number at the same one (SS1 and SS2; P5 R4, Astra).
    const newPass = !same || (own != null && pass != null && own !== pass)
    if (ends && newPass) m += ends.meters
    if (newPass) pass = own
    else if (pass == null) pass = own
    last = pt
  }
  return m
}
