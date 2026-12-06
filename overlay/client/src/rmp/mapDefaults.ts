// RMP map defaults: a movement plan is read on the map, so routes are on unless the user
// turns them off.
//  - The selected day's route (TREK's day-route toggle) starts on; an explicit off is kept.
//  - The whole-trip route overview (every day's drive in its own colour, with a day list)
//    starts on for every trip. TREK stores that switch only when it is on, so the "off" is
//    remembered here, per browser and trip.
import { useCallback, useState } from 'react'

export const RMP_DAY_ROUTE_DEFAULT_ON = true

const offKey = (tripId: number) => `rmp:overview-off:${tripId}`

function readOff(tripId: number): boolean {
  try { return localStorage.getItem(offKey(tripId)) === '1' } catch { return false }
}

/** Replaces TREK's account-stored overview switch: on unless turned off in this browser. */
export function useRmpOverviewView(tripId: number): [boolean, () => void] {
  const [state, setState] = useState(() => ({ tripId, off: readOff(tripId) }))
  const off = state.tripId === tripId ? state.off : readOff(tripId)
  const toggle = useCallback(() => {
    const next = !off
    try { if (next) localStorage.setItem(offKey(tripId), '1'); else localStorage.removeItem(offKey(tripId)) } catch { /* session only */ }
    setState({ tripId, off: next })
  }, [off, tripId])
  return [!off, toggle]
}

/** A stage venue with its own line stays a routed stop on the day's route; the line is drawn by the track layer
 *  (Panel FT3 R1, Opus R1-1: as a TREK "tour" it broke the rally day's routing on the phone). */
export const RMP_TRACKS_AS_STOPS = true
