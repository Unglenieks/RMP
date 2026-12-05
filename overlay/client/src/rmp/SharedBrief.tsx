// RMP crew brief on the share page (rmp/crewBrief.ts in shared): contacts, car figures and the fuel plan for
// crew without accounts. Shown in place of TREK's chat tab when the plan's owner shares the brief.
import { useMemo } from 'react'
import { keyValues } from './printModel'
import { fuelInputs, parseFuelSchedule, planFuel } from './fuel'
import FuelTable, { FuelSummary } from './FuelTable'
import './print.css'

type Note = { title: string; content: string }

const pick = (notes: Note[], re: RegExp) => notes.find(n => re.test(n.title))

function ContactLines({ content }: { content: string }) {
  const lines = content.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
  return (
    <ul className="m-0 list-none p-0">
      {lines.map((l, i) => {
        const [role, ...rest] = l.split(':')
        const detail = rest.join(':').trim()
        const tel = /(\+?\d[\d\s().-]{6,}\d)/.exec(detail)?.[1]
        return (
          <li key={i} className="border-b border-edge-faint py-1.5 text-[13px]">
            {detail ? <><b>{role.trim()}</b>: {tel
              ? <>{detail.slice(0, detail.indexOf(tel))}<a className="underline" href={`tel:${tel.replace(/[^\d+]/g, '')}`}>{tel}</a>{detail.slice(detail.indexOf(tel) + tel.length)}</>
              : detail}</> : l}
          </li>
        )
      })}
    </ul>
  )
}

export function RmpSharedBrief({ brief }: { brief: { notes: Note[] } }) {
  const notes = brief?.notes || []
  const contacts = pick(notes, /^contacts?\b/i)
  const car = pick(notes, /^car\b/i)
  const fuel = pick(notes, /^fuel\b/i)
  const plan = useMemo(() => {
    if (!fuel) return null
    const p = planFuel(parseFuelSchedule(fuel.content), fuelInputs(keyValues(car?.content || '')))
    return p.missing.length || !p.rows.length ? null : p
  }, [fuel?.content, car?.content])
  const sched = useMemo(() => parseFuelSchedule(fuel?.content || ''), [fuel?.content])

  return (
    <div className="flex flex-col gap-4 pb-6" data-rmp-brief>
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
      {plan && (
        <section className="rmp-print rounded-[14px] p-3" style={{ minHeight: 0 }}>
          <h2>Fuel plan</h2>
          <FuelSummary plan={plan} jugGal={fuelInputs(keyValues(car?.content || '')).jugGal} sources={sched.sources} />
          <FuelTable plan={plan} />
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
