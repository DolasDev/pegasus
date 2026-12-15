import React from 'react'
import { AppState, Text, type AppStateStatus } from 'react-native'
import { act, render, waitFor } from '@testing-library/react-native'
import { SupportService } from '../services/supportService'
import { SUPPORT_THREAD_POLL_MS, useSupportThread } from './useSupportThread'

jest.mock('../services/supportService', () => ({
  SupportService: { getThread: jest.fn(), postMessage: jest.fn() },
}))
const mockMarkRead = jest.fn()
const mockRefresh = jest.fn(async () => {})
jest.mock('./SupportContext', () => ({
  useSupport: () => ({ markRead: mockMarkRead, refresh: mockRefresh }),
}))
// Focus is simulated: run the effect once on mount, clean it up on unmount.
let mockFocused = true
jest.mock('expo-router', () => {
  const React = jest.requireActual('react')
  return {
    useFocusEffect: (cb: () => (() => void) | void) => {
      React.useEffect(() => (mockFocused ? cb() : undefined), [cb])
    },
  }
})
let mockIds = 0
jest.mock('../chat/thread-state', () => ({ newClientMessageId: () => `cid-${++mockIds}-xxxxxxxx` }))

const svc = SupportService as jest.Mocked<typeof SupportService>
const detail = {
  thread: {
    id: 't1',
    subject: 'Dates',
    status: 'awaiting_customer' as const,
    lastMessageAt: '2026-12-15T10:00:00.000Z',
    createdAt: '2026-12-15T09:00:00.000Z',
    unread: false,
    pageUrl: null,
  },
  messages: [],
}

let appState: AppStateStatus
beforeEach(() => {
  jest.useFakeTimers()
  appState = 'active'
  mockFocused = true
  Object.defineProperty(AppState, 'currentState', { get: () => appState, configurable: true })
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation(
      () => ({ remove: () => {} }) as ReturnType<typeof AppState.addEventListener>,
    )
  svc.getThread.mockReset().mockResolvedValue(detail)
  svc.postMessage.mockReset()
  mockMarkRead.mockReset()
})
afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
})

let latest: ReturnType<typeof useSupportThread>
function Probe() {
  latest = useSupportThread('t1')
  return <Text>{latest.data?.thread.subject ?? ''}</Text>
}

describe('useSupportThread', () => {
  it('loads and marks the thread read while focused and active', async () => {
    render(<Probe />)
    await waitFor(() => expect(latest.data).not.toBeNull())
    expect(mockMarkRead).toHaveBeenCalledWith('t1')
  })

  it('does not poll (and so mark read) in the background or unfocused', async () => {
    appState = 'background'
    const first = render(<Probe />)
    await waitFor(() => expect(svc.getThread).toHaveBeenCalledTimes(1)) // the focus load
    await act(async () => {
      jest.advanceTimersByTime(SUPPORT_THREAD_POLL_MS * 2)
    })
    expect(svc.getThread).toHaveBeenCalledTimes(1)
    svc.getThread.mockClear()
    first.unmount()

    appState = 'active'
    mockFocused = false
    render(<Probe />)
    await act(async () => {
      jest.advanceTimersByTime(SUPPORT_THREAD_POLL_MS * 2)
    })
    expect(svc.getThread).not.toHaveBeenCalled()
  })

  it('reuses one clientMessageId across a failed send and its retry', async () => {
    render(<Probe />)
    await waitFor(() => expect(latest.data).not.toBeNull())
    svc.postMessage.mockRejectedValueOnce(new Error('offline'))
    let ok = true
    await act(async () => {
      ok = await latest.send(' Hi ')
    })
    expect(ok).toBe(false)
    expect(latest.sendError).toBe('offline')
    svc.postMessage.mockResolvedValueOnce({} as never)
    await act(async () => {
      ok = await latest.send('Hi')
    })
    expect(ok).toBe(true)
    const [a, b] = svc.postMessage.mock.calls
    expect(a![1].clientMessageId).toBe(b![1].clientMessageId)
    expect(a![1].body).toBe('Hi')
    expect(mockRefresh).toHaveBeenCalled()
  })
})
