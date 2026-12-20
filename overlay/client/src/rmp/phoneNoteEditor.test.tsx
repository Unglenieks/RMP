import { readFileSync } from 'node:fs'
import { useRef } from 'react'
import { describe, expect, it, afterEach } from 'vitest'
import { render } from '@testing-library/react'
import { useAutoGrow } from '../hooks/useAutoGrow'
import { RmpGrowTextarea } from './GrowTextarea'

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

  it('RmpGrowTextarea grows with its value and still hands a passed ref the textarea (0032)', () => {
    Object.defineProperty(proto, 'scrollHeight', { configurable: true, get() { return 20 * String((this as HTMLTextAreaElement).value).split('\n').length } })
    const ref = { current: null as HTMLTextAreaElement | null }
    const { container, rerender } = render(<RmpGrowTextarea ref={ref} rows={4} value={'a\nb\nc\nd\ne\nf'} readOnly />)
    const ta = container.querySelector('textarea') as HTMLTextAreaElement
    expect(ta.style.height).toBe('120px')
    expect(ref.current).toBe(ta)
    rerender(<RmpGrowTextarea ref={ref} rows={4} value={'a\nb\nc\nd\ne\nf\ng'} readOnly />)
    expect(ta.style.height).toBe('140px')
  })

  it('every phone sheet text box the crew can reach uses it (0032)', () => {
    const files: [string, number][] = [
      ['src/mobile/screens/trip/sheets/MNoteSheet.tsx', 1], ['src/mobile/screens/trip/sheets/MBookingFields.tsx', 1],
      ['src/mobile/screens/trip/sheets/PlPlaceTexts.tsx', 1], ['src/mobile/screens/trip/tabs/MTaskSheet.tsx', 1],
      ['src/mobile/screens/trip/tabs/MPackingImportSheet.tsx', 1], ['src/mobile/screens/dashboard/MNewTripSheet.tsx', 1],
      ['src/mobile/screens/collections/MCollPlaceSheet.tsx', 2], ['src/mobile/screens/collections/MCollAddSheet.tsx', 1],
    ]
    for (const [f, n] of files) {
      const src = readFileSync(f, 'utf8')
      expect(src.match(/<RmpGrowTextarea\b/g)?.length, f).toBe(n)
      expect(src.includes('<textarea'), f).toBe(false)
    }
  })
})

