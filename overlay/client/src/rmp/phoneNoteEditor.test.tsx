import { readFileSync } from 'node:fs'
import { useRef } from 'react'
import { describe, expect, it, afterEach } from 'vitest'
import { render } from '@testing-library/react'
import { useAutoGrow } from '../hooks/useAutoGrow'

// Daniel 2026-12-20: on a phone the note editor showed a five-line window that
// scrolled inside the scrolling sheet, so a long Fuel note could not be read
// with its plan. Patch 0031 grows the text box with the note (TREK's own hook),
// leaving the sheet as the one scroll.
describe('phone note editor shows the whole note (0031)', () => {
  it('wires the content text box to useAutoGrow', () => {
    const src = readFileSync('src/mobile/screens/trip/tabs/MCollabNotes.tsx', 'utf8')
    expect(src).toContain("import { useAutoGrow } from '../../../../hooks/useAutoGrow'")
    expect(src).toContain('useAutoGrow(contentRef, content)')
    const box = src.slice(src.indexOf('ref={contentRef}') - 40, src.indexOf('ref={contentRef}') + 200)
    expect(box).toContain('<textarea')
    expect(box).toContain('value={content}')
  })

  const proto = HTMLTextAreaElement.prototype
  const saved = Object.getOwnPropertyDescriptor(proto, 'scrollHeight')
  afterEach(() => { if (saved) Object.defineProperty(proto, 'scrollHeight', saved); else delete (proto as unknown as Record<string, unknown>).scrollHeight })

  it('sizes the box to its full text, so nothing scrolls inside it', () => {
    Object.defineProperty(proto, 'scrollHeight', { configurable: true, get() { return 20 * String((this as HTMLTextAreaElement).value).split('\n').length } })
    function Box({ text }: { text: string }) {
      const ref = useRef<HTMLTextAreaElement>(null)
      useAutoGrow(ref, text)
      return <textarea ref={ref} rows={5} value={text} readOnly />
    }
    const note = Array.from({ length: 28 }, (_, i) => `Stage: SS${i + 1}, 10.0`).join('\n')
    const { container, rerender } = render(<Box text={note} />)
    expect((container.querySelector('textarea') as HTMLTextAreaElement).style.height).toBe('560px')
    rerender(<Box text={note + '\nFuel: Parc fermé, splash 2'} />)
    expect((container.querySelector('textarea') as HTMLTextAreaElement).style.height).toBe('580px')
  })
})
