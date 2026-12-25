import * as FileSystem from 'expo-file-system/legacy'
import { getApiClient } from '../api/client'
import type { DriverMapping } from '../types/longhaul'

// ---------------------------------------------------------------------------
// Chat — /api/v1/chat. Two room kinds, addressed by a RoomKey:
//   • shipment — a room per move (a legacy order, keyed by `order_num`); a
//     driver login only sees the moves it is assigned to
//     (plans/in-progress/move-chat-api.md);
//   • driver — the driver's own room with the office ("Dispatch"), keyed by
//     their TenantUser id (plans/completed/eb40b2ae-driver-chat.md).
// The API scopes everything, so this app never filters for access itself.
// Mirrors tenant-web's src/api/queries/chat.ts, without TanStack Query.
// ---------------------------------------------------------------------------

export const CHAT_ENTITY = 'shipment' as const
/** Room kinds this build renders. The API's default is shipment only. */
const INBOX_TYPES = 'shipment,driver'

export type RoomKey = { entityType: 'shipment' | 'driver'; entityId: string }

export const shipmentRoom = (orderNum: number): RoomKey => ({
  entityType: 'shipment',
  entityId: String(orderNum),
})
export const driverRoom = (userId: string): RoomKey => ({ entityType: 'driver', entityId: userId })
export const sameRoom = (a: RoomKey, b: RoomKey): boolean =>
  a.entityType === b.entityType && a.entityId === b.entityId

export type ChatAttachment = {
  id: string
  filename: string
  mimeType: string
  sizeBytes: number
  /** `image` has a thumbnail; anything else is a file to open. */
  kind: 'image' | 'file'
}

export type ChatAttachmentVariant = 'thumb' | 'web' | 'original'

export type ChatAttachmentUrl = {
  /** null when that copy doesn't exist (yet): see `variantStatus`. */
  url: string | null
  variantStatus?: 'pending' | 'unavailable'
}

export type ChatMessage = {
  id: string
  clientMessageId: string
  /** null once deleted. */
  body: string | null
  /** True when only files were sent: `body` stands in for them ("2 photos"). */
  bodyIsPlaceholder?: boolean
  attachments?: ChatAttachment[]
  author: { id: string; name: string }
  mentionedUserIds: string[]
  createdAt: string
  deletedAt: string | null
}

export type ChatRoomRef = {
  id: string | null
  entityType: string
  entityId: string
  lastMessageAt: string | null
}

export type ChatRoomInfo = {
  room: ChatRoomRef
  membership: { following: boolean; muted: boolean; lastReadAt: string | null } | null
  unreadCount: number
}

