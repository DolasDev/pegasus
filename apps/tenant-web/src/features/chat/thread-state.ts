import type { ChatMessage } from '@/api/queries/chat'

// ---------------------------------------------------------------------------
// The open conversation's message list — a pure reducer so the merge rules are
// testable without timers or a network.
//
// `messages` holds server rows, oldest first, unique by id. `pending` holds
// what this tab sent and the server hasn't confirmed yet (or refused); each is
// keyed by the clientMessageId the API dedupes on, so a retry can never post
// twice. A confirmed row replaces its pending entry whichever arrives first —
// the POST's answer or the next poll.
// ---------------------------------------------------------------------------

/** A file to send. `uploadId` is set once its bytes are in storage. */
export type OutgoingFile = {
  key: string
  file: File
  mimeType: string
  uploadId?: string
}

export type PendingMessage = {
  clientMessageId: string
  body: string
  files: OutgoingFile[]
  createdAt: string
  status: 'sending' | 'failed'
  /** Why it failed, when there is something useful to say. */
  error?: string
}

export type ThreadState = {
  messages: ChatMessage[]
  pending: PendingMessage[]
  /** False once a page back came up short — nothing older to load. */
  hasOlder: boolean
  loaded: boolean
}

export type ThreadAction =
  | { type: 'loaded'; rows: ChatMessage[]; pageSize: number }
  | { type: 'older'; rows: ChatMessage[]; pageSize: number }
  | { type: 'newer'; rows: ChatMessage[] }
  | { type: 'send'; pending: PendingMessage }
  | { type: 'sent'; row: ChatMessage }
  | { type: 'uploaded'; clientMessageId: string; key: string; uploadId: string }
  /** `dropUploads`: the API refused them, so a retry must upload again. */
  | { type: 'sendFailed'; clientMessageId: string; error?: string; dropUploads?: boolean }
  | { type: 'retry'; clientMessageId: string }
  | { type: 'discard'; clientMessageId: string }
  | { type: 'replaced'; row: ChatMessage }

export const initialThreadState: ThreadState = {
  messages: [],
  pending: [],
  hasOlder: false,
  loaded: false,
}

function byTime(a: ChatMessage, b: ChatMessage): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** Merges rows into the list: unique by id (the incoming row wins), oldest first. */
export function mergeMessages(
  current: readonly ChatMessage[],
  incoming: readonly ChatMessage[],
): ChatMessage[] {
  if (incoming.length === 0) return current as ChatMessage[]
  const byId = new Map(current.map((m) => [m.id, m]))
  for (const m of incoming) byId.set(m.id, m)
  return [...byId.values()].sort(byTime)
}

function confirm(pending: PendingMessage[], rows: readonly ChatMessage[]): PendingMessage[] {
  if (pending.length === 0) return pending
  const confirmed = new Set(rows.map((r) => r.clientMessageId))
  return pending.filter((p) => !confirmed.has(p.clientMessageId))
}

function updatePending(
  state: ThreadState,
  clientMessageId: string,
  change: (p: PendingMessage) => PendingMessage,
): ThreadState {
  return {
    ...state,
    pending: state.pending.map((p) => (p.clientMessageId === clientMessageId ? change(p) : p)),
  }
}

export function threadReducer(state: ThreadState, action: ThreadAction): ThreadState {
  switch (action.type) {
    case 'loaded':
      return {
        messages: mergeMessages([], action.rows),
        pending: confirm(state.pending, action.rows),
        hasOlder: action.rows.length >= action.pageSize,
        loaded: true,
      }
    case 'older':
      return {
        ...state,
        messages: mergeMessages(state.messages, action.rows),
        hasOlder: action.rows.length >= action.pageSize,
      }
    case 'newer':
      return {
        ...state,
        messages: mergeMessages(state.messages, action.rows),
        pending: confirm(state.pending, action.rows),
      }
    case 'send':
      return { ...state, pending: [...state.pending, action.pending] }
    case 'sent':
      return {
        ...state,
        messages: mergeMessages(state.messages, [action.row]),
        pending: confirm(state.pending, [action.row]),
      }
    case 'uploaded':
      return updatePending(state, action.clientMessageId, (p) => ({
        ...p,
        files: p.files.map((f) => (f.key === action.key ? { ...f, uploadId: action.uploadId } : f)),
      }))
    case 'sendFailed':
      return updatePending(state, action.clientMessageId, ({ error: _old, ...p }) => ({
        ...p,
        status: 'failed',
        ...(action.error ? { error: action.error } : {}),
        files: action.dropUploads ? p.files.map(({ uploadId: _id, ...f }) => f) : p.files,
      }))
    case 'retry':
      return updatePending(state, action.clientMessageId, ({ error: _old, ...p }) => ({
        ...p,
        status: 'sending',
      }))
    case 'discard':
      return {
        ...state,
        pending: state.pending.filter((p) => p.clientMessageId !== action.clientMessageId),
      }
    case 'replaced':
      return { ...state, messages: mergeMessages(state.messages, [action.row]) }
  }
}

/** The newest confirmed message — the `after` cursor for the next poll. */
export function newestMessage(state: ThreadState): ChatMessage | undefined {
  return state.messages[state.messages.length - 1]
}

/** A clientMessageId the API accepts (8–64 of `[A-Za-z0-9_-]`). */
export function newClientMessageId(): string {
  return crypto.randomUUID()
}
