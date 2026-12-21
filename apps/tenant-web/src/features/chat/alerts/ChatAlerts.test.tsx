import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ChatInboxEntry } from '@/api/queries/chat'

let inbox: ChatInboxEntry[] = []
let pathname = '/dashboard'
const navigate = vi.fn()
const playChime = vi.fn()

vi.mock('@/api/client', () => ({ apiFetch: () => Promise.resolve(inbox) }))
vi.mock('@/auth/session', () => ({ getSession: () => ({ token: 't' }) }))
vi.mock('./sound', () => ({ playChime: () => playChime() }))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ location: { pathname } }),
}))

import { ChatAlerts } from './ChatAlerts'
import { ChatAlertSettingsCard, DesktopAlertsPrompt } from './ChatAlertSettingsCard'
import { getChatAlertSettings, setChatAlertSettings } from './settings'

const shown: { title: string; options: NotificationOptions; onclick?: () => void }[] = []
class FakeNotification {
  static permission: NotificationPermission = 'granted'
  static requestPermission = vi.fn(async () => FakeNotification.permission)
  onclick?: () => void
  close = vi.fn()
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    shown.push(this)
  }
}

function entry(at: number): ChatInboxEntry {
  const createdAt = new Date(at * 1000).toISOString()
  return {
    room: { id: 'r', entityType: 'shipment', entityId: '100', lastMessageAt: createdAt },
    lastMessage: { id: `m-${at}`, authorName: 'Ann', preview: 'hi @[Bo](u-2)', createdAt },
    unreadCount: at,
    unreadMentionCount: 0,
    following: true,
    muted: false,
  }
}

let qc: QueryClient
/** Mounts with one message already unread, then delivers a second. */
async function mountThenReceive() {
  inbox = [entry(1)]
  render(
    <QueryClientProvider client={qc}>
      <ChatAlerts userId="me" />
    </QueryClientProvider>,
  )
  await waitFor(() => expect(document.title).toBe('(1) Pegasus'))
  expect(screen.queryByTestId('chat-alert')).toBeNull()
  inbox = [entry(2)]
  await act(() => qc.invalidateQueries())
  await waitFor(() => expect(document.title).toBe('(2) Pegasus'))
}
const focus = (on: boolean) => vi.spyOn(document, 'hasFocus').mockReturnValue(on)

beforeEach(() => {
  qc = new QueryClient()
  localStorage.clear()
  document.title = 'Pegasus'
  pathname = '/dashboard'
  shown.length = 0
  navigate.mockClear()
  playChime.mockClear()
  FakeNotification.permission = 'granted'
  vi.stubGlobal('Notification', FakeNotification)
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.spyOn(window, 'focus').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ChatAlerts', () => {
  it('shows a pop-up and plays the chime when the user is looking, and opens the room', async () => {
    focus(true)
    setChatAlertSettings({ desktop: true })
    await mountThenReceive()
    const popup = await screen.findByTestId('chat-alert')
    expect(popup).toHaveTextContent('#100 · New message from Ann')
    expect(popup).toHaveTextContent('hi @Bo')
    expect(playChime).toHaveBeenCalledTimes(1)
    expect(shown).toHaveLength(0)

    fireEvent.click(screen.getByText('hi @Bo'))
    expect(navigate).toHaveBeenCalledWith({
      to: '/messages/shipment/$orderNum',
      params: { orderNum: '100' },
    })
    expect(screen.queryByTestId('chat-alert')).toBeNull()
  })

  it('sends a desktop notification without the message text when they are elsewhere', async () => {
    focus(false)
    setChatAlertSettings({ desktop: true, sound: false })
    await mountThenReceive()
    await waitFor(() => expect(shown).toHaveLength(1))
    expect(shown[0]!.title).toBe('#100')
    expect(JSON.stringify(shown[0]!.options)).not.toContain('hi ')
    expect(playChime).not.toHaveBeenCalled()
    expect(screen.queryByTestId('chat-alert')).toBeNull()
    shown[0]!.onclick!()
    expect(navigate).toHaveBeenCalledTimes(1)
  })

  it('falls back to a pop-up when desktop notifications are off', async () => {
    focus(false)
    await mountThenReceive()
    expect(await screen.findByTestId('chat-alert')).toBeInTheDocument()
    expect(shown).toHaveLength(0)
  })

  it('stays quiet for the conversation on screen', async () => {
    focus(true)
    pathname = '/messages/shipment/100'
    await mountThenReceive()
    expect(playChime).not.toHaveBeenCalled()
    expect(screen.queryByTestId('chat-alert')).toBeNull()
  })
})

describe('settings', () => {
  it('turns desktop notifications on only once the browser allows it', async () => {
    FakeNotification.permission = 'default'
    render(<ChatAlertSettingsCard />)
    const box = screen.getByRole('checkbox', { name: /desktop notifications/ })
    FakeNotification.permission = 'denied'
    fireEvent.click(box)
    expect(await screen.findByText(/blocking notifications/)).toBeInTheDocument()
    expect(getChatAlertSettings().desktop).toBe(false)
  })

  it('offers them on the Messages page until dismissed', () => {
    FakeNotification.permission = 'default'
    render(<DesktopAlertsPrompt />)
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(screen.queryByText(/Get desktop notifications/)).toBeNull()
    expect(getChatAlertSettings().promptDismissed).toBe(true)
  })
})
