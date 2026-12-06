// RMP: who is on a row. TREK draws a row's people as the first letter of their username;
// a guest (crew without an account) has an internal username "guest-<uuid>", so every crew
// row read "G G G G". Names come from the trip's member list (guests included) instead.
import { useEffect, useState } from 'react'
import { apiClient } from '../api/client'
import { useTripStore } from '../store/tripStore'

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

const inflight = new Map<string, Promise<Map<number, string> | null>>()
/** The trip's people by name, one fetch per trip however many lists ask while it is in flight. */
function fetchPeople(key: string): Promise<Map<number, string> | null> {
  const pending = inflight.get(key)
  if (pending) return pending
  const p = apiClient.get(`/trips/${key}/members`).then(r => {
    const list: Any[] = [r.data?.owner, ...(r.data?.members || [])].filter(Boolean)
    const m = new Map<number, string>(list.map(u => [u.id, String(u.username || '')]))
    crewCache.set(key, new Set([r.data?.owner?.id, ...(r.data?.members || []).filter((u: Any) => u.is_guest).map((u: Any) => u.id)].filter((x): x is number => x != null)))
    cache.set(key, m)
    return m
  }).catch(() => null).finally(() => { if (inflight.get(key) === p) inflight.delete(key) })
  inflight.set(key, p)
  return p
}

export function useRmpPeople(tripId: number | string | null | undefined): Map<number, string> {
  const key = String(tripId ?? '')
  const [names, setNames] = useState<Map<number, string>>(() => cache.get(key) ?? new Map())
  useEffect(() => {
    if (!key) return
    watchPeopleChanges()
    let live = true
    // One request per trip at a time, shared by every open name list: a guest rename used to fire one GET per mounted
    // row (P6 R2, Neon 2).
    const load = () => fetchPeople(key).then(m => { if (live && m) setNames(m) })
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

/** After a guest is renamed (Plan settings → people), the rows and bookings already loaded still carry the old name: the
 *  participants' and travelers' usernames are rewritten from the fresh roster, so the planner shows the new name without a
 *  reload (field test 4, B9; P6 R1, Neon 2). Nothing is written when no name changed. */
export function rmpRenamePeople(roster: readonly { id: number; username?: string | null; display_name?: string | null }[]): void {
  const byId = new Map(roster.map(m => [Number(m.id), m]))
  const st = useTripStore.getState() as Any
  let changed = false
  const fix = (p: Any): Any => {
    const m = byId.get(Number(p?.user_id ?? p?.id)); if (!m) return p
    const username = m.username ?? p.username, display_name = m.display_name ?? p.display_name
    if (username === p.username && display_name === p.display_name) return p
    changed = true; return { ...p, username, display_name }
  }
  const assignments = Object.fromEntries(Object.entries(st.assignments || {}).map(([k, list]) => [k, ((list as Any[]) || []).map(a => a?.participants?.length ? { ...a, participants: a.participants.map(fix) } : a)]))
  const reservations = ((st.reservations || []) as Any[]).map(r => r?.travelers?.length ? { ...r, travelers: r.travelers.map(fix) } : r)
  if (changed) useTripStore.setState({ assignments, reservations } as never)
}
