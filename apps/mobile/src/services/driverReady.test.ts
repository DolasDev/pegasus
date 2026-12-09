import { ApiError } from '@pegasus/api-http'
import { getDriverReady, reportDriverReady, withdrawDriverReady } from './driverReady'

const mockFetch = jest.fn()
jest.mock('../api/client', () => ({
  getApiClient: jest.fn(() => ({ fetch: mockFetch })),
}))

const view = {
  kind: 'driver',
  date: '2026-12-18',
  state: 'FL',
  city: 'Miami',
  driverReport: {
    date: '2026-12-18',
    state: 'FL',
    city: 'Miami',
    reportedAt: '2026-12-09T15:00:00.000Z',
  },
  canSubmit: true,
}

describe('getDriverReady', () => {
  beforeEach(() => mockFetch.mockReset())

  it('requests /api/v1/me/driver/ready and returns the view', async () => {
    mockFetch.mockResolvedValue(view)
    await expect(getDriverReady()).resolves.toEqual(view)
    expect(mockFetch).toHaveBeenCalledWith('/api/v1/me/driver/ready')
  })

  it('returns null on a 404 — an API that predates the route', async () => {
    mockFetch.mockRejectedValue(new ApiError('Not Found', undefined as never, 404))
    await expect(getDriverReady()).resolves.toBeNull()
  })

  it('returns null for a login that is not linked to a driver', async () => {
    mockFetch.mockRejectedValue(new ApiError('not linked', 'DRIVER_NOT_MAPPED', 403))
    await expect(getDriverReady()).resolves.toBeNull()
  })

  it('rethrows anything else', async () => {
    const err = new ApiError('boom', 'INTERNAL_ERROR', 500)
    mockFetch.mockRejectedValue(err)
    await expect(getDriverReady()).rejects.toBe(err)
  })
})

describe('reportDriverReady', () => {
  beforeEach(() => mockFetch.mockReset())

  it('PUTs the trimmed city and upper-cased state, and returns the refreshed view', async () => {
    mockFetch.mockResolvedValue(view)
    await expect(
      reportDriverReady({ date: '2026-12-18', city: '  Miami ', state: ' fl' }),
    ).resolves.toEqual(view)
    expect(mockFetch).toHaveBeenCalledWith('/api/v1/me/driver/ready', {
      method: 'PUT',
      body: JSON.stringify({ date: '2026-12-18', city: 'Miami', state: 'FL' }),
    })
  })
})

describe('withdrawDriverReady', () => {
  beforeEach(() => mockFetch.mockReset())

  it('DELETEs the report', async () => {
    mockFetch.mockResolvedValue({ ...view, kind: 'estimated', driverReport: null })
    await withdrawDriverReady()
    expect(mockFetch).toHaveBeenCalledWith('/api/v1/me/driver/ready', { method: 'DELETE' })
  })
})
