// RMP: who is on a row. TREK draws a row's people as the first letter of their username;
// a guest (crew without an account) has an internal username "guest-<uuid>", so every crew
// row read "G G G G". Names come from the trip's member list (guests included) instead.
import { useEffect, useState } from 'react'
import { apiClient } from '../api/client'

type Any = Record<string, any>
const cache = new Map<string, Map<number, string>>()

export function useRmpPeople(tripId: number | string | null | undefined): Map<number, string> {
  const key = String(tripId ?? '')
  const [names, setNames] = useState<Map<number, string>>(() => cache.get(key) ?? new Map())
  useEffect(() => {
    if (!key) return
    let live = true
    apiClient.get(`/trips/${key}/members`).then(r => {
      const list: Any[] = [r.data?.owner, ...(r.data?.members || [])].filter(Boolean)
      const m = new Map<number, string>(list.map(u => [u.id, String(u.username || '')]))
      cache.set(key, m)
      if (live) setNames(m)
    }).catch(() => {})
    return () => { live = false }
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
