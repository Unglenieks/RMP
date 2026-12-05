// RMP fuel plan table: one row per stage, transit and fuel stop, used by the Fuel page and the printout.
import type { FuelPlan } from './fuel'
import { fmtGal } from './fuel'

export function FuelSummary({ plan }: { plan: FuelPlan }) {
  return (
    <table className="rmp-table rmp-kv"><tbody>
      <tr><td>Stage miles</td><td>{plan.stageMiles.toFixed(1)}</td></tr>
      <tr><td>Transit miles</td><td>{plan.transitMiles.toFixed(1)}</td></tr>
      <tr><td>Total competitive + transit</td><td><b>{(plan.stageMiles + plan.transitMiles).toFixed(1)} mi</b></td></tr>
      <tr><td>Fuel burned</td><td><b>{fmtGal(plan.burnGal)} gal</b></td></tr>
      <tr><td>Fuel to add</td><td><b>{fmtGal(plan.addGal)} gal</b> over {plan.stops} stop{plan.stops === 1 ? '' : 's'}</td></tr>
      <tr><td>Reserve kept</td><td>{fmtGal(plan.reserveGal)} gal</td></tr>
      <tr><td>Left at the finish</td><td>{fmtGal(plan.finishGal)} gal</td></tr>
      {plan.warnings > 0 && <tr><td>Warnings</td><td className="rmp-warn">{plan.warnings} (see the table)</td></tr>}
    </tbody></table>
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
            <td className="rmp-num">{r.add != null ? <b>{fmtGal(r.add)}</b> : ''}</td>
            <td className="rmp-num">{fmtGal(r.after)}</td>
            <td>
              {fuel && r.nextMiles != null && <span className="rmp-sub">{it.mode === 'full' ? 'fill up · ' : it.mode === 'splash' ? `splash ${it.gal} · ` : ''}next {r.nextMiles.toFixed(1)} mi / {fmtGal(r.nextGal)} gal</span>}
              {r.warn && <div className="rmp-warn">! {r.warn}</div>}
            </td>
          </tr>
        )
      })}</tbody>
    </table>
  )
}
