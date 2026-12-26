// RMP: the Car note's fuel figures, each read with the unit its key or value names (field test 2, B4; Panel FT3 R2). The
// note's live fuel plan (NoteFuelPlan) uses them to say which figure it could not read. They were the Fuel page's fields
// (retired, P9: the plan works itself out in the note).
import { DEFAULT_RESERVE_PCT, consumptionMpg, volumeGal, type FuelInputs } from './fuel'

export type Fields = Record<Exclude<keyof FuelInputs, 'jugGal' | 'maxStageMi'>, string> & { jugL: string }
// Each figure is read as the car sheet gives it: "10.6" or "40 L" for the tank, "9" or "26 L/100km" for consumption; a
// bare number is in the key's unit. A value that isn't understood is said so, never read as something else (field
// test 2, B4).
type Parse = (s: string) => number | null
export const FIELDS_US: { key: keyof Fields; label: string; note: string; hint: string; aliases: [string, string][]; parse: Parse }[] = [
  { key: 'tank', label: 'Tank (gal, or L)', note: 'Tank (gal)', hint: 'e.g. 10.6 or 40 L', aliases: [['Tank (L)', 'L'], ['Tank', '']], parse: s => volumeGal(s, 'gal') },
  { key: 'reservePct', label: 'Reserve %', note: 'Reserve %', hint: `default ${DEFAULT_RESERVE_PCT}`, aliases: [['Reserve (%)', ''], ['Reserve', '']], parse: s => (/^\s*\d+(\.\d+)?\s*%?\s*$/.test(s) ? parseFloat(s) : null) },
  { key: 'stageMpg', label: 'Stage MPG (or L/100km)', note: 'Stage MPG', hint: 'e.g. 9 or 26 L/100km', aliases: [['Stage L/100km', 'L/100km'], ['Stage L/100 km', 'L/100km'], ['MPG', ''], ['Fuel economy', ''], ['L/100km', 'L/100km'], ['L/100 km', 'L/100km']], parse: s => consumptionMpg(s, 'mpg') },
  { key: 'transitMpg', label: 'Transit MPG (or L/100km)', note: 'Transit MPG', hint: 'e.g. 21 or 11 L/100km', aliases: [['Transit L/100km', 'L/100km'], ['Transit L/100 km', 'L/100km'], ['MPG', ''], ['Fuel economy', ''], ['L/100km', 'L/100km'], ['L/100 km', 'L/100km']], parse: s => consumptionMpg(s, 'mpg') },
  { key: 'startGal', label: 'Start fuel (gal, or L)', note: 'Start fuel (gal)', hint: 'default full tank', aliases: [['Start fuel (L)', 'L'], ['Start fuel', '']], parse: s => volumeGal(s, 'gal') },
  { key: 'jugL', label: 'Jug (L, or gal)', note: 'Jug (L)', hint: 'for jug count', aliases: [['Jug (gal)', 'gal'], ['Jug', 'gal'], ['Jugs (L)', 'L'], ['Jugs (gal)', 'gal']], parse: s => volumeGal(s, 'l') },
]
// A metric plan's figures lead with L and L/100 km, and a bare number is read in them (Panel FT3 R2, Opus R2-6).
export const FIELDS_METRIC: typeof FIELDS_US = [
  { key: 'tank', label: 'Tank (L, or gal)', note: 'Tank (L)', hint: 'e.g. 60 or 15.9 gal', aliases: [['Tank (gal)', 'gal'], ['Tank', 'L']], parse: s => volumeGal(s, 'l') },
  { key: 'reservePct', label: 'Reserve %', note: 'Reserve %', hint: `default ${DEFAULT_RESERVE_PCT}`, aliases: [['Reserve (%)', ''], ['Reserve', '']], parse: s => (/^\s*\d+(\.\d+)?\s*%?\s*$/.test(s) ? parseFloat(s) : null) },
  { key: 'stageMpg', label: 'Stage L/100km (or MPG)', note: 'Stage L/100km', hint: 'e.g. 45 or 5 mpg', aliases: [['Stage L/100 km', 'L/100km'], ['Stage MPG', 'mpg'], ['L/100km', 'L/100km'], ['L/100 km', 'L/100km'], ['MPG', 'mpg']], parse: s => consumptionMpg(s, 'l100') },
  { key: 'transitMpg', label: 'Transit L/100km (or MPG)', note: 'Transit L/100km', hint: 'e.g. 15 or 16 mpg', aliases: [['Transit L/100 km', 'L/100km'], ['Transit MPG', 'mpg'], ['L/100km', 'L/100km'], ['L/100 km', 'L/100km'], ['MPG', 'mpg']], parse: s => consumptionMpg(s, 'l100') },
  { key: 'startGal', label: 'Start fuel (L, or gal)', note: 'Start fuel (L)', hint: 'default full tank', aliases: [['Start fuel (gal)', 'gal'], ['Start fuel', 'L']], parse: s => volumeGal(s, 'l') },
  { key: 'jugL', label: 'Jug (L, or gal)', note: 'Jug (L)', hint: 'for jug count', aliases: [['Jug (gal)', 'gal'], ['Jug', 'gal'], ['Jugs (L)', 'L'], ['Jugs (gal)', 'gal']], parse: s => volumeGal(s, 'l') },
]

