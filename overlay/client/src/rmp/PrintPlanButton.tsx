// RMP: "Print plan" pill in the trip header (desktop). Opens the Radix printout.
import { Printer } from 'lucide-react'
import { Link } from 'react-router'

export function rmpPrintPath(tripId: number | string, mine = false): string {
  return `/trips/${tripId}/print${mine ? '?mine=1' : ''}`
}

export default function PrintPlanButton({ tripId }: { tripId: number | string }) {
  return (
    <Link
      to={rmpPrintPath(tripId)}
      className="inline-flex flex-none items-center gap-1.5 rounded-full bg-surface-card py-1 ps-2 pe-3 text-content shadow-sm ring-1 ring-inset ring-edge-faint transition-colors hover:bg-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    >
      <Printer className="h-4 w-4 flex-none text-content-muted" aria-hidden="true" />
      <span className="text-caption font-semibold">Print plan</span>
    </Link>
  )
}
