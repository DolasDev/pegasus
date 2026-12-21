import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/api/client'

// ---------------------------------------------------------------------------
// Chat — /api/v1/chat. Two room kinds, addressed by a ChatRoomKey:
//   • shipment — a room per move (a legacy order, keyed by `order_num`):
//     employees see every room, a driver-scoped login only the moves they're
//     assigned to (plans/in-progress/move-chat-api.md);
//   • driver — a room per mapped driver (keyed by their TenantUser id): only
//     that driver and Operations roles (plans/completed/eb40b2ae-driver-chat.md).
// The API scopes everything; the inbox asks for both kinds (`types`).
//
// Polling (D4): the open room every 3 s and the conversation list / nav badge
// every 15 s. TanStack's `refetchIntervalInBackground: false` (the default)
// pauses both while the tab is hidden, except that the alert host
// (features/chat/alerts/ChatAlerts.tsx) keeps the followed inbox polling so it
// can alert from a hidden tab. The thread's own poll (features/chat/useChatThread.ts)
// also pauses while hidden.
// ---------------------------------------------------------------------------

export const CHAT_ENTITY = 'shipment' as const
export const INBOX_POLL_MS = 15_000
/** Room kinds this client renders (the API's default is shipment only). */
const INBOX_TYPES = 'shipment,driver'

export type ChatRoomKind = 'shipment' | 'driver'
export type ChatRoomKey = { entityType: ChatRoomKind; entityId: string }

export const shipmentRoom = (orderNum: number): ChatRoomKey => ({
  entityType: 'shipment',
  entityId: String(orderNum),
})
export const driverRoom = (userId: string): ChatRoomKey => ({
  entityType: 'driver',
  entityId: userId,
})
export const sameRoom = (a: ChatRoomKey | null, b: ChatRoomKey | null): boolean =>
  !!a && !!b && a.entityType === b.entityType && a.entityId === b.entityId

export type ChatMessage = {
  id: string
  clientMessageId: string
  /** null once deleted. */
  body: string | null
  author: { id: string; name: string }
  mentionedUserIds: string[]
  createdAt: string
  deletedAt: string | null
}

export type ChatRoomInfo = {
  room: { id: string | null; entityType: string; entityId: string; lastMessageAt: string | null }
  membership: { following: boolean; muted: boolean; lastReadAt: string | null } | null
  unreadCount: number
}

export type ChatInboxEntry = {
  room: { id: string | null; entityType: string; entityId: string; lastMessageAt: string | null }
  lastMessage: {
    id: string
    authorName: string
    /** null when that message was deleted. */
    preview: string | null
    createdAt: string
  } | null
  unreadCount: number
  unreadMentionCount: number
  following: boolean
  muted: boolean
}

export type ChatMentionable = { userId: string; name: string; kind: 'employee' | 'driver' }

/** A mapped driver: a driver room's subject (GET /drivers, driver summaries). */
export type ChatDriver = {
  userId: string
  name: string
  longhaulDriverId: number | null
  localDriverEmployeeId: number | null
}

export type ChatSummary = {
  orderNum: number
  shipperName: string | null
  origin: string | null
  destination: string | null
  packDate: string | null
  loadDate: string | null
  deliveryDate: string | null
}

/** `following` = rooms I follow; `all` = every room with a message (employees only). */
export type InboxSource = 'following' | 'all'

const roomPath = (r: ChatRoomKey) =>
  `/api/v1/chat/rooms/${r.entityType}/${encodeURIComponent(r.entityId)}`

export const chatKeys = {
  all: ['chat'] as const,
  inbox: (source: InboxSource) => [...chatKeys.all, 'inbox', source] as const,
  room: (r: ChatRoomKey) => [...chatKeys.all, 'room', r.entityType, r.entityId] as const,
  mentionable: (r: ChatRoomKey) =>
    [...chatKeys.all, 'mentionable', r.entityType, r.entityId] as const,
  summaries: (orderNums: readonly number[]) =>
    [...chatKeys.all, 'summaries', [...orderNums].sort((a, b) => a - b).join(',')] as const,
  driverSummaries: (userIds: readonly string[]) =>
    [...chatKeys.all, 'driver-summaries', [...userIds].sort().join(',')] as const,
  drivers: () => [...chatKeys.all, 'drivers'] as const,
}

