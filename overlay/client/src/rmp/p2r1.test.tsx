import { strict as assert } from 'node:assert'
import { useState, type ReactNode } from 'react'
import { it, vi, afterEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { CollabNoteData } from '../components/Collab/collabModel'
import { buildPlanner } from '../../tests/helpers/mobileTrip'
import { phoneNoteFixture } from '../../tests/helpers/phoneNoteFixture'
import { NoteFormSheet } from '../mobile/screens/trip/tabs/MCollabNotes'
import RmpNoteFuelPlan, { rmpFuelNoteKind } from './NoteFuelPlan'
import { beginNoteWrite, noteReceipt, noteLanded } from './phoneNoteWrites'
import type { RmpBase } from './noteGuard'
import { rmpVisibleBottom } from './CrewBook'

// Panel 2 Round 1 (Astra): role rule, inherited draft base, phone clear, bottom bar.
vi.mock('../mobile/components/MSheet', () => ({
  default: ({ open, children }: { open: boolean; children: ReactNode }) => open ? children : null,
}))
afterEach(() => vi.restoreAllMocks())

it('judges a title by the Crew Book rule, so a descriptive name is an ordinary note (Astra 3)', () => {
  assert.equal(rmpFuelNoteKind('Car'), 'car')
  assert.equal(rmpFuelNoteKind('Car #985'), 'car')
  assert.equal(rmpFuelNoteKind('Fuel plan'), 'fuel')
  assert.equal(rmpFuelNoteKind('Car 262 setup'), null)
  assert.equal(rmpFuelNoteKind('Fuel receipts'), null)
  assert.equal(rmpFuelNoteKind('Car repairs'), null)
})

it('previews that renaming the only Car note to a descriptive title leaves the book without one (Astra 3)', () => {
  const notes = [phoneNoteFixture(4, 2, 'Car', 'Tank (gal): 15'), phoneNoteFixture(4, 3, 'Fuel', 'Fuel: Service A')]
  const car = render(<RmpNoteFuelPlan title="Car 262 setup" content="Tank (gal): 15" notes={notes} noteId={2} />)
  assert.match(car.container.textContent ?? '', /the Crew Book has no Car note/)
  assert.doesNotMatch(car.container.textContent ?? '', /uses these figures/)
  car.unmount()
  const fuel = render(<RmpNoteFuelPlan title="Fuel receipts" content="Fuel: Service A" notes={notes} noteId={3} variant="phone" />)
  assert.match(fuel.container.textContent ?? '', /the Crew Book has no Fuel note/)
})

const text = () => screen.getByPlaceholderText('collab.notes.contentPlaceholder') as HTMLTextAreaElement
const save = () => screen.getByText('collab.notes.save') as HTMLButtonElement

function sheet(target: CollabNoteData) {
  const { t } = buildPlanner()
  const got: { content?: string, base?: RmpBase }[] = []
  function Parent() {
    const [open, setOpen] = useState(true)
    return <NoteFormSheet open={open} target={open ? target : null} categories={[]} colorMap={{}} canUploadFiles={false}
      rmpNotes={[target]} t={t} onClose={() => setOpen(false)} onDeleteExistingFile={async () => true}
      onSubmit={async (data, base) => { got.push({ content: data.content, base }) }} />
  }
  render(<Parent />)
  return got
}

it('keeps an inherited draft on its own base when its write was refused, so a retry cannot overwrite (Astra 1)', async () => {
  const v0 = phoneNoteFixture(31, 9, 'Car', 'Tank (L): 60')
  const v1 = { ...v0, content: 'Tank (L): 52' } // the desktop's correction, already on this phone's board
  const release = beginNoteWrite(v0, { title: 'Car', content: 'Tank (L): 60\nWheel: 5', category: null, website: null, base: v0 })!
  const got = sheet(v1)
  assert.equal(text().value, 'Tank (L): 60\nWheel: 5', 'the sheet reopens on the pending draft')
  await act(async () => { release() }) // refused: no receipt
  fireEvent.change(text(), { target: { value: 'Tank (L): 60\nWheel: 5\nTyres: 30 psi' } })
  await act(async () => { fireEvent.click(save()) })
  assert.deepEqual({ title: got[0].base?.title, content: got[0].base?.content }, { title: 'Car', content: 'Tank (L): 60' }, 'guarded against the version the draft came from, not the correction')
})

it('moves an inherited draft on to the row its write produced, so the next save is not a false conflict (Astra 1)', async () => {
  const v0 = phoneNoteFixture(31, 10, 'Car', 'Tank (L): 60')
  const draft = { title: 'Car', content: 'Tank (L): 61', category: null, website: null, base: v0 }
  const release = beginNoteWrite(v0, draft)!
  const publish = noteReceipt(31, 10)
  const got = sheet(v0)
  await act(async () => { publish({ ...v0, content: 'Tank (L): 61' }); release() })
  assert.equal(noteLanded(draft)?.content, 'Tank (L): 61')
  await act(async () => { fireEvent.click(save()) })
  assert.deepEqual(got[0].base, { title: 'Car', content: 'Tank (L): 61' })
})

it('sends an empty text when the chief clears an existing note, instead of leaving it unchanged (Astra 4)', async () => {
  const got = sheet(phoneNoteFixture(31, 11, 'Fuel', 'Fuel: Service A\nStage: SS1, 10'))
  fireEvent.change(text(), { target: { value: '   ' } })
  await act(async () => { fireEvent.click(save()) })
  assert.equal(got[0].content, '')
})

it('finds the top of a bar pinned to the bottom of the screen (Astra 5)', () => {
  const nav = document.createElement('nav')
  nav.style.position = 'fixed'
  document.body.appendChild(nav)
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(844)
  vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue({ top: 770, bottom: 832, height: 62, left: 0, right: 390, width: 390, x: 0, y: 770, toJSON() {} } as DOMRect)
  try { assert.equal(rmpVisibleBottom(), 770) } finally { nav.remove() }
  assert.equal(rmpVisibleBottom(), 844)
})
