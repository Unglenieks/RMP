import { useImperativeHandle, useRef, type Ref, type TextareaHTMLAttributes } from 'react'
import { useAutoGrow } from '../hooks/useAutoGrow'

/**
 * RMP (Daniel 2026-12-20): a phone sheet's text box that grows with what is written in it, so the sheet is the one
 * scroll and a long note reads in full, instead of a few-line window scrolling inside the scrolling sheet.
 * `rows` stays the least it shows. A ref passed in still reaches the textarea (the day note's format toolbar uses one).
 * Patch 0032 puts it in place of the phone sheets' fixed-height text boxes.
 */
export function RmpGrowTextarea({ ref, value, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement | null> }) {
  const inner = useRef<HTMLTextAreaElement | null>(null)
  useImperativeHandle(ref, () => inner.current as HTMLTextAreaElement, [])
  useAutoGrow(inner, String(value ?? ''))
  return <textarea data-rmp-grow {...rest} value={value} ref={inner} />
}
