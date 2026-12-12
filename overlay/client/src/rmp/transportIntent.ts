// RMP (P7 R1, Sol 6 / Fable F2 / Opus 1): Flight and Rental car live on the Bookings tab and in Add booking like every
// other booking. The booking chooser hands the picked type to the transport form through this one-shot slot, so the
// form opens on Flight or Rental car without a new prop on either editor.
import { useEffect } from 'react'
import type { Reservation } from '../types'
import type { TransportEditorSetters } from '../pages/tripPlanner/transportEditorOpeners'
import { TRANSPORT_TYPES } from '../utils/dayMerge'

let pending: string | null = null

export function rmpSetTransportType(type: string | null): void {
  pending = type
}

/** The type the chooser picked, once; null when the form was opened some other way. */
export function rmpTakeTransportType(): string | null {
  const t = pending
  pending = null
  return t
}

/** The booking's own transport type for the Bookings list: a Flight or Rental car is listed there (P7 R1). */
export const rmpIsListedTransport = (type: string | null | undefined, shown: (t: string) => boolean): boolean => !!type && shown(type)

/** The planner state both shells open the booking and transport editors with. */
export interface RmpTransportOpeners extends TransportEditorSetters {
  setShowReservationModal: (open: boolean) => void
  setEditingReservation: (r: Reservation | null) => void
}

/** RMP (P7 R2, Opus 7 / Fable 3): Flight or Rental car picked in a booking chooser. The booking editor closes and the
 *  transport form opens on that type with NO day picked: the chooser opened from the Bookings tab has no day of its own,
 *  and a seeded planner day read as the booking's (a rental saved on Thursday). The form asks for its days; Add waits for
 *  them (rmpTransportMissing). */
export function rmpOpenTransportOfType(s: RmpTransportOpeners, type: string): void {
  s.setShowReservationModal(false)
  s.setEditingReservation(null)
  s.setEditingTransport(null)
  s.setTransitPrefill(null)
  s.setTransitJourney(null)
  s.setTransportModalAutomated(false)
  s.setTransportModalDayId(null)
  rmpSetTransportType(type)
  s.setShowTransportModal(true)
}

/** RMP (P7 R2, Neon 1 / Fable 1): a saved transport booking (a Flight or Rental car) is edited in the transport form only.
 *  The generic booking editor knows nothing of its airports, legs, airline and number and saved `metadata: {}` over them. */
export const rmpIsTransportBooking = (r: { type?: string | null } | null | undefined): boolean => !!r?.type && TRANSPORT_TYPES.has(r.type)

/** Opens the transport form on a saved transport booking from the generic booking editor's entry points (the phone
 *  Bookings tab's pencil, or a stray open of the booking editor): the booking editor closes first. */
export function rmpEditTransport(s: RmpTransportOpeners, r: Reservation): void {
  s.setShowReservationModal(false)
  s.setEditingReservation(null)
  s.setEditingTransport(r)
  s.setTransportModalDayId(r.day_id ?? null)
  s.setTransportModalAutomated(false)
  s.setTransitPrefill(null)
  s.setTransitJourney(null)
  s.setShowTransportModal(true)
}

/** Both openers bound to a planner's state, for useTripPlanner to hand to both shells (one hook line). */
export function rmpTransportOpeners(s: RmpTransportOpeners) {
  return {
    rmpOpenTransportOfType: (type: string) => rmpOpenTransportOfType(s, type),
    rmpEditTransport: (r: Reservation) => rmpEditTransport(s, r),
  }
}

/** The guard behind every entry point: the generic booking editor opened on a saved transport booking hands it to the
 *  transport form at once, before anything can be saved (P7 R2, Neon 1 / Fable 1). Both shells' planner runs it. */
export function useRmpTransportEditGuard(open: boolean, editing: Reservation | null | undefined, s: RmpTransportOpeners): void {
  useEffect(() => {
    if (open && editing && rmpIsTransportBooking(editing)) rmpEditTransport(s, editing)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing])
}
