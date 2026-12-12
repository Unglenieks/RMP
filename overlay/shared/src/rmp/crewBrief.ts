/**
 * RMP: the crew brief on a share link (field test 2, M2). Crew without accounts use the link, but it
 * showed no one per row, no phone numbers and no fuel plan. When the plan's owner turns on the link's
 * "Crew brief" (TREK's Chat permission, whose chat RMP hides), the shared payload also carries the
 * Contacts, Car and Fuel collab notes and the names of each row's people. Off by default, as before.
 */
export interface RmpBriefNote { title: string; content: string }
export interface RmpCrewBrief { notes: RmpBriefNote[] }

const BRIEF_NOTES = /^(contacts?|car|fuel)\b/i

export function rmpBriefNotes(notes: { title?: string | null; content?: string | null }[]): RmpBriefNote[] {
  return notes
    .filter(n => BRIEF_NOTES.test(String(n.title || '').trim()))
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
