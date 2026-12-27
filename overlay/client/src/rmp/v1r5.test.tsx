import { strict as assert } from 'node:assert'
import { it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { phoneNoteFixture } from '../../tests/helpers/phoneNoteFixture'
import CrewBook from './CrewBook'
import RmpNoteFuelPlan from './NoteFuelPlan'

const fuel = 'Transit: Start → A, 10\nFuel: A\nStage: SS1, 20\nFuel: B'
function book(car: string) {
  return { tripId: 4, canEdit: true, edit: vi.fn(), view: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(),
    notes: [phoneNoteFixture(4, 1, 'Car', car), phoneNoteFixture(4, 2, 'Fuel', fuel)] }
}

it('locks the Car fields while two saved figures disagree, so editing another field cannot pick one (R5 Astra 1)', () => {
  const p = book('Tank (gal): 15\nStage MPG: 9\nStage L/100km: 45\nTransit MPG: 21')
  render(<CrewBook {...p}/>)
  fireEvent.click(screen.getByRole('button', { name: /^Car\b/ }))
  const transit = screen.getByLabelText(/Transit MPG/) as HTMLInputElement
  assert.ok(transit.closest('fieldset')!.disabled, 'fields locked')
  fireEvent.change(transit, { target: { value: '20' } })
  assert.equal(p.update.mock.calls.length, 0)
  assert.ok(screen.getAllByRole('alert').some(a => /locked/.test(a.textContent!) && /Edit original text/.test(a.textContent!)))
  assert.ok((screen.getByRole('button', { name: 'Save car' }) as HTMLButtonElement).disabled)
})

it('keeps the Car fields editable for a clean note', () => {
  const p = book('Tank (gal): 15\nStage MPG: 9\nTransit MPG: 21')
  render(<CrewBook {...p}/>)
  fireEvent.click(screen.getByRole('button', { name: /^Car\b/ }))
  assert.ok(!(screen.getByLabelText(/Transit MPG/).closest('fieldset') as HTMLFieldSetElement).disabled)
})

it('says a new exact "Car" will take over from an older variant, and that a second exact one will not (R5 Astra 3)', () => {
  const variant = [phoneNoteFixture(4, 901, 'Car #901', 'Tank (L): 50')]
  const a = render(<RmpNoteFuelPlan title="Car" content="Tank (L): 30" notes={variant} noteId={null} />)
  assert.match(a.container.textContent!, /Once created, the Crew Book uses this note for the car figures instead of “Car #901”/)
  a.unmount()
  const exact = [phoneNoteFixture(4, 900, 'Car', 'Tank (L): 50')]
  const b = render(<RmpNoteFuelPlan title="Car" content="Tank (L): 30" notes={exact} noteId={null} />)
  assert.match(b.container.textContent!, /uses the note “Car” for the car figures, not this one/)
  b.unmount()
  const c = render(<RmpNoteFuelPlan title="Car #2" content="Tank (L): 30" notes={exact} noteId={null} />)
  assert.match(c.container.textContent!, /not this one/)
})

it('does not show a disputed tank on the folded Car line (R5 Neon 3)', () => {
  const p = book('Tank (gal): 12\nTank (L): 60\nStage MPG: 9\nTransit MPG: 21')
  const view = render(<CrewBook {...p}/>)
  const car = screen.getByRole('button', { name: /^Car\b/ })
  assert.match(car.textContent!, /Check car/)
  assert.doesNotMatch(car.textContent!, /60|12|15\.9/)
  view.unmount()
})

it('says "Same place, no drive" only when nothing else is drawn (R5 Neon 4)', async () => {
  const { default: RoadStatus } = await import('./RoadStatus')
  const seg = (rmpStatus: string) => ({ rmpStatus }) as never
  const mixed = render(<RoadStatus segments={[seg('routed'), seg('coincident')]}/>)
  assert.equal(mixed.getByRole('status').textContent, 'Routed drives · 1')
  mixed.unmount()
  const alone = render(<RoadStatus segments={[seg('coincident')]}/>)
  assert.equal(alone.getByRole('status').textContent, 'Same place, no drive · 1')
})
