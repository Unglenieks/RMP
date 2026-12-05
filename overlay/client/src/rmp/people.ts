// RMP: who is on a row. TREK draws a row's people as the first letter of their username;
// a guest (crew without an account) has an internal username "guest-<uuid>", so every crew
// row read "G G G G". Names come from the trip's member list (guests included) instead.
import { useEffect, useState } from 'react'
import { apiClient } from '../api/client'

type Any = Record<string, any>
const cache = new Map<string, Map<number, string>>()
// The crew of each trip: its owner and its guests (accounts like the admin/agent that set a plan up are not crew).
const crewCache = new Map<string, Set<number>>()
export const rmpCrew = (tripId: number | string | null | undefined): Set<number> => crewCache.get(String(tripId ?? '')) ?? new Set()
const listeners = new Map<string, Set<() => void>>()

// A guest renamed or a member added or removed anywhere in the app: every open name list of that trip reloads, so
// rows don't keep showing "Crew 2" until a page reload (field test 4, B9).
let watching = false
function watchPeopleChanges() {
  if (watching) return
  watching = true
  apiClient.interceptors.response.use(res => {
    const m = /\/trips\/(\d+)\/(guests|members)\b/.exec(String(res.config?.url || ''))
    if (m && String(res.config?.method || 'get').toLowerCase() !== 'get') listeners.get(m[1])?.forEach(f => f())
    return res
  })
}

export function useRmpPeople(tripId: number | string | null | undefined): Map<number, string> {
  const key = String(tripId ?? '')
  const [names, setNames] = useState<Map<number, string>>(() => cache.get(key) ?? new Map())
  useEffect(() => {
    if (!key) return
    watchPeopleChanges()
    let live = true
    const load = () => apiClient.get(`/trips/${key}/members`).then(r => {
      const list: Any[] = [r.data?.owner, ...(r.data?.members || [])].filter(Boolean)
      const m = new Map<number, string>(list.map(u => [u.id, String(u.username || '')]))
      crewCache.set(key, new Set([r.data?.owner?.id, ...(r.data?.members || []).filter((u: Any) => u.is_guest).map((u: Any) => u.id)].filter((x): x is number => x != null)))
      cache.set(key, m)
      if (live) setNames(m)
    }).catch(() => {})
    void load()
    const set = listeners.get(key) ?? new Set()
    set.add(load)
    listeners.set(key, set)
    return () => { live = false; set.delete(load) }
  }, [key])
  return names
}

/** The name to show for a participant: the member list's, else its own unless that is a guest id. */
export function rmpPersonName(p: Any, names: Map<number, string>): string {
  const n = names.get(p.user_id ?? p.id) || p.username || ''
  return /^guest-[0-9a-f-]{8,}$/i.test(n) ? '' : n
}

/** Initials of the name before any "· role" ("Casey Holm · Rear & tires" → "CH"); "?" when unknown. */
export function rmpInitials(p: Any, names: Map<number, string>): string {
  // "Driver (client)" is "D", not "D(" (field test 2, L10).
  const n = rmpPersonName(p, names).split('·')[0].replace(/\([^)]*\)/g, ' ').replace(/[^\p{L}\p{N}\s'-]/gu, ' ').trim()
  if (!n) return '?'
  const words = n.split(/\s+/).filter(Boolean)
  return ((words[0]?.[0] || '') + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase()
}
