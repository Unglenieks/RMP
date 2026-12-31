import { strict as assert } from 'node:assert'
import { it, vi, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { phoneNoteFixture } from '../../tests/helpers/phoneNoteFixture'
import { collabApi, tripsApi } from '../api/client'
import { RmpSharedBrief } from './SharedBrief'
import { rmpBriefNotes } from './crewRoles'
import CrewBook, { ordinaryNotes } from './CrewBook'
import { fuelInputs } from './fuel'
import { keyValues } from './printModel'

const car = 'Car: 19\nTank (gal): 12\nMPG: 10\nReserve %: 15\nTires: keep\n# crew instruction'
const itinerary = 'Stage: Pines, 10\nFuel: A, full\nTransit: West, 20\nFuel: B, full\nStage: Finish, 10'
function props() {
  return { tripId: 4, canEdit: true, edit: vi.fn(), view: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(),
    notes: [phoneNoteFixture(4, 1, 'Car', car), phoneNoteFixture(4, 2, 'Fuel', itinerary),
      phoneNoteFixture(4, 3, 'Contacts', 'Chief: Sam +1 202 555 0140\nAccess code: 1234567890')] }
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const change = (name: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
afterEach(() => vi.restoreAllMocks())

it('changes the stop callout and highlighted row without losing the surrounding plan or car draft', () => {
  const p = props()
  const view = render(<CrewBook {...p}/>)
  click(/^Car\b/); change('Tank (gal)', '13')
  click(/^Fuel\b/)
  assert.match(view.container.querySelector('.cb-service strong')!.textContent!, /1\.0/)
  change(/Selected stop/, '1')
  assert.match(view.container.querySelector('.cb-service strong')!.textContent!, /2\.0/)
  assert.match(view.container.querySelector('tr[aria-current=true]')!.textContent!, /B/)
  assert.equal(view.container.querySelectorAll('tr.rmp-fuelstop').length, 2)
  click('Check saved car figures →')
  assert.equal((screen.getByLabelText('Tank (gal)') as HTMLInputElement).value, '13')
  assert.equal(screen.queryByRole('table'), null)
  assert.equal(p.update.mock.calls.length, 0)
})

it('retains invalid and rejected edits and updates just the chosen figures, including shared MPG', async () => {
  const p = props()
  p.update.mockRejectedValueOnce(new Error('synthetic'))
  render(<CrewBook {...p}/>)
  click(/^Car\b/); change('Stage MPG', '0'); click('Save car')
  assert.equal(p.update.mock.calls.length, 0)
  change('Stage MPG', '8'); change('Start fuel (gal)', '13'); click('Save car')
  assert.equal(p.update.mock.calls.length, 0)
  change('Start fuel (gal)', '10'); click('Save car')
  await screen.findByRole('alert')
  click('Save car')
  await waitFor(() => assert.equal(p.update.mock.calls.length, 2))
  const text = p.update.mock.calls[1][1].content
  assert.equal(text, p.update.mock.calls[0][1].content)
  assert.match(text, /Tires: keep\n# crew instruction/)
  assert.equal(fuelInputs(keyValues(text)).stageMpg, 8)
  assert.equal(fuelInputs(keyValues(text)).transitMpg, 10)
})

it('requires explicit per-field transfer and preserves metric meaning in a US plan', async () => {
  const p = props()
  vi.spyOn(tripsApi, 'list').mockImplementation(async params => ({ trips: params?.archived ? [{id:8,title:'Previous'}] : [{id:4,title:'Here'}] }))
  vi.spyOn(collabApi, 'getNotes').mockResolvedValue({ notes: [phoneNoteFixture(8, 2, 'Car', 'Car: 93\nTank (L): 40\nStage L/100km: 20\nReserve %: 5')] })
  render(<CrewBook {...p}/>)
  click(/^Car\b/); click('Copy from prior plan')
  await screen.findByText('Previous')
  assert.equal(screen.queryByText('Here'), null)
  change('Prior plan', '8')
  fireEvent.click(await screen.findByLabelText(/Tank · 40 L/))
  click('Use selected values')
  assert.equal(p.update.mock.calls.length, 0)
  click('Save car')
  await waitFor(() => assert.equal(p.update.mock.calls.length, 1))
  const text = p.update.mock.calls[0][1].content
  assert.equal(text, car.replace('12', '40 L'))
})

it('keeps a stale draft but refuses to overwrite a newer row and withholds an unsafe top-up', () => {
  const p = props()
  const view = render(<CrewBook {...p}/>)
  click(/^Car\b/); change('Tank (gal)', '16')
  view.rerender(<CrewBook {...p} notes={[{...p.notes[0], content: car.replace('12','??')}, ...p.notes.slice(1)]}/>)
  assert.ok(screen.getByRole('alert'))
  click('Save car')
  assert.equal(p.update.mock.calls.length, 0)
  click(/^Fuel\b/)
  assert.equal(view.container.querySelector('.cb-service strong'), null)
})

it('keeps additional notes, restricts writes, links phones without dialing access codes', () => {
  const p = props()
  const extra = phoneNoteFixture(4, 7, 'Car repairs', 'Check bolts')
  assert.deepEqual(ordinaryNotes([extra, ...p.notes], [extra, ...p.notes]), [extra])
  assert.deepEqual(rmpBriefNotes([extra, ...p.notes]).map(n=>n.title), ['Car','Fuel','Contacts'])
  assert.deepEqual(rmpBriefNotes([extra]),[])
  render(<CrewBook {...p} canEdit={false}/>)
  click(/^Contacts\b/)
  assert.deepEqual(screen.getAllByRole('link').map(a => a.getAttribute('href')), ['tel:+12025550140'])
  assert.equal(screen.queryByText('Edit contacts'), null)
  click(/^Car\b/)
  assert.equal(screen.queryByText('Copy from prior plan'), null)
})

it('keeps a full plan under the same selected service on a signed-out crew brief, litres first', () => {
  const notes = [{title:'Car',content:'Units: metric\nTank (L): 60\nStage L/100km: 25\nTransit L/100km: 15'},
    {title:'Fuel',content:itinerary}]
  const view = render(<RmpSharedBrief brief={{notes}}/>)
  change(/Selected stop/,'1')
  assert.match(view.container.querySelector('.cb-service strong')!.textContent!,/ L \(/)
  assert.match(view.container.querySelector('tr[aria-current=true]')!.textContent!,/B/)
  assert.equal(view.container.querySelectorAll('tr.rmp-fuelstop').length,2)
  assert.equal(screen.queryByText('Edit fuel schedule'),null)
})

it('picks the same Car note for every reader whatever the board order (Panel v1 R1 Astra 3)', async () => {
  const { rmpBookNote } = await import('./crewRoles')
  const older = { id: 4, title: 'Car', content: 'Car: 900' }, newer = { id: 9, title: 'Car', content: 'Car: 985' }
  assert.equal(rmpBookNote([newer, older], 'car'), older)
  assert.equal(rmpBookNote([older, newer], 'car'), older)
  assert.deepEqual(rmpBriefNotes([newer, older]).map(n => n.content), ['Car: 900'])
  assert.equal(rmpBookNote([{ id: 2, title: 'Car repairs' }], 'car'), undefined)
})

it('keeps every stop callout when another stop has a harmless warning, and shows the warning by its own stop (Panel v1 R1 Neon 1)', async () => {
  const { rmpNoteFuel } = await import('./NoteFuelPlan')
  const { serviceAt } = await import('./ServiceStop')
  const p = rmpNoteFuel('Tank (gal): 10\nReserve %: 15\nStage MPG: 10\nTransit MPG: 20',
    'Transit: Start → Service A, 10\nFuel: Service A\nStage: SS1, 20\nFuel: Remote, splash 5\nStage: SS2, 20\nFuel: Service B')
  assert.ok(p.plan && p.plan.warnings > 0, 'the splash should not fit')
  assert.equal(serviceAt(p, 0).showAdd, true)
  assert.equal(serviceAt(p, 2).showAdd, true)
  const remote = serviceAt(p, 1)
  assert.equal(remote.showAdd, true)
  assert.ok(remote.stop?.warn)
})

it('links numbers on lines without a colon and 911 on emergency lines (Panel v1 R1 Neon 4)', async () => {
  const { rmpPhoneParts } = await import('./SharedBrief')
  assert.deepEqual(rmpPhoneParts('Medical (urgent)', '911').map(p => p.tel), ['911'])
  assert.deepEqual(rmpPhoneParts('Radio', 'Ch 911').filter(p => p.tel), [])
  assert.deepEqual(rmpPhoneParts('Confirmation code', '906-555-0188').filter(p => p.tel), [])
})

it('applies the same code and emergency rules to lines without a colon (Panel v1 R2 Neon 3)', async () => {
  const { rmpContactLine, rmpPhoneParts } = await import('./SharedBrief')
  const parts = (l: string) => { const [r, d] = rmpContactLine(l); return rmpPhoneParts(r, d).filter(p => p.tel).map(p => p.tel) }
  assert.deepEqual(parts('Booking ref 800-555-0199'), [])
  assert.deepEqual(parts('Emergency 911'), ['911'])
  assert.deepEqual(parts('Tow dispatch 906-555-0188'), ['9065550188'])
  assert.deepEqual(parts('Medical (urgent): 911'), ['911'])
})

it('flags a tank written twice with different figures and holds the stop callouts (Panel v1 R2 Astra 5)', async () => {
  const { rmpNoteFuel } = await import('./NoteFuelPlan')
  const { serviceAt } = await import('./ServiceStop')
  const p = rmpNoteFuel('Units: metric\nTank (gal): 12\nTank (L): 60\nReserve %: 15\nStage L/100km: 40\nTransit L/100km: 15', 'Transit: Start → A, 10 km\nFuel: A\nStage: SS1, 20 km\nFuel: B')
  assert.ok(p.problems.some(x => /Tank is written twice/.test(x)), p.problems.join(' | '))
  assert.ok(!serviceAt(p, 0).showAdd)
  const ok = rmpNoteFuel('Tank (gal): 12\nMPG: 10\nStage MPG: 8\nTransit MPG: 12', 'Fuel: A')
  assert.ok(!ok.problems.some(x => /written twice/.test(x)))
})

it('keeps the second visit to a service park chosen when the schedule after it changes (Panel v1 R2 Astra 2)', async () => {
  const { renderHook } = await import('@testing-library/react')
  const { useServiceIndex } = await import('./ServiceStop')
  const { rmpNoteFuel } = await import('./NoteFuelPlan')
  const car = 'Tank (gal): 15\nReserve %: 15\nStage MPG: 8\nTransit MPG: 20'
  const fuel = 'Transit: Start → Atlanta, 10\nFuel: Atlanta\nStage: SS1, 20\nFuel: Remote\nStage: SS2, 20\nFuel: Atlanta\nStage: SS3, 10'
  const { result, rerender } = renderHook(({ text }) => useServiceIndex(rmpNoteFuel(car, text)), { initialProps: { text: fuel } })
  const { act } = await import('@testing-library/react')
  act(() => result.current[1](2))
  rerender({ text: fuel + '\nTransit: SS3 → Finish, 5\nFuel: Remote' })
  assert.equal(result.current[0], 2)
  rerender({ text: 'Transit: Start → Atlanta, 10\nFuel: Atlanta\nStage: SS1, 20\nFuel: Atlanta\nStage: SS3, 10' })
  assert.equal(result.current[0], 1, 'the second Atlanta is still the second')
})

it('keeps an explicit litre tank through two copies into US plans (Panel v1 R3 Astra 1)', async () => {
  const { rmpCopyValue } = await import('./CrewBook')
  const once = rmpCopyValue('tank', '54 L', false)
  assert.equal(once, '54 L')
  assert.equal(rmpCopyValue('tank', once, false), '54 L')
  assert.equal(rmpCopyValue('tank', '15.5 gal', false), '15.5')
  assert.equal(rmpCopyValue('tank', '60 L', true), '60')
  assert.equal(rmpCopyValue('stageMpg', '26 L/100km', false), '26 L/100km')
  const g = fuelInputs(keyValues('Tank (gal): ' + once)).tank!
  assert.ok(Math.abs(g - 14.27) < 0.05, String(g))
})

it('withholds the plan when one figure is written on two identical lines that disagree (Panel v1 R3 Astra 2)', async () => {
  const { rmpNoteFuel } = await import('./NoteFuelPlan')
  const p = rmpNoteFuel('Units: metric\nTank (L): 45\nTank (L): 60\nStage L/100km: 40\nTransit L/100km: 15', 'Transit: Start → A, 10 km\nFuel: A\nStage: SS1, 20 km\nFuel: B')
  assert.ok(p.problems.some(x => /Tank is written twice/.test(x)), p.problems.join(' | '))
  assert.equal(p.plan, null, 'no stop-by-stop adds')
  const same = rmpNoteFuel('Tank (L): 60\nTank (L): 60\nStage L/100km: 40\nTransit L/100km: 15', 'Fuel: A')
  assert.ok(!same.problems.some(x => /written twice/.test(x)))
})

it('treats explicit stage economy in both units that disagree as a conflict and works out no plan (R4 Astra 1, 3)', async () => {
  const { rmpNoteFuel } = await import('./NoteFuelPlan')
  const { rmpCarConflicts } = await import('./fuel')
  const car = 'Units: metric\nTank (L): 60\nStage MPG: 9\nStage L/100km: 45\nTransit L/100km: 15'
  assert.deepEqual(rmpCarConflicts(car, true).map(c => c.key), ['stageMpg'])
  const p = rmpNoteFuel(car, 'Transit: Start → A, 10 km\nFuel: A\nStage: SS1, 20 km\nFuel: B')
  assert.equal(p.plan, null)
  assert.deepEqual(p.conflicts, ['Stage consumption'])
  assert.ok(!p.problems.some(x => /needs/.test(x)), 'no misleading missing-figure line')
  assert.deepEqual(rmpCarConflicts('Stage MPG: 9\nStage L/100km: 26.1\nMPG: 12', false), [], '9 mpg is 26.1 L/100km')
})

it('keeps a phone extension in the call link (R4 Opus F6)', async () => {
  const { rmpPhoneParts } = await import('./SharedBrief')
  assert.deepEqual(rmpPhoneParts('Hotel desk', '+1 906 555 0199 ext 4').filter(p => p.tel).map(p => p.tel), ['+19065550199,4'])
})
