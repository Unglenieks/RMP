import { strict as assert } from 'node:assert'
import { it, vi, afterEach } from 'vitest'
import { render } from '@testing-library/react'
import { apiClient } from '../api/client'
import { rmpUpdateNote, rmpWithBase, rmpIsBookTitle, rmpSha256, rmpSha256Sync, rmpIsConflict } from './noteGuard'
import RmpNoteFuelPlan from './NoteFuelPlan'
import { phoneNoteFixture } from '../../tests/helpers/phoneNoteFixture'

afterEach(() => vi.restoreAllMocks())

it('guards each Crew Book save with the title and content its editor opened with, on that request only (R6 Astra 2, P2R1 Astra 2)', async () => {
  const sent: { url?: string, data?: string, sha?: string }[] = []
  const adapter = apiClient.defaults.adapter
  apiClient.defaults.adapter = (async (cfg: { url?: string, data?: string, headers: { get?: (k: string) => unknown } & Record<string, unknown> }) => {
    sent.push({ url: cfg.url, data: cfg.data, sha: String(cfg.headers.get?.('X-RMP-If-Note-SHA256') ?? cfg.headers['X-RMP-If-Note-SHA256'] ?? '') })
    return { data: { note: { id: 5 } }, status: 200, statusText: 'OK', headers: {}, config: cfg }
  }) as never
  try {
    const opened = { title: 'Car', content: 'Tank (L): 60\nStage MPG: 9\nStage L/100km: 28' }
    await rmpUpdateNote(4, 5, rmpWithBase(opened, { title: 'Car', content: 'Tank (L): 52\nStage MPG: 9' }))
    // An ordinary note's editor save is guarded too (Panel 2 R2 Astra 2), with its own base and nothing left over.
    await rmpUpdateNote(4, 6, rmpWithBase({ title: 'Pit list', content: 'x' }, { title: 'Pit list', content: 'y' }))
    await rmpUpdateNote(4, 5, { title: 'Car', content: 'again' })
  } finally { apiClient.defaults.adapter = adapter }
  assert.equal(sent[0].url, '/trips/4/collab/notes/5')
  assert.equal(sent[0].sha, await rmpSha256('Car\u0000Tank (L): 60\nStage MPG: 9\nStage L/100km: 28'))
  assert.ok(!String(sent[0].data).includes('rmpBase'), 'the base never goes to the server as a field')
  assert.equal(sent[1].sha, await rmpSha256('Pit list\u0000x'))
  assert.equal(sent[2].sha, '', 'no header leaks to a later save of the same note')
})

it('computes the same SHA-256 as the browser, for empty, ASCII, multi-byte and multi-block text', async () => {
  for (const t of ['', 'abc', 'Tank (L): 60\nStage L/100km: 28 · ü — 🚗', 'x'.repeat(1000)]) assert.equal(rmpSha256Sync(t), await rmpSha256(t))
  assert.equal(rmpSha256Sync('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

it('passes a refused (409) save back to the editor, which keeps the draft', async () => {
  vi.spyOn(apiClient, 'put').mockRejectedValue({ response: { status: 409 } })
  const err = await rmpUpdateNote(4, 5, { content: 'C2', rmpBase: { title: 'Car', content: 'C0' } }).catch(e => e)
  assert.ok(rmpIsConflict(err))
})

it('guards a note that becomes a Crew Book note by rename, and Car/Fuel/Contacts titles only', () => {
  assert.ok(rmpIsBookTitle('Car') && rmpIsBookTitle('Car #985') && rmpIsBookTitle('Fuel') && rmpIsBookTitle('Contacts'))
  assert.ok(!rmpIsBookTitle('Pit list') && !rmpIsBookTitle('Car repairs'))
  assert.deepEqual(rmpWithBase({ title: 'Notes', content: 'a' }, { title: 'Car' }).rmpBase, { title: 'Notes', content: 'a' })
})

it('predicts the book note on rename at the real id, both directions (R6 Astra 1)', () => {
  const notes = [phoneNoteFixture(4, 9, 'Car #985', 'Tank (L): 50'), phoneNoteFixture(4, 402, 'Car', 'Tank (L): 38')]
  // Older #9 renamed to "Car": the oldest exact "Car" wins, so it takes over from #402.
  const a = render(<RmpNoteFuelPlan title="Car" content="Tank (L): 50" notes={notes} noteId={9} />)
  assert.match(a.container.textContent!, /Once saved, the Crew Book uses this note for the car figures instead of “Car”/)
  a.unmount()
  // The active #402 renamed away: #9 takes over, and the editor says so.
  const b = render(<RmpNoteFuelPlan title="Car spare" content="Tank (L): 38" notes={notes} noteId={402} />)
  assert.match(b.container.textContent!, /Once saved, the Crew Book uses “Car #985” for the car figures instead of this note/)
  b.unmount()
  // A plain edit of the active note says nothing about takeover.
  const c = render(<RmpNoteFuelPlan title="Car" content="Tank (L): 38" notes={notes} noteId={402} />)
  assert.doesNotMatch(c.container.textContent!, /Once saved|not this one/)
  c.unmount()
  // The older variant, kept as a variant, is still not used.
  const d = render(<RmpNoteFuelPlan title="Car #985" content="Tank (L): 50" notes={notes} noteId={9} />)
  assert.match(d.container.textContent!, /uses the note “Car” for the car figures, not this one/)
})

it('leaves room under the last fuel stop on the phone (R6 Astra 3)', async () => {
  const { readFileSync } = await import('node:fs')
  const css = readFileSync('src/rmp/crewBook.css', 'utf8') // vitest runs from client/
  assert.match(css, /\.cb-plan \{[^}]*padding-bottom:120px/)
})
