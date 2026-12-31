import { rmpBookNote } from './crewRoles'
// RMP crew brief on the share page (rmp/crewBrief.ts in shared): contacts, car figures and the fuel plan for
// crew without accounts. Shown in place of TREK's chat tab when the plan's owner shares the brief.
import { useMemo } from 'react'
import ServiceStop, { serviceAt, useServiceIndex } from './ServiceStop'
import { rmpNoteFuel } from './NoteFuelPlan'
import FuelTable, { FuelSummary } from './FuelTable'
import './print.css'

type Note = { title: string; content: string }


// A phone number in a contact line: "(906) 555-0147", "906-555-0147", "+1 906 555 0147", "+44 20 7946 0958". Never a
// booking code ("BW-88347216", a bare "1384529760") or a number on a code/confirmation line (field test 5, B10: the
// "(" was dropped and codes became phone links).
const PHONE = /(?<![\w-])(?:\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?\d{1,4}(?:[\s.-]\d{2,4}){1,4}|\(\d{3}\)\s?\d{3}[\s.-]\d{4}|\d{3}[\s.-]\d{3}[\s.-]\d{4})(?![\w-])/g
const CODE_LINE = /\b(code|conf(irmation)?|booking|reservation|ref(erence)?|account|policy|#)\b/i

/** A contact line's detail as text and phone-number parts. */
const EMERGENCY = /(?<![\w-])(911|112|999)(?![\w-])/g
const EMERGENCY_ROLE = /\b(emergency|medical|ems|ambulance|police|fire|sheriff|rescue)\b/i

/** A contact line as its label and detail. A line without a colon ("Booking ref 800-555-0199", "Emergency 911")
 *  is split before its first number, so the label rules (codes, emergency) apply to it too (Panel v1 R2 Neon 3). */
export function rmpContactLine(line: string): [string, string] {
  if (line.includes(':')) { const [role, ...rest] = line.split(':'); return [role.trim(), rest.join(':').trim()] }
  const m = /[+(]?\d/.exec(line)
  return m && m.index > 0 ? [line.slice(0, m.index).trim(), line.slice(m.index).trim()] : ['', line.trim()]
}

export function rmpPhoneParts(role: string, detail: string): { text: string; tel?: string }[] {
  if (CODE_LINE.test(role)) return [{ text: detail }]
  // 911 on an emergency or medical line is a number to call too (Panel v1 R1 Neon 4).
  const pattern = EMERGENCY_ROLE.test(role) ? new RegExp(PHONE.source + '|' + EMERGENCY.source, 'g') : PHONE
  const out: { text: string; tel?: string }[] = []
  let at = 0
  for (const m of detail.matchAll(pattern)) {
    const i = m.index ?? 0
    if (i > at) out.push({ text: detail.slice(at, i) })
    // An extension after the number ("ext 4", "x 4") dials after a pause: tel:+19065550199,4 (R4 Opus F6).
    const ext = /^\s*(?:ext\.?|extension|x)\s*(\d{1,6})\b/i.exec(detail.slice(i + m[0].length))
    out.push({ text: m[0] + (ext ? ext[0] : ''), tel: m[0].replace(/[^\d+]/g, '') + (ext ? ',' + ext[1] : '') })
    at = i + m[0].length + (ext ? ext[0].length : 0)
  }
  if (at < detail.length) out.push({ text: detail.slice(at) })
  return out
}

function ContactLines({ content }: { content: string }) {
  const lines = content.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
  return (
    <ul className="m-0 list-none p-0">
      {lines.map((l, i) => {
        // A line without a colon ("Tow dispatch 906-555-0188") still gets its call link (Panel v1 R1 Neon 4).
        const [role, detail] = rmpContactLine(l)
        return (
          <li key={i} className="border-b border-edge-faint py-1.5 text-[13px]">
            {detail ? <>{role.trim() && <><b>{role.trim()}</b>: </>}{rmpPhoneParts(role, detail).map((p, k) => (p.tel
              ? <a key={k} className="underline" href={`tel:${p.tel}`}>{p.text}</a>
              : <span key={k}>{p.text}</span>))}</> : l}
          </li>
        )
      })}
    </ul>
  )
}

export function RmpSharedBrief({ brief }: { brief: { notes: Note[]; feed_token?: string | null } }) {
  const notes = brief?.notes || []
  const contacts = rmpBookNote(notes,'contacts')
  const car = rmpBookNote(notes,'car')
  const fuel = rmpBookNote(notes,'fuel')
  const parsed = useMemo(() => rmpNoteFuel(car?.content ?? '',fuel?.content ?? '',!!car), [fuel?.content,car?.content,!!car])
  const { plan, metric, jugGal, schedule } = parsed
  const [index, choose] = useServiceIndex(parsed)
  const { stop } = serviceAt(parsed,index)
  return (
    <div className="flex flex-col gap-4 pb-6" data-rmp-brief>
      {brief?.feed_token && (
        // The plan's calendar for crew without logins (field test 4, F5): every timed row, booking and code, kept up to date.
        <section className="rounded-[14px] border border-edge-faint bg-surface-card p-4" data-rmp-feed>
          <h2 className="mb-2 text-[13px] font-bold uppercase tracking-[.06em]">Calendar</h2>
          <p className="mb-2 text-[13px] text-content-muted">Subscribe once; your phone's calendar follows the plan as the crew chief changes it.</p>
          <div className="flex flex-wrap gap-2 text-[13px]">
            <a className="rounded-full border border-edge px-3 py-1.5 font-semibold" href={`webcal://${location.host}/api/feed/trip/${brief.feed_token}.ics`}>Add to calendar</a>
            <a className="rounded-full border border-edge px-3 py-1.5" href={`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(`webcal://${location.host}/api/feed/trip/${brief.feed_token}.ics`)}`} target="_blank" rel="noreferrer">Google Calendar</a>
            <button type="button" className="rounded-full border border-edge px-3 py-1.5" onClick={() => void navigator.clipboard?.writeText(`${location.origin}/api/feed/trip/${brief.feed_token}.ics`)}>Copy link</button>
          </div>
        </section>
      )}
      <section className="rounded-[14px] border border-edge-faint bg-surface-card p-4">
        <h2 className="mb-2 text-[13px] font-bold uppercase tracking-[.06em]">Contacts</h2>
        {contacts ? <ContactLines content={contacts.content} /> : <p className="text-[13px] text-content-muted">No contacts in this plan yet.</p>}
      </section>
      {car && (
        <section className="rounded-[14px] border border-edge-faint bg-surface-card p-4">
          <h2 className="mb-2 text-[13px] font-bold uppercase tracking-[.06em]">Car</h2>
          <ContactLines content={car.content} />
        </section>
      )}
      {fuel && (
        <section className="cb rounded-[14px] border border-edge-faint bg-surface-card p-4">
          <h2>Fuel plan</h2>
          <ServiceStop parsed={parsed} index={index} choose={choose} />
          {parsed.problems.map((s,i) => <p key={i} className="cb-warn">{s}</p>)}
          {plan && !plan.missing.length && <div className="cb-plan">
            <h3>Entire fuel plan</h3>
            <div className="rmp-print rmp-notefuel-plan" style={{minHeight:0}}>
              <FuelSummary plan={plan} jugGal={jugGal} sources={schedule.sources} metric={metric} />
              <FuelTable plan={plan} selectedLine={stop?.item.line} metric={metric} />
            </div>
          </div>}
        </section>
      )}
    </div>
  )
}

/** A shared row's text with its people: "Service 1 IN · Tessa Lindqvist, Owen Pakkala". */
export function rmpSharedRowNotes(notes: string | null | undefined, people: string[] | null | undefined): string {
  const who = (people || []).filter(Boolean).join(', ')
  const n = String(notes || '').trim()
  return who ? (n ? `${n} · ${who}` : who) : n
}
