import { strict as assert } from 'node:assert'
import { it, vi, afterEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { phoneNoteFixture } from '../../tests/helpers/phoneNoteFixture'
import CrewBook, { rmpVisibleBottom } from './CrewBook'
import { rmpWithBase } from './noteGuard'
import { usePendingNote } from './phoneNoteWrites'

// Panel 2 Round 2 (Astra): Save car's draft base, every note guarded, the phone trip's absolute dock.
afterEach(() => vi.restoreAllMocks())

it('guards an ordinary note editor save too, so a stale edit cannot undo its promotion to Car (Astra 2)', () => {
  assert.deepEqual(rmpWithBase({ title: 'Setup draft', content: 'a' }, { title: 'Setup draft', content: 'b' }).rmpBase, { title: 'Setup draft', content: 'a' })
  assert.equal(rmpWithBase(null, { title: 'New' }).rmpBase, undefined, 'a new note has nothing to guard')
})

it('Save car leaves a pending draft that carries the version it began from, for an editor that inherits it (Astra 1)', async () => {
  const text = 'Tank (L): 60\nReserve %: 17\nStage L/100km: 40\nTransit L/100km: 15'
  const car = phoneNoteFixture(4, 16, 'Car', text)
  let finish!: () => void
  const update = vi.fn(() => new Promise<void>(ok => { finish = ok }))
  const seen: unknown[] = []
  function Probe() { seen.push(usePendingNote(car)?.base); return null }
  render(<><CrewBook tripId={4} canEdit notes={[car]} edit={vi.fn()} view={vi.fn()} create={vi.fn()} update={update} remove={vi.fn()} /><Probe /></>)
  fireEvent.click(screen.getByRole('button', { name: /^Car\b/ }))
  fireEvent.change(screen.getByLabelText('Reserve %'), { target: { value: '18' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save car' })) })
  assert.deepEqual(seen.at(-1), { title: 'Car', content: text })
  assert.deepEqual((update.mock.calls[0] as unknown as [number, { rmpBase: unknown }])[1].rmpBase, { title: 'Car', content: text })
  await act(async () => { finish() })
})

it('counts a dock that is absolute inside the fixed phone shell as the bottom edge (Astra 3)', () => {
  const nav = document.createElement('nav')
  nav.style.position = 'absolute'
  document.body.appendChild(nav)
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(844)
  vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue({ top: 770, bottom: 832, height: 62, left: 16, right: 374, width: 358, x: 16, y: 770, toJSON() {} } as DOMRect)
  try { assert.equal(rmpVisibleBottom(), 770) } finally { nav.remove() }
})
