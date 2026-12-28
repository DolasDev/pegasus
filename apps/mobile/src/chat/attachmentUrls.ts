import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { ApiError } from '@pegasus/api-http'
import {
  ChatService,
  type ChatAttachmentUrl,
  type ChatAttachmentVariant,
} from '../services/chatService'

// ---------------------------------------------------------------------------
// URLs for the pictures in a thread. Each works for about 5 minutes, so they
// are asked for when a picture is on screen and shared for a little less than
// that: the list unmounts and remounts rows as it scrolls. While the server is
// still making a preview it says `pending`, and we ask again.
// ---------------------------------------------------------------------------

const FRESH_MS = 4 * 60_000
export const PREVIEW_POLL_MS = 2_000
export const PREVIEW_SLOW_POLL_MS = 15_000
const PREVIEW_QUICK_ASKS = 10

const cache = new Map<string, { url: string; at: number }>()
const asking = new Map<string, Promise<ChatAttachmentUrl>>()

const keyOf = (id: string, variant: ChatAttachmentVariant) => `${id}/${variant}`

function cached(key: string): string | null {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.url
  cache.delete(key)
  return null
}

function ask(id: string, variant: ChatAttachmentVariant): Promise<ChatAttachmentUrl> {
  const key = keyOf(id, variant)
  const running = asking.get(key)
  if (running) return running
  const request = ChatService.getAttachmentUrl(id, variant)
    .then((res) => {
      if (res.url) cache.set(key, { url: res.url, at: Date.now() })
      return res
    })
    .finally(() => asking.delete(key))
  asking.set(key, request)
  return request
}

export type AttachmentUrl = {
  url: string | null
  /** No such copy, and none is coming. */
  unavailable: boolean
  /** The picture at `url` didn't load: get a new URL once, then give up. */
  onBroken: () => void
}

export function useAttachmentUrl(id: string, variant: 'thumb' | 'web'): AttachmentUrl {
  const key = keyOf(id, variant)
  const [url, setUrl] = useState<string | null>(() => cached(key))
  const [unavailable, setUnavailable] = useState(false)
  const [round, setRound] = useState(0)
  const renewed = useRef(false)

  useEffect(() => {
    const known = cached(key)
    if (known) {
      setUrl(known)
      return
    }
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let asks = 0
    const next = (ms: number) => {
      if (!stopped) timer = setTimeout(run, ms)
    }
    const run = () => {
      if (AppState.currentState !== 'active') {
        next(PREVIEW_SLOW_POLL_MS)
        return
      }
      asks += 1
      ask(id, variant)
        .then((res) => {
          if (stopped) return
          if (res.url) setUrl(res.url)
          else if (res.variantStatus === 'pending')
            next(asks < PREVIEW_QUICK_ASKS ? PREVIEW_POLL_MS : PREVIEW_SLOW_POLL_MS)
          else setUnavailable(true)
        })
        .catch((error: unknown) => {
          if (stopped) return
          // A 4xx is an answer; no signal or a 5xx may pass.
          if (error instanceof ApiError && error.status >= 400 && error.status < 500)
            setUnavailable(true)
          else next(PREVIEW_SLOW_POLL_MS)
        })
    }
    run()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [id, variant, key, round])

  const onBroken = useCallback(() => {
    cache.delete(key)
    if (renewed.current) {
      setUnavailable(true)
      return
    }
    renewed.current = true
    setUrl(null)
    setRound((n) => n + 1)
  }, [key])

  return { url, unavailable, onBroken }
}
