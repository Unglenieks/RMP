// RMP (P9, Daniel 2026-12-19): the Fuel page is retired. The plan works itself out in the Fuel and Car notes
// (NoteFuelPlan). An old /trips/:id/fuel link (a bookmark, a printed QR, an agent's message) opens the trip's notes with
// the Fuel note open: ?tab=collab picks the notes tab (desktop and phone), ?rmpNote=fuel opens the note (rmpOpenNoteFromUrl).
import { Navigate, useParams } from 'react-router'

export const rmpFuelNoteLink = (tripId: number | string): string => `/trips/${tripId}?tab=collab&rmpNote=fuel`

export default function FuelPlanRedirect() {
  const { id } = useParams()
  return <Navigate replace to={rmpFuelNoteLink(id ?? '')} />
}

/** Whether the address asks to open a note (`?rmpNote=`), so the phone shell lands on its notes. */
export const rmpNoteLink = (): boolean => typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('rmpNote')

/** The note an `?rmpNote=fuel|car` link asks to open, taken once: the parameter is removed from the address so a
 *  later visit to the notes doesn't open it again. Null when there is none or no note matches yet. */
export function rmpOpenNoteFromUrl<N extends { title?: string | null }>(notes: readonly N[]): N | null {
  if (typeof window === 'undefined') return null
  const url = new URL(window.location.href)
  const want = url.searchParams.get('rmpNote')
  if (!want || !notes.length) return null
  const re = want === 'car' ? /^car\b/i : /^fuel\b/i
  const hit = notes.find(n => re.test(String(n.title ?? '').trim())) ?? null
  url.searchParams.delete('rmpNote')
  window.history.replaceState(window.history.state, '', url.pathname + (url.search ? url.search : '') + url.hash)
  return hit
}
