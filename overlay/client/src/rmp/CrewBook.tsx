import { rmpBookNote } from './crewRoles'
import { useEffect, useRef, useState } from 'react'
import { Car, ChevronDown, Fuel, Phone, Users } from 'lucide-react'
import { collabApi, tripsApi } from '../api/client'
import type { CollabNoteData } from '../components/Collab/collabModel'
import { rmpContactLine, rmpPhoneParts } from './SharedBrief'
import { keyValues } from './printModel'
import { FIELDS_METRIC, FIELDS_US, rmpCarConflicts, toFields, type Fields } from './fuelFields'
import { volU } from './FuelTable'
import ServiceStop, { serviceAt, useServiceIndex } from './ServiceStop'
import { fuelInputs, rmpPlanMetric, setNoteValues } from './fuel'
import NoteFuelPlan, { rmpNoteFuel } from './NoteFuelPlan'
import { beginNoteWrite, usePendingNote } from './phoneNoteWrites'
import { rmpIsConflict, type RmpBase } from './noteGuard'
import './crewBook.css'

type Section = 'Car' | 'Fuel' | 'Contacts'
const sections = { Car, Fuel, Contacts: Users }
type Note = Pick<CollabNoteData, 'id' | 'trip_id' | 'title' | 'content' | 'category' | 'website'>
type Props<N extends Note = Note> = {
  tripId: number
  notes: N[]
  canEdit: boolean
  edit: (note: N) => void
  view: (note: N) => void
  remove: (id: number) => void
  update: (id: number, data: { content: string, rmpBase?: RmpBase }) => Promise<void>
  create: (data: { title: string, content: string }) => Promise<void>
}

// The stored note remains canonical for the CLI, print, the crew link and existing attachments.
// Only lift the first matching note. Additional notes, even with similar titles, stay reachable.
export function bookNotes<N extends Note>(notes: N[]) {
  return {
    Car: rmpBookNote(notes,'car'),
    Fuel: rmpBookNote(notes,'fuel'),
    Contacts: rmpBookNote(notes,'contacts'),
  }
}

export function ordinaryNotes<N extends Note>(notes: N[], shown: N[]) {
  const lifted = Object.values(bookNotes(notes)).map(n => n?.id)
  return shown.filter(n => !lifted.includes(n.id) && !/^⚙\s*fill memory$/i.test(n.title.trim()))
}

const copyable = ['tank', 'stageMpg', 'transitMpg'] as const
type Prior = { id: number; title: string }

// Strip a unit only when it is the destination field's own unit ("15.5 gal" into Tank (gal) → "15.5"). Any other unit
// stays written, so an explicit "54 L" in a US plan is still litres after the copy (Panel v1 R1 Opus F3, R3 Astra 1).
const fieldUnit = (k: string, metric: boolean) => metric ? (k === 'tank' ? 'L' : 'L/100km') : (k === 'tank' ? 'gal' : 'mpg')
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
export const rmpCopyValue = (k: string, v: string, metric: boolean) =>
  v.replace(new RegExp('^(\\d+(?:\\.\\d+)?)\\s*' + esc(fieldUnit(k, metric)) + '\\s*$', 'i'), '$1')

