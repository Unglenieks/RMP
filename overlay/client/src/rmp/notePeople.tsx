// RMP: who a place-less row is for. A place row has participants; a day note ("Tow crew leaves 05:45") had only a
// "[Tow crew]" tag in its text, which could not follow a roster change, filter "Only my rows" or reach the share
// page and calendar as people (Panel FT2 F5). Notes now keep their people as user ids (day_notes.rmp_people), picked
// here like a row's participants; the text tag stays readable for old notes until `rmp check --fix` converts it.
import { rmpCrew, rmpPersonName, useRmpPeople } from './people'
import { useTripStore } from '../store/tripStore'

type Any = Record<string, any>

/** A note's people as user ids ([] for nobody in particular). The server stores them as a JSON array. */
export function rmpNotePeopleIds(note: Any | null | undefined): number[] {
  const raw = note?.rmp_people
  if (Array.isArray(raw)) return raw.map(Number).filter(Number.isFinite)
  if (typeof raw !== 'string' || !raw) return []
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : [] } catch { return [] }
}

/** The names of a note's people who are still on the trip, in the trip's member order. */
export function rmpNotePeopleNames(note: Any | null | undefined, names: Map<number, string>): string[] {
  const ids = new Set(rmpNotePeopleIds(note))
  return [...names.entries()].filter(([id]) => ids.has(id)).map(([id, n]) => rmpPersonName({ user_id: id, username: n }, names).split('·')[0].trim()).filter(Boolean)
}

/** Toggle chips of the trip's people for a note editor (desktop dialog and phone sheet). */
export function RmpNotePeoplePicker({ tripId, value, onChange, label, chipClass = '' }: {
  tripId: number | string | null | undefined
  value: number[]
  onChange: (ids: number[]) => void
  label: React.ReactNode
  chipClass?: string
}) {
  const names = useRmpPeople(tripId)
  const assignments = useTripStore(s => s.assignments)
  // The crew, plus anyone already on a row or on this note: an admin or agent account that only set the plan up is
  // not offered (Panel FT3 R1, Sol and Astra).
  const crew = new Set(rmpCrew(tripId))
  for (const list of Object.values(assignments || {}) as Any[][]) for (const a of list || []) for (const p of a.participants || []) crew.add(p.user_id)
  for (const id of value) crew.add(id)
  const people = [...names.entries()].filter(([id]) => !crew.size || crew.has(id))
    .map(([id, n]) => ({ id, name: rmpPersonName({ user_id: id, username: n }, names) })).filter(p => p.name)
  if (!people.length) return null
  const on = new Set(value)
  return (
    <div className="min-w-0" data-rmp-note-people>
      <div className="mb-[5px] flex items-center justify-between gap-2">
        <span>{label}</span>
        <span className="text-[11px] text-content-faint">{value.length ? `${value.filter(id => names.has(id)).length} picked` : 'Nobody picked: the whole team'}</span>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group">
        {people.map(p => {
          const sel = on.has(p.id)
          return (
            <button key={p.id} type="button" aria-pressed={sel}
              onClick={() => onChange(sel ? value.filter(v => v !== p.id) : [...value, p.id])}
              className={`rounded-full border px-2.5 py-1 text-[12px] ${sel ? 'border-accent bg-accent text-accent-on font-semibold' : 'border-edge text-content-secondary'} ${chipClass}`}>
              {p.name.split('·')[0].trim()}
            </button>
          )
        })}
        {value.length > 0 && (
          <button type="button" className="px-1 text-[12px] underline text-content-faint" onClick={() => onChange([])}>Clear</button>
        )}
      </div>
    </div>
  )
}

/** The names under a note row in the day plan (desktop and phone), like a place row's people. */
export function RmpNotePeopleLine({ note, tripId, className = '' }: { note: Any; tripId: number | string | null | undefined; className?: string }) {
  const names = useRmpPeople(tripId)
  const who = rmpNotePeopleNames(note, names)
  if (!who.length) return null
  return <div className={`whitespace-normal break-words ${className}`} data-rmp-note-people-line>{who.join(', ')}</div>
}

/** The people a booking or row can be for: the crew (owner and guests), anyone already on a row, and whoever is
 *  already picked; an admin or agent account that only set the plan up is left out (Panel FT3 R2, Sol). */
export function rmpCrewMembers<T extends { id: number }>(members: T[], tripId: number | string | null | undefined, picked: Iterable<number> = []): T[] {
  const crew = new Set(rmpCrew(tripId))
  if (!crew.size) return members
  for (const list of Object.values(useTripStore.getState().assignments || {}) as Any[][]) for (const a of list || []) for (const p of a.participants || []) crew.add(p.user_id)
  for (const id of picked) crew.add(id)
  return members.filter(m => crew.has(m.id))
}

/** How many people are on the plan: crew accounts among `members` plus `guestCount` separate guests; an admin or
 *  agent account that only set the plan up is not counted (P5 R3, Fable F2: "6 people" for a crew of 5). */
export function useRmpCrewCount(tripId: number | string | null | undefined, members: { id: number }[], guestCount = 0): number {
  useRmpPeople(tripId)
  return rmpCrewMembers(members, tripId).length + guestCount
}
