import { useState } from 'react'
import { isAfterMidnight } from '@trek/shared'
import { rmpPersonName, useRmpPeople } from './people'

/**
 * RMP: on a rally day one venue carries many rows (the service park has eight on Saturday: in, out,
 * lunch, lights…). TREK's phone sheets are about the venue, so tapping "Service 2 OUT" showed the
 * service park and its editor opened on the venue's name and address, with the row's own text and
 * times below the fold: the crew chief moved the wrong control time (field test 2, F1).
 * These pieces put the row first: which day, which time, what it says, then the venue folded.
 */
type Any = Record<string, any>

const clock = (t?: string | null) => {
  const m = /(\d{1,2}):(\d{2})/.exec(t || '')
  return m ? `${m[1].padStart(2, '0')}:${m[2]}${isAfterMidnight(t) ? ' +1' : ''}` : ''
}
const nextDayLabel = (date: string) => {
  const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
}
const dayShort = (day: Any) => {
  if (!day?.date) return day?.title || ''
  const d = new Date(`${day.date}T12:00:00`)
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}
const startOf = (a: Any) => a?.assignment_time ?? a?.place?.place_time ?? null
const endOf = (a: Any) => a?.assignment_end_time ?? a?.place?.end_time ?? null

/** "Sat, Nov 21 · 11:33 · Restart: SS A4 Old Detlor 2…" for a visit chip. */
export function rmpVisitLabel(day: Any, a: Any, fallback: string): string {
  const parts = [dayShort(day) || fallback, clock(startOf(a)), String(a?.notes || '').trim()].filter(Boolean)
  const s = parts.join(' · ')
  return s.length > 52 ? `${s.slice(0, 51)}…` : s
}

/** The tapped row, above the venue's details in the phone place sheet. */
export function RmpRowCard({ assignment, day, tripId }: { assignment: Any | null | undefined; day: Any | null | undefined; tripId: number | string }) {
  const names = useRmpPeople(tripId)
  if (!assignment) return null
  const start = clock(startOf(assignment)), end = clock(endOf(assignment))
  const people = (assignment.participants || []).map((p: Any) => rmpPersonName(p, names)).filter(Boolean)
  return (
    <div className="mt-3 rounded-[14px] border border-[color:var(--m-rowbr)] px-3 py-[10px]" data-rmp-row>
      <div className="text-[0.6875rem] font-semibold uppercase tracking-[.08em] text-m-muted">This row · {dayShort(day)}</div>
      <div className="mt-1 text-[0.875rem] font-semibold">
        {start && <span className="me-2 tabular-nums">{start}{end ? `–${end}` : ''}</span>}
        {String(assignment.notes || '').trim() || <span className="text-m-muted">(no text)</span>}
      </div>
      {people.length > 0 && <div className="mt-1 text-[0.75rem] text-m-muted">{people.join(', ')}</div>}
    </div>
  )
}

/** Top of the phone place editor when it was opened on a row: the row's day, text and times first. */
export function RmpRowHead({ day, rowsHere, children, note, onNote, fieldClass, time }: {
  day: Any | null | undefined
  /** The row's time as typed: 00:00–03:59 is the night after this day (+1), said here with its date (field test 5 F1;
   *  Panel FT3 R10, Sol). */
  time?: string | null
  rowsHere: number
  note: string
  onNote: (v: string) => void
  fieldClass: string
  children: React.ReactNode
}) {
  return (
    <div className="mb-3 rounded-[14px] border border-[color:var(--m-rowbr)] px-3 py-[10px]" data-rmp-row-head>
      <div className="text-[0.6875rem] font-semibold uppercase tracking-[.08em] text-m-muted">
        Editing one row · {dayShort(day)}{rowsHere > 1 ? ` · this venue has ${rowsHere} rows that day` : ''}
      </div>
      <label className="mt-2 block text-[0.6875rem] font-semibold uppercase tracking-[.08em] text-m-muted" htmlFor="rmp-row-text">Row text</label>
      <textarea id="rmp-row-text" rows={2} value={note} onChange={e => onNote(e.target.value)} className={`${fieldClass} mt-1`} />
      {children}
      {isAfterMidnight(time) && day?.date && (
        <div className="mt-1 text-[11px] text-m-muted" data-rmp-night-hint>
          After midnight: {time} +1 is the night after {dayShort(day)}, on {nextDayLabel(day.date)}. For early on {dayShort(day)}'s own morning, put the row on the day before.
        </div>
      )}
    </div>
  )
}

