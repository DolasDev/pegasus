import { ApiError } from '@pegasus/api-http'
import { getPayDetail } from './payDetail'

const mockFetch = jest.fn()
jest.mock('../api/client', () => ({
  getApiClient: jest.fn(() => ({ fetch: mockFetch })),
}))

describe('getPayDetail', () => {
  beforeEach(() => mockFetch.mockReset())

  it("reads the signed-in driver's own pay detail", async () => {
    const data = { asOf: '2026-12-30T12:00:00Z' }
    mockFetch.mockResolvedValue(data)
    await expect(getPayDetail()).resolves.toBe(data)
    expect(mockFetch).toHaveBeenCalledWith('/api/v1/me/driver/pay-detail')
  })

  it('passes errors on, so the screen can say why', async () => {
    const err = new ApiError('off', 'DRIVER_PAY_DETAIL_DISABLED', 403)
    mockFetch.mockRejectedValue(err)
    await expect(getPayDetail()).rejects.toBe(err)
  })
})
