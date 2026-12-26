/**
 * RMP: the crew brief on a share link (field test 2, M2). Crew without accounts use the link, but it
 * showed no one per row, no phone numbers and no fuel plan. When the plan's owner turns on the link's
 * "Crew brief" (TREK's Chat permission, whose chat RMP hides), the shared payload also carries the
 * Contacts, Car and Fuel collab notes and the names of each row's people. Off by default, as before.
 */
export interface RmpBriefNote { title: string; content: string }
export interface RmpCrewBrief { notes: RmpBriefNote[] }

// Prefer a canonical role over older titled variants, regardless of pinning or
// creation order. An ordinary "Car repairs" note must never replace the event car.
export function rmpBookNote<N extends { title?: string | null }>(notes: readonly N[], role: 'car' | 'fuel' | 'contacts') {
  const title = (n: N) => String(n.title ?? '').trim().toLowerCase()
  const legacy = role === 'car' ? /^car(?:\s+#?[\d]+[a-z]?|\s*[-·:–—]\s*.+)$/i :
    role === 'fuel' ? /^fuel(?:\s+(?:plan|schedule)|\s*[-·:–—]\s*.+)$/i : /^contacts?(?:\s*[-·:–—]\s*.+)?$/i
  // Among equal matches take the oldest note (lowest id), so the chief's book, the share brief, print and the
  // CLI agree whatever order the board sorts by (pinned, last updated). Panel v1 R1 Astra 3.
  const first = (match: (n: N) => boolean) => {
    const hits = notes.filter(match)
    const id = (n: N) => Number((n as { id?: unknown }).id)
    return hits.every(n => Number.isFinite(id(n))) ? hits.sort((x, y) => id(x) - id(y))[0] : hits[0]
  }
  return first(n => title(n) === role) ?? first(n => legacy.test(title(n)))
}

/** How many notes claim a Crew Book role, so the book can say which one it uses. */
export function rmpBookDuplicates<N extends { title?: string | null }>(notes: readonly N[], role: 'car' | 'fuel' | 'contacts') {
  const chosen = rmpBookNote(notes, role)
  return chosen ? notes.filter(n => String(n.title ?? '').trim().toLowerCase() === String(chosen.title ?? '').trim().toLowerCase()).length : 0
}

export function rmpBriefNotes(notes: { title?: string | null; content?: string | null }[]): RmpBriefNote[] {
  const included = new Set((['car','fuel','contacts'] as const).map(role => rmpBookNote(notes,role)))
  return notes.filter(n => included.has(n))
    .map(n => ({ title: String(n.title || '').trim(), content: String(n.content || '') }))
}

/** "guest-<uuid>" is an internal name, never shown. */
export function rmpPublicName(name: string | null | undefined): string {
  const n = String(name || '').trim()
  return /^guest-[0-9a-f-]{8,}$/i.test(n) ? '' : n
}

/** A booking's type in the app's words, for the calendar feed (TREK writes its ids: "tour", "hotel"). */
const TYPE_LABELS: Record<string, string> = {
  hotel: 'Lodging', tour: 'Entry, permits & tickets', event: 'Event', car: 'Rental car', parking: 'Parking', other: 'Other',
  flight: 'Flight', train: 'Train', bus: 'Bus', ferry: 'Ferry', restaurant: 'Restaurant', taxi: 'Taxi',
}
export function rmpBookingTypeLabel(type: string | null | undefined): string {
  const t = String(type || '')
  return TYPE_LABELS[t] ?? t
}
