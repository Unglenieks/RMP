import { collabNoteSchema } from '@trek/shared'
import type { CollabNoteData } from '../../src/components/Collab/collabModel'

// The in-flight write key includes the trip, even if two boards use the same note ID.
export function phoneNoteFixture(tripId: number, id: number, title: string, content: string): CollabNoteData {
  const note: CollabNoteData = {
    trip_id: tripId, id, user_id: 7, title, content, category: null,
    color: null, pinned: 0, website: null, username: 'Test crew',
    avatar: null, avatar_url: null, created_at: '2026-01-01T00:00:00Z',
    updated_at: null, attachments: [],
  }
  collabNoteSchema.parse(note)
  return note
}
