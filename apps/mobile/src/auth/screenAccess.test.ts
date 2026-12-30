import { laborAccessFor } from './laborAccess'
import { screenAccessFor, type FeatureAnswer } from './screenAccess'

const DRIVER_KEYS = [
  'driver.dashboard',
  'driver.itinerary',
  'driver.trips',
  'driver.account',
] as const
const KEYS = [...DRIVER_KEYS, 'labor.mine', 'labor.company'] as const

function shown(
  answer: FeatureAnswer | null,
  roleNames: string[],
  mapping: { driverId?: number; resolved?: boolean; failed?: boolean } = {},
) {
  const { can } = screenAccessFor(
    answer,
    laborAccessFor({
      roleNames,
      driverId: mapping.driverId ?? null,
      mappingResolved: mapping.resolved ?? true,
      mappingFailed: mapping.failed ?? false,
    }),
  )
  return KEYS.filter(can)
}
const fresh = (...features: string[]): FeatureAnswer => ({ features, fresh: true })
const saved = (...features: string[]): FeatureAnswer => ({ features, fresh: false })

describe('screenAccessFor', () => {
  it('shows exactly what a fresh answer grants, whatever the role says', () => {
    expect(shown(fresh('driver.trips'), ['driver'])).toEqual(['driver.trips'])
    expect(shown(fresh('labor.mine'), ['operations_admin'])).toEqual(['labor.mine'])
    expect(shown(fresh(), ['driver'], { driverId: 7 })).toEqual([])
  })

  it('falls back to the role with no answer at all (an older API, or a first launch offline)', () => {
    expect(shown(null, ['driver'], { failed: true })).toEqual([...KEYS])
    expect(shown(null, ['operations_admin'])).toEqual(['labor.company'])
    expect(shown(null, ['viewer'])).toEqual([...DRIVER_KEYS])
  })

  it('never hides trips after a failed call, even if the saved answer said "not a driver"', () => {
    // They may have been mapped to a driver since.
    expect(shown(saved('labor.company'), ['operations_admin'], { failed: true })).toEqual([
      ...DRIVER_KEYS,
      'labor.company',
    ])
  })

  it('keeps a mapped driver’s Labor after a failed call, from the saved answer', () => {
    expect(shown(saved(...KEYS), ['viewer'], { failed: true })).toEqual([...KEYS])
  })

  it('shows driver screens from the saved answer when the role alone would not', () => {
    expect(shown(saved('driver.trips'), ['operations_admin'])).toEqual([
      'driver.trips',
      'labor.company',
    ])
  })

  it('waits for the call only for an Operations user it could turn into a driver', () => {
    const pending = (roleNames: string[], resolved: boolean) =>
      screenAccessFor(
        null,
        laborAccessFor({ roleNames, driverId: null, mappingResolved: resolved }),
      ).pending
    expect(pending(['operations_admin'], false)).toBe(true)
    expect(pending(['operations_admin'], true)).toBe(false)
    expect(pending(['operations_admin', 'driver'], false)).toBe(false)
    expect(pending(['viewer'], false)).toBe(false)
  })
})
