// ---------------------------------------------------------------------------
// usePermissions — capability helper.
//
// Focus: what each helper does without an answer. `hasCapability` fails open;
// `hasFeature` follows the feature's own `whenUnknown`.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import type { MePermissions } from './permissions'

// Drive usePermissions by stubbing the underlying query return per-test.
let queryData: MePermissions | undefined
let queryLoading = false
vi.mock('@tanstack/react-query', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@tanstack/react-query')
  return {
    ...actual,
    useQuery: () => ({ data: queryData, isLoading: queryLoading }),
  }
})

import { usePermissions } from './permissions'

function setData(data: MePermissions | undefined, isLoading = false) {
  queryData = data
  queryLoading = isLoading
}

describe('usePermissions().hasCapability', () => {
  it('is true when the capability is explicitly true', () => {
    setData({ roles: [], permissions: [], capabilities: { longhaul: true } })
    const { result } = renderHook(() => usePermissions())
    expect(result.current.hasCapability('longhaul')).toBe(true)
  })

  it('is false only when the capability is explicitly false', () => {
    setData({ roles: [], permissions: [], capabilities: { longhaul: false } })
    const { result } = renderHook(() => usePermissions())
    expect(result.current.hasCapability('longhaul')).toBe(false)
  })

  it('fails open when the capabilities object is absent', () => {
    setData({ roles: [], permissions: [] })
    const { result } = renderHook(() => usePermissions())
    expect(result.current.hasCapability('longhaul')).toBe(true)
  })

  it('fails open when the query has not resolved yet', () => {
    setData(undefined)
    const { result } = renderHook(() => usePermissions())
    expect(result.current.hasCapability('longhaul')).toBe(true)
  })
})

describe('usePermissions().hasFeature', () => {
  it('follows the list the API sent', () => {
    setData({ roles: ['tenant_admin'], permissions: [], features: ['reporting'] })
    const { result } = renderHook(() => usePermissions())
    expect(result.current.hasFeature('reporting')).toBe(true)
    expect(result.current.hasFeature('settings')).toBe(false)
  })

  it('hides a screen while loading, after a failure, and on an older API', () => {
    for (const data of [undefined, { roles: ['tenant_admin'], permissions: [] }]) {
      setData(data)
      const { result } = renderHook(() => usePermissions())
      expect(result.current.hasFeature('settings')).toBe(false)
    }
  })
})
