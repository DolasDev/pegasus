import {
  driverRoom,
  sameRoom,
  shipmentRoom,
  type ChatInboxEntry,
  type ChatRoomKey,
} from '@/api/queries/chat'

// ---------------------------------------------------------------------------
// Which conversations have something new to announce, worked out by comparing
// two reads of the inbox. Pure; the host (ChatAlerts.tsx) decides how to show it.
// ---------------------------------------------------------------------------

export type ChatAlert = {
  room: ChatRoomKey
  messageId: string
  authorName: string
  preview: string
  mentioned: boolean
}

type Seen = { lastAt: string; mentions: number }
export type InboxSnapshot = ReadonlyMap<string, Seen>

export const roomId = (r: ChatRoomKey): string => `${r.entityType}/${r.entityId}`

export function snapshotInbox(entries: readonly ChatInboxEntry[]): InboxSnapshot {
  return new Map(
    entries.map((e) => [
      `${e.room.entityType}/${e.room.entityId}`,
      { lastAt: e.lastMessage?.createdAt ?? '', mentions: e.unreadMentionCount },
    ]),
  )
}

/**
 * One alert per conversation with a new unread message since `prev`. A muted
 * conversation alerts only when its unread mentions went up. A conversation
 * missing from `prev` counts as new: a mention makes you follow it, and
 * following one by hand requires opening it, which marks it read.
 */
export function detectAlerts(
  prev: InboxSnapshot,
  entries: readonly ChatInboxEntry[],
  viewing: ChatRoomKey | null,
): ChatAlert[] {
  const out: ChatAlert[] = []
  for (const e of entries) {
    const last = e.lastMessage
    // `unreadCount` already leaves out my own messages; preview is null once deleted.
    if (!last || last.preview === null || e.unreadCount === 0) continue
    const room: ChatRoomKey =
      e.room.entityType === 'driver'
        ? driverRoom(e.room.entityId)
        : shipmentRoom(Number(e.room.entityId))
    if (sameRoom(room, viewing)) continue
    const before = prev.get(roomId(room))
    if (before && last.createdAt <= before.lastAt) continue
    const mentioned = e.unreadMentionCount > (before?.mentions ?? 0)
    if (e.muted && !mentioned) continue
    out.push({
      room,
      messageId: last.id,
      authorName: last.authorName,
      preview: last.preview,
      mentioned,
    })
  }
  return out
}

/** The room a path shows, or null. */
export function roomFromPath(pathname: string): ChatRoomKey | null {
  const m = /^\/messages\/(shipment|driver)\/([^/]+)\/?$/.exec(pathname)
  if (!m) return null
  return m[1] === 'driver' ? driverRoom(m[2]!.toLowerCase()) : shipmentRoom(Number(m[2]))
}

/** The tab title's count: unread, but only mentions for a muted conversation. */
export function titleCount(entries: readonly ChatInboxEntry[]): number {
  return entries.reduce((n, e) => n + (e.muted ? e.unreadMentionCount : e.unreadCount), 0)
}

export function titleWithCount(title: string, count: number): string {
  const base = title.replace(/^\(\d+\+?\) /, '')
  return count === 0 ? base : `(${count > 99 ? '99+' : count}) ${base}`
}

/**
 * Alert copy. It never includes the message text, so it is safe for a desktop
 * notification on a shared or locked screen (same rule as the phone push).
 */
export function alertCopy(a: ChatAlert): { title: string; body: string } {
  const author = a.authorName.trim() || 'a teammate'
  return {
    title: a.room.entityType === 'driver' ? 'Driver chat' : `#${a.room.entityId}`,
    body: a.mentioned ? `${author} mentioned you` : `New message from ${author}`,
  }
}
