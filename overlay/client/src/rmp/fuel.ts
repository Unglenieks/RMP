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
// Units: US gallons and miles inside. Notice boards in km and litres can be copied as written:
// "Stage: SS1, 12.4 km", "Fuel: RZ 1, splash 20 L", "Tank (L): 60", "Stage L/100km: 45",
// "Jug (L): 20". A value whose unit isn't understood is never guessed at: the line is listed as
// not understood and the plan says it is incomplete.

export type Kind = 'stage' | 'transit'

export type FuelItem =
  | { kind: Kind; label: string; miles: number; line: number; est?: boolean }
  | { kind: 'fuel'; label: string; mode: 'auto' | 'full' | 'splash' | 'unknown'; gal?: number; line: number }

/** `sources`: the note's "# Source: …" / "# Distances: …" comment lines, printed with the plan. */
export interface FuelSchedule { items: FuelItem[]; skipped: { line: number; text: string }[]; sources?: string[] }

export interface FuelInputs {
  tank: number | null
  reservePct: number | null
  stageMpg: number | null
  transitMpg: number | null
  startGal: number | null
  /** Jug size in gallons, for "fuel to bring" (Car note "Jug (L): 20" or "Jug (gal): 5"). */
  jugGal?: number | null
  /** The supps' limit on stage distance between refuels, in miles (Car note "Max stage km between refuels: 45"). */
  maxStageMi?: number | null
}

export const L_PER_GAL = 3.785411784
export const KM_PER_MI = 1.609344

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
  /** Stage/transit lines whose distance is an estimate (`~14.2`, `14.2 est`), not from the itinerary. */
  estimated: number
  /** Fuel stops that actually add fuel (a stop already full adds none); the one count paper and page show. */
  adding: number
}

function toNum(s?: string | null): number | null {
  if (s == null) return null
  // "12,5" is a decimal comma, not 125: not read.
  const m = /^\s*(-?\d+(?:\.\d+)?)(?![\d,])/.exec(String(s))
  return m ? Number(m[1]) : null
}

