import { TaskService, snoozeUntilTomorrow } from './taskService'

const mockFetchPaginated = jest.fn()
const mockFetch = jest.fn()
jest.mock('../api/client', () => ({
  getApiClient: jest.fn(() => ({ fetchPaginated: mockFetchPaginated, fetch: mockFetch })),
}))

beforeEach(() => {
  mockFetchPaginated.mockReset()
  mockFetch.mockReset()
})

describe('TaskService', () => {
  it("GETs the caller's tasks for the device's day and keeps meta", async () => {
    mockFetchPaginated.mockResolvedValue({
      data: [{ key: 'task:submit-bol:1:order' }],
      meta: { today: '2026-11-16', enabledRules: ['submit-bol'], hidden: 1 },
    })
    const res = await TaskService.getMyTasks('2026-11-16')
    expect(mockFetchPaginated).toHaveBeenCalledWith(
      '/api/v1/me/tasks?today=2026-11-16&supports=enter-eta,respond-trip,enter-weight,submit-paperwork',
    )
    expect(res.tasks).toHaveLength(1)
    expect(res.meta).toMatchObject({
      enabledRules: ['submit-bol'],
      hidden: 1,
      failedSources: [],
      unavailable: [],
    })
  })

  it('PUTs a block with the reason and the day, and an unblock', async () => {
    mockFetch.mockResolvedValue({ notified: 3 })
    expect(await TaskService.block('task:submit-bol:1:order', 'Gate locked', '2026-11-18')).toEqual(
      {
        notified: 3,
      },
    )
    expect(mockFetch).toHaveBeenLastCalledWith('/api/v1/me/tasks/state', {
      method: 'PUT',
      body: JSON.stringify({
        key: 'task:submit-bol:1:order',
        blocked: { reason: 'Gate locked' },
        today: '2026-11-18',
      }),
    })
    await TaskService.unblock('task:submit-bol:1:order')
    expect(mockFetch).toHaveBeenLastCalledWith('/api/v1/me/tasks/state', {
      method: 'PUT',
      body: JSON.stringify({ key: 'task:submit-bol:1:order', blocked: null }),
    })
  })

  it('PUTs a snooze', async () => {
    mockFetch.mockResolvedValue({})
    await TaskService.snooze('task:submit-bol:1:order', new Date('2026-11-17T12:00:00Z'))
    expect(mockFetch).toHaveBeenCalledWith('/api/v1/me/tasks/state', {
      method: 'PUT',
      body: JSON.stringify({
        key: 'task:submit-bol:1:order',
        snoozedUntil: '2026-11-17T12:00:00.000Z',
      }),
    })
  })

  it('snoozes until 6 am local tomorrow', () => {
    const until = snoozeUntilTomorrow(new Date(2026, 10, 16, 21, 30))
    expect([until.getDate(), until.getHours(), until.getMinutes()]).toEqual([17, 6, 0])
  })
})
