// RMP (P5 R3, Fable F5): a stage line drawn finish → start is flagged; the venue pin is the stage start.
import { describe, expect, it } from 'vitest'
import { rmpTrackReversed } from './stageTrack'

const line = [[50.0, -119.0], [50.02, -119.0], [50.05, -119.0]]

describe('RMP stage track direction', () => {
  it('is quiet when the line starts at the pin', () => {
    expect(rmpTrackReversed([50.0, -119.0], line)).toBeNull()
  })
  it('flags a line that ends at the pin', () => {
    const r = rmpTrackReversed([50.05, -119.0], line)
    expect(r).not.toBeNull()
    expect(r![0]).toBeGreaterThan(5)
    expect(r![1]).toBeLessThan(0.1)
  })
  it('is quiet with no pin or a pin midway', () => {
    expect(rmpTrackReversed(null, line)).toBeNull()
    expect(rmpTrackReversed([50.025, -119.0], line)).toBeNull()
  })
})
