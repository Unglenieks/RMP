// RMP: the "Print plan" pill in the trip header (desktop): opens the Radix printout. (P9: the Fuel pill is gone; the fuel
// plan works itself out in the Fuel and Car notes, and /trips/:id/fuel opens the Fuel note.)
import { Printer } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Link } from 'react-router'

export function rmpPrintPath(tripId: number | string, mine = false): string {
  return `/trips/${tripId}/print${mine ? '?mine=1' : ''}`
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
    </>
  )
}
