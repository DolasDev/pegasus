import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { SupportService, type SupportThreadDetail } from '../services/supportService'
import { newClientMessageId } from '../chat/thread-state'
import { useSupport } from './SupportContext'
import { logger } from '../utils/logger'

// ---------------------------------------------------------------------------
// One support thread: load, a 10 s poll for Pegasus support's reply, and the
// reply send. GET /threads/:id marks the thread read, so it runs on focus and
// then polls ONLY while this screen stays focused and the app is in the
// foreground — a poll behind
// another screen or a locked phone would clear an unread reply the driver
// never saw. Each successful load clears that thread's unread flag in the
// shared list (and the drawer badge).
//
// One clientMessageId per draft, not per tap (as tenant-web): a retry after a
// network error, or a double tap, replays the same reply instead of posting
// twice. A new id is drawn only after the API accepted the reply.
// ---------------------------------------------------------------------------

export const SUPPORT_THREAD_POLL_MS = 10_000

function isActive(): boolean {
  return AppState.currentState === 'active'
}

export function useSupportThread(threadId: string) {
  const { markRead, refresh: refreshList } = useSupport()
  const [data, setData] = useState<SupportThreadDetail | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const draftId = useRef(newClientMessageId())
  const mounted = useRef(true)
  useEffect(
    () => () => {
      mounted.current = false
    },
    [],
  )

  const load = useCallback(async () => {
    try {
      const detail = await SupportService.getThread(threadId)
      if (!mounted.current) return
      setData(detail)
      setError(null)
      markRead(threadId)
    } catch (err) {
      if (!mounted.current) return
      setError(err)
      logger.warn('Support: thread load failed', err)
    }
  }, [threadId, markRead])

  useFocusEffect(
    useCallback(() => {
      // Focus means the screen is on show (a push tap can land here before
      // AppState reports `active`), so the first load is unconditional.
      void load()
      const id = setInterval(() => {
        if (isActive()) void load()
      }, SUPPORT_THREAD_POLL_MS)
      const sub = AppState.addEventListener('change', (next) => {
        if (next === 'active') void load()
      })
      return () => {
        clearInterval(id)
        sub.remove()
      }
    }, [load]),
  )

  /** Resolves true once the API accepted the reply (the caller clears its input). */
  const send = useCallback(
    async (body: string): Promise<boolean> => {
      const text = body.trim()
      if (!text || sending) return false
      setSending(true)
      setSendError(null)
      try {
        await SupportService.postMessage(threadId, { clientMessageId: draftId.current, body: text })
        draftId.current = newClientMessageId()
        await Promise.all([load(), refreshList()])
        return true
      } catch (err) {
        if (mounted.current) setSendError(err instanceof Error ? err.message : 'Network error')
        return false
      } finally {
        if (mounted.current) setSending(false)
      }
    },
    [threadId, sending, load, refreshList],
  )

  return { data, error, sending, sendError, send, reload: load }
}