function CopyFigures({ tripId, metric, apply }: { tripId: number, metric: boolean, apply: (v: Partial<Fields>) => void }) {
  const [plans, setPlans] = useState<Prior[]>()
  const [values, setValues] = useState<Partial<Fields>>({})
  const [selected, select] = useState<Partial<Fields>>({})
  const [message, say] = useState('')
  const [picked, pick] = useState('')
  const seq = useRef(0)
  async function load(id?: number) {
    const token = ++seq.current
    setValues({}); select({}); say('Loading…')
    try {
      if (!id) {
        const [res, archive] = await Promise.all([tripsApi.list(), tripsApi.list({archived:1})])
        if (seq.current !== token) return
        const prior = new Map<number,Prior>()
        for (const plan of [...(res.trips ?? res), ...(archive.trips ?? archive)]) {
          if (Number(plan.id) !== Number(tripId)) prior.set(Number(plan.id), plan)
        }
        const list = Array.from(prior.values())
        setPlans(list); say(list.length ? '' : 'No other plans available.')
        return
      }
      const res = await collabApi.getNotes(id)
      if (seq.current !== token) return
      const src = bookNotes(res.notes ?? res).Car
      // Include explicit units to avoid misinterpreting a copy between metric and US plans.
      const raw = src?.content ?? ''
      const defs = rmpPlanMetric(raw, bookNotes(res.notes ?? res).Fuel?.content ?? '') ? FIELDS_METRIC : FIELDS_US
      const fields = toFields(keyValues(raw), defs)
      const conflicted = new Set(rmpCarConflicts(raw, defs === FIELDS_METRIC).map(c => c.key)) // never copy a figure written twice that disagrees
      const preview: Partial<Fields> = {}
      for (const k of copyable) {
        const value = fields[k]
        const def = defs.find(f => f.key === k)!
        const n = def.parse(value)
        const unit = defs === FIELDS_METRIC ? (k === 'tank' ? ' L' : ' L/100km') : (k === 'tank' ? ' gal' : ' mpg')
        if (n && Number.isFinite(n) && n > 0 && !conflicted.has(k)) preview[k] = value.replace(/^(\d+(?:\.\d+)?)(?=\s*(?:$|[(#]))/, '$1' + unit)
      }
      setValues(preview); say(Object.keys(preview).length ? 'Choose the values to bring into this draft.' : 'No usable car figures on this plan.')
    } catch { if (seq.current === token) say('Could not load that plan. Your draft is unchanged.') }
  }
  return <div className="cb-copy">
    {!plans?.length ? <button type="button" onClick={() => load()}>Copy from prior plan</button> :
      <select aria-label="Prior plan" value={picked} onChange={e => { pick(e.target.value); load(Number(e.target.value)) }}>
        <option disabled value="">Choose a prior plan</option>
        {plans.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
      </select>}
    <small role="status">{message}</small>
    {copyable.map(k => values[k] && <label key={k}><input type="checkbox" checked={!!selected[k]}
      onChange={e => select({ ...selected, [k]: e.target.checked ? values[k] : undefined })} />
      {k === 'tank' ? 'Tank' : k === 'stageMpg' ? 'Stage economy' : 'Transit economy'} · {values[k]}</label>)}
    {Object.values(values).length > 0 && <button type="button" disabled={!Object.values(selected).some(Boolean)}
      onClick={() => { apply(Object.fromEntries(Object.entries(selected).filter(([,v]) => v).map(([k,v]) => [k, rmpCopyValue(k, v as string, metric)]))); setValues({}); select({}); pick(''); say('Copied to draft. Check the units before saving.') }}>Use selected values</button>}
  </div>
}

function CarSetup({ book, car, fuel }: { book: Props, car?: Note, fuel: string }) {
  const text = car?.content ?? ''
  const metric = rmpPlanMetric(text, fuel)
  const definitions = metric ? FIELDS_METRIC : FIELDS_US
  const base = toFields(keyValues(text), definitions)
  const [draft, setDraft] = useState<{ source: string, metric: boolean, values: Fields }>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  // Discard and Save start the copy picker afresh, so the same plan can be picked again (Panel v1 R1 Astra 9).
  const [copyRound, nextCopyRound] = useState(0)
  const active = useRef(false)
  const pending = usePendingNote(car || null)
  const stale = draft && (draft.source !== text || draft.metric !== metric)
  const conflicts = rmpCarConflicts(text, metric) // shown in setup too, not only under Fuel (R4 Opus F2)
  // The Car note's other lines (tyres, VIN, plate…) stay in the note; show them read-only here (Panel v1 R2 Opus F5).
  const known = new Set(definitions.flatMap(f => [f.note, ...f.aliases.map(a => a[0])]).map(k => k.toLowerCase()).concat(['car', 'units', 'unit']))
  const extra = text.split('\n').map(l => /^\s*[-*]?\s*([^:#\n]{1,40}):\s*(.+?)\s*$/.exec(l)).filter((m): m is RegExpExecArray => !!m && !known.has(m[1].trim().toLowerCase())).map(m => [m[1].trim(), m[2]] as [string, string])
  const values = draft?.values ?? base
  const invalid = definitions.filter(f => {
    const value = values[f.key].trim()
    if (!value) return copyable.some(k => k === f.key)
    const n = f.parse(value)
    return n == null || !Number.isFinite(n) || (f.key === 'reservePct' ? n < 0 || n > 90 : f.key === 'startGal' ? n < 0 : n <= 0)
  })
  const tank = definitions[0].parse(values.tank)
  const start = definitions.find(f => f.key === 'startGal')!.parse(values.startGal)
  const overfilled = tank != null && start != null && start > tank
  function change(updates: Partial<Fields>) {
    if (active.current || stale || pending || conflicts.length) return
    setError('')
    setDraft({ source: text, metric, values: { ...values, ...updates } })
  }
  async function save() {
    if (!draft || active.current || overfilled || invalid.length || stale || pending || conflicts.length) return
    // Only update changed fields. Preserve unrelated lines, the event number and itinerary totals.
    // A shared MPG alias may feed both fields, so materialize both when changing either.
    const economy = values.stageMpg !== base.stageMpg || values.transitMpg !== base.transitMpg
    const changes = definitions.filter(f => values[f.key] !== base[f.key] || (economy && f.key.endsWith('Mpg')))
    const content = setNoteValues(text, changes.map(f => [f.note, values[f.key].trim(), f.aliases.map(a => a[0])]))
    const from = car ? { title: car.title, content: text } : null // the saved version this edit began with
    const release = car && from && beginNoteWrite(car, { title: car.title, category: car.category, content, website: car.website, base: from })
    if (car && !release) return
    active.current = true; setSaving(true)
    try {
      if (car && from) await book.update(car.id, { content, rmpBase: from }) // guarded from the saved text this edit began with
      else await book.create({ title: 'Car', content })
      setDraft(undefined); nextCopyRound(n => n + 1)
    } catch (e) {
      setError(rmpIsConflict(e) ? 'This car was changed on another device since you opened it, so your save was not applied. Your values are still here: reload the note, then enter them again.' : 'Save failed. Your values are still here. Try again.')
    }
    finally { release?.(); active.current = false; setSaving(false) }
  }
  return <>
    {/* While two saved lines disagree, any structured save would quietly keep one of them, even when the chief only changed
        another field or copied one (R5 Astra 1). The chief chooses in the note's own text instead. */}
    <fieldset disabled={saving || !!pending || !book.canEdit || !!stale || conflicts.length > 0}>
      {book.canEdit && <CopyFigures key={copyRound} tripId={book.tripId} metric={metric} apply={change} />}
      <div className="cb-fields">{definitions.map(f => <label key={f.key}>{f.note}
        <input aria-invalid={invalid.includes(f)} value={values[f.key]} placeholder={f.hint}
          onChange={e => change({ [f.key]: e.target.value })} />
      </label>)}</div>
    </fieldset>
    {extra.length > 0 && <dl className="cb-extra" aria-label="Other car lines">{extra.map(([k, v], i) =>
      <div key={i}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
    {draft && <small role="status">Unsaved changes · Fuel still uses the saved figures.</small>}
    <small>Fuel uses these figures for every stop. A blank start means full.</small>
    {conflicts.length > 0 && <p role="alert">{conflicts.map(c => `${c.label} is written twice in the Car note and the figures disagree (${c.lines.join(', ')}).`).join(' ')} Fuel has no stop-by-stop plan until one line goes, and these fields are locked so a save can't pick one for you: use Edit original text to remove the wrong line.</p>}
    {invalid.length > 0 && <p className="cb-warn">Check {invalid.map(f => f.note).join(', ')}. Enter positive figures with matching units. Reserve may be 0–90%.</p>}
    {overfilled && <p className="cb-warn">Start fuel exceeds tank capacity.</p>}
    {stale && <p role="alert">This car changed elsewhere. Save is blocked. Keep a copy of your edits or discard them to reload.</p>}
    {error && <p role="alert">{error}</p>}
    {book.canEdit && <div className="cb-actions">
      <button type="button" disabled={!draft || saving} onClick={() => { setDraft(undefined); setError(''); nextCopyRound(n => n + 1) }}>Discard edits</button>
      <button type="button" className="cb-primary" disabled={!draft || saving || !!pending || !!stale || overfilled || invalid.length > 0 || conflicts.length > 0} onClick={save}>{saving ? 'Saving…' : 'Save car'}</button>
    </div>}
  </>
}

function Directory({ text }: { text: string }) {
  return <>{text.split('\n').filter(l => l.trim() && !l.trim().startsWith('#')).map((line, i) => {
    const [label, detail] = rmpContactLine(line)
    const parts = rmpPhoneParts(label, detail)
    const name = label || (parts.some(p => p.tel) ? 'Phone' : detail)
    return <div className="cb-row" key={i}><div><b>{name}</b><small>{name !== detail ? parts.map(p => p.text).join('') : ''}</small></div>
      {parts.map((p, j) => p.tel && <a key={j} href={'tel:' + p.tel} aria-label={'Call ' + name + ' ' + p.text}><Phone size={16}/> Call</a>)}
    </div>
  })}</>
}

/** The lowest visible line of the page: the top of a bar pinned to the bottom of the screen (the phone's tab bar), or
 *  the window's bottom. */
export function rmpVisibleBottom(): number {
  let edge = window.innerHeight
  for (const el of document.querySelectorAll<HTMLElement>('nav, [role=navigation], footer')) {
    // The phone trip's dock is absolute inside its fixed shell (Panel 2 R2 Astra 3), the app's own bar fixed.
    const pos = getComputedStyle(el).position
    if (pos !== 'fixed' && pos !== 'sticky' && pos !== 'absolute') continue
    const r = el.getBoundingClientRect()
    if (r.height > 0 && r.top > window.innerHeight / 2 && r.top < edge) edge = r.top
  }
  return edge
}

export default function CrewBook<N extends Note>(book: Props<N>) {
  const { notes, canEdit } = book
  const lifted = bookNotes(notes)
  const car = lifted.Car?.content ?? '', fuel = lifted.Fuel?.content ?? ''
  const parsed = rmpNoteFuel(car, fuel, !!lifted.Car)
  const [index, setIndex] = useServiceIndex(parsed)
  const picked = useRef(false)
  const root = useRef<HTMLElement>(null)
  const choose = (i: number) => { picked.current = true; setIndex(i) }
  const [open, toggle] = useState<Section | null>(null)
  const [error, fail] = useState('')
  const [creating, setCreating] = useState(false)
  // Bring the highlighted line of the entire plan into view next to the stop card (Panel v1 R1 Opus F1).
  useEffect(() => {
    if (!picked.current) return
    const row = root.current?.querySelector<HTMLElement>('.cb-plan [aria-current=true]')
    // Keep the row clear of the pinned stop card above it, forward or backward (R4 Astra 4): its measured height plus its offset.
    const card = root.current?.querySelector<HTMLElement>('.cb-service')
    if (row && card) {
      const top = parseFloat(getComputedStyle(card).top) || 0
      row.style.scrollMarginTop = `${Math.ceil(card.getBoundingClientRect().height + top + 16)}px`
    }
    row?.scrollIntoView?.({ block: 'nearest' })
    // The sticky offset is measured against a different box than the one that scrolls, so a backward pick could still land
    // under the card (R5 Opus F2, Astra 4). After layout, compare the real rectangles and scroll back by the overlap.
    if (!row || !card) return
    let frame = requestAnimationFrame(function clear() {
      const gap = row.getBoundingClientRect().top - (card.getBoundingClientRect().bottom + 12)
      if (gap < 0) {
        for (let el = row.parentElement; el; el = el.parentElement) {
          if (el.scrollTop > 0) { el.scrollTop = Math.max(0, el.scrollTop + gap); break }
        }
        return
      }
      // And clear of the phone's bottom bar: the last stops sat under it (R6 Astra 3, Panel 2 R1 Astra 5). Scroll forward
      // by the row's overlap with the visible bottom edge, never so far that its top goes under the card.
      const under = row.getBoundingClientRect().bottom - (rmpVisibleBottom() - 8)
      if (under <= 0) return
      const by = Math.min(under, gap)
      for (let el = row.parentElement; el; el = el.parentElement) {
        const y = getComputedStyle(el).overflowY
        if ((y === 'auto' || y === 'scroll') && el.scrollHeight > el.clientHeight + 1) { el.scrollTop += by; return }
      }
      ;(document.scrollingElement ?? document.documentElement).scrollTop += by
    })
    return () => cancelAnimationFrame(frame)
  }, [index])
  const { stop, showAdd } = serviceAt(parsed,index)
  const values = keyValues(car)
  // Which note takes over a role if the current one is deleted (Panel v1 R3 Astra 5).
  const successor = Object.fromEntries((Object.keys(sections) as Section[]).map(n => {
    const cur = lifted[n]
    return [n, cur ? bookNotes(notes.filter(x => x.id !== cur.id))[n] : undefined]
  })) as Record<Section, N | undefined>
  // A disputed tank is not shown on the folded Car line, which would quietly pick one of the two (R5 Neon 3).
  const tankSize = rmpCarConflicts(car, parsed.metric).some(c => c.key === 'tank') ? null : fuelInputs(values, parsed.metric).tank
  const carShort = rmpCarConflicts(car, parsed.metric).length ? 'Check car' : ''
  const short = {
    Car: [values.car && '#' + values.car, tankSize && tankSize > 0 && volU(tankSize,parsed.metric).split(' (')[0], carShort].filter(Boolean).join(' · ') || 'Setup',
    Fuel: showAdd ? stop.item.label + ((stop.add ?? 0) < 0.05 ? ' · No fuel needed' : ' · Est. ' + volU(stop.add,parsed.metric).split(' (')[0]) : 'Check plan',
    Contacts: 'Crew & event',
  }
  async function add(title: Section) {
    if (creating) return
    setCreating(true); fail('')
    try { await book.create({ title, content: title === 'Fuel' ? '# Add the itinerary in running order.' : '# Role: name and phone' }) }
    catch { fail('Could not create the note. Try again.') }
    finally { setCreating(false) }
  }
  return <section className="cb" aria-label="Crew Book" ref={root}>
    <h2>Crew Book</h2>
    {(Object.keys(sections) as Section[]).map(name => {
      const Icon = sections[name], note = lifted[name]
      return <section key={name} className="cb-card">
        <button className="cb-fold" type="button" aria-label={name + ' · ' + (note ? short[name] : 'Not set')} aria-expanded={open === name} onClick={() => toggle(open === name ? null : name)}>
          <Icon size={19}/><strong>{name}</strong><span>{note ? short[name] : 'Not set'}</span><ChevronDown size={17}/>
        </button>
        <div className="cb-body" hidden={open !== name}>
          {name === 'Car' && values.car && <h3>Car {values.car}</h3>}
          {name === 'Car' && <CarSetup key={note?.id ?? 'new'} car={note} fuel={fuel} book={book} />}
          {name === 'Fuel' && note && <>
            <ServiceStop parsed={parsed} index={index} choose={choose} car={() => toggle('Car')} />
            {canEdit && <button type="button" onClick={() => book.edit(note)}>Edit fuel schedule</button>}
            <h3>Entire fuel plan</h3>
            <div className="cb-plan"><NoteFuelPlan title={note.title} content={fuel} notes={notes} noteId={note.id} selectedLine={stop?.item.line} /></div>
          </>}
          {name === 'Contacts' && note && <Directory text={note.content ?? ''} />}
          {!note && name !== 'Car' && (canEdit ? <button type="button" disabled={creating} onClick={() => add(name)}>Create {name} note</button> : <p>No {name} note yet.</p>)}
          {note && <div className="cb-actions">
            <button type="button" onClick={() => book.view(note)}>Original note</button>
            {canEdit && <button type="button" aria-label={'Delete ' + name + ' note'} onClick={() => book.remove(note.id)}>Delete</button>}
            {canEdit && successor[name] && <small className="cb-successor">If you delete this one, the Crew Book uses “{successor[name]!.title}” (note #{successor[name]!.id}{name === 'Car' && keyValues(successor[name]!.content ?? '').car ? `, car #${keyValues(successor[name]!.content ?? '').car}` : ''}) for {name}.</small>}
            {canEdit && name !== 'Fuel' && <button type="button" onClick={() => book.edit(note)}>Edit {name === 'Car' ? 'original text' : 'contacts'}</button>}
          </div>}
        </div>
      </section>
    })}
    {error && <p role="alert">{error}</p>}
    {notes.filter(n => /^⚙\s*fill memory$/i.test(n.title.trim())).map(n =>
      <button key={n.id} type="button" className="cb-system" onClick={() => book.view(n)}>Fill history</button>)}
  </section>
}
