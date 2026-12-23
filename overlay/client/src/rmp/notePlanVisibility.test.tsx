// R5: the last readable figure rendered a paper table and hid the entire fixed editor.
// Vitest disables CSS imports. Exercise the real screen selectors and both real portals.
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '../../tests/helpers/render'
import { buildPlanner } from '../../tests/helpers/mobileTrip'
import { phoneNoteFixture } from '../../tests/helpers/phoneNoteFixture'
import { NoteFormModal } from '../components/Collab/CollabNotesFormModal'
import { NoteFormSheet } from '../mobile/screens/trip/tabs/MCollabNotes'

const car = 'Tank (gal): 15.9\nReserve %: 15\nTransit MPG: 21\nStage MPG: 6'
const fuel = 'Stage: SS1 Pine, 12.0'
const css = readFileSync('src/rmp/print.css', 'utf8')
// Exact screen rule from 06bfa93. A DOM-presence check alone passed with this bug.
const oldRule = 'body:has(.rmp-print) .fixed:not(.rmp-print .fixed) { display:none !important; }'

for (const device of ['phone', 'desktop']) {
  for (const title of ['Car', 'Fuel']) {
    it(`${device} keeps the ${title} draft visible and saveable as the last figure becomes valid`, async () => {
      const good = title === 'Car' ? car : fuel
      const bad = title === 'Car' ? car + ' kpl' : fuel.replace('12.0', '???')
      const target = phoneNoteFixture(31, 1, title, bad)
      const other = title === 'Car' ? phoneNoteFixture(31, 2, 'Fuel', fuel) : phoneNoteFixture(31, 2, 'Car', car)
      const onClose = vi.fn()
      const onSubmit = vi.fn<(data: { content?: string }) => Promise<void>>().mockResolvedValue(undefined)
      const props = { onClose, onSubmit, rmpNotes: [target, other] }
      const style = document.createElement('style')
      style.textContent = css
      document.head.append(style)
      // The expanded board may have a separate Fuel table behind the Car editor.
      const background = document.createElement('div')
      if (title === 'Car') { background.className = 'rmp-print'; document.body.append(background) }
      try {
        if (device === 'phone') {
          render(<NoteFormSheet {...props} open target={target} t={buildPlanner().t} categories={[]}
            colorMap={{}} canUploadFiles={false} onDeleteExistingFile={async () => true} />)
        } else {
          const note = { ...target, content: bad, category: '', pinned: false, attachments: [] }
          render(<NoteFormModal {...props} note={note} tripId={31} t={key => key}
            existingCategories={[]} categoryColors={{}} getCategoryColor={() => '#888'} />)
        }

        const box = screen.getByPlaceholderText('collab.notes.contentPlaceholder')
        const portal = box.closest('.fixed')
        const table = () => portal?.querySelector('[data-rmp-note-fuel] table.rmp-fuel')
        const warning = () => portal?.querySelector('[data-rmp-fuel-problems]')
        expect(portal).toBeVisible()
        expect(box).toHaveValue(bad)
        expect(warning()).toBeVisible()
        expect(table()).toBeNull()

        fireEvent.input(box, { target: { value: good } })
        if (title === 'Fuel') expect(table()).toHaveTextContent('SS1 Pine')
        expect(warning()).toBeNull()
        if (title === 'Fuel') expect(table()).toBeVisible()
        else expect(table()).toBeNull()
        expect(box).toBeVisible()
        expect(box).toHaveValue(good)

        // Prove this exact rendered tree catches R5, including its still-mounted textarea.
        style.textContent = css + '\n' + oldRule
        expect(box).toBeInTheDocument()
        expect(box).not.toBeVisible()
        style.textContent = css
        expect(portal).toBeVisible()

        // A second edit can tear down and recreate the table without resetting the draft.
        fireEvent.input(box, { target: { value: bad } })
        expect(table()).toBeNull()
        expect(warning()).toBeVisible()
        const final = title === 'Car' ? car.replace('MPG: 6', 'MPG: 7') : fuel.replace('12.0', '13.0')
        fireEvent.input(box, { target: { value: final } })
        if (title === 'Fuel') expect(table()).toBeVisible()
        else expect(table()).toBeNull()
        expect(box).toBeVisible()
        expect(box).toHaveValue(final)
        expect(onClose).not.toHaveBeenCalled()
        expect(onSubmit).not.toHaveBeenCalled()
        const save = screen.getByRole('button', { name: 'collab.notes.save' })
        expect(save).toBeVisible()
        expect(save).toBeEnabled()
        await act(async () => { fireEvent.click(save) })
        expect(onSubmit).toHaveBeenCalledTimes(1)
        expect(onSubmit.mock.calls[0][0].content).toBe(final)
        expect(onClose).toHaveBeenCalledTimes(1)
      } finally {
        style.remove()
        background.remove()
      }
    })
  }
}
