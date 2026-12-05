// RMP: "Print plan" and "Fuel" pills in the trip header (desktop). Open the Radix printout
// and the fuel planner.
import { Fuel, Printer } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Link } from 'react-router'

export function rmpPrintPath(tripId: number | string, mine = false): string {
  return `/trips/${tripId}/print${mine ? '?mine=1' : ''}`
}

export function rmpFuelPath(tripId: number | string): string {
  return `/trips/${tripId}/fuel`
}

function Pill({ to, icon: Icon, label }: { to: string; icon: LucideIcon; label: string }) {
  return (
    <Link
      to={to}
      className="inline-flex flex-none items-center gap-1.5 rounded-full bg-surface-card py-1 ps-2 pe-3 text-content shadow-sm ring-1 ring-inset ring-edge-faint transition-colors hover:bg-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    >
      <Icon className="h-4 w-4 flex-none text-content-muted" aria-hidden="true" />
      <span className="text-caption font-semibold">{label}</span>
    </Link>
  )
}

export default function PrintPlanButton({ tripId }: { tripId: number | string }) {
  return (
    <>
      <Pill to={rmpPrintPath(tripId)} icon={Printer} label="Print plan" />
      <Pill to={rmpFuelPath(tripId)} icon={Fuel} label="Fuel" />
    </>
  )
}
