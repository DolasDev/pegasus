import { getApiClient } from '../api/client'
import type { SupportThreadStatus } from '@pegasus/domain'

// ---------------------------------------------------------------------------
// Support channel — /api/v1/support (apps/api/src/handlers/support.ts): a
// user's own threads with Pegasus support. Mirrors tenant-web's
// src/api/queries/support.ts, without TanStack Query (this app has none).
//
// The whole surface answers 404 NOT_FOUND where SUPPORT_ENABLED is off. The
// app has no capabilities read (/me/permissions carries `capabilities.support`
// but outside the `{ data }` envelope the client unwraps), so the thread-list
// call doubles as the gate: SupportContext shows Help only once it succeeds.
// ---------------------------------------------------------------------------

const BASE = '/api/v1/support/threads'

export type SupportThread = {
  id: string
  subject: string
  status: SupportThreadStatus
  lastMessageAt: string
  createdAt: string
  /** Pegasus support wrote after I last opened the thread. */
  unread: boolean
  pageUrl: string | null
}

export type SupportMessage = {
  id: string
  clientMessageId: string
  authorKind: 'customer' | 'operator'
  authorName: string
  body: string
  createdAt: string
}

export type SupportThreadDetail = { thread: SupportThread; messages: SupportMessage[] }

/** Device context attached to a new thread; the API trims and caps each field. */
export type SupportContext = { userAgent?: string; appVersion?: string }

const threadPath = (id: string) => `${BASE}/${encodeURIComponent(id)}`

export class SupportService {
  static async listThreads(): Promise<SupportThread[]> {
    return (await getApiClient().fetch<SupportThread[]>(BASE)) ?? []
  }

  /** Reading a thread also marks it read on the server. */
  static getThread(id: string): Promise<SupportThreadDetail> {
    return getApiClient().fetch<SupportThreadDetail>(threadPath(id))
  }

  /** Idempotent per clientMessageId: a resend returns the thread it already opened. */
  static openThread(input: {
    clientMessageId: string
    subject: string
    body: string
    context: SupportContext
  }): Promise<{ thread: SupportThread; message: SupportMessage | null }> {
    return getApiClient().fetch(BASE, { method: 'POST', body: JSON.stringify(input) })
  }

  /** Idempotent per clientMessageId. */
  static postMessage(
    threadId: string,
    input: { clientMessageId: string; body: string },
  ): Promise<SupportMessage> {
    return getApiClient().fetch<SupportMessage>(`${threadPath(threadId)}/messages`, {
      method: 'POST',
      body: JSON.stringify(input),
    })
  }
}
