// RMP fuel planner: pure helpers (no React), shared by the Fuel page and the printout.
//
// Inputs live in two collab notes:
//   Car note   "Tank (gal): 15", "Reserve %: 15", "Stage MPG: 9", "Transit MPG: 18",
//              "Start fuel (gal): 15" (optional, default a full tank). A plain "MPG:" line
//              stands in for whichever of stage/transit MPG is missing.
//   Fuel note  one line per item in running order:
//              "Transit: Service A → SS1, 14.2"   (miles last)
//              "Stage: SS1 Rocky Ridge, 11.8"
//              "Fuel: Service A"                    (add what the next stretch needs + reserve)
//              "Fuel: Service B, full"              (fill the tank)
//              "Fuel: Remote refuel, splash 5"      (add a fixed number of gallons)
// Units: US gallons and miles.

export type Kind = 'stage' | 'transit'

export type FuelItem =
  | { kind: Kind; label: string; miles: number; line: number }
  | { kind: 'fuel'; label: string; mode: 'auto' | 'full' | 'splash'; gal?: number; line: number }

export interface FuelSchedule { items: FuelItem[]; skipped: { line: number; text: string }[] }

export interface FuelInputs {
  tank: number | null
  reservePct: number | null
  stageMpg: number | null
  transitMpg: number | null
  startGal: number | null
}

export interface FuelRow {
  item: FuelItem
  /** Gallons burned on a stage/transit line. */
  burn?: number
  /** Gallons added at a fuel line. */
  add?: number
  /** Gallons in the tank after this line. */
  after: number
  /** Fuel stop: miles and gallons to the next fuel stop (or the finish). */
  nextMiles?: number
  nextGal?: number
  warn?: string
}

export interface FuelPlan {
  rows: FuelRow[]
  missing: string[]
  stageMiles: number
  transitMiles: number
  burnGal: number
  addGal: number
  stops: number
  reserveGal: number
  finishGal: number
  warnings: number
}

function toNum(s?: string | null): number | null {
  if (s == null) return null
  const m = /^\s*(-?\d+(?:\.\d+)?)/.exec(String(s).replace(/,/g, ''))
  return m ? Number(m[1]) : null
}

/** The Fuel note → schedule items. Lines that do not start with Stage/Transit/Fuel (or SS…/TC…)
 *  are listed as skipped so the page can show them instead of ignoring them silently. */
export function parseFuelSchedule(text: string): FuelSchedule {
  const items: FuelItem[] = []
  const skipped: { line: number; text: string }[] = []
  String(text || '').split('\n').forEach((raw, i) => {
    const line = raw.replace(/^\s*[-*•]\s*/, '').trim()
    if (!line || line.startsWith('#')) return
    const m = /^(stage|ss|transit|liaison|road|fuel|refuel)\s*:\s*(.*)$/i.exec(line)
    if (!m) { skipped.push({ line: i + 1, text: raw.trim() }); return }
    const head = m[1].toLowerCase()
    const body = m[2].trim()
    if (head === 'fuel' || head === 'refuel') {
      const splash = /,?\s*(?:splash|add)\s+(\d+(?:\.\d+)?)\s*(?:gal(?:lons?)?)?\s*$/i.exec(body)
      const full = /,?\s*(?:full|fill|fill up|top up)\s*$/i.exec(body)
      if (splash) items.push({ kind: 'fuel', label: body.slice(0, splash.index).trim(), mode: 'splash', gal: Number(splash[1]), line: i + 1 })
      else if (full) items.push({ kind: 'fuel', label: body.slice(0, full.index).trim(), mode: 'full', line: i + 1 })
      else items.push({ kind: 'fuel', label: body, mode: 'auto', line: i + 1 })
      return
    }
    // Miles are the last number on the line ("…, 14.2", "… 14.2 mi").
    const mm = /,?\s*(\d+(?:\.\d+)?)\s*(?:mi(?:les)?)?\s*$/i.exec(body)
    if (!mm) { skipped.push({ line: i + 1, text: raw.trim() }); return }
    const kind: Kind = head === 'stage' || head === 'ss' ? 'stage' : 'transit'
    items.push({ kind, label: body.slice(0, mm.index).trim() || (kind === 'stage' ? 'Stage' : 'Transit'), miles: Number(mm[1]), line: i + 1 })
  })
  return { items, skipped }
}

/** Fuel inputs from the Car note's key/values (keys lower-cased, as printModel.keyValues gives them). */
export function fuelInputs(kv: Record<string, string>): FuelInputs {
  const pick = (...keys: string[]) => {
    for (const k of keys) { const v = toNum(kv[k]); if (v != null) return v }
    return null
  }
  const mpg = pick('mpg', 'fuel economy')
  return {
    tank: pick('tank (gal)', 'tank'),
    reservePct: pick('reserve %', 'reserve (%)', 'reserve'),
    stageMpg: pick('stage mpg') ?? mpg,
    transitMpg: pick('transit mpg') ?? mpg,
    startGal: pick('start fuel (gal)', 'start fuel'),
  }
}

