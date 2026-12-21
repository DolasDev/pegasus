import { splitMentions } from '@pegasus/domain'
import type { ChatInboxEntry, ChatSummary } from '../services/chatService'

// Pure helpers for the Messages screen, ported from tenant-web's
// ConversationList. The driver app has no "Following" filter: its inbox is
// already the rooms it follows (plus unread mentions).

export type InboxFilter = 'all' | 'unread' | 'mentions'

/**
 * My own Dispatch room in the inbox, if it exists yet: the driver room whose
 * subject is me. (An Operations login can follow other drivers' rooms; those
 * are not "my Dispatch".)
 */
export function dispatchEntry(
  entries: readonly ChatInboxEntry[],
  myUserId: string | null,
): ChatInboxEntry | undefined {
  if (!myUserId) return undefined
  return entries.find((e) => e.room.entityType === 'driver' && e.room.entityId === myUserId)
}

/**
 * Move rooms only. My Dispatch room is pinned above the list; other drivers'
 * rooms (an Operations login's) are not listed in this app — a push still
 * opens them.
 */
export function moveEntries(entries: readonly ChatInboxEntry[]): ChatInboxEntry[] {
  return entries.filter((e) => e.room.entityType === 'shipment')
}

/**
 * Whether the pinned Dispatch row shows under the current filter and search:
 * always on a plain "All"; under Unread / Mentions only when it has some; and a
 * search shows it when it matches "dispatch".
 */
export function showDispatchRow(
  entry: ChatInboxEntry | undefined,
  filter: InboxFilter,
  search: string,
): boolean {
  if (filter === 'unread' && !(entry && entry.unreadCount > 0)) return false
  if (filter === 'mentions' && !(entry && entry.unreadMentionCount > 0)) return false
  const q = search.trim().toLowerCase()
  return !q || 'dispatch'.includes(q)
}

/** Applies a filter and the search text (order number prefix or shipper name). */
export function filterEntries(
  entries: readonly ChatInboxEntry[],
  filter: InboxFilter,
  search: string,
  summaries: Readonly<Record<number, ChatSummary>>,
): ChatInboxEntry[] {
  const q = search.trim().toLowerCase()
  return entries.filter((e) => {
    if (filter === 'unread' && e.unreadCount === 0) return false
    if (filter === 'mentions' && e.unreadMentionCount === 0) return false
    if (!q) return true
    if (e.room.entityId.startsWith(q.replace(/^#/, ''))) return true
    const shipper = summaries[Number(e.room.entityId)]?.shipperName?.toLowerCase() ?? ''
    return shipper.includes(q)
  })
}

/** A search that is an order number ("4242" or "#4242"), or null. */
export function searchedOrderNum(search: string): number | null {
  const m = /^#?\s*([1-9]\d{0,9})$/.exec(search.trim())
  if (!m) return null
  const n = Number(m[1])
  return n <= 2147483647 ? n : null
}

/** A list preview with mention tokens shown as "@Name". */
export function previewText(preview: string | null): string {
  if (preview == null) return 'Message deleted'
  return splitMentions(preview)
    .map((seg) => (seg.kind === 'text' ? seg.text : `@${seg.name}`))
    .join('')
}

/** Order numbers in the list, for one summaries batch. */
export function inboxOrderNums(entries: readonly ChatInboxEntry[]): number[] {
  return moveEntries(entries)
    .map((e) => Number(e.room.entityId))
    .filter((n) => Number.isInteger(n) && n > 0)
}
