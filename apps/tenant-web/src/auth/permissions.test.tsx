// ---------------------------------------------------------------------------
// usePermissions — capability helper.
//
// Focus: `hasCapability` fails open, `isCapabilityOn` fails closed. The Cedar permission tests are
// covered where those gates are consumed; here we pin the capability primitives
// so their defaults can't silently regress.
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

describe('usePermissions().isCapabilityOn', () => {
  it('is true when the capability is explicitly true', () => {
    setData({ roles: [], permissions: [], capabilities: { warehouseMap: true } })
    const { result } = renderHook(() => usePermissions())
    expect(result.current.isCapabilityOn('warehouseMap')).toBe(true)
  })

  it('is false when the capability is explicitly false', () => {
    setData({ roles: [], permissions: [], capabilities: { warehouseMap: false } })
    const { result } = renderHook(() => usePermissions())
    expect(result.current.isCapabilityOn('warehouseMap')).toBe(false)
  })

  it('fails closed when the flag is missing', () => {
    setData({ roles: [], permissions: [], capabilities: { longhaul: true } })
    const { result } = renderHook(() => usePermissions())
    expect(result.current.isCapabilityOn('warehouseMap')).toBe(false)
  })

  it('fails closed when the capabilities object is absent', () => {
    setData({ roles: [], permissions: [] })
    const { result } = renderHook(() => usePermissions())
    expect(result.current.isCapabilityOn('warehouseMap')).toBe(false)
  })

  it('fails closed while the query is loading', () => {
    setData(undefined, true)
    const { result } = renderHook(() => usePermissions())
    expect(result.current.isCapabilityOn('warehouseMap')).toBe(false)
  })
})
