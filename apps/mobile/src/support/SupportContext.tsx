import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { AppState } from 'react-native'
import { ApiError } from '@pegasus/api-http'
import { SupportService, type SupportThread } from '../services/supportService'
import { logger } from '../utils/logger'

// ---------------------------------------------------------------------------
// Help (support channel) state shared by the drawer entry + badge, the Help
// list and the thread screen. The list call is also the gate (see
// supportService.ts): Help appears once it succeeds and stays hidden while it
// answers 404 NOT_FOUND (SUPPORT_ENABLED off) or has never succeeded. A later
// transient failure keeps Help visible; only a 404 hides it again.
//
// Polls every 30 s while the app is in the foreground (as tenant-web does) and
// once on every return to the foreground. Sits above the root stack, like
// ChatProvider, because the thread screens are pushed outside the drawer; it
// clears itself when the account changes.
// ---------------------------------------------------------------------------

export const SUPPORT_LIST_POLL_MS = 30_000

/** `unknown` until the first answer, and after failures that never succeeded. */
export type SupportAvailability = 'unknown' | 'on' | 'off'

type SupportContextValue = {
  availability: SupportAvailability
  threads: SupportThread[]
  loaded: boolean
  error: boolean
  /** Threads with a reply from Pegasus support I haven't opened. */
  unreadCount: number
  refresh: () => Promise<void>
  /** The thread screen read it (the GET marked it read server-side). */
  markRead: (threadId: string) => void
}

const SupportCtx = createContext<SupportContextValue | null>(null)

function isActive(): boolean {
  return AppState.currentState === 'active'
}

export function SupportProvider({
  enabled,
  accountKey,
  children,
}: {
  enabled: boolean
  /** Identifies the signed-in account; a change clears everything. */
  accountKey: string
  children: React.ReactNode
}) {
  const [availability, setAvailability] = useState<SupportAvailability>('unknown')
  const [threads, setThreads] = useState<SupportThread[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState(false)
  const inFlight = useRef(false)
  const account = enabled ? accountKey : null
  const accountRef = useRef(account)
  accountRef.current = account

  useEffect(() => {
    setAvailability('unknown')
    setThreads([])
    setLoaded(false)
    setError(false)
  }, [account])

  const refresh = useCallback(async () => {
    if (account == null || inFlight.current) return
    inFlight.current = true
    try {
      const rows = await SupportService.listThreads()
      if (accountRef.current !== account) return
      setThreads(rows)
      setAvailability('on')
      setError(false)
    } catch (err) {
      if (accountRef.current !== account) return
      if (err instanceof ApiError && err.status === 404) {
        setAvailability('off')
        setThreads([])
      } else {
        setError(true)
        logger.warn('Support: thread list failed', err)
      }
    } finally {
      inFlight.current = false
      if (accountRef.current === account) setLoaded(true)
    }
  }, [account])

  useEffect(() => {
    if (account == null) return
    void refresh()
    const id = setInterval(() => {
      if (isActive()) void refresh()
    }, SUPPORT_LIST_POLL_MS)
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh()
    })
    return () => {
      clearInterval(id)
      sub.remove()
    }
  }, [account, refresh])

  const markRead = useCallback((threadId: string) => {
    setThreads((list) =>
      list.some((t) => t.id === threadId && t.unread)
        ? list.map((t) => (t.id === threadId ? { ...t, unread: false } : t))
        : list,
    )
  }, [])

  const value = useMemo<SupportContextValue>(
    () => ({
      availability,
      threads,
      loaded,
      error,
      unreadCount: threads.filter((t) => t.unread).length,
      refresh,
      markRead,
    }),
    [availability, threads, loaded, error, refresh, markRead],
  )
  return <SupportCtx.Provider value={value}>{children}</SupportCtx.Provider>
}

/** Outside a provider (a screen mounted on its own) Help is simply off. */
const OFF: SupportContextValue = {
  availability: 'off',
  threads: [],
  loaded: false,
  error: false,
  unreadCount: 0,
  refresh: async () => {},
  markRead: () => {},
}

export function useSupport(): SupportContextValue {
  return useContext(SupportCtx) ?? OFF
}
