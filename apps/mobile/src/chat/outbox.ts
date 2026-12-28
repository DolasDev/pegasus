import AsyncStorage from '@react-native-async-storage/async-storage'
import { ApiError } from '@pegasus/api-http'
import {
  ChatService,
  sameRoom,
  shipmentRoom,
  type ChatMessage,
  type RoomKey,
} from '../services/chatService'
import { logger } from '../utils/logger'
import {
  dropFiles,
  fileSize,
  fileUri,
  keepFiles,
  sweepFiles,
  type OutgoingFile,
  type PickedFile,
} from './files'

// ---------------------------------------------------------------------------
// The offline send queue. A message the driver sends is written here before
// the POST and removed once the server confirms it, so a send made with no
// signal survives the app being closed and goes out on the next foreground
// (flushOutbox) or when its conversation is opened again. A resend is safe
// because the API dedupes on clientMessageId.
//
// One AsyncStorage key per signed-in user (their TenantUser id), so a queued
// message can never be posted under a different login on the same phone.
// AsyncStorage, not storage.ts: SecureStore is for secrets and caps item size.
//
// "Reconnect" is approximated by foreground + the next open of the
// conversation — there is no NetInfo dependency, and adding a native module
// for this would need a new store build anyway.
//
// A message's files are copied next to the queue first (see ./files) and are
// deleted with its entry. Each upload is recorded as it finishes, so a resend
// carries on where the last attempt stopped.
// ---------------------------------------------------------------------------

export type OutboxEntry = {
  /** The room. Entries queued by builds before driver rooms have only `orderNum`. */
  room?: RoomKey
  /** Legacy: a shipment room's order number (see entryRoom). */
  orderNum?: number
  clientMessageId: string
  body: string
  /** Absent on a text-only message and on entries from builds before files. */
  files?: OutgoingFile[]
  createdAt: string
  /** The API refused it (4xx): kept for the user to retry or discard, never auto-sent. */
  refused?: boolean
}

const KEY_PREFIX = 'pegasus_chat_outbox.'
const keyFor = (userId: string) => `${KEY_PREFIX}${userId}`

// Every read-modify-write goes through this chain, so two writers (the open
// thread and a foreground flush) can't drop each other's changes.
let chain: Promise<unknown> = Promise.resolve()

function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn)
  chain = next.catch(() => undefined)
  return next
}

async function readStrict(userId: string): Promise<OutboxEntry[]> {
  const raw = await AsyncStorage.getItem(keyFor(userId))
  if (!raw) return []
  const parsed: unknown = JSON.parse(raw)
  return Array.isArray(parsed) ? (parsed as OutboxEntry[]) : []
}

async function read(userId: string): Promise<OutboxEntry[]> {
  try {
    return await readStrict(userId)
  } catch {
    // A corrupt record is dropped rather than wedging every send.
    return []
  }
}

async function write(userId: string, entries: OutboxEntry[]): Promise<void> {
  if (entries.length === 0) await AsyncStorage.removeItem(keyFor(userId))
  else await AsyncStorage.setItem(keyFor(userId), JSON.stringify(entries))
}

function update(userId: string, fn: (entries: OutboxEntry[]) => OutboxEntry[]): Promise<void> {
  return serial(async () => {
    try {
      await write(userId, fn(await read(userId)))
    } catch (error) {
      logger.warn('Chat outbox write failed', error)
    }
  })
}

/**
 * The room fields to store on a new entry. A shipment room also keeps the
 * legacy `orderNum`, so a downgraded build can still send what was queued.
 */
export function roomFields(room: RoomKey): Pick<OutboxEntry, 'room' | 'orderNum'> {
  return room.entityType === 'shipment' ? { room, orderNum: Number(room.entityId) } : { room }
}

/** The room an entry belongs to, including entries written by older builds. */
export function entryRoom(e: OutboxEntry): RoomKey | null {
  if (e.room) return e.room
  return typeof e.orderNum === 'number' ? shipmentRoom(e.orderNum) : null
}

export function listOutbox(userId: string, room?: RoomKey): Promise<OutboxEntry[]> {
  return serial(async () => {
    const all = await read(userId)
    if (!room) return all
    return all.filter((e) => {
      const r = entryRoom(e)
      return r != null && sameRoom(r, room)
    })
  })
}

export function addToOutbox(userId: string, entry: OutboxEntry): Promise<void> {
  return update(userId, (all) =>
    all.some((e) => e.clientMessageId === entry.clientMessageId) ? all : [...all, entry],
  )
}

/**
 * Queues a message with files: copies them somewhere safe, then writes the
 * entry. Rejects, leaving nothing behind, when a copy fails (a full phone).
 */
export function addWithFiles(
  userId: string,
  entry: OutboxEntry,
  picked: readonly PickedFile[],
): Promise<OutboxEntry> {
  // One step in the chain, so sweepOutboxFiles can't run between copy and write.
  return serial(async () => {
    const full = { ...entry, files: await keepFiles(userId, entry.clientMessageId, picked) }
    try {
      await write(userId, [...(await read(userId)), full])
    } catch (error) {
      logger.warn('Chat outbox write failed', error)
    }
    return full
  })
}

/** Forgets a message (sent, discarded or unreadable) and deletes its files. */
export async function removeFromOutbox(userId: string, clientMessageId: string): Promise<void> {
  await update(userId, (all) => all.filter((e) => e.clientMessageId !== clientMessageId))
  await dropFiles(userId, clientMessageId)
}

