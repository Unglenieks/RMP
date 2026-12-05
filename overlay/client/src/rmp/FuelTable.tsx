// RMP fuel plan table: one row per stage, transit and fuel stop, used by the Fuel page and the printout.
import type React from 'react'
import type { FuelPlan } from './fuel'
import { L_PER_GAL, fmtGal, galL } from './fuel'

export function FuelSummary({ plan, jugGal, notes = [] }: { plan: FuelPlan; jugGal?: number | null; notes?: string[] }) {
  const jugs = jugGal && jugGal > 0 ? Math.ceil(plan.addGal / jugGal - 1e-9) : null
  const cells: [string, React.ReactNode][] = [
    ['Stage miles', plan.stageMiles.toFixed(1)],
    ['Fuel burned', <b>{galL(plan.burnGal)}</b>],
    ['Transit miles', plan.transitMiles.toFixed(1)],
    ['Fuel to add', <><b>{galL(plan.addGal)}</b> over {plan.stops} stop{plan.stops === 1 ? '' : 's'}{jugs != null ? <> · <b>{jugs} × {Math.round(jugGal! * L_PER_GAL)} L jugs</b></> : null}</>],
    ['Total competitive + transit', <b>{(plan.stageMiles + plan.transitMiles).toFixed(1)} mi</b>],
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
      {notes.map((n, i) => <p key={i} className="rmp-warn">! {n}</p>)}
    </>
  )
}

export default function FuelTable({ plan }: { plan: FuelPlan }) {
  return (
    <table className="rmp-table rmp-fuel">
      <thead><tr><th>Item</th><th>Miles</th><th>Burn (gal)</th><th>Add (gal)</th><th>In tank (gal)</th><th>Notes</th></tr></thead>
      <tbody>{plan.rows.map((r, i) => {
        const it = r.item
        const fuel = it.kind === 'fuel'
        return (
          <tr key={i} className={fuel ? 'rmp-fuelstop' : undefined}>
            <td>{fuel ? <><span className="rmp-tag">Fuel</span> <b>{it.label || 'Fuel stop'}</b></> : <><span className="rmp-sub">{it.kind === 'stage' ? 'Stage' : 'Transit'} · </span>{it.label}</>}</td>
            <td className="rmp-num">{it.kind !== 'fuel' ? it.miles.toFixed(1) : ''}</td>
            <td className="rmp-num">{r.burn != null ? fmtGal(r.burn) : ''}</td>
            <td className="rmp-num">{r.add != null ? <><b>{fmtGal(r.add)}</b><div className="rmp-sub">{(r.add * L_PER_GAL).toFixed(1)} L</div></> : ''}</td>
            <td className="rmp-num">{fmtGal(r.after)}</td>
            <td>
              {fuel && r.nextMiles != null && <span className="rmp-sub">{it.mode === 'full' ? 'fill up · ' : it.mode === 'splash' ? `splash ${fmtGal(it.gal)} gal · ` : ''}next {r.nextMiles.toFixed(1)} mi / {fmtGal(r.nextGal)} gal</span>}
              {r.warn && <div className="rmp-warn">! {r.warn}</div>}
            </td>
          </tr>
        )
      })}</tbody>
    </table>
  )
}