export const DEFAULT_RESERVE_PCT = 15

const r1 = (n: number) => Math.round(n * 10) / 10

/** Walk the schedule: burn at stage or transit MPG, refuel at each Fuel line, flag every
 *  stretch that eats into the reserve or is longer than the usable tank. */
export function planFuel(schedule: FuelSchedule, inp: FuelInputs): FuelPlan {
  const missing: string[] = []
  const items = schedule.items
  const hasStage = items.some(i => i.kind === 'stage')
  const hasTransit = items.some(i => i.kind === 'transit')
  if (!inp.tank || inp.tank <= 0) missing.push('Tank (gal)')
  if (hasStage && !(inp.stageMpg && inp.stageMpg > 0)) missing.push('Stage MPG')
  if (hasTransit && !(inp.transitMpg && inp.transitMpg > 0)) missing.push('Transit MPG')
  const stageMiles = items.reduce((s, i) => s + (i.kind === 'stage' ? i.miles : 0), 0)
  const transitMiles = items.reduce((s, i) => s + (i.kind === 'transit' ? i.miles : 0), 0)
  const empty: FuelPlan = { rows: [], missing, stageMiles, transitMiles, burnGal: 0, addGal: 0, stops: 0, reserveGal: 0, finishGal: 0, warnings: 0 }
  if (missing.length || items.length === 0) return empty

  const tank = inp.tank as number
  const pct = Math.min(Math.max(inp.reservePct ?? DEFAULT_RESERVE_PCT, 0), 90)
  const reserve = tank * pct / 100
  const burnOf = (i: FuelItem) => i.kind === 'stage' ? i.miles / (inp.stageMpg as number) : i.kind === 'transit' ? i.miles / (inp.transitMpg as number) : 0
  /** Miles and gallons from item index `from` up to the next fuel line (or the finish). */
  const stretch = (from: number) => {
    let miles = 0, gal = 0
    for (let j = from; j < items.length && items[j].kind !== 'fuel'; j++) {
      const it = items[j]
      if (it.kind !== 'fuel') { miles += it.miles; gal += burnOf(it) }
    }
    return { miles, gal }
  }

  let fuel = Math.min(inp.startGal ?? tank, tank)
  const rows: FuelRow[] = []
  let burnGal = 0, addGal = 0, stops = 0, warnings = 0
  for (let k = 0; k < items.length; k++) {
    const it = items[k]
    if (it.kind === 'fuel') {
      stops++
      const next = stretch(k + 1)
      let add: number
      if (it.mode === 'full') add = tank - fuel
      else if (it.mode === 'splash') add = Math.min(it.gal ?? 0, tank - fuel)
      else add = Math.max(0, Math.min(tank, next.gal + reserve) - fuel)
      fuel += add
      addGal += add
      let warn: string | undefined
      if (next.gal > tank - reserve + 1e-9) warn = `next stretch needs ${r1(next.gal)} gal; usable tank is ${r1(tank - reserve)} gal`
      else if (next.gal > fuel - reserve + 1e-9) warn = `${r1(fuel)} gal on board is short of the next stretch plus reserve (${r1(next.gal + reserve)} gal)`
      if (it.mode === 'splash' && (it.gal ?? 0) > add + 1e-9) warn = (warn ? warn + '; ' : '') + `only ${r1(add)} gal fits`
      if (warn) warnings++
      rows.push({ item: it, add, after: fuel, nextMiles: next.miles, nextGal: next.gal, warn })
    } else {
      const burn = burnOf(it)
      fuel -= burn
      burnGal += burn
      let warn: string | undefined
      if (fuel < -1e-9) warn = `out of fuel (${r1(-fuel)} gal short)`
      else if (fuel < reserve - 1e-9) warn = `into reserve (${r1(fuel)} gal left)`
      rows.push({ item: it, burn, after: fuel, warn })
    }
  }
  warnings += rows.filter(r => r.warn && r.item.kind !== 'fuel').length
  return { rows, missing, stageMiles, transitMiles, burnGal, addGal, stops, reserveGal: reserve, finishGal: fuel, warnings }
}

/** Replace or append "Key: value" lines in a note, keeping everything else as written. */
export function setNoteValues(content: string, values: [string, string | null][]): string {
  const lines = String(content || '').split('\n')
  for (const [key, value] of values) {
    if (value == null || value === '') continue
    const re = new RegExp('^(\\s*[-*]?\\s*)' + key.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '\\s*:', 'i')
    const at = lines.findIndex(l => re.test(l))
    if (at >= 0) lines[at] = lines[at].replace(new RegExp(re.source + '.*$', 'i'), `$1${key}: ${value}`)
    else lines.push(`${key}: ${value}`)
  }
  return lines.join('\n').replace(/^\n+/, '')
}

export const fmtGal = (n?: number | null) => (n == null ? '' : `${r1(n).toFixed(1)}`)
