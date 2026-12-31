import { useLayoutEffect, useRef, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react'
import { useAuthStore } from '../store/authStore'
import type { CollabNoteData } from '../components/Collab/collabModel'
import type { RmpBase } from './noteGuard'

type Identity = Pick<CollabNoteData, 'trip_id' | 'id'>
// `base`: the version the draft's text was made from, which an editor that inherits the draft must keep (Panel 2 R1 Astra 1).
type Draft = Pick<CollabNoteData, 'title' | 'content' | 'category' | 'website'> & { base?: RmpBase }

// Tab changes unmount the board but do not cancel its PUT. Keep only in-flight
// text in this app instance. Never store files, persist drafts or replay writes.
const pending = new Map<string, Draft>()
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function notify() {
  for (const listener of listeners) listener()
}
const key = (note: Identity) => JSON.stringify([useAuthStore.getState().user?.id, note.trip_id, note.id])

export function usePendingNote(note: Identity | null) {
  return useSyncExternalStore(subscribe, () => note ? pending.get(key(note)) : undefined)
}

// Claim synchronously as two mounted editors can both have rendered Save enabled.
export function beginNoteWrite(note: Identity, draft: Draft) {
  const id = key(note)
  if (pending.has(id)) return null
  pending.set(id, draft)
  const release = () => {
    unsubscribe()
    if (pending.get(id) !== draft) return
    pending.delete(id)
    notify()
  }
  // A logout invalidates old text even when the same account signs in again.
  const unsubscribe = useAuthStore.subscribe((next, prev) => {
    if (next.user?.id !== prev.user?.id) release()
  })
  notify()
  return release
}

// The old board's setNotes is dead after unmount and the writer's own socket
// gets no echo. Relay the actual server row only to boards that inherited a PUT.
const boards = new Set<(draft: Draft, row: CollabNoteData) => void>()
// The row each write produced, kept only for a write that succeeded: an editor that inherited the draft moves its base
// to it, and keeps the old base (so a retry is refused) when the write failed or was refused (Panel 2 R1 Astra 1).
const landed = new WeakMap<Draft, CollabNoteData>()
export const noteLanded = (draft: Draft) => landed.get(draft)

export function noteReceipt(tripId: number, id: number) {
  const identity = key({ trip_id: tripId, id })
  const draft = pending.get(identity)
  return (row: CollabNoteData) => {
    if (draft && row.id === id && row.trip_id === tripId) landed.set(draft, row)
    if (!draft || pending.get(identity) !== draft || row.id !== id || row.trip_id !== tripId) return
    for (const receive of boards) receive(draft, row)
  }
}

export function useInheritedWrites<N extends { id: number }>(tripId: number, loading: boolean, setNotes: Dispatch<SetStateAction<N[]>>) {
  const buffer = useRef(new Map<number, CollabNoteData>())
  const ready = useRef(false)
  useLayoutEffect(() => {
    const inherited = new WeakSet(pending.values())
    if (!pending.size) return
    function receive(draft: Draft, row: CollabNoteData) {
      if (row.trip_id !== tripId || !inherited.has(draft)) return
      if (ready.current) setNotes(notes => notes.map(note => note.id === row.id ? { ...note, ...row } : note))
      else buffer.current.set(row.id, row)
    }
    boards.add(receive)
    return () => { boards.delete(receive) }
  }, [tripId, setNotes])

  useLayoutEffect(() => {
    ready.current = !loading
    if (loading || !buffer.current.size) return
    const rows = buffer.current
    buffer.current = new Map()
    setNotes(notes => notes.map(note => rows.has(note.id) ? { ...note, ...rows.get(note.id) } : note))
  }, [loading, setNotes])
}
