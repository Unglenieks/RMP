// RMP (Panel FT3 R3, Astra): a figure saved from the Fuel page means the same after reload. "5 mpg" typed in a metric
// plan's stage field is saved as "Stage MPG: 5", and the plan reads 5 mpg back, not 5 L/100 km.
import { describe, expect, it } from 'vitest'
import { FIELDS_METRIC, FIELDS_US, rmpCarNoteValues } from './FuelPlanPage'
import { fuelInputs, setNoteValues } from './fuel'
import { keyValues } from './printModel'

const blank = { tank: '', reservePct: '', stageMpg: '', transitMpg: '', startGal: '', jugL: '', maxStageMi: '' }
const reload = (note: string, vals: [string, string | null, string[]][]) => fuelInputs(keyValues(setNoteValues(note, vals)))

describe('Fuel page save round trip', () => {
  it('metric plan, explicit mpg in both fields', () => {
    const note = 'Car: 141\nTank (L): 60\nStage L/100km: 45\nTransit L/100km: 15'
    const saved = { ...blank, tank: '60 L', stageMpg: '45 L/100km', transitMpg: '15 L/100km' }
    const vals = rmpCarNoteValues(FIELDS_METRIC, { ...saved, stageMpg: '5 mpg', transitMpg: '16 mpg' }, saved)
    const back = reload(note, vals)
    expect(back.stageMpg).toBeCloseTo(5, 3)
    expect(back.transitMpg).toBeCloseTo(16, 3)
  })
  it('metric plan, bare number is L/100 km', () => {
    const note = 'Car: 141\nStage L/100km: 45'
    const saved = { ...blank, stageMpg: '45 L/100km' }
    const back = reload(note, rmpCarNoteValues(FIELDS_METRIC, { ...saved, stageMpg: '50' }, saved))
    expect(back.stageMpg).toBeCloseTo(235.215 / 50, 2)
  })
  it('US plan, litres in the tank field', () => {
    const note = 'Car: 990\nTank (gal): 15.9'
    const saved = { ...blank, tank: '15.9' }
    const back = reload(note, rmpCarNoteValues(FIELDS_US, { ...saved, tank: '60 L' }, saved))
    expect(back.tank).toBeCloseTo(60 / 3.785411784, 2)
  })
})
