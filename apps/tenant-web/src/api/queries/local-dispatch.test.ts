import { describe, it, expect, vi, beforeEach } from 'vitest'

const { apiFetchMock } = vi.hoisted(() => ({ apiFetchMock: vi.fn() }))
vi.mock('@/api/client', () => ({ apiFetch: apiFetchMock }))

import {
  localDispatchBoardPath,
  localDispatchBoardQueryOptions,
  localDispatchUnsavedPath,
  localDispatchUnsavedQueryOptions,
} from './local-dispatch'

beforeEach(() => apiFetchMock.mockReset())

describe('local dispatch queries', () => {
  it('builds the board path, with the office only when one is picked', () => {
    expect(localDispatchBoardPath('2026-12-07', null)).toBe(
      '/api/v1/onprem/longhaul/local-dispatch/board?date=2026-12-07',
    )
    expect(localDispatchBoardPath('2026-12-07', '03')).toBe(
      '/api/v1/onprem/longhaul/local-dispatch/board?date=2026-12-07&branchId=03',
    )
  })

  it('reads the board for the day and office', async () => {
    apiFetchMock.mockResolvedValue({ date: '2026-12-07', jobs: [] })
    const opts = localDispatchBoardQueryOptions('2026-12-07', '03')
    expect(opts.queryKey).toEqual(['local-dispatch', 'board', '2026-12-07', '03'])
    await (opts.queryFn as () => Promise<unknown>)()
    expect(apiFetchMock).toHaveBeenCalledWith(
      '/api/v1/onprem/longhaul/local-dispatch/board?date=2026-12-07&branchId=03',
    )
  })

  it('asks for unsaved jobs only for one office', async () => {
    expect(localDispatchUnsavedQueryOptions('2026-12-07', null).enabled).toBe(false)
    expect(localDispatchUnsavedQueryOptions('2026-12-07', '').enabled).toBe(false)
    const opts = localDispatchUnsavedQueryOptions('2026-12-07', '70')
    expect(opts.enabled).toBe(true)
    apiFetchMock.mockResolvedValue({ data: [], unavailable: false })
    await (opts.queryFn as () => Promise<unknown>)()
    expect(apiFetchMock).toHaveBeenCalledWith(localDispatchUnsavedPath('2026-12-07', '70'))
    expect(localDispatchUnsavedPath('2026-12-07', '70')).toBe(
      '/api/v1/onprem/longhaul/local-dispatch/unsaved?date=2026-12-07&branchId=70',
    )
  })
})
