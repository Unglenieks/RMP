import { expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '../../tests/helpers/render'
import MCollabNotes from '../mobile/screens/trip/tabs/MCollabNotes'
import type { TripPlanner } from '../mobile/screens/trip/MTripShell'

vi.mock('../components/Collab/useCollabNotesData', () => ({
  useCollabNotesData: () => ({
    notes: [{ id: 1, title: 'Fuel', attachments: [], content: 'Stage: SS1, 1.0\n'.repeat(28) }],
    loading: false,
  }),
}))

// MSheet removes its children after the exit animation. The note form itself stays
// mounted, so opening the same note again does not trigger a content change.
it('fits the same long Fuel note on every open after the sheet exits', async () => {
  const proto = HTMLTextAreaElement.prototype
  const previous = Object.getOwnPropertyDescriptor(proto, 'scrollHeight')
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get: () => 560 })
  try {
    const planner = { tripId: 1, can: () => true, t: (key: string) => key } as unknown as TripPlanner
    render(<MCollabNotes planner={planner} />)
    const box = () => document.querySelector<HTMLTextAreaElement>('[data-rmp-note-content]')
    for (const attempt of [1, 2]) {
      const section = screen.getByRole('button', { name: /^Fuel\b/ })
      if (section.getAttribute('aria-expanded') === 'false') fireEvent.click(section)
      fireEvent.click(screen.getByRole('button', {name:'Edit fuel schedule'}))
      await waitFor(() => expect(box()?.value).toContain('Stage: SS1'))
      expect(box()?.style.height, 'open ' + attempt).toBe('560px')
      fireEvent.keyDown(document, { key: 'Escape' })
      await waitFor(() => expect(box()).toBeNull())
    }
  } finally {
    if (previous) Object.defineProperty(proto, 'scrollHeight', previous)
    else Reflect.deleteProperty(proto, 'scrollHeight')
  }
})