/** The venue's own fields (name, address, search, picture), folded while a row is being edited:
 *  changing them changes every row at that venue. */
export function RmpVenueFold({ folded, name, children }: { folded: boolean; name: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  if (!folded) return <>{children}</>
  return (
    <div className="mt-1">
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
        className="w-full rounded-[12px] border border-[color:var(--m-rowbr)] px-3 py-2 text-start text-[0.8125rem]">
        <span className="font-semibold">Venue: {name}</span>
        <span className="block text-[0.6875rem] text-m-muted">{open ? 'Hide venue details' : 'Change the venue itself (every row there changes)'}</span>
      </button>
      {open && <div className="mt-2">{children}</div>}
    </div>
  )
}

/** Desktop: the same row-first block at the top of TREK's place dialog when it was opened on a row
 *  (field test 3, F1: the row's text sat under an "Only day 4" tab below the venue's name, address and photo). */
export function RmpDeskRowHead({ day, rowsHere, note, onNote, fieldClass, children, time }: {
  day: Any | null | undefined
  /** The row's time as typed (the after-midnight hint, as on the phone; P5 R1, Fable F-2). */
  time?: string | null
  rowsHere: number
  note: string
  onNote: (v: string) => void
  fieldClass: string
  children: React.ReactNode
}) {
  return (
    <div className="flex flex-col gap-2 rounded-[14px] border border-edge-faint bg-surface-secondary p-3" data-rmp-row-head>
      <div className="text-[10.5px] font-bold uppercase tracking-[.08em] text-content-faint">
        Editing one row · {dayShort(day)}{rowsHere > 1 ? ` · this venue has ${rowsHere} rows that day` : ''}
      </div>
      <label className="text-[10.5px] font-bold uppercase tracking-[.08em] text-content-faint" htmlFor="rmp-desk-row-text">Row text</label>
      <textarea id="rmp-desk-row-text" rows={2} value={note} onChange={e => onNote(e.target.value)} className={fieldClass} autoFocus />
      {children}
      {isAfterMidnight(time) && day?.date && (
        <div className="text-[11px] text-content-faint" data-rmp-night-hint>
          After midnight: {time} +1 is the night after {dayShort(day)}, on {nextDayLabel(day.date)}. For early on {dayShort(day)}'s own morning, put the row on the day before.
        </div>
      )}
      <div className="mt-1 border-t border-edge-faint pt-2 text-[11px] text-content-faint">
        Below: the venue itself. Changing its name, place or details changes every row there.
      </div>
    </div>
  )
}

/** Phone: who is on a row, by name, under its text (desktop shows initials; Panel FT2 R2, Opus). */
export function RmpRowPeople({ assignment, tripId }: { assignment: Any; tripId: number | string | null | undefined }) {
  const names = useRmpPeople(tripId)
  const who = (assignment?.participants || []).map((p: Any) => rmpPersonName(p, names).split('·')[0].trim()).filter(Boolean)
  if (!who.length) return null
  return <div className="mt-px whitespace-normal break-words font-geist text-[0.65625rem] text-m-muted" data-rmp-row-people>{who.join(", ")}</div>
}

/** Whether a place form's save changes the venue itself. A row-only edit (its text or times) leaves the venue
 *  alone, so a venue fix made meanwhile in another session isn't written back over (Panel FT2 R4, Sol). Anything
 *  that doesn't compare equal counts as a change, so an unsure case still saves the venue as before. */
export function rmpVenueChanged(place: Any | null | undefined, data: Any): boolean {
  if (!place) return true
  const norm = (v: unknown) => (v === '' || v === undefined ? null : typeof v === 'number' ? String(v) : Array.isArray(v) || (v && typeof v === 'object') ? JSON.stringify(v) : v)
  // The form fills a missing travel mode with 'walking' (placeEditForm), which is not a change.
  const base = (k: string) => (k === 'transport_mode' ? place[k] || 'walking' : place[k])
  return Object.keys(data).some(k => !k.startsWith('_') && norm(data[k]) !== norm(base(k)))
}
