import { strict as assert } from 'node:assert'
import { useState, type ReactNode } from 'react'
import { it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { CollabNoteData } from '../components/Collab/collabModel'
import { buildPlanner } from '../../tests/helpers/mobileTrip'
import { phoneNoteFixture } from '../../tests/helpers/phoneNoteFixture'
import { NoteFormSheet } from '../mobile/screens/trip/tabs/MCollabNotes'

// Keep the form mounted between drafts as MCollabNotes does. Skip the portal and exit animation.
vi.mock('../mobile/components/MSheet', () => ({
  default: ({ open, children }: { open: boolean; children: ReactNode }) => open ? children : null,
}))

const start = 'Stage: SS1, 1.0'
const invalid = start + '\nStage: SS2, ???'
const corrected = start + '\nStage: SS2, 1.5'
const fuel = phoneNoteFixture(31, 2, 'Fuel', start)
const car = phoneNoteFixture(31, 1, 'Car', 'Tank (gal): 16\nStage MPG: 9\nTransit MPG: 21')
const text = () => screen.getByPlaceholderText('collab.notes.contentPlaceholder') as HTMLTextAreaElement
const title = () => screen.getByPlaceholderText('collab.notes.titlePlaceholder') as HTMLInputElement
const save = () => screen.getByText('collab.notes.save') as HTMLButtonElement
const click = (name: string) => fireEvent.click(screen.getByText(name))
const warning = () => document.querySelector('[data-rmp-fuel-problems]')?.textContent ?? ''

function deferred() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail })
  return {
    promise,
    succeed: async () => { await act(async () => { resolve() }) },
    fail: async () => { await act(async () => { reject(new Error('update rejected')) }) },
  }
}

function mount() {
  const { t } = buildPlanner()
  const requests: ReturnType<typeof deferred>[] = []
  const sent: Array<string | undefined> = []
  function Parent() {
    const [stored, setStored] = useState(fuel)
    const [target, setTarget] = useState<CollabNoteData | 'new' | null>(fuel)
    return <>
      {!target && <>
        <button onClick={() => setTarget(stored)}>Reopen</button>
        <button onClick={() => setTarget('new')}>New draft</button>
      </>}
      <NoteFormSheet open={target !== null} target={target} categories={['Service']} colorMap={{}}
        canUploadFiles={true} rmpNotes={[car, stored]} t={t}
        onClose={() => setTarget(null)} onDeleteExistingFile={async () => true}
        onSubmit={async data => {
          const request = deferred()
          requests.push(request)
          sent.push(data.content)
          await request.promise
          if (target && target !== 'new') setStored({ ...target, content: data.content ?? null })
        }} />
    </>
  }
  render(<Parent />)
  return { requests, sent, user: userEvent.setup({ delay: null }) }
}

it('holds a pending snapshot against keyboard input and persists a later correction', async () => {
  const { requests, sent, user } = mount()
  text().focus()
  await user.keyboard('{End}{Enter}Stage: SS2, ???')
  assert.equal(text().value, invalid)
  assert.match(warning(), /isn't read/)
  save().focus()
  await user.keyboard('{Enter}')
  assert.equal(text().readOnly, true)
  assert.equal(save().disabled, true)
  text().focus()
  await user.keyboard('{End}{Backspace}5')
  assert.equal(text().value, invalid)
  assert.deepEqual(sent, [invalid])
  await requests[0].succeed()
  click('Reopen')
  assert.equal(text().value, invalid)
  assert.equal(text().readOnly, false)
  text().focus()
  await user.keyboard('{End}{Backspace}{Backspace}{Backspace}1.5')
  assert.equal(warning(), '')
  fireEvent.click(save())
  await requests[1].succeed()
  assert.deepEqual(sent, [invalid, corrected])
  click('Reopen')
  assert.equal(text().value, corrected)
})

it('rejects forced input and duplicate submits, restores the draft on rejection and retries exactly once', async () => {
  const { requests, sent } = mount()
  fireEvent.input(text(), { target: { value: invalid } })
  fireEvent.click(save())
  // Synthetic input and programmatic changes can bypass native readOnly.
  text().removeAttribute('readonly')
  fireEvent.input(text(), { inputType: 'insertFromPaste', target: { value: corrected } })
  fireEvent.change(title(), { target: { value: 'Other' } })
  fireEvent.click(save())
  assert.equal(text().value, invalid)
  assert.equal(title().value, 'Fuel')
  assert.match(warning(), /isn't read/)
  assert.equal((screen.getByText('Service') as HTMLButtonElement).disabled, true)
  assert.equal(document.querySelector<HTMLInputElement>('input[type=file]')?.disabled, true)
  assert.deepEqual(sent, [invalid])
  await requests[0].fail()
  assert.equal(text().value, invalid)
  assert.equal(text().readOnly, false)
  assert.equal(save().disabled, false)
  fireEvent.input(text(), { target: { value: corrected } })
  fireEvent.click(save())
  await requests[1].succeed()
  assert.deepEqual(sent, [invalid, corrected])
  click('Reopen')
  assert.equal(text().value, corrected)
})

it('late success cannot dismiss a newly opened draft or replace its text', async () => {
  const { requests, user } = mount()
  fireEvent.click(save())
  click('collab.notes.cancel')
  click('New draft')
  assert.equal(text().readOnly, false)
  fireEvent.change(title(), { target: { value: 'Fuel' } })
  text().focus()
  await user.keyboard('Stage: SS3, 4.5')
  await requests[0].succeed()
  assert.equal(text().value, 'Stage: SS3, 4.5')
  assert.equal(title().value, 'Fuel')
  assert.equal((screen.getByText('collab.notes.create') as HTMLButtonElement).disabled, false)
})

for (const outcome of ['fail', 'succeed'] as const) {
  it('stale ' + outcome + ' cannot close or unlock a new draft during its save', async () => {
    const { requests, sent } = mount()
    fireEvent.click(save())
    click('collab.notes.cancel')
    click('New draft')
    fireEvent.change(title(), { target: { value: 'Fuel' } })
    fireEvent.input(text(), { target: { value: corrected } })
    click('collab.notes.create')
    assert.deepEqual(sent, [start, corrected])
    await requests[0][outcome]()
    assert.equal(text().value, corrected)
    assert.equal(text().readOnly, true)
    assert.equal((screen.getByText('collab.notes.create') as HTMLButtonElement).disabled, true)
    await requests[1].fail()
    assert.equal(text().value, corrected)
    assert.equal(text().readOnly, false)
  })

  it('serializes writes on same-note reopen through earlier ' + outcome, async () => {
    const { requests, sent } = mount()
    fireEvent.input(text(), { target: { value: invalid } })
    fireEvent.click(save())
    click('collab.notes.cancel')
    click('Reopen')
    assert.equal(text().value, invalid, 'do not seed the editor from an older card while saving')
    fireEvent.input(text(), { target: { value: corrected } })
    fireEvent.click(save())
    assert.deepEqual(sent, [invalid], 'a late older write could overwrite a newer save')
    assert.equal(text().readOnly, false)
    assert.equal(save().disabled, true)
    await requests[0][outcome]()
    assert.equal(text().value, corrected)
    assert.equal(save().disabled, false)
    fireEvent.click(save())
    assert.deepEqual(sent, [invalid, corrected])
    await requests[1].succeed()
    click('Reopen')
    assert.equal(text().value, corrected)
  })
}
