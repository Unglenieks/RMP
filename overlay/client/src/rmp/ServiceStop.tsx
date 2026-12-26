import { useEffect, useRef, useState } from 'react'
import type { RmpNoteFuel } from './NoteFuelPlan'
import { volU } from './FuelTable'
import './crewBook.css'

export function serviceAt(parsed: RmpNoteFuel, index: number) {
  const stops = (parsed.plan?.rows ?? []).filter(row => row.item.kind === 'fuel')
  const stop = stops[index] ?? stops[0]
  const arrival = stop ? stop.after - (stop.add ?? 0) : 0
  // An unread line, bad input, an unknown refuel or a dry tank up to this stop invalidates the callout. A warning
  // elsewhere in the rally (a splash that doesn't fit, a short reserve later on) doesn't: the callout shows this
  // stop's figures with its own warning next to them (Panel v1 R1 Neon 1).
  const rows = parsed.plan?.rows ?? []
  const upTo = stop ? rows.slice(0, rows.indexOf(stop) + 1) : []
  const showAdd = stop && Number.isFinite(stop.add) && stop.item.kind === 'fuel' && stop.item.mode !== 'unknown' &&
    !parsed.schedule.skipped.length && !parsed.plan?.missing.length && arrival >= 0 &&
    !upTo.some(r => r.after < 0 || (r.item.kind === 'fuel' && r.item.mode === 'unknown')) &&
    !parsed.problems.some(s => s.startsWith('Car note:') || s.includes('one of them is wrong'))
  return { stops, stop, arrival, showAdd }
}

/** The chosen service stop, kept across edits that leave it in the schedule (Panel v1 R1 Astra 7):
 *  follow the same stop by its label; fall back to the first stop only when it is gone. */
export function useServiceIndex(parsed: RmpNoteFuel): [number, (i: number) => void] {
  const labels = (parsed.plan?.rows ?? []).filter(r => r.item.kind === 'fuel').map(r => r.item.label)
  const key = labels.join('\u0001')
  const [index, setIndex] = useState(0)
  const last = useRef<string[]>(labels)
  useEffect(() => {
    const old = last.current
    last.current = labels
    const was = old[index]
    // The schedule up to and including the chosen stop is unchanged: keep it, whatever changed after it.
    if (was != null && labels.slice(0, index + 1).join('\u0001') === old.slice(0, index + 1).join('\u0001')) return
    // Otherwise follow the same visit: the same name, counted the same number of times from the start
    // (the second "Atlanta" stays the second, Panel v1 R2 Astra 2).
    const nth = old.slice(0, index + 1).filter(l => l === was).length - 1
    const hits = labels.flatMap((l, i) => (l === was ? [i] : []))
    const now = hits[nth] ?? (hits.length === 1 ? hits[0] : -1)
    if (now !== index) setIndex(now >= 0 ? now : 0)
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return [index, setIndex]
}

export default function ServiceStop({ parsed, index, choose, car }: {
  parsed: RmpNoteFuel, index: number, choose: (i: number) => void, car?: () => void
}) {
  const { stops, stop, arrival, showAdd } = serviceAt(parsed,index)
  const volume = (g?: number) => volU(g,parsed.metric)
  if (!stop) return null
  return <div className="cb-service">
    <label>Selected stop<select aria-label="Selected stop" value={stops.indexOf(stop)} onChange={e => choose(Number(e.target.value))}>
      {stops.map((s,i) => <option key={s.item.line} value={i}>{i+1}. {s.item.label}</option>)}
    </select></label>
    {showAdd ? <>
      {(stop.add ?? 0) < 0.05 ? <><small>Estimated add</small><strong>No fuel needed here</strong></>
        : <><small>Estimated add</small><strong>{volume(stop.add)}</strong></>}
      <div>Arrival {volume(arrival)} · Depart {volume(stop.after)}</div>
      <div>Reserve {volume(parsed.plan?.reserveGal)} · Next stretch {volume(stop.nextGal)}</div>
      {stop.warn && <p className="cb-warn">! {stop.warn}</p>}
    </> : <p className="cb-warn">Check the plan before fueling. No reliable top-up for this stop.</p>}
    {car && <button type="button" onClick={car}>Check saved car figures →</button>}
  </div>
}
