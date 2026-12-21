import { describe, expect, it } from 'vitest'
import { driverRoom, shipmentRoom, type ChatInboxEntry } from '@/api/queries/chat'
import {
  alertCopy,
  detectAlerts,
  roomFromPath,
  snapshotInbox,
  titleCount,
  titleWithCount,
} from './detect'

function entry(at: number, extra: Partial<ChatInboxEntry> = {}): ChatInboxEntry {
  const createdAt = new Date(at * 1000).toISOString()
  return {
    room: { id: 'r', entityType: 'shipment', entityId: '100', lastMessageAt: createdAt },
    lastMessage: { id: `m-${at}`, authorName: 'Ann', preview: 'secret text', createdAt },
    unreadCount: 1,
    unreadMentionCount: 0,
    following: true,
    muted: false,
    ...extra,
  }
}
const ids = (prev: ChatInboxEntry[], next: ChatInboxEntry[], viewing = null as never) =>
  detectAlerts(snapshotInbox(prev), next, viewing).map((a) => a.messageId)

describe('detectAlerts', () => {
  it('alerts on a newer message, once', () => {
    expect(ids([entry(1)], [entry(2)])).toEqual(['m-2'])
    expect(ids([entry(2)], [entry(2)])).toEqual([])
  })

  it('alerts for a conversation that just appeared', () => {
    expect(ids([], [entry(1)])).toEqual(['m-1'])
  })

  it('skips read, deleted and currently viewed conversations', () => {
    expect(ids([entry(1)], [entry(2, { unreadCount: 0 })])).toEqual([])
    const deleted = entry(2)
    deleted.lastMessage!.preview = null
    expect(ids([entry(1)], [deleted])).toEqual([])
    expect(detectAlerts(snapshotInbox([entry(1)]), [entry(2)], shipmentRoom(100))).toEqual([])
  })

  it('alerts for a muted conversation only when a new mention arrives', () => {
    const muted = { muted: true }
    expect(ids([entry(1, muted)], [entry(2, muted)])).toEqual([])
    const mentioned = { muted: true, unreadMentionCount: 1 }
    expect(ids([entry(1, muted)], [entry(2, mentioned)])).toEqual(['m-2'])
    expect(ids([entry(2, mentioned)], [entry(3, mentioned)])).toEqual([])
  })
})

describe('copy and title', () => {
  it('never puts the message text in the notification copy', () => {
    const [a] = detectAlerts(snapshotInbox([]), [entry(1)], null)
    expect(alertCopy(a!)).toEqual({ title: '#100', body: 'New message from Ann' })
    expect(alertCopy({ ...a!, room: driverRoom('d'), mentioned: true })).toEqual({
      title: 'Driver chat',
      body: 'Ann mentioned you',
    })
  })

  it('counts unread, but only mentions when muted', () => {
    const muted = entry(1, { unreadCount: 5, unreadMentionCount: 1, muted: true })
    expect(titleCount([entry(1, { unreadCount: 2 }), muted])).toBe(3)
  })

  it('replaces an earlier count instead of stacking it', () => {
    expect(titleWithCount('Pegasus', 3)).toBe('(3) Pegasus')
    expect(titleWithCount('(99+) Pegasus', 4)).toBe('(4) Pegasus')
    expect(titleWithCount('(3) Pegasus', 0)).toBe('Pegasus')
    expect(titleWithCount('Pegasus', 120)).toBe('(99+) Pegasus')
  })

  it('reads the open room from the path', () => {
    expect(roomFromPath('/messages/shipment/100')).toEqual(shipmentRoom(100))
    expect(roomFromPath('/messages/driver/ABC')).toEqual(driverRoom('abc'))
    expect(roomFromPath('/messages')).toBeNull()
  })
})