export const chatInboxQueryOptions = (source: InboxSource) =>
  queryOptions({
    queryKey: chatKeys.inbox(source),
    queryFn: () =>
      apiFetch<ChatInboxEntry[]>(`/api/v1/chat/inbox?filter=${source}&types=${INBOX_TYPES}`),
    refetchInterval: INBOX_POLL_MS,
    staleTime: 5_000,
  })

export const chatRoomQueryOptions = (room: ChatRoomKey) =>
  queryOptions({
    queryKey: chatKeys.room(room),
    queryFn: () => apiFetch<ChatRoomInfo>(roomPath(room)),
    // 403 (not your move) and 404 are answers, not transient failures.
    retry: false,
  })

export const chatMentionableQueryOptions = (room: ChatRoomKey) =>
  queryOptions({
    queryKey: chatKeys.mentionable(room),
    queryFn: () => apiFetch<ChatMentionable[]>(`${roomPath(room)}/mentionable`),
    staleTime: 5 * 60_000,
    retry: false,
  })

/**
 * Header details (shipper, origin → destination, dates) for a batch of orders.
 * One legacy read per batch, so it is cached long and never polled.
 */
export const chatSummariesQueryOptions = (orderNums: readonly number[]) =>
  queryOptions({
    queryKey: chatKeys.summaries(orderNums),
    queryFn: () =>
      apiFetch<ChatSummary[]>(
        `/api/v1/chat/summaries?entityType=${CHAT_ENTITY}&ids=${[...orderNums].join(',')}`,
      ),
    enabled: orderNums.length > 0,
    staleTime: 10 * 60_000,
    retry: false,
  })

/** Driver names for driver rooms (Pegasus's own database; cheap, cached). */
export const chatDriverSummariesQueryOptions = (userIds: readonly string[]) =>
  queryOptions({
    queryKey: chatKeys.driverSummaries(userIds),
    queryFn: () =>
      apiFetch<ChatDriver[]>(
        `/api/v1/chat/summaries?entityType=driver&ids=${[...userIds].join(',')}`,
      ),
    enabled: userIds.length > 0,
    staleTime: 10 * 60_000,
    retry: false,
  })

/** Mapped drivers a driver chat can be opened for (Operations roles only). */
export const chatDriversQueryOptions = (enabled: boolean) =>
  queryOptions({
    queryKey: chatKeys.drivers(),
    queryFn: () => apiFetch<ChatDriver[]>('/api/v1/chat/drivers'),
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  })

// ---------------------------------------------------------------------------
// Plain calls used by the thread hook (it keeps its own message list)
// ---------------------------------------------------------------------------

export function fetchMessages(
  room: ChatRoomKey,
  cursor: { after?: string; before?: string; limit?: number } = {},
): Promise<ChatMessage[]> {
  const q = new URLSearchParams()
  if (cursor.after) q.set('after', cursor.after)
  if (cursor.before) q.set('before', cursor.before)
  if (cursor.limit) q.set('limit', String(cursor.limit))
  const qs = q.toString()
  return apiFetch<ChatMessage[]>(`${roomPath(room)}/messages${qs ? `?${qs}` : ''}`)
}

export function postMessage(
  room: ChatRoomKey,
  input: { clientMessageId: string; body: string },
): Promise<ChatMessage> {
  return apiFetch<ChatMessage>(`${roomPath(room)}/messages`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function markRead(room: ChatRoomKey, at: string): Promise<{ lastReadAt: string | null }> {
  return apiFetch(`${roomPath(room)}/read`, { method: 'POST', body: JSON.stringify({ at }) })
}

export function deleteMessage(messageId: string): Promise<ChatMessage> {
  return apiFetch<ChatMessage>(`/api/v1/chat/messages/${encodeURIComponent(messageId)}`, {
    method: 'DELETE',
  })
}

/** Follow / unfollow / mute a room; refreshes the room and the inbox. */
export function useUpdateChatMembership(room: ChatRoomKey) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: { following?: boolean; muted?: boolean }) =>
      apiFetch<{ following: boolean; muted: boolean }>(`${roomPath(room)}/membership`, {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: chatKeys.room(room) })
      void qc.invalidateQueries({ queryKey: [...chatKeys.all, 'inbox'] })
    },
  })
}
