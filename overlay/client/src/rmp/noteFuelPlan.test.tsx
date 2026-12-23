// RMP (P9, Daniel 2026-12-19): the Fuel page is folded into the notes. The Fuel and Car notes show the worked-out plan
// under their text, recalculated live as the note is edited, with the problems said inline; an old /fuel link opens the
// Fuel note.
import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { Route, Routes, useLocation } from 'react-router'
import { fireEvent, render, screen } from '../../tests/helpers/render'
import { NoteFormModal } from '../components/Collab/CollabNotesFormModal'
import RmpNoteFuelPlan, { rmpFuelNoteKind, rmpNoteFuel } from './NoteFuelPlan'
import FuelPlanRedirect, { rmpOpenNoteFromUrl } from './FuelPlanPage'

const CAR = ['Car: 262', 'Tank (gal): 15.9', 'Reserve %: 15', 'Stage MPG: 9', 'Transit MPG: 21', 'Max stage miles between refuels: 25', 'Stage miles: 33.4', 'Transit miles: 32.2'].join('\n')
const FUEL = ['Transit: Service A → SS1, 14.2', 'Stage: SS1 Rocky Ridge, 11.8', 'Stage: SS2 Long Lake, 9.6', 'Transit: SS2 → Service A, 18.0', 'Fuel: Service A', 'Stage: SS3 Ridge, 12.0'].join('\n')
const notes = [{ id: 1, title: 'Car', content: CAR }, { id: 2, title: 'Fuel', content: FUEL }]

