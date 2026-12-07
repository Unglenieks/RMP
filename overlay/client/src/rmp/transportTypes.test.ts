// RMP (P7, P7 R1 Sol 8): the transport editors offer Flight and Rental car only, and the public-transit planner stays
// hidden behind rmpHidden('transit'). TREK's own TransportModal tests that pick Train or Bus are off the table by design.
import { describe, expect, it } from 'vitest'
import { TRANSPORT_TYPE_OPTIONS } from '../components/Planner/transportEndpoints'
import { RMP_TRANSPORT_TYPES, rmpHidden, rmpTransportTypeShown } from './hidden'
import { rmpSetTransportType, rmpTakeTransportType } from './transportIntent'

describe('Flight and Rental car', () => {
  it('are the two types the pickers offer', () => {
    expect(TRANSPORT_TYPE_OPTIONS.filter(o => rmpTransportTypeShown(o.value)).map(o => o.value)).toEqual(['flight', 'car'])
    expect(RMP_TRANSPORT_TYPES).toEqual(['flight', 'car'])
    for (const t of ['train', 'bus', 'ferry', 'cable_car', 'taxi', 'transit', 'transport_other']) expect(rmpTransportTypeShown(t)).toBe(false)
  })
  it('the public-transit planner and the transports tab stay hidden while the editors are open', () => {
    expect(rmpHidden('transit')).toBe(true)
    expect(rmpHidden('transports')).toBe(false)
  })
  it('the booking chooser hands the picked type to the transport form once', () => {
    rmpSetTransportType('car')
    expect(rmpTakeTransportType()).toBe('car')
    expect(rmpTakeTransportType()).toBeNull()
  })
})
