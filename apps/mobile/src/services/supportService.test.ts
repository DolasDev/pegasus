import { SupportService } from './supportService'

const mockFetch = jest.fn()
jest.mock('../api/client', () => ({
  getApiClient: jest.fn(() => ({ fetch: mockFetch })),
}))

beforeEach(() => mockFetch.mockReset())

describe('SupportService', () => {
  it('lists my threads, an empty answer as no threads', async () => {
    mockFetch.mockResolvedValue(null)
    expect(await SupportService.listThreads()).toEqual([])
    expect(mockFetch).toHaveBeenCalledWith('/api/v1/support/threads')
  })

  it('reads one thread with its id encoded', async () => {
    mockFetch.mockResolvedValue({ thread: {}, messages: [] })
    await SupportService.getThread('a/b')
    expect(mockFetch).toHaveBeenCalledWith('/api/v1/support/threads/a%2Fb')
  })

  it('opens a thread with the clientMessageId the API dedupes on', async () => {
    mockFetch.mockResolvedValue({ thread: { id: 't1' }, message: null })
    const input = {
      clientMessageId: 'cid-12345',
      subject: 'Trip dates',
      body: 'Wrong day',
      context: { userAgent: 'Pegasus Driver (ios 18)', appVersion: '1.2.0 (7)' },
    }
    await SupportService.openThread(input)
    expect(mockFetch).toHaveBeenCalledWith('/api/v1/support/threads', {
      method: 'POST',
      body: JSON.stringify(input),
    })
  })

  it('posts a reply to the thread', async () => {
    mockFetch.mockResolvedValue({ id: 'm1' })
    await SupportService.postMessage('t1', { clientMessageId: 'cid-12345', body: 'Thanks' })
    expect(mockFetch).toHaveBeenCalledWith('/api/v1/support/threads/t1/messages', {
      method: 'POST',
      body: JSON.stringify({ clientMessageId: 'cid-12345', body: 'Thanks' }),
    })
  })
})
