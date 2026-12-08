import { describe, expect, it } from 'vitest'
import { OPERATIONS_ROLES, hasLocalDispatchRole, hasOperationsRole } from '../roles'

describe('hasOperationsRole', () => {
  it('is true when any role is an Operations role', () => {
    expect(hasOperationsRole(['driver', 'long_distance_dispatch'])).toBe(true)
    for (const r of OPERATIONS_ROLES) expect(hasOperationsRole([r])).toBe(true)
  })

  it('is false for drivers, viewers and missing roles', () => {
    expect(hasOperationsRole(['driver', 'viewer'])).toBe(false)
    expect(hasOperationsRole([])).toBe(false)
    expect(hasOperationsRole(undefined)).toBe(false)
  })
})

describe('hasLocalDispatchRole', () => {
  it('admits every Operations role and local_dispatch', () => {
    for (const r of OPERATIONS_ROLES) expect(hasLocalDispatchRole([r])).toBe(true)
    expect(hasLocalDispatchRole(['local_dispatch'])).toBe(true)
  })

  it('does not make local_dispatch an Operations role', () => {
    expect(hasOperationsRole(['local_dispatch'])).toBe(false)
  })

  it('is false for drivers, sales and missing roles', () => {
    expect(hasLocalDispatchRole(['driver', 'sales'])).toBe(false)
    expect(hasLocalDispatchRole(undefined)).toBe(false)
  })
})
