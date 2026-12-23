import { strict as assert } from 'node:assert'
import type { ReactNode } from 'react'
import { it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { collabApi } from '../api/client'
import MCollabNotes from '../mobile/screens/trip/tabs/MCollabNotes'
import { buildPlanner } from '../../tests/helpers/mobileTrip'
import { buildTrip } from '../../tests/helpers/factories'
import { phoneNoteFixture } from '../../tests/helpers/phoneNoteFixture'

// MTripTabPanel replaces the entire Notes board when the crew switches tabs.
// Keep the real form, board, data hook and PUT callback. Only skip sheet animation.
vi.mock('../mobile/components/MSheet', () => ({
  default: ({ open, children }: { open: boolean; children: ReactNode }) => open ? children : null,
}))

const initial = 'Stage: SS1, 1.0'
const first = 'Stage: SS1, 2.0'
const newer = 'Stage: SS1, 3.0'
const editor = () => screen.getByPlaceholderText('collab.notes.contentPlaceholder') as HTMLTextAreaElement
const save = () => screen.getByText('collab.notes.save') as HTMLButtonElement
const click = (label: string) => fireEvent.click(screen.getByText(label))
function editFuel() {
  const card = screen.getByText('Fuel').closest('button')!
  if (card.getAttribute('aria-expanded') === 'false') fireEvent.click(card)
  click('Edit fuel schedule')
}
const edit = (value: string) => fireEvent.input(editor(), { target: { value } })
const board = (tripId: number) => (
  <MCollabNotes planner={buildPlanner({ tripId, trip: buildTrip({ id: tripId }) })} />
)

function setup() {
  const original = { getNotes: collabApi.getNotes, updateNote: collabApi.updateNote }
  const stored = new Map([[31, initial], [32, 'Other trip']])
  const row = (trip: number) => {
    const content = stored.get(trip)
    assert.ok(content !== undefined, 'unexpected trip in note API fixture')
    return phoneNoteFixture(trip, 2, 'Fuel', content)
  }
  const requests: Array<{ trip: number; value: string; finish: (success: boolean) => void }> = []
  let gate: Promise<void> | undefined
  function holdLoad() {
    let resume!: () => void
    gate = new Promise<void>(resolve => { resume = resolve })
    return async () => { await act(async () => { resume() }) }
  }
  collabApi.getNotes = async trip => {
    const notes = [row(Number(trip))]
    if (gate) await gate
    return { notes }
  }
  collabApi.updateNote = (tripId, id, data) => new Promise((resolve, reject) => {
    assert.equal(id, 2)
    const trip = Number(tripId)
    const value = String(data.content)
    requests.push({ trip, value, finish(success) {
      if (!success) return reject(new Error('synthetic rejected PUT'))
      // No revision precondition. A write takes effect in arrival order.
      stored.set(trip, value)
      resolve({ note: row(trip) })
    } })
  })
  const settle = async (index: number, success: boolean) => {
    await act(async () => { requests[index].finish(success) })
  }
  const view = render(board(31))
  const show = async (trip: number | null) => {
    await act(async () => { view.rerender(trip === null ? <div /> : board(trip)) })
  }
  return { stored, requests, show, settle, holdLoad, dispose() {
    view.unmount()
    Object.assign(collabApi, original)
  } }
}

for (const success of [true, false]) {
  it('remount protects the newer draft through delayed ' + (success ? 'success' : 'rejection'), async () => {
    const { requests, show, settle, stored, dispose } = setup()
    try {
      await show(31)
      editFuel()
      edit(first)
      fireEvent.click(save())
      assert.deepEqual(requests.map(r => r.value), [first])
      click('collab.notes.cancel')
      await show(null)
      await show(31)
      editFuel()
      const seed = editor().value
      edit(newer)
      const blocked = save().disabled
      fireEvent.click(save())
      if (requests.length === 2) {
        // Negative control: the prior component-local guard permits both PUTs.
        await settle(1, true)
        assert.equal(stored.get(31), newer)
        await settle(0, success)
        assert.equal(stored.get(31), newer, 'late old PUT replaced the newer persisted edit')
        assert.fail('two writes escaped for a single note')
      }
      assert.equal(blocked, true)
      assert.equal(seed, first)
      assert.equal(editor().readOnly, false)
      await settle(0, success)
      assert.equal(editor().value, newer)
      assert.equal(save().disabled, false)
      fireEvent.click(save())
      await settle(1, true)
      assert.deepEqual(requests.map(r => r.value), [first, newer])
      await show(null)
      await show(31)
      editFuel()
      assert.equal(editor().value, newer)
    } finally { dispose() }
  })
}

it('a trip change clears the old target and scopes equal note IDs independently', async () => {
  const { requests, show, settle, stored, dispose } = setup()
  try {
    await show(31)
    editFuel()
    edit(first)
    fireEvent.click(save())
    await show(32)
    assert.equal(screen.queryByPlaceholderText('collab.notes.contentPlaceholder'), null)
    editFuel()
    assert.equal(editor().value, 'Other trip')
    edit('Other edit')
    fireEvent.click(save())
    assert.deepEqual(requests.map(r => r.trip), [31, 32])
    await settle(1, true)
    await settle(0, true)
    editFuel()
    assert.equal(editor().value, 'Other edit')
    assert.equal(stored.get(31), first)
    assert.equal(stored.get(32), 'Other edit')
  } finally { dispose() }
})

for (const lag of [false, true]) {
  it('uses the confirmed row when the replacement board loads ' + (lag ? 'last' : 'first'), async () => {
    const { show, settle, holdLoad, dispose } = setup()
    try {
      await show(31)
      editFuel()
      edit(first)
      fireEvent.click(save())
      await show(null)
      const finishLoad = lag ? holdLoad() : null
      await show(31)
      await settle(0, true)
      if (finishLoad) await finishLoad()
      editFuel()
      assert.equal(editor().value, first, 'a stale GET must not seed the next edit')
    } finally { dispose() }
  })
}
