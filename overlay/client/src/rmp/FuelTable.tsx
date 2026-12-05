// RMP fuel plan table: one row per stage, transit and fuel stop, used by the Fuel page and the printout.
import type React from 'react'
import type { FuelPlan } from './fuel'
import { KM_PER_MI, L_PER_GAL, fmtGal, galL } from './fuel'

const mk = (mi: number) => <>{mi.toFixed(1)} mi <span className="rmp-sub">({(mi * KM_PER_MI).toFixed(1)} km)</span></>

export function FuelSummary({ plan, jugGal, notes = [], sources = [] }: { plan: FuelPlan; jugGal?: number | null; notes?: string[]; sources?: string[] }) {
  const jugs = jugGal && jugGal > 0 ? Math.ceil(plan.addGal / jugGal - 1e-9) : null
  // A jug is named in both units ("5 gal (19 L)"), and only the stops that add fuel count (field test 3, F10).
  const jugGalR = jugGal ? Math.round(jugGal * 10) / 10 : 0
  const jugName = jugGal ? (Math.abs(jugGalR - Math.round(jugGalR)) < 0.05 ? `${Math.round(jugGalR)} gal (${Math.round(jugGal * L_PER_GAL)} L)` : `${Math.round(jugGal * L_PER_GAL)} L`) : ''
  const adding = plan.rows.filter(r => r.item.kind === 'fuel' && (r.add ?? 0) >= 0.05).length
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

export default function FuelTable({ plan }: { plan: FuelPlan }) {
  return (
    <table className="rmp-table rmp-fuel">
      <thead><tr><th>Item</th><th>Miles</th><th>Burn (gal)</th><th>Add (gal / L)</th><th>In tank (gal)</th><th>Notes</th></tr></thead>
      <tbody>{plan.rows.map((r, i) => {
        const it = r.item
        const fuel = it.kind === 'fuel'
        return (
          <tr key={i} className={fuel ? 'rmp-fuelstop' : undefined}>
            <td>{fuel ? <><span className="rmp-tag">Fuel</span> <b>{it.label || 'Fuel stop'}</b></> : <><span className="rmp-sub">{it.kind === 'stage' ? 'Stage' : 'Transit'} · </span>{it.label}</>}</td>
            <td className="rmp-num">{it.kind !== 'fuel' ? <>{it.est ? '~' : ''}{it.miles.toFixed(1)}<div className="rmp-sub">{(it.miles * KM_PER_MI).toFixed(1)} km</div></> : ''}</td>
            <td className="rmp-num">{r.burn != null ? fmtGal(r.burn) : ''}</td>
            <td className="rmp-num">{fuel && it.mode === 'unknown' ? '?' : r.add != null ? (r.add < 0.05 ? <span className="rmp-sub">none</span> : <><b>{fmtGal(r.add)}</b><div className="rmp-sub">{(r.add * L_PER_GAL).toFixed(1)} L</div></>) : ''}</td>
            <td className="rmp-num">{fmtGal(r.after)}</td>
            <td>
              {fuel && r.nextMiles != null && <span className="rmp-sub">{it.mode === 'full' ? (r.add != null && r.add < 0.05 ? 'already full · ' : 'fill up · ') : it.mode === 'splash' ? `splash ${fmtGal(it.gal)} gal · ` : ''}next {r.nextMiles.toFixed(1)} mi / {fmtGal(r.nextGal)} gal</span>}
              {r.warn && <div className="rmp-warn">! {r.warn}</div>}
            </td>
          </tr>
        )
      })}</tbody>
    </table>
  )
}