/** The Car note's values as written, with the unit a key names carried into the value ("Tank (L): 40" → "40 L"). */
export const toFields = (kv: Record<string, string>, FIELDS: typeof FIELDS_US = FIELDS_US): Fields => {
  const out = {} as Fields
  for (const f of FIELDS) {
    const hit = [[f.note, ''] as [string, string], ...f.aliases].find(([k]) => (kv[k.toLowerCase()] ?? '').trim() !== '')
    const v = hit ? kv[hit[0].toLowerCase()].trim() : ''
    // The key's unit goes after the number, also when a note follows it ("40 (nominal)" under Tank (L) is
    // "40 L (nominal)"); a unit already written in the value stays (Panel FT2 R2, Sol 1).
    const m = /^(\s*\d+(?:\.\d+)?)(\s*(?:[(#].*)?)$/.exec(v)
    out[f.key] = hit && hit[1] && m ? `${m[1].trim()} ${hit[1]}${m[2] ? ' ' + m[2].trim() : ''}` : v
  }
  return out
}

/** Figures written twice that disagree ("Tank (gal): 12" and "Tank (L): 60"): each field's keys with their values. */
export function rmpCarConflicts(kv: Record<string, string>, FIELDS: typeof FIELDS_US = FIELDS_US) {
  const out: { key: keyof Fields; label: string; lines: string[] }[] = []
  // Volumes only: a general "MPG:" beside "Stage MPG:" is a deliberate default, not a conflict.
  for (const f of FIELDS.filter(x => x.key === 'tank' || x.key === 'startGal')) {
    const seen = [[f.note, ''] as [string, string], ...f.aliases]
      .filter(([k], i, all) => all.findIndex(([x]) => x.toLowerCase() === k.toLowerCase()) === i)
      .map(([k, unit]) => {
        const raw = (kv[k.toLowerCase()] ?? '').trim()
        const m = /^(\s*\d+(?:\.\d+)?)(\s*(?:[(#].*)?)$/.exec(raw)
        return { k, raw, n: raw ? f.parse(unit && m ? `${m[1].trim()} ${unit}` : raw) : null }
      }).filter(x => x.raw && x.n != null)
    const vals = seen.map(x => x.n as number)
    if (vals.length > 1 && Math.max(...vals) - Math.min(...vals) > 0.02 * Math.max(...vals)) {
      out.push({ key: f.key, label: f.label.replace(/\s*\(.*\)$/, ''), lines: seen.map(x => `${x.k}: ${x.raw}`) })
    }
  }
  return out
}

/** The Car note's figures the plan can't read, in plain words: "Tank (gal): 40 qt" (an unknown unit, a decimal comma). */
export function rmpCarFigureProblems(kv: Record<string, string>, metric: boolean): string[] {
  const set = metric ? FIELDS_METRIC : FIELDS_US
  const fs = toFields(kv, set)
  // Two lines for one figure that disagree: say so; the plan and the stop callouts wait until one is removed (Panel v1 R2 Astra 5).
  const twice = rmpCarConflicts(kv, set).map(c => `Car note: ${c.label} is written twice and the figures disagree (${c.lines.join(', ')}). Keep one line.`)
  return twice.concat(set.filter(f => fs[f.key].trim() !== '' && f.parse(fs[f.key]) == null)
    .map(f => `Car note: ${f.label.replace(/\s*\(.*\)$/, '')} “${fs[f.key]}” isn't a figure the plan can read. Write a number, with gal, L, mpg or L/100km where it isn't the key's unit (${f.hint}).`))
}
