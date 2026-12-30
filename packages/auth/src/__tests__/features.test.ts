import { describe, expect, it } from 'vitest'
import { FEATURE_KEYS, FEATURES, featureVisible } from '../features'

describe('FEATURES', () => {
  it('lists every key once, in lower_snake dotted form', () => {
    expect(new Set(FEATURE_KEYS).size).toBe(FEATURE_KEYS.length)
    for (const key of FEATURE_KEYS) expect(key).toMatch(/^[a-z_]+(\.[a-z_]+)?$/)
  })

  it('shows only the driver screens when the answer is unknown', () => {
    // A failed launch must never hide a driver's trips; everything else hides.
    expect(FEATURE_KEYS.filter((k) => FEATURES[k].whenUnknown === 'show')).toEqual([
      'driver.dashboard',
      'driver.itinerary',
      'driver.trips',
      'driver.account',
    ])
  })
})

describe('featureVisible', () => {
  it('follows the server list when there is one', () => {
    expect(featureVisible('reporting', ['reporting'])).toBe(true)
    expect(featureVisible('reporting', [])).toBe(false)
    expect(featureVisible('driver.trips', [])).toBe(false)
  })

  it('uses whenUnknown when there is no answer (older API, failed call)', () => {
    expect(featureVisible('driver.trips', undefined)).toBe(true)
    expect(featureVisible('operations.planning', undefined)).toBe(false)
    expect(featureVisible('operations.planning', null)).toBe(false)
  })
})