export type ChatInboxEntry = {
  room: ChatRoomRef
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

export type ChatSummary = {
  orderNum: number
  shipperName: string | null
  origin: string | null
  destination: string | null
  packDate: string | null
  loadDate: string | null
  deliveryDate: string | null
}

const roomPath = (r: RoomKey) =>
  `/api/v1/chat/rooms/${r.entityType}/${encodeURIComponent(r.entityId)}`

/** Who "I" am for chat: my TenantUser id, and whether I have a Dispatch room. */
export type ChatMe = { userId: string | null; mappedDriver: boolean }

/** The API caps a summaries batch at 100 ids. */
const SUMMARY_BATCH = 100

export class ChatService {
  /**
   * Rooms the driver follows plus rooms with an unread mention, newest first,
   * and their own Dispatch room once it exists. `filter=all` is employee-only,
   * so the driver app always asks for `following`.
   */
  static async getInbox(): Promise<ChatInboxEntry[]> {
    const rows = await getApiClient().fetch<ChatInboxEntry[]>(
      `/api/v1/chat/inbox?filter=following&types=${INBOX_TYPES}`,
    )
    return rows ?? []
  }

  static getRoom(room: RoomKey): Promise<ChatRoomInfo> {
    return getApiClient().fetch<ChatRoomInfo>(roomPath(room))
  }

  static async getMessages(
    room: RoomKey,
    cursor: { after?: string; before?: string; limit?: number } = {},
  ): Promise<ChatMessage[]> {
    const q: string[] = []
    if (cursor.after) q.push(`after=${encodeURIComponent(cursor.after)}`)
    if (cursor.before) q.push(`before=${encodeURIComponent(cursor.before)}`)
    if (cursor.limit) q.push(`limit=${cursor.limit}`)
    const qs = q.length > 0 ? `?${q.join('&')}` : ''
    const rows = await getApiClient().fetch<ChatMessage[]>(`${roomPath(room)}/messages${qs}`)
    return rows ?? []
  }

  /** Idempotent on `clientMessageId`: a replay returns the row already stored. */
  static postMessage(
    room: RoomKey,
    input: { clientMessageId: string; body: string; attachmentUploadIds?: string[] },
  ): Promise<ChatMessage> {
    return getApiClient().fetch<ChatMessage>(`${roomPath(room)}/messages`, {
      method: 'POST',
      body: JSON.stringify(input),
    })
  }

  /**
   * Puts one file in S3 and returns the upload id to name in the message. The
   * signed URL fixes the type and length, so `sizeBytes` must be the file's
   * real size; it carries its own authorization, so no token is sent.
   */
  static async uploadAttachment(
    room: RoomKey,
    file: { filename: string; mimeType: string; sizeBytes: number },
    uri: string,
  ): Promise<string> {
    const { uploadId, uploadUrl } = await getApiClient().fetch<{
      uploadId: string
      uploadUrl: string
    }>(`${roomPath(room)}/attachments/upload-url`, {
      method: 'POST',
      body: JSON.stringify({
        filename: file.filename,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
      }),
    })
    const put = await FileSystem.uploadAsync(uploadUrl, uri, {
      httpMethod: 'PUT',
      uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
      headers: { 'Content-Type': file.mimeType },
    })
    if (put.status < 200 || put.status >= 300) {
      throw new Error(`Upload failed (storage returned ${put.status})`)
    }
    return uploadId
  }

  /** A URL for one copy of a file. It works for about 5 minutes. */
  static getAttachmentUrl(id: string, variant: ChatAttachmentVariant): Promise<ChatAttachmentUrl> {
    return getApiClient().fetch<ChatAttachmentUrl>(
      `/api/v1/chat/attachments/${encodeURIComponent(id)}/url?variant=${variant}`,
    )
  }

  static markRead(room: RoomKey, at: string): Promise<{ lastReadAt: string | null }> {
    return getApiClient().fetch(`${roomPath(room)}/read`, {
      method: 'POST',
      body: JSON.stringify({ at }),
    })
  }

  static deleteMessage(messageId: string): Promise<ChatMessage> {
    return getApiClient().fetch<ChatMessage>(
      `/api/v1/chat/messages/${encodeURIComponent(messageId)}`,
      { method: 'DELETE' },
    )
  }

  static setMembership(
    room: RoomKey,
    input: { following?: boolean; muted?: boolean },
  ): Promise<{ following: boolean; muted: boolean }> {
    return getApiClient().fetch(`${roomPath(room)}/membership`, {
      method: 'PUT',
      body: JSON.stringify(input),
    })
  }

  /**
   * Shipper and route for a batch of orders. One legacy read per call, so the
   * caller caches it (see useChatInbox) and never fetches it on a poll tick.
   */
  static async getSummaries(orderNums: readonly number[]): Promise<ChatSummary[]> {
    const ids = [...new Set(orderNums)].slice(0, SUMMARY_BATCH)
    if (ids.length === 0) return []
    const rows = await getApiClient().fetch<ChatSummary[]>(
      `/api/v1/chat/summaries?entityType=${CHAT_ENTITY}&ids=${ids.join(',')}`,
    )
    return rows ?? []
  }

  /** The caller's TenantUser id — tells the thread which messages are "mine". */
  static async getMyUserId(): Promise<string | null> {
    return (await ChatService.getMe()).userId
  }

  /**
   * My TenantUser id, and whether I'm a mapped driver (a longhaul or local
   * driver id is set) — only a mapped driver has a Dispatch room.
   */
  static async getMe(): Promise<ChatMe> {
    const res = await getApiClient().fetch<DriverMapping>('/api/v1/me/driver')
    return {
      userId: res?.userId ?? null,
      mappedDriver: !!res?.longhaulDriverId || !!res?.localDriverEmployeeId,
    }
  }
}