/** A volume value in gallons: "15", "15 gal", "60 L"; `keyUnit` is the unit named in the key ("Tank (L)"). */
function toGal(s: string | undefined, keyUnit: 'gal' | 'l' = 'gal'): number | null {
  if (s == null) return null
  // The number, an optional known unit, then the end, a note in brackets or another word only after a known
  // unit ("15.9 gal stock"). "60 qt" or "10,5" are not read as gallons.
  const m = /^\s*(\d+(?:\.\d+)?)\s*(gal(?:lons?)?|l|litres?|liters?)?(?![\w,.])/i.exec(String(s))
  if (!m) return null
  const rest = String(s).slice(m[0].length).trim()
  if (rest && !m[2] && !/^[(#]/.test(rest)) return null
  if (/\b(imperial|imp|uk|qt|quarts?)\b/i.test(rest)) return null  // "60 gal Imperial" is not 60 US gal
  const unit = m[2] ? (/^g/i.test(m[2]) ? 'gal' : 'l') : keyUnit
  return unit === 'l' ? Number(m[1]) / L_PER_GAL : Number(m[1])
}

/** A volume in US gallons, the whole value read: "10.6", "10.6 gal", "40 L"; a bare number is in `unit`.
 *  null when it isn't one ("40 qt", "10,6", "about 40"). Shared by the Fuel page and the notes. */
export function volumeGal(s: string | null | undefined, unit: 'gal' | 'l' = 'gal'): number | null {
  return toGal(s ?? undefined, unit)
}

/** Fuel consumption in US mpg, the whole value read: "9", "9 mpg", "26 L/100km", "26 l/100 km"; a bare
 *  number is in `unit`. null when it isn't one: "26 L/100km" is never read as 26 mpg (field test 2, B4). */
export function consumptionMpg(s: string | null | undefined, unit: 'mpg' | 'l100' = 'mpg'): number | null {
  if (s == null) return null
  const m = /^\s*(\d+(?:\.\d+)?)\s*(mpg|(?:l|litres?|liters?)\s*\/\s*100\s*km)?\s*(?:[(#].*)?$/i.exec(String(s))
  if (!m) return null
  const v = Number(m[1])
  if (!(v > 0)) return null
  const u = m[2] ? (/^mpg$/i.test(m[2]) ? 'mpg' : 'l100') : unit
  return u === 'l100' ? 235.214583 / v : v
}

/** The Fuel note → schedule items. Lines that do not start with Stage/Transit/Fuel (or SS…/TC…)
 *  are listed as skipped so the page can show them instead of ignoring them silently. */
export function parseFuelSchedule(text: string): FuelSchedule {
  const items: FuelItem[] = []
  const skipped: { line: number; text: string }[] = []
  const sources: string[] = []
  String(text || '').split('\n').forEach((raw, i) => {
    const line = raw.replace(/^\s*[-*•]\s*/, '').trim()
    const src = /^#+\s*((?:sources?|distances?)\s*:.*)$/i.exec(line)
    if (src) sources.push(src[1].trim())
    if (!line || line.startsWith('#')) return
    const m = /^(stage|ss|transit|liaison|road|fuel|refuel)\s*:\s*(.*)$/i.exec(line)
    if (!m) { skipped.push({ line: i + 1, text: raw.trim() }); return }
    const head = m[1].toLowerCase()
    const body = m[2].trim()
    if (head === 'fuel' || head === 'refuel') {
      // A refuel the supps require but whose place isn't known yet (it is in the route book): listed, never counted.
      const unknown = /,?\s*(?:place\s+)?(?:unknown|tbc|tba|not known( yet)?)\s*$/i.exec(body)
      if (unknown) { items.push({ kind: 'fuel', label: body.slice(0, unknown.index).trim(), mode: 'unknown', line: i + 1 }); return }
      const splash = /,?\s*(?:splash|add)\s+(\d+(?:\.\d+)?)\s*(gal(?:lons?)?|l|litres?|liters?)?\s*$/i.exec(body)
      const full = /,?\s*(?:full|fill|fill up|top up)\s*$/i.exec(body)
      // "splash" or "add" with an amount we can't read is not an automatic refuel: say so.
      if (!splash && /\b(splash|add)\b/i.test(body)) { skipped.push({ line: i + 1, text: raw.trim() }); return }
      if (splash) items.push({ kind: 'fuel', label: body.slice(0, splash.index).trim(), mode: 'splash', gal: Number(splash[1]) / (splash[2] && !/^g/i.test(splash[2]) ? L_PER_GAL : 1), line: i + 1 })
      else if (full) items.push({ kind: 'fuel', label: body.slice(0, full.index).trim(), mode: 'full', line: i + 1 })
      else items.push({ kind: 'fuel', label: body, mode: 'auto', line: i + 1 })
      return
    }
    // The distance is the last number on the line ("…, 14.2", "… 14.2 mi", "… 22.9 km"); a negative
    // number or another unit is not a distance we can use.
    // The distance stands on its own ("SS12" is a name, not 12 miles; "10,5" is not 5).
    // "~14.2", "14.2 km est", "(est.)" or "approx" mark a distance that is not from the itinerary.
    const estRe = /\s*\(?\b(?:est\.?|estimated|approx\.?)\)?\s*$/i
    const est = estRe.test(body) || /(?:^|[\s,])~\s*\d/.test(body)
    const bare = body.replace(estRe, '').replace(/~\s*(?=\d[\d.]*\s*(?:mi|miles?|km|kms|kilomet(?:re|er)s?)?\s*$)/i, '')
    const mm = /(?:^|,\s*|\s+)(?<![-\d.\w,])(\d+(?:\.\d+)?)\s*(mi|miles?|km|kms|kilomet(?:re|er)s?)?\s*$/i.exec(bare)
    if (!mm) { skipped.push({ line: i + 1, text: raw.trim() }); return }
    // "SS 12" or "TC 4" names a control; only a comma (or a unit) makes the number a distance after one.
    const before = bare.slice(0, mm.index).trim()
    if (!mm[0].trimStart().startsWith(',') && !mm[2] && /\b(SS|TC|MTC|ATC|RZ|PC|SR|Leg|Stage|Service|Section)$/i.test(before)) {
      skipped.push({ line: i + 1, text: raw.trim() }); return
    }
    const kind: Kind = head === 'stage' || head === 'ss' ? 'stage' : 'transit'
    const miles = Number(mm[1]) / (mm[2] && /^k/i.test(mm[2]) ? KM_PER_MI : 1)
    items.push({ kind, label: bare.slice(0, mm.index).trim() || (kind === 'stage' ? 'Stage' : 'Transit'), miles, line: i + 1, ...(est ? { est } : {}) })
  })
  return { items, skipped, sources }
}

/** Fuel inputs from the Car note's key/values (keys lower-cased, as printModel.keyValues gives them). */
// A bare "Tank:" or "Start fuel:" is in the plan's own unit, as the Car fields read it (Panel v1 R1 Astra 2).
export function fuelInputs(kv: Record<string, string>, metric = false): FuelInputs {
  const pick = (...keys: string[]) => {
    for (const k of keys) { const v = toNum(kv[k]); if (v != null) return v }
    return null
  }
  const gal = (...keys: string[]) => {
    for (const k of keys) { const v = toGal(kv[k], /\(l\)/.test(k) || (metric && !/\(/.test(k) && /^(tank|start fuel)$/.test(k)) ? 'l' : 'gal'); if (v != null) return v }
    return null
  }
  // Consumption in L/100 km (as organisers publish it) converts to US mpg; a unit written in the value wins
  // over the key ("Stage MPG: 26 L/100km" is 9.05 mpg).
  const cons = (k: string, unit: 'mpg' | 'l100') => consumptionMpg(kv[k], unit)
  const per100 = (k: string) => cons(k, 'l100')
  const mpgOf = (k: string) => cons(k, 'mpg')
  const mpg = mpgOf('mpg') ?? mpgOf('fuel economy') ?? per100('l/100km') ?? per100('l/100 km')
  return {
    tank: gal('tank (gal)', 'tank (l)', 'tank'),
    reservePct: pick('reserve %', 'reserve (%)', 'reserve'),
    stageMpg: mpgOf('stage mpg') ?? per100('stage l/100km') ?? per100('stage l/100 km') ?? mpg,
    transitMpg: mpgOf('transit mpg') ?? per100('transit l/100km') ?? per100('transit l/100 km') ?? mpg,
    startGal: gal('start fuel (gal)', 'start fuel (l)', 'start fuel'),
    jugGal: gal('jug (l)', 'jug (gal)', 'jug', 'jugs (l)', 'jugs (gal)'),
    maxStageMi: (() => {
      const km = toNum(kv['max stage km between refuels'] ?? kv['max stage km'])
      const mi = toNum(kv['max stage miles between refuels'] ?? kv['max stage miles'])
      return km != null && km > 0 ? km / KM_PER_MI : mi != null && mi > 0 ? mi : null
    })(),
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
  const estimated = items.filter(i => i.kind !== 'fuel' && i.est).length
  const empty: FuelPlan = { rows: [], missing, stageMiles, transitMiles, burnGal: 0, addGal: 0, stops: 0, reserveGal: 0, finishGal: 0, warnings: 0, estimated, adding: 0 }
  if (missing.length || items.length === 0) return empty

  const tank = inp.tank as number
  const pct = Math.min(Math.max(inp.reservePct ?? DEFAULT_RESERVE_PCT, 0), 90)
  const reserve = tank * pct / 100
  const burnOf = (i: FuelItem) => i.kind === 'stage' ? i.miles / (inp.stageMpg as number) : i.kind === 'transit' ? i.miles / (inp.transitMpg as number) : 0
  /** Miles and gallons from item index `from` up to the next fuel line (or the finish). */
  const stretch = (from: number) => {
    let miles = 0, gal = 0
    // A refuel whose place is unknown gives no fuel, so the stretch runs on past it.
    for (let j = from; j < items.length && !(items[j].kind === 'fuel' && (items[j] as { mode?: string }).mode !== 'unknown'); j++) {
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
    if (it.kind === 'fuel' && it.mode === 'unknown') {
      warnings++
      rows.push({ item: it, add: 0, after: fuel, warn: 'refuel place not known yet: no fuel counted here' })
      continue
    }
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
  // The supps' refuel rule (Tall Pines §18: no more than 45 stage km between refuels): flag the stop that starts
  // a stretch with more stage distance than that before the next refuel (Panel FT2 R2, Opus).
  if (inp.maxStageMi) {
    let startRow = -1, stageMi = 0
    const flush = () => {
      if (stageMi > inp.maxStageMi! + 1e-9) {
        const at = startRow >= 0 ? rows[startRow] : rows[0]
        const msg = `${r1(stageMi * KM_PER_MI)} stage km (${r1(stageMi)} mi) before the next refuel; the supps allow ${r1(inp.maxStageMi! * KM_PER_MI)} km`
        if (at) { at.warn = at.warn ? `${at.warn}; ${msg}` : msg; warnings++ }
      }
    }
    rows.forEach((r, k) => {
      if (r.item.kind === 'fuel' && r.item.mode !== 'unknown') { flush(); startRow = k; stageMi = 0 }
      else if (r.item.kind === 'stage') stageMi += r.item.miles
    })
    flush()
  }
  warnings += rows.filter(r => r.warn && r.item.kind !== 'fuel').length
  const adding = rows.filter(r => r.item.kind === 'fuel' && (r.add ?? 0) >= 0.05).length
  return { rows, missing, stageMiles, transitMiles, burnGal, addGal, stops, reserveGal: reserve, finishGal: fuel, warnings, estimated, adding }
}

/** Replace or append "Key: value" lines in a note, keeping everything else as written. An empty value
 *  removes the line (a cleared figure must not come back on reload), and so do the key's other spellings
 *  (`aliases`, e.g. "Tank (L)" when saving "Tank (gal)"), so one figure never has two lines. */
export function setNoteValues(content: string, values: ([string, string | null] | [string, string | null, string[]])[]): string {
  let lines = String(content || '').split('\n')
  const keyRe = (key: string) => new RegExp('^(\\s*[-*]?\\s*)' + key.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '\\s*:', 'i')
  for (const [key, value, aliases = []] of values) {
    for (const alias of aliases) { const re = keyRe(alias); lines = lines.filter(l => !re.test(l)) }
    const re = keyRe(key)
    const at = lines.findIndex(l => re.test(l))
    // Every other line with the same key goes (a second "Start fuel" line would come back as the value).
    lines = lines.filter((l, i) => i === at || !re.test(l))
    if (value == null || value === '') { if (at >= 0) lines.splice(at, 1); continue }
    if (at >= 0) lines[at] = lines[at].replace(new RegExp(re.source + '.*$', 'i'), `$1${key}: ${value}`)
    else lines.push(`${key}: ${value}`)
  }
  return lines.join('\n').replace(/^\n+/, '')
}

export const fmtGal = (n?: number | null) => (n == null ? '' : `${r1(n).toFixed(1)}`)

/** Where the Car note's distance lines and the Fuel schedule disagree (more than 1 % or 0.3 mi). */
export function crossCheck(kv: Record<string, string>, plan: Pick<FuelPlan, 'stageMiles' | 'transitMiles'>): string[] {
  const out: string[] = []
  const check = (label: string, key: string, sched: number) => {
    const v = kv[key] ?? kv[key.replace('miles', 'km')]
    if (v == null) return
    const n = toNum(v)
    if (n == null) return
    const mi = kv[key] == null || /\bkm\b/i.test(v) ? n / KM_PER_MI : n
    if (Math.abs(mi - sched) > Math.max(0.3, 0.01 * Math.max(mi, sched)))
      out.push(`Car note says ${label} ${mi.toFixed(1)} mi; the Fuel schedule adds up to ${sched.toFixed(1)} mi`)
  }
  check('stage', 'stage miles', plan.stageMiles)
  check('transit', 'transit miles', plan.transitMiles)
  return out
}

/** "17.3 gal (65.5 L)" */
export const galL = (g?: number | null) => (g == null ? '' : `${(Math.round(g * 10) / 10).toFixed(1)} gal (${Math.round(g * L_PER_GAL * 10) / 10} L)`)

/** Whether a plan is metric: its Car note says "Units: metric", or its Car and Fuel notes are written in litres and
 *  km (a Canadian event: field test 4, F4). The Fuel table, printout and share page then lead with km and L. */
export function rmpPlanMetric(carNote: string, fuelNote: string): boolean {
  const u = /^\s*units?\s*:\s*(\w+)/im.exec(carNote)
  if (u) return /^(metric|si|km|l)/i.test(u[1])
  const metricKeys = (carNote.match(/\((l|km)\)|l\/100\s*km|\bkm\/l\b|^\s*[^:\n]*\b(litres?|liters?)\b[^:\n]*:/gim) || []).length
  const imperialKeys = (carNote.match(/\((gal|mi|miles)\)|\bmpg\b/gi) || []).length
  const kmLines = (fuelNote.match(/^\s*(stage|transit|ss|liaison)[^\n]*\d\s*km\b/gim) || []).length
  const miLines = (fuelNote.match(/^\s*(stage|transit|ss|liaison)[^\n]*,\s*~?\s*[\d.]+\s*(mi|miles)?\s*$/gim) || []).length
  return metricKeys + kmLines > imperialKeys + miLines
}

/** A tank or start fuel written twice with figures that disagree ("Tank (gal): 12" and "Tank (L): 60", or two
 *  "Tank (L):" lines), read from the Car note's own lines before key/value reading keeps one (Panel v1 R2 Astra 5,
 *  R3 Astra 2). Every reader (Crew Book, brief, print, CLI) withholds the plan's adds while one is found. */
export type RmpCarConflict = { key: 'tank' | 'startGal' | 'stageMpg' | 'transitMpg'; label: string; lines: string[] }
export function rmpCarConflicts(text: string, metric: boolean): RmpCarConflict[] {
  const lines = text.split('\n').map(l => /^\s*[-*]?\s*([^:#\n]{1,40}):\s*(.+?)\s*$/.exec(l)).filter((m): m is RegExpExecArray => !!m)
  // Explicit stage/transit economy in both units counts too ("Stage MPG: 9" beside "Stage L/100km: 45", R4 Astra 1);
  // a general "MPG:" stays a default for both and is not compared.
  const groups = [
    { key: 'tank' as const, label: 'Tank', keys: ['tank (gal)', 'tank (l)', 'tank'], read: (v: string, k: string) => toGal(v, /\(l\)/.test(k) ? 'l' : /\(gal\)/.test(k) ? 'gal' : metric ? 'l' : 'gal') },
    { key: 'startGal' as const, label: 'Start fuel', keys: ['start fuel (gal)', 'start fuel (l)', 'start fuel'], read: (v: string, k: string) => toGal(v, /\(l\)/.test(k) ? 'l' : /\(gal\)/.test(k) ? 'gal' : metric ? 'l' : 'gal') },
    { key: 'stageMpg' as const, label: 'Stage consumption', keys: ['stage mpg', 'stage l/100km', 'stage l/100 km'], read: (v: string, k: string) => consumptionMpg(v, /l\/100/.test(k) ? 'l100' : 'mpg') },
    { key: 'transitMpg' as const, label: 'Transit consumption', keys: ['transit mpg', 'transit l/100km', 'transit l/100 km'], read: (v: string, k: string) => consumptionMpg(v, /l\/100/.test(k) ? 'l100' : 'mpg') },
  ]
  const out: RmpCarConflict[] = []
  for (const g of groups) {
    const seen = lines.filter(m => g.keys.includes(m[1].trim().toLowerCase())).map(m => {
      const k = m[1].trim().toLowerCase()
      return { line: `${m[1].trim()}: ${m[2].trim()}`, n: g.read(m[2], k) }
    }).filter(x => x.n != null) as { line: string; n: number }[]
    const vals = seen.map(x => x.n)
    if (vals.length > 1 && Math.max(...vals) - Math.min(...vals) > 0.02 * Math.max(...vals)) out.push({ key: g.key, label: g.label, lines: seen.map(x => x.line) })
  }
  return out
}
