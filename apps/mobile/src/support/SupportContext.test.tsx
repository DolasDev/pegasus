import React from 'react'
import { AppState, Text, type AppStateStatus } from 'react-native'
import { act, render, waitFor } from '@testing-library/react-native'
import { ApiError } from '@pegasus/api-http'
import { SupportService, type SupportThread } from '../services/supportService'
import { SUPPORT_LIST_POLL_MS, SupportProvider, useSupport } from './SupportContext'

jest.mock('../services/supportService', () => ({
  SupportService: { listThreads: jest.fn() },
}))

const svc = SupportService as jest.Mocked<typeof SupportService>

function thread(id: string, unread: boolean): SupportThread {
  return {
    id,
    subject: `S ${id}`,
    status: unread ? 'awaiting_customer' : 'awaiting_operator',
    lastMessageAt: '2026-12-15T10:00:00.000Z',
    createdAt: '2026-12-15T09:00:00.000Z',
    unread,
    pageUrl: null,
  }
}

let appState: AppStateStatus
let listeners: Array<(s: AppStateStatus) => void>
function setAppState(next: AppStateStatus) {
  appState = next
  for (const l of [...listeners]) l(next)
}

let latest: ReturnType<typeof useSupport>
function Probe() {
  latest = useSupport()
  return <Text>{latest.availability}</Text>
}

function renderProvider(props: { enabled: boolean; accountKey: string }) {
  const ui = (p: typeof props) => (
    <SupportProvider {...p}>
      <Probe />
    </SupportProvider>
  )
  const r = render(ui(props))
  return { ...r, rerenderWith: (p: typeof props) => r.rerender(ui(p)) }
}

beforeEach(() => {
  jest.useFakeTimers()
  appState = 'active'
  listeners = []
  Object.defineProperty(AppState, 'currentState', { get: () => appState, configurable: true })
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
    listeners.push(handler as (s: AppStateStatus) => void)
    return {
      remove: () => {
        listeners = listeners.filter((l) => l !== handler)
      },
    } as ReturnType<typeof AppState.addEventListener>
  })
  svc.listThreads.mockReset()
})

afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
})

describe('SupportProvider', () => {
  it('turns Help on once the list loads, and counts unread replies', async () => {
    svc.listThreads.mockResolvedValue([thread('a', true), thread('b', false)])
    renderProvider({ enabled: true, accountKey: 't:1' })
    await waitFor(() => expect(latest.availability).toBe('on'))
    expect(latest.unreadCount).toBe(1)
    act(() => latest.markRead('a'))
    expect(latest.unreadCount).toBe(0)
  })

  it('keeps Help off where the API answers 404 (SUPPORT_ENABLED off)', async () => {
    svc.listThreads.mockRejectedValue(new ApiError('Not found', 'NOT_FOUND', 404))
    renderProvider({ enabled: true, accountKey: 't:1' })
    await waitFor(() => expect(latest.loaded).toBe(true))
    expect(latest.availability).toBe('off')
  })

  it('stays unknown (hidden) after a failure that never succeeded; a later failure keeps it on', async () => {
    svc.listThreads.mockRejectedValueOnce(new ApiError('Boom', 'INTERNAL', 500))
    renderProvider({ enabled: true, accountKey: 't:1' })
    await waitFor(() => expect(latest.error).toBe(true))
    expect(latest.availability).toBe('unknown')

    svc.listThreads.mockResolvedValueOnce([thread('a', false)])
    await act(async () => setAppState('active'))
    await waitFor(() => expect(latest.availability).toBe('on'))

    svc.listThreads.mockRejectedValueOnce(new Error('offline'))
    await act(async () => {
      jest.advanceTimersByTime(SUPPORT_LIST_POLL_MS)
    })
    await waitFor(() => expect(latest.error).toBe(true))
    expect(latest.availability).toBe('on')
  })

  it('polls only in the foreground', async () => {
    svc.listThreads.mockResolvedValue([])
    renderProvider({ enabled: true, accountKey: 't:1' })
    await waitFor(() => expect(svc.listThreads).toHaveBeenCalledTimes(1))
    appState = 'background'
    await act(async () => {
      jest.advanceTimersByTime(SUPPORT_LIST_POLL_MS)
    })
    expect(svc.listThreads).toHaveBeenCalledTimes(1)
    appState = 'active'
    await act(async () => {
      jest.advanceTimersByTime(SUPPORT_LIST_POLL_MS)
    })
    expect(svc.listThreads).toHaveBeenCalledTimes(2)
  })

  it('makes no request signed out, and clears on an account change', async () => {
    svc.listThreads.mockResolvedValue([thread('a', true)])
    const r = renderProvider({ enabled: false, accountKey: '' })
    expect(svc.listThreads).not.toHaveBeenCalled()
    r.rerenderWith({ enabled: true, accountKey: 't:1' })
    await waitFor(() => expect(latest.unreadCount).toBe(1))
    svc.listThreads.mockReturnValue(new Promise(() => {}))
    r.rerenderWith({ enabled: true, accountKey: 't:2' })
    expect(latest.availability).toBe('unknown')
    expect(latest.unreadCount).toBe(0)
  })

  it('is off outside a provider', () => {
    render(<Probe />)
    expect(latest.availability).toBe('off')
  })
})
