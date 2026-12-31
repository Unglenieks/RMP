// RMP fuel plan table: one row per stage, transit and fuel stop, used by Fuel, the crew brief and the printout.
import type React from 'react'
import type { FuelPlan } from './fuel'
import { KM_PER_MI, L_PER_GAL, fmtGal, galL } from './fuel'

// A metric plan leads with km and L, the units on the event's boards and at the pump (field test 4, F4).
const mkU = (mi: number, metric?: boolean) => metric
  ? <>{(mi * KM_PER_MI).toFixed(1)} km <span className="rmp-sub">({mi.toFixed(1)} mi)</span></>
  : <>{mi.toFixed(1)} mi <span className="rmp-sub">({(mi * KM_PER_MI).toFixed(1)} km)</span></>
export const volU = (g: number | null | undefined, metric?: boolean) => g == null ? '' : metric
  ? `${(Math.round(g * L_PER_GAL * 10) / 10).toFixed(1)} L (${(Math.round(g * 10) / 10).toFixed(1)} gal)`
  : galL(g)
const num = (g: number | null | undefined, metric?: boolean) => g == null ? '' : metric ? (g * L_PER_GAL).toFixed(1) : fmtGal(g)

export function FuelSummary({ plan, jugGal, notes = [], sources = [], metric }: { plan: FuelPlan; jugGal?: number | null; notes?: string[]; sources?: string[]; metric?: boolean }) {
  const mk = (mi: number) => mkU(mi, metric)
  const galL = (g?: number | null) => volU(g, metric)
  const jugs = jugGal && jugGal > 0 ? Math.ceil(plan.addGal / jugGal - 1e-9) : null
  // A jug is named in both units ("5 gal (19 L)"), and only the stops that add fuel count (field test 3, F10).
  const jugGalR = jugGal ? Math.round(jugGal * 10) / 10 : 0
  const jugName = jugGal ? (!metric && Math.abs(jugGalR - Math.round(jugGalR)) < 0.05 ? `${Math.round(jugGalR)} gal (${Math.round(jugGal * L_PER_GAL)} L)` : `${Math.round(jugGal * L_PER_GAL)} L`) : ''
  const adding = plan.adding
  const cells: [string, React.ReactNode][] = [
    ['Stage distance', mk(plan.stageMiles)],
    ['Fuel burned', <b>{galL(plan.burnGal)}</b>],
    ['Transit distance', mk(plan.transitMiles)],
    ['Fuel to add', <><b>{galL(plan.addGal)}</b> at {adding} stop{adding === 1 ? '' : 's'}{jugs != null ? <> · <b>{jugs} × {jugName} jug{jugs === 1 ? '' : 's'}</b></> : null}</>],
    ['Total competitive + transit', <><b>{mk(plan.stageMiles + plan.transitMiles)}</b>{plan.estimated ? <div className="rmp-warn">{plan.estimated} distance{plan.estimated === 1 ? ' is an estimate' : 's are estimates'} (~), not from the itinerary</div> : null}</>],
    ['Reserve kept', galL(plan.reserveGal)],
    ['Warnings', plan.warnings + notes.length > 0 ? <span className="rmp-warn">{plan.warnings + notes.length}{plan.warnings ? ' (see the table)' : ''}</span> : 'none'],
    ['Left at the finish', galL(plan.finishGal)],
  ]
  const rows: [string, React.ReactNode][][] = []
  for (let k = 0; k < cells.length; k += 2) rows.push(cells.slice(k, k + 2))
  return (
    <>
      <table className="rmp-table rmp-fuelsum"><tbody>
        {rows.map((r, i) => <tr key={i}>{r.flatMap(([k, v]) => [<td key={`${k}:k`}>{k}</td>, <td key={`${k}:v`}>{v}</td>])}</tr>)}
      </tbody></table>
      {sources.map((n, i) => <p key={`s${i}`} className="rmp-sub">{n}</p>)}
      {notes.map((n, i) => <p key={i} className="rmp-warn">! {n}</p>)}
    </>
  )
}

export default function FuelTable({ plan, metric, selectedLine }: { plan: FuelPlan; metric?: boolean; selectedLine?: number }) {
  const d = (mi: number) => (metric ? mi * KM_PER_MI : mi).toFixed(1)
  const d2 = (mi: number) => metric ? `${mi.toFixed(1)} mi` : `${(mi * KM_PER_MI).toFixed(1)} km`
  const v = (g: number) => num(g, metric)
  const vu = metric ? 'L' : 'gal'
  return (
    <table className="rmp-table rmp-fuel">
      <thead><tr><th>Item</th><th>{metric ? 'km' : 'Miles'}</th><th>Burn ({vu})</th><th>Add ({metric ? 'L / gal' : 'gal / L'})</th><th>In tank ({vu})</th><th>Notes</th></tr></thead>
      <tbody>{plan.rows.map((r, i) => {
        const it = r.item
        const fuel = it.kind === 'fuel'
        return (
          <tr key={i} aria-current={selectedLine === r.item.line ? true : undefined} className={fuel ? 'rmp-fuelstop' : undefined}>
            <td>{fuel ? <><span className="rmp-tag">Fuel</span> <b>{it.label || 'Fuel stop'}</b></> : <><span className="rmp-sub">{it.kind === 'stage' ? 'Stage' : 'Transit'} · </span>{it.label}</>}</td>
            <td className="rmp-num">{it.kind !== 'fuel' ? <>{it.est ? '~' : ''}{d(it.miles)}<div className="rmp-sub">{d2(it.miles)}</div></> : ''}</td>
            <td className="rmp-num">{r.burn != null ? v(r.burn) : ''}</td>
            <td className="rmp-num">{fuel && it.mode === 'unknown' ? '?' : r.add != null ? (r.add < 0.05 ? <span className="rmp-sub">none</span> : <><b>{v(r.add)}</b><div className="rmp-sub">{metric ? `${fmtGal(r.add)} gal` : `${(r.add * L_PER_GAL).toFixed(1)} L`}</div></>) : ''}</td>
            <td className="rmp-num">{v(r.after)}</td>
            <td>
              {fuel && r.nextMiles != null && <span className="rmp-sub">{it.mode === 'full' ? (r.add != null && r.add < 0.05 ? 'already full · ' : 'fill up · ') : it.mode === 'splash' ? `splash ${v(it.gal ?? 0)} ${vu} · ` : ''}next {d(r.nextMiles)} {metric ? 'km' : 'mi'} / {v(r.nextGal ?? 0)} {vu}</span>}
              {r.warn && <div className="rmp-warn">! {r.warn}</div>}
            </td>
          </tr>
        )
      })}</tbody>
    </table>
  )
}
