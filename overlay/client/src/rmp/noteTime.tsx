import { useEffect, useId, useState } from 'react'
import { rmpClockConflict, isAfterMidnight } from '@trek/shared'

/**
 * RMP: a day note's clock is the start of TREK's note detail text ("12:00 Lunch at the inn"):
 * the day order, printout, share page and calendar feed all read it there. TREK's editor only
 * showed one free-text box, so adding details to a row moved or lost its time (field test 2, B1).
 * The note editors now show a Time field and a Details box; both write the same one string.
 */
const CLOCK = /^\s*(\d{1,2}):(\d{2})(?=\s|$)\s*/

export function rmpNoteClock(value: string | null | undefined): string {
  const m = CLOCK.exec(value || '')
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return ''
  return `${m[1].padStart(2, '0')}:${m[2]}`
}

export function rmpNoteDetail(value: string | null | undefined): string {
  return rmpNoteClock(value) ? (value || '').replace(CLOCK, '') : (value || '')
}

export function rmpJoinNote(clock: string, detail: string): string {
  return clock ? (detail ? `${clock} ${detail}` : clock) : detail
}

/** "930", "0930", "9:30", "9.30", "21h30" → "09:30" / "21:30"; '' for empty; null when not a clock. */
/** A note's time line for display: "+1" and the zone tag go right after its clock, before any detail text ("18:00 ET
 *  Marquette crew eat…", not "…Mountain time. ET"; P5 R1, Neon). */
export function rmpNoteTimeLine(value: string | null | undefined, tag?: string | null): string {
  const v = String(value ?? '')
  const clock = rmpNoteClock(v)
  if (!clock) return v
  const detail = rmpNoteDetail(v)
  return `${clock}${isAfterMidnight(clock) ? ' +1' : ''}${tag ? ` ${tag}` : ''}${detail ? ` ${detail}` : ''}`
}

export function rmpParseClock(input: string): string | null {
  const s = input.trim()
  if (!s) return ''
  const m = /^(\d{1,2})[:.h]?(\d{2})$/.exec(s)
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null
  return `${m[1].padStart(2, '0')}:${m[2]}`
}

interface Props {
  value: string
  onChange: (value: string) => void
  inputClassName: string
  label: React.ReactNode
  /** Told when the typed clock stops or starts reading, so the editor can hold Save (Panel FT2 R2). */
  onValidity?: (ok: boolean) => void
}

export function RmpNoteTimeField({ value, onChange, inputClassName, label, onValidity, text, date }: Props & { /** the row's text and its day's date, for the clock-conflict diagnostic (P6 R1, Sol 2) */ text?: string | null; date?: string | null }) {
  const id = useId()
  const clock = rmpNoteClock(value)
  const conflict = rmpClockConflict(`${text ?? ''} ${value ?? ''}`, date, clock ? Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5)) : null)
  const [draft, setDraft] = useState(clock)
  const [bad, setBad] = useState(false)
  useEffect(() => { setDraft(clock); setBad(false) }, [clock])
  useEffect(() => { onValidity?.(!bad) }, [bad])

  const commit = (text: string) => {
    const c = rmpParseClock(text)
    if (c === null) { setBad(true); return }
    setBad(false)
    if (c !== clock) onChange(rmpJoinNote(c, rmpNoteDetail(value)))
    setDraft(c)
  }

  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-[5px] block">{label}</label>
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder="HH:MM"
          value={draft}
          aria-invalid={bad || undefined}
          onChange={e => {
            const v = e.target.value
            setDraft(v)
            const c = rmpParseClock(v)
            // Valid as typed: written through. Not (yet) a clock: Save waits until it reads or is cleared.
            if (c !== null && (/:/.test(v) || c === '')) commit(v); else setBad(c === null)
          }}
          onBlur={e => commit(e.target.value)}
          className={`${inputClassName} tabular-nums`}
          style={{ width: 110, flex: 'none', ...(bad ? { borderColor: 'var(--color-danger, #dc2626)' } : {}) }}
        />
        <span className={`text-[11px] ${conflict && !bad ? 'text-warning' : 'text-content-faint'}`} data-rmp-clock-conflict={conflict && !bad ? '' : undefined}>
          {bad ? '24 h clock, e.g. 07:30 or 2215' : conflict ? `⚠ Clock conflict: ${conflict}. Fix the time or the text; the plan shows ⚠ and the calendar carries no alarm time until they agree.` : isAfterMidnight(clock) ? 'After midnight: the night after this day (+1), listed last. For early this morning, put it on the day before.' : '24 h, empty for no time'}
        </span>
      </div>
    </div>
  )
}