/** Deletes files whose message is no longer queued. Run once, on sign-in. */
export function sweepOutboxFiles(userId: string): Promise<void> {
  return serial(async () => {
    try {
      // Strict: a failed read must not look like an empty queue.
      const queued = await readStrict(userId)
      await sweepFiles(userId, new Set(queued.map((e) => e.clientMessageId)))
    } catch (error) {
      logger.warn('Chat outbox sweep failed', error)
    }
  })
}

function setFiles(
  userId: string,
  clientMessageId: string,
  fn: (f: OutgoingFile) => OutgoingFile,
): Promise<void> {
  return update(userId, (all) =>
    all.map((e) =>
      e.clientMessageId === clientMessageId && e.files ? { ...e, files: e.files.map(fn) } : e,
    ),
  )
}

export function setRefused(
  userId: string,
  clientMessageId: string,
  refused: boolean,
): Promise<void> {
  return update(userId, (all) =>
    all.map((e) => (e.clientMessageId === clientMessageId ? { ...e, refused } : e)),
  )
}

/** A file to send is no longer on the phone, or isn't what was picked. */
export class FileGoneError extends Error {}

/** The API won't take these uploads (any more); only new ones can work. */
const DEAD_UPLOAD_CODES: readonly string[] = [
  'CHAT_UPLOAD_NOT_FOUND',
  'CHAT_UPLOAD_INCOMPLETE',
  'CHAT_UPLOAD_USED',
]

/**
 * True when resending the same request won't help: the API looked at the
 * message and said no (a 4xx), or a file is gone. Anything else — no network, a
 * timeout, a 5xx, storage turning an upload down — may pass on its own.
 */
export function isRefusal(error: unknown): boolean {
  if (error instanceof FileGoneError) return true
  return error instanceof ApiError && error.status >= 400 && error.status < 500
}

/**
 * Uploads what isn't uploaded yet, then posts. One file at a time: a phone on a
 * weak signal finishes some of them instead of timing out on all.
 */
export async function postEntry(
  room: RoomKey,
  entry: Pick<OutboxEntry, 'clientMessageId' | 'body' | 'files'>,
  onUploaded?: (key: string, uploadId: string) => Promise<void>,
): Promise<ChatMessage> {
  const ids: string[] = []
  for (const file of entry.files ?? []) {
    let { uploadId } = file
    if (!uploadId) {
      const uri = fileUri(file)
      if ((await fileSize(uri)) !== file.sizeBytes) throw new FileGoneError(file.filename)
      uploadId = await ChatService.uploadAttachment(room, file, uri)
      await onUploaded?.(file.key, uploadId)
    }
    ids.push(uploadId)
  }
  return ChatService.postMessage(room, {
    clientMessageId: entry.clientMessageId,
    body: entry.body,
    ...(ids.length > 0 ? { attachmentUploadIds: ids } : {}),
  })
}

const inFlight = new Map<string, Promise<ChatMessage>>()

/**
 * Sends one message and settles its outbox entry: removed on success, marked
 * refused on a 4xx, left queued otherwise. Rethrows so the caller can update
 * its view. The open thread and the foreground flush both call this for the
 * same message; the second joins the first, or the files would upload twice.
 */
export function deliver(userId: string, entry: OutboxEntry): Promise<ChatMessage> {
  const key = `${userId}/${entry.clientMessageId}`
  const running = inFlight.get(key)
  if (running) return running
  const attempt = deliverOnce(userId, entry).finally(() => inFlight.delete(key))
  inFlight.set(key, attempt)
  return attempt
}

async function deliverOnce(userId: string, entry: OutboxEntry): Promise<ChatMessage> {
  const room = entryRoom(entry)
  if (!room) {
    // Unreadable record: drop it rather than retrying forever.
    await removeFromOutbox(userId, entry.clientMessageId)
    throw new Error('Chat outbox entry has no room')
  }
  try {
    // The stored copy knows which files an earlier attempt already uploaded.
    const stored = entry.files
      ? (await listOutbox(userId)).find((e) => e.clientMessageId === entry.clientMessageId)
      : undefined
    const row = await postEntry(
      room,
      { ...entry, files: stored?.files ?? entry.files },
      (key, uploadId) =>
        setFiles(userId, entry.clientMessageId, (f) => (f.key === key ? { ...f, uploadId } : f)),
    )
    await removeFromOutbox(userId, entry.clientMessageId)
    return row
  } catch (error) {
    if (error instanceof ApiError && DEAD_UPLOAD_CODES.includes(error.code)) {
      // The user's Retry then uploads the files again.
      await setFiles(userId, entry.clientMessageId, ({ uploadId: _dead, ...f }) => f)
    }
    if (isRefusal(error)) await setRefused(userId, entry.clientMessageId, true)
    throw error
  }
}

/**
 * Sends everything still queued for this user, oldest first, and stops at the
 * first transient failure (no signal yet — the rest would fail the same way),
 * unless that message has files: a big upload that can't get through must not
 * hold back the texts behind it.
 * Refused entries are left for the user. Returns how many went out.
 */
export async function flushOutbox(userId: string): Promise<number> {
  const queued = (await listOutbox(userId)).filter((e) => !e.refused)
  let sent = 0
  for (const entry of queued) {
    try {
      await deliver(userId, entry)
      sent += 1
    } catch (error) {
      if (!isRefusal(error) && !entry.files?.length) break
    }
  }
  return sent
}
