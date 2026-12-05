// RMP (Panel FT3 R1, Sol): the drive chip compares real minutes. 08:00 Chicago to 09:20 Detroit leaves 20 minutes.
import { describe, expect, it } from 'vitest'
import { rmpLegSlack, rmpTowSeg } from './tow'

const chicago = { id: 1, lat: 41.88, lng: -87.63 }, detroit = { id: 2, lat: 42.33, lng: -83.05 }
const day = { id: 10, date: '2026-11-01' }
const a = (id: number, t: string, place: object, order: number) => ({ id, assignment_time: t, place, order_index: order })

describe('RMP leg slack', () => {
  it('counts the zone change', () => {
    const slack = rmpLegSlack([day], { '10': [a(1, '08:00', chicago, 0), a(2, '09:20', detroit, 1)] })
    expect(slack.get(1)).toBe(20)
  })
  it('warns on a 40 min drive with 20 min left, and on an overlap', () => {
    const seg = { duration: 2400, mode: 'driving', durationText: '40 min', drivingText: '40 min' } as never
    expect((rmpTowSeg(seg, false, 20) as { noteText?: string }).noteText).toContain('short')
    expect((rmpTowSeg(seg, false, -10) as { noteText?: string }).noteText).toContain('50 min short')
  })
})
