import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { X } from 'lucide-react'
import { getSession } from '@/auth/session'
import { chatInboxQueryOptions, INBOX_POLL_MS, type ChatRoomKey } from '@/api/queries/chat'
import { previewText } from '../components/ConversationList'
import { createAlertCoordinator, isLooking, type AlertCoordinator } from './coordinator'
import {
  alertCopy,
  detectAlerts,
  roomFromPath,
  roomId,
  snapshotInbox,
  titleCount,
  titleWithCount,
  type ChatAlert,
  type InboxSnapshot,
} from './detect'
import { desktopPermission, getChatAlertSettings } from './settings'
import { playChime } from './sound'

// ---------------------------------------------------------------------------
// New-message alerts while Pegasus is open: a pop-up when the user is looking
// at this tab, a desktop notification (if turned on) when they aren't, a chime,
// and an unread count in the tab title. Mounted once, by AppShell.
// ---------------------------------------------------------------------------

export const POPUP_MS = 8_000
const MAX_POPUPS = 3

/** False when the browser won't show it, so the caller can fall back to a pop-up. */
function showDesktop(alert: ChatAlert, onOpen: () => void): boolean {
  if (!getChatAlertSettings().desktop || desktopPermission() !== 'granted') return false
  const { title, body } = alertCopy(alert)
  try {
    // Same tag = a newer message replaces the conversation's older notification.
    // Silent because the chime has its own setting.
    const n = new Notification(title, {
      body,
      tag: `chat:${roomId(alert.room)}`,
      icon: '/favicon.png',
      silent: true,
    })
    n.onclick = () => {
      window.focus()
      onOpen()
      n.close()
    }
    return true
  } catch {
    return false
  }
}

export function ChatAlerts({ userId }: { userId: string }) {
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const pathRef = useRef(pathname)
  pathRef.current = pathname

  const { data } = useQuery({
    ...chatInboxQueryOptions('following'),
    // The one chat poll that runs in a hidden tab. It stops with the session.
    refetchInterval: () => (getSession() ? INBOX_POLL_MS : false),
    refetchIntervalInBackground: true,
    // A retry waits for the tab to be visible, which would stall this poll.
    retry: false,
  })

  const [popups, setPopups] = useState<ChatAlert[]>([])
  const coordinator = useRef<AlertCoordinator | null>(null)
  const seen = useRef<InboxSnapshot | null>(null)

  useEffect(() => {
    const c = createAlertCoordinator(userId)
    coordinator.current = c
    return () => {
      c.close()
      coordinator.current = null
    }
  }, [userId])

  const dismiss = useCallback(
    (messageId: string) => setPopups((p) => p.filter((a) => a.messageId !== messageId)),
    [],
  )

  const openRoom = useCallback(
    (r: ChatRoomKey) =>
      void (r.entityType === 'driver'
        ? navigate({ to: '/messages/driver/$userId', params: { userId: r.entityId } })
        : navigate({ to: '/messages/shipment/$orderNum', params: { orderNum: r.entityId } })),
    [navigate],
  )

  const announce = useCallback(
    async (alerts: ChatAlert[]) => {
      const c = coordinator.current
      if (!c) return
      if (!isLooking() && (await c.otherTabFocused())) return
      const mine: ChatAlert[] = []
      for (const a of alerts) if (await c.claim(a.messageId)) mine.push(a)
      if (mine.length === 0) return
      if (getChatAlertSettings().sound) void playChime()
      const inApp = isLooking() ? mine : mine.filter((a) => !showDesktop(a, () => openRoom(a.room)))
      if (inApp.length === 0) return
      setPopups((p) => {
        const rooms = new Set(inApp.map((a) => roomId(a.room)))
        return [...p.filter((a) => !rooms.has(roomId(a.room))), ...inApp].slice(-MAX_POPUPS)
      })
    },
    [openRoom],
  )

  useEffect(() => {
    if (!data) return
    const prev = seen.current
    seen.current = snapshotInbox(data)
    // The first read is the baseline: what was already unread is the badge's job.
    if (!prev) return
    const viewing = document.hidden ? null : roomFromPath(pathRef.current)
    const alerts = detectAlerts(prev, data, viewing)
    if (alerts.length > 0) void announce(alerts)
  }, [data, announce])

  const count = titleCount(data ?? [])
  useEffect(() => {
    document.title = titleWithCount(document.title, count)
    return () => {
      document.title = titleWithCount(document.title, 0)
    }
  }, [count])

  // Opening a conversation any other way also clears its pop-up.
  useEffect(() => {
    const open = roomFromPath(pathname)
    if (open) setPopups((p) => p.filter((a) => roomId(a.room) !== roomId(open)))
  }, [pathname])

  return (
    <div
      className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
      role="status"
      aria-label="New messages"
    >
      {popups.map((a) => (
        <Popup key={a.messageId} alert={a} onOpen={openRoom} onDismiss={dismiss} />
      ))}
    </div>
  )
}

function Popup({
  alert,
  onOpen,
  onDismiss,
}: {
  alert: ChatAlert
  onOpen: (room: ChatRoomKey) => void
  onDismiss: (messageId: string) => void
}) {
  const [held, setHeld] = useState(false)
  const { messageId } = alert
  useEffect(() => {
    if (held) return
    const id = setTimeout(() => onDismiss(messageId), POPUP_MS)
    return () => clearTimeout(id)
  }, [held, messageId, onDismiss])

  const { title, body } = alertCopy(alert)
  return (
    <div
      className="pointer-events-auto flex items-start gap-2 rounded-md border bg-background p-3 shadow-lg"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      data-testid="chat-alert"
    >
      <button
        type="button"
        className="min-w-0 flex-1 text-left"
        onClick={() => {
          onDismiss(messageId)
          onOpen(alert.room)
        }}
      >
        <span className="block truncate text-sm font-semibold">
          {title} · {body}
        </span>
        <span className="line-clamp-2 text-xs text-muted-foreground">
          {previewText(alert.preview)}
        </span>
      </button>
      <button
        type="button"
        className="rounded p-0.5 text-muted-foreground hover:bg-accent"
        aria-label="Dismiss"
        onClick={() => onDismiss(messageId)}
      >
        <X size={14} />
      </button>
    </div>
  )
}
