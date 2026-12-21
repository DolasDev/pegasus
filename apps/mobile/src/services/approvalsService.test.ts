import { ApprovalsService } from './approvalsService'

const mockFetch = jest.fn()
jest.mock('../api/client', () => ({
  getApiClient: jest.fn(() => ({ fetch: mockFetch })),
}))

it('reads the shipment’s approvals', async () => {
  const data = { orderNum: 1234 }
  mockFetch.mockResolvedValue(data)
  expect(await ApprovalsService.get(1234)).toBe(data)
  expect(mockFetch).toHaveBeenCalledWith('/api/v1/onprem/longhaul/driver/shipments/1234/approvals')
})