describe('the Fuel and Car notes work out the plan (P9)', () => {
  it('only those two notes carry a plan', () => {
    expect([rmpFuelNoteKind('Fuel'), rmpFuelNoteKind('Car 262'), rmpFuelNoteKind('Contacts')]).toEqual(['fuel', 'car', null])
    const { container } = render(<RmpNoteFuelPlan title="Contacts" content="x" notes={notes} />)
    expect(container.querySelector('[data-rmp-note-fuel]')).toBeNull()
  })

  it('a clean plan: the summary and the stop-by-stop table, no problems, and the how-this-works hint', () => {
    expect(rmpNoteFuel(CAR, FUEL).problems).toEqual([])
    const { container } = render(<RmpNoteFuelPlan title="Fuel" content={FUEL} notes={notes} noteId={2} />)
    expect(container.textContent).toContain('Fuel burned')
    expect(container.textContent).toContain('Service A')
    expect(container.querySelector('[data-rmp-fuel-problems]')).toBeNull()
    expect(container.querySelector('[data-rmp-fuel-hint]')?.textContent).toMatch(/^How this works: One line per item, in running order: “Stage: SS1 Rocky Ridge, 11\.8”/)
  })

  it('each problem in plain words: an unread line, an unknown unit, an estimate, the supps refuel rule, disagreeing totals', () => {
    const fuel = `${FUEL.replace('Stage: SS3 Ridge, 12.0', 'Stage: SS3 Ridge, ~12.0')}\nBring snacks`
    const car = CAR.replace('Max stage miles between refuels: 25', 'Max stage miles between refuels: 20').replace('Transit miles: 32.2', 'Transit miles: 40').replace('Tank (gal): 15.9', 'Tank (gal): 15.9\nJug (L): 20 qt')
    const p = rmpNoteFuel(car, fuel).problems
    expect(p.some(x => /^Fuel note line 7 “Bring snacks” isn't read: start it with Stage:, Transit: or Fuel:/.test(x))).toBe(true)
    expect(p.some(x => /^Car note: Jug “20 qt” isn't a figure the plan can read/.test(x))).toBe(true)
    expect(p.some(x => /^Fuel note line 6 “SS3 Ridge” is an estimate \(~\)/.test(x))).toBe(true)
    expect(p.some(x => /^The supps refuel rule is broken: 34\.4 stage km \(21\.4 mi\) from “Service A → SS1” before the next refuel; the supps allow 32\.2 km\.$/.test(x))).toBe(true)
    expect(p.some(x => /^Car note says transit 40\.0 mi; the Fuel schedule adds up to 32\.2 mi: one of them is wrong\./.test(x))).toBe(true)
  })

  it('the Car note reads the Fuel note, and says when there is none', () => {
    const { container } = render(<RmpNoteFuelPlan title="Car" content={CAR} notes={[notes[0]]} noteId={1} />)
    expect(container.textContent).toContain('No Fuel note yet')
    const both = render(<RmpNoteFuelPlan title="Car" content={CAR} notes={notes} noteId={1} />)
    expect(both.container.textContent).toContain('Fuel card')
    expect(both.container.querySelector('table')).toBeNull()
  })

  it('the Fuel note being edited: the plan follows the text live, and a bad line shows inline as it is typed', () => {
    const fuelNote = { id: 2, trip_id: 1, title: 'Fuel', content: FUEL, category: null, website: null, attachments: [], pinned: false, created_at: '', updated_at: '' } as never
    render(<NoteFormModal note={fuelNote} tripId={1} onClose={() => {}} onSubmit={async () => {}} existingCategories={[]} categoryColors={{}} getCategoryColor={() => '#888'} t={(k: string) => k} rmpNotes={notes} />)
    const plan = () => document.querySelector('[data-rmp-note-fuel]')!
    expect(plan().textContent).toContain('Fuel burned')
    expect(plan().querySelector('[data-rmp-fuel-problems]')).toBeNull()
    const before = plan().textContent
    const box = screen.getByRole('textbox', { name: 'collab.notes.content' })
    fireEvent.change(box, { target: { value: `${FUEL}\nStage: SS4 Extra, 30\nFuel: somewhere maybe` } })
    expect(plan().textContent).not.toBe(before) // recalculated from the typed text
    expect(plan().querySelector('[data-rmp-fuel-problems]')?.textContent).toMatch(/The supps refuel rule is broken: .* stage km/)
    fireEvent.change(box, { target: { value: `${FUEL}\nTake the long way` } })
    expect(plan().querySelector('[data-rmp-fuel-problems]')?.textContent).toContain('Fuel note line 7 “Take the long way” isn\'t read')
  })
})

describe('the retired Fuel page (P9)', () => {
  afterEach(() => { window.history.replaceState(null, '', '/') })
  it('/trips/:id/fuel opens the trip\'s notes with the Fuel note open', () => {
    let at = ''
    const Where = () => { const l = useLocation(); at = l.pathname + l.search; return null }
    render(<Routes><Route path="/trips/:id/fuel" element={<FuelPlanRedirect />} /><Route path="/trips/:id" element={<Where />} /></Routes>, { initialEntries: ['/trips/7/fuel'] })
    expect(at).toBe('/trips/7?tab=collab&rmpNote=fuel')
  })
  it('?rmpNote=fuel picks the Fuel note once, and leaves the address', () => {
    window.history.replaceState(null, '', '/trips/7?rmpNote=fuel')
    expect(rmpOpenNoteFromUrl(notes)?.title).toBe('Fuel')
    expect(window.location.search).toBe('')
    expect(rmpOpenNoteFromUrl(notes)).toBeNull()
  })
})

// P9 R5 (Opus 1, Neon 1): the note's table borrows the paper styles (.rmp-print) but must never trigger the printout's
// page-level rules, which hid every .fixed element (the note window, the phone shell) and blanked the screen.
describe('the fuel table inside a note is not a print page (P9 R5)', () => {
  it('only the printout root is .rmp-print-page, and every page-level :has() rule keys on it', () => {
    const { container } = render(<RmpNoteFuelPlan title="Fuel" content={FUEL} notes={notes} noteId={2} />)
    const plan = container.querySelector('.rmp-notefuel-plan')
    expect(plan?.classList.contains('rmp-print')).toBe(true)
    expect(container.querySelector('.rmp-print-page')).toBeNull()
    const css = readFileSync('src/rmp/print.css', 'utf8') // vitest runs from client/
    const has = css.match(/:has\([^)]*\)/g) ?? []
    expect(has.length).toBeGreaterThanOrEqual(6)
    for (const h of has) expect(h).toBe(':has(.rmp-print-page)')
    expect(readFileSync('src/rmp/PrintPlanPage.tsx', 'utf8').match(/className="rmp-print rmp-print-page"/g)?.length).toBe(3)
  })
})
