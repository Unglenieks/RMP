// RMP (field test 5, B10): Crew brief phone links keep the whole number and leave booking codes alone.
import { describe, expect, it } from 'vitest'
import { rmpPhoneParts } from './SharedBrief'

const tels = (role: string, detail: string) => rmpPhoneParts(role, detail).filter(p => p.tel).map(p => [p.text, p.tel])

describe('crew brief phone links', () => {
  it('keeps the bracket of a US number and links each number on the line', () => {
    expect(tels('Crew chief', 'Rowan (906) 555-0147, shop 906-555-0199')).toEqual([['(906) 555-0147', '9065550147'], ['906-555-0199', '9065550199']])
    expect(tels('Hotel', 'front desk +1 503 555 0110')).toEqual([['+1 503 555 0110', '+15035550110']])
  })
  it('does not link booking codes or numbers on a code line', () => {
    expect(tels('Hotel', 'Best Western, conf BW-88347216')).toEqual([])
    expect(tels('Rental', 'Enterprise 1384529760')).toEqual([])
    expect(tels('Confirmation', '503-555-0110')).toEqual([])
  })
  it('keeps the text around the number', () => {
    expect(rmpPhoneParts('Organiser', 'Clerk (503) 555-0123 (after 18:00)').map(p => p.text).join('')).toBe('Clerk (503) 555-0123 (after 18:00)')
  })
})
