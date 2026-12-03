import { PaperworkService, newPaperworkKey } from './paperworkService'

const mockFetch = jest.fn()
jest.mock('../api/client', () => ({
  getApiClient: jest.fn(() => ({ fetch: mockFetch })),
}))
jest.mock('expo-crypto', () => ({ randomUUID: () => '0b9c7c1e-4c8f-4f43-9d0b-5c1c0a1b2c3d' }))

const PATH = '/api/v1/onprem/longhaul/driver/shipments/1234/paperwork'
// A made-up idempotency key, not a credential.
const SAMPLE_ID = 'sample-0001'

describe('PaperworkService', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockFetch.mockResolvedValue({ submission: null, canSubmit: true })
  })

  it('reads the shipment’s paperwork state', async () => {
    expect(await PaperworkService.getState(1234)).toEqual({ submission: null, canSubmit: true })
    expect(mockFetch).toHaveBeenCalledWith(PATH)
  })

  it('posts the submission, trimming the note', async () => {
    await PaperworkService.submit('1234', {
      clientKey: SAMPLE_ID,
      method: 'portal',
      note: '  sent at 9  ',
      today: '2026-12-03',
    })
    expect(mockFetch).toHaveBeenCalledWith(PATH, {
      method: 'POST',
      body: JSON.stringify({
        clientKey: SAMPLE_ID,
        method: 'portal',
        today: '2026-12-03',
        note: 'sent at 9',
      }),
    })
  })

  it('leaves out a blank note', async () => {
    await PaperworkService.submit(1234, {
      clientKey: SAMPLE_ID,
      method: 'other',
      note: '   ',
      today: '2026-12-03',
    })
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).not.toHaveProperty('note')
  })

  it('url-encodes the order number', async () => {
    await PaperworkService.getState('a/b')
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/v1/onprem/longhaul/driver/shipments/a%2Fb/paperwork',
    )
  })

  it('makes keys the API accepts', () => {
    expect(newPaperworkKey()).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
  })
})
