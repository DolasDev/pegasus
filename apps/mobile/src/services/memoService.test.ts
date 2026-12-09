import { MemoService, newMemoKey } from './memoService'

const mockFetch = jest.fn()
jest.mock('../api/client', () => ({
  getApiClient: jest.fn(() => ({ fetch: mockFetch })),
}))
jest.mock('expo-crypto', () => ({ randomUUID: () => '0b9c7c1e-4c8f-4f43-9d0b-5c1c0a1b2c3d' }))

const PATH = '/api/v1/onprem/longhaul/driver/shipments/1234/memos'
// A made-up idempotency key, not a credential.
const SAMPLE_ID = 'sample-0001'

describe('MemoService', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockFetch.mockResolvedValue({ memos: [], recipients: [], memoTypes: [], canSend: false })
  })

  it('reads the shipment’s memos', async () => {
    expect(await MemoService.list(1234)).toEqual({
      memos: [],
      recipients: [],
      memoTypes: [],
      canSend: false,
    })
    expect(mockFetch).toHaveBeenCalledWith(PATH)
  })

  it('posts the memo by recipient role, trimming the text', async () => {
    await MemoService.send('1234', {
      clientKey: SAMPLE_ID,
      recipient: 'finance',
      memoType: 1,
      text: '  Fuel receipt sent  ',
    })
    expect(mockFetch).toHaveBeenCalledWith(PATH, {
      method: 'POST',
      body: JSON.stringify({
        clientKey: SAMPLE_ID,
        recipient: 'finance',
        memoType: 1,
        text: 'Fuel receipt sent',
      }),
    })
  })

  it('makes keys the API accepts', () => {
    expect(newMemoKey()).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
  })
})
