import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/auth/session', () => ({ getSession: vi.fn() }))
vi.mock('@/config', () => ({ getConfig: () => ({ apiUrl: 'https://api.test' }) }))

import { requireFeature } from '@/auth/feature-guard'
import { getSession, type Session } from '@/auth/session'
import { queryClient } from '@/lib/query-client'

const fetchMock = vi.fn()

function answer(features: string[] | undefined) {
  fetchMock.mockImplementation(() =>
    Promise.resolve(new Response(JSON.stringify({ roles: [], permissions: [], features }))),
  )
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  queryClient.clear()
  queryClient.setDefaultOptions({ queries: { retry: false } })
  vi.mocked(getSession).mockReturnValue({ token: 'tok' } as Session)
})

describe('requireFeature', () => {
  it('lets the user through when the API gives them the screen', async () => {
    answer(['operations.planning'])
    await expect(requireFeature('operations.planning')()).resolves.toBeUndefined()
  })

  it('sends them to the dashboard when it does not', async () => {
    answer(['operations.trips'])
    await expect(requireFeature('operations.planning')()).rejects.toMatchObject({
      options: { to: '/dashboard' },
    })
  })

  it('sends a signed-out visitor to login without asking the API', async () => {
    vi.mocked(getSession).mockReturnValue(null)
    await expect(requireFeature('settings')()).rejects.toMatchObject({ options: { to: '/login' } })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not wave anyone through when the call fails', async () => {
    fetchMock.mockRejectedValue(new Error('offline'))
    await expect(requireFeature('settings')()).rejects.toMatchObject({
      options: { to: '/dashboard' },
    })
  })

  it('does the same for an older API that sends no features', async () => {
    answer(undefined)
    await expect(requireFeature('settings')()).rejects.toMatchObject({
      options: { to: '/dashboard' },
    })
  })

  it('asks the API once, however many guarded screens are opened', async () => {
    answer(['settings', 'integrations'])
    await requireFeature('settings')()
    await requireFeature('integrations')()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
