// ---------------------------------------------------------------------------
// Chat bounded context
//
// Internal chat. Two room kinds:
//   • shipment — per move: every tenant employee and the drivers assigned to
//     the move can read and post (plans/in-progress/move-chat-api.md);
//   • driver — per mapped driver: that driver and the Operations roles only
//     (plans/completed/eb40b2ae-driver-chat.md). These are the pure rules — which
// rooms exist, what a valid message is, who counts as an employee, and who gets
// a push when someone posts. Persistence, access checks against the legacy
// database, and delivery live in the API layer.
//
// Not to be confused with the `messaging` context, which buffers RingCentral SMS.
// Plan: plans/in-progress/move-chat-api.md (decisions D1–D6).
// ---------------------------------------------------------------------------

import { DomainError } from '../shared/errors'

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------

/**
 * What a room can be attached to: a legacy order (`shipment`, keyed by
 * `order_num`) or a driver (`driver`, keyed by the driver's TenantUser id).
 * The storage is polymorphic, so new kinds need no migration.
 */
export const CHAT_ENTITY_TYPES = ['shipment', 'driver'] as const
export type ChatEntityType = (typeof CHAT_ENTITY_TYPES)[number]

export interface ChatRoomRef {
  entityType: ChatEntityType
  entityId: string
}

/** Largest value a SQL Server `int` order number can hold. */
const MAX_ORDER_NUM = 2_147_483_647

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Validates a room reference from a URL. A shipment is keyed by its legacy
 * `order_num`: a positive int with no leading zeros. A driver room is keyed by
 * the driver's TenantUser id, a UUID, lower-cased. Either way one subject has
 * exactly one spelling and therefore exactly one room.
 */
export function parseChatRoomRef(entityType: string, entityId: string): ChatRoomRef {
  if (!(CHAT_ENTITY_TYPES as readonly string[]).includes(entityType)) {
    throw new DomainError(`Chat is not available for "${entityType}"`, 'CHAT_UNSUPPORTED_ENTITY')
  }
  if (entityType === 'driver') {
    if (!UUID.test(entityId)) {
      throw new DomainError(`"${entityId}" is not a valid driver id`, 'CHAT_INVALID_ENTITY_ID')
    }
    return { entityType: 'driver', entityId: entityId.toLowerCase() }
  }
  if (!/^[1-9]\d{0,9}$/.test(entityId) || Number(entityId) > MAX_ORDER_NUM) {
    throw new DomainError(`"${entityId}" is not a valid order number`, 'CHAT_INVALID_ENTITY_ID')
  }
  return { entityType: entityType as ChatEntityType, entityId }
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

export const MAX_CHAT_BODY_LENGTH = 4000

/** Trims, normalizes line endings and enforces 1–4000 characters. */
export function validateChatBody(raw: unknown): string {
  const body = typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n').trim() : ''
  if (body.length === 0) {
    throw new DomainError('Message cannot be empty', 'CHAT_BODY_EMPTY')
  }
  if (body.length > MAX_CHAT_BODY_LENGTH) {
    throw new DomainError(
      `Message is longer than ${MAX_CHAT_BODY_LENGTH} characters`,
      'CHAT_BODY_TOO_LONG',
    )
  }
  return body
}

/**
 * The body of a message that may carry files: the same rules as
 * `validateChatBody`, except that an empty body is fine (and comes back as '')
 * when at least one file goes with it.
 */
export function validateChatMessageBody(raw: unknown, attachmentCount: number): string {
  if (attachmentCount > 0 && (raw == null || (typeof raw === 'string' && raw.trim() === ''))) {
    return ''
  }
  return validateChatBody(raw)
}

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

export const MAX_CHAT_ATTACHMENTS = 10
export const MAX_CHAT_ATTACHMENT_BYTES = 25 * 1024 * 1024
export const MAX_CHAT_FILENAME_LENGTH = 255

/** File extension → the type a chat file is stored and sent as. */
const TYPE_BY_EXTENSION: ReadonlyMap<string, string> = new Map([
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['png', 'image/png'],
  ['webp', 'image/webp'],
  ['gif', 'image/gif'],
  ['heic', 'image/heic'],
  ['heif', 'image/heif'],
  ['pdf', 'application/pdf'],
  ['doc', 'application/msword'],
  ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['xls', 'application/vnd.ms-excel'],
  ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['txt', 'text/plain'],
  ['csv', 'text/csv'],
])

/**
 * What may be sent: an explicit list, never a prefix, because `image/` would
 * admit SVG and `text/` would admit HTML, both of which can carry script.
 */
export const CHAT_ATTACHMENT_TYPES: readonly string[] = [...new Set(TYPE_BY_EXTENSION.values())]

/** For a file picker's `accept`: types plus extensions, as some browsers know only one. */
export const CHAT_ATTACHMENT_ACCEPT: string = [
  ...CHAT_ATTACHMENT_TYPES,
  ...[...TYPE_BY_EXTENSION.keys()].map((ext) => `.${ext}`),
].join(',')

export interface ChatAttachmentInput {
  filename: string
  mimeType: string
  sizeBytes: number
}

/**
 * The allowed type of a picked file, or null when it can't be sent. The
 * extension wins: browsers report an empty type for HEIC and an Excel type for
 * CSV, depending on the machine.
 */
export function chatAttachmentMimeType(filename: string, reportedType: string): string | null {
  const dot = filename.lastIndexOf('.')
  const ext = dot >= 0 ? filename.slice(dot + 1).toLowerCase() : ''
  const byExtension = TYPE_BY_EXTENSION.get(ext)
  if (byExtension) return byExtension
  return CHAT_ATTACHMENT_TYPES.includes(reportedType) ? reportedType : null
}

/** Control characters, and the bidi overrides that can disguise an extension. */
const UNSAFE_NAME_CHARS = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu

/** Checks one file before an upload is offered; returns it with a cleaned name. */
export function validateChatAttachment(raw: {
  filename?: unknown
  mimeType?: unknown
  sizeBytes?: unknown
}): ChatAttachmentInput {
  const filename =
    typeof raw.filename === 'string'
      ? (raw.filename.split(/[\\/]/).pop() as string).replace(UNSAFE_NAME_CHARS, '').trim()
      : ''
  if (filename.length === 0 || filename.length > MAX_CHAT_FILENAME_LENGTH) {
    throw new DomainError(
      `File name must be 1 to ${MAX_CHAT_FILENAME_LENGTH} characters`,
      'CHAT_ATTACHMENT_INVALID_NAME',
    )
  }
  const { mimeType, sizeBytes } = raw
  if (typeof mimeType !== 'string' || !CHAT_ATTACHMENT_TYPES.includes(mimeType)) {
    throw new DomainError(
      'Only photos, PDF, Word, Excel, text and CSV files can be sent',
      'CHAT_ATTACHMENT_TYPE_NOT_ALLOWED',
    )
  }
  if (typeof sizeBytes !== 'number' || !Number.isInteger(sizeBytes) || sizeBytes <= 0) {
    throw new DomainError(
      'The file is empty or its size is missing',
      'CHAT_ATTACHMENT_INVALID_SIZE',
    )
  }
  if (sizeBytes > MAX_CHAT_ATTACHMENT_BYTES) {
    throw new DomainError(
      `Files can be up to ${MAX_CHAT_ATTACHMENT_BYTES / (1024 * 1024)} MB`,
      'CHAT_ATTACHMENT_TOO_LARGE',
    )
  }
  return { filename, mimeType, sizeBytes }
}

const HEIF_TYPES: readonly string[] = ['image/heic', 'image/heif']

/**
 * How a client shows it: `image` as a thumbnail, `file` as a tile. HEIC is a
 * file: neither our converter nor most browsers can decode it.
 */
export function chatAttachmentKind(mimeType: string): 'image' | 'file' {
  return mimeType.startsWith('image/') && !HEIF_TYPES.includes(mimeType) ? 'image' : 'file'
}

/** Whether the converter is expected to make a thumbnail / web copy of this type. */
export function chatAttachmentHasPreview(mimeType: string): boolean {
  return chatAttachmentKind(mimeType) === 'image' || mimeType === 'application/pdf'
}

/**
 * Stands in for the text of a message that has only files, so an app build
 * that doesn't know about attachments never shows an empty bubble.
 */
export function attachmentPlaceholder(
  files: ReadonlyArray<{ filename: string; mimeType: string }>,
): string {
  const [first] = files
  if (!first) return ''
  const allPhotos = files.every((f) => f.mimeType.startsWith('image/'))
  if (files.length === 1) return allPhotos ? 'Photo' : first.filename
  return `${files.length} ${allPhotos ? 'photos' : 'files'}`
}

/**
 * The client-generated id that makes a send idempotent: an offline queue can
 * resend the same message any number of times and it is stored once. A UUID
 * fits; so does any 8–64 character token of letters, digits, `_` and `-`.
 */
export function isValidClientMessageId(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(raw)
}

/** Composer mention token: `@[Display Name](userId)`. */
const MENTION_TOKEN = /@\[([^\]\n]{1,100})\]\(([A-Za-z0-9-]{1,64})\)/g

/**
 * The user ids a message mentions, in order of first appearance. Ids that are
 * not mentionable in this room are dropped, so a hand-typed token can't page
 * someone who can't see the conversation.
 */
export function parseMentions(body: string, mentionable: ReadonlySet<string>): string[] {
  const out: string[] = []
  for (const match of body.matchAll(MENTION_TOKEN)) {
    const id = match[2] as string
    if (mentionable.has(id) && !out.includes(id)) out.push(id)
  }
  return out
}

/** A message body cut into plain text and mention tokens, for rendering. */
export type ChatBodySegment =
  { kind: 'text'; text: string } | { kind: 'mention'; name: string; userId: string }

/** Splits a body at its `@[Name](userId)` tokens, keeping the text between them. */
export function splitMentions(body: string): ChatBodySegment[] {
  const out: ChatBodySegment[] = []
  let last = 0
  for (const match of body.matchAll(MENTION_TOKEN)) {
    const at = match.index as number
    if (at > last) out.push({ kind: 'text', text: body.slice(last, at) })
    out.push({ kind: 'mention', name: match[1] as string, userId: match[2] as string })
    last = at + match[0].length
  }
  if (last < body.length) out.push({ kind: 'text', text: body.slice(last) })
  return out
}

/**
 * The composer's token for mentioning `userId`. The display name loses the
 * characters the token can't carry (`]`, newlines) and is cut to 100, so the
 * token always parses back.
 */
export function formatMentionToken(name: string, userId: string): string {
  const safe =
    name
      .replace(/[\]\r\n]/g, ' ')
      .trim()
      .slice(0, 100) || 'user'
  return `@[${safe}](${userId})`
}

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------

/** The role a driver (employee or contractor) and a local driver's login carries. */
export const DRIVER_ROLE = 'driver'

/**
 * `employee` reads every room; `driver` reads only the moves they are assigned
 * to. Decided by role, never by employment status (D1): a login whose only role
 * is `driver` — or that has no role at all — is driver-scoped, and any other
 * role makes the caller an employee.
 */
export type ChatScope = 'employee' | 'driver'

export function resolveChatScope(roleNames: readonly string[]): ChatScope {
  return roleNames.some((r) => r !== DRIVER_ROLE) ? 'employee' : 'driver'
}

/**
 * A login is a mapped driver when an admin has set either legacy driver id on
 * it. 0 is the legacy "unassigned" id and does not count. Only mapped drivers
 * have a driver room.
 */
export function isMappedDriver(ids: {
  longhaulDriverId: number | null
  localDriverEmployeeId: number | null
}): boolean {
  return !!ids.longhaulDriverId || !!ids.localDriverEmployeeId
}

/**
 * Who may use a driver's room: Operations users (any driver room, `ops`) and
 * the driver themself (`self`). Every other caller — other drivers and
 * non-Operations employees alike — gets null. Unlike shipment rooms, being an
 * employee is not enough.
 */
export function driverRoomAccess(
  caller: { userId: string; isOperations: boolean },
  subjectUserId: string,
): 'ops' | 'self' | null {
  if (caller.isOperations) return 'ops'
  return caller.userId === subjectUserId ? 'self' : null
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

export interface RecipientInput {
  authorId: string
  /** Members whose `following` flag is set. */
  followerIds: readonly string[]
  mutedIds: readonly string[]
  mentionedIds: readonly string[]
  /** Logins of the drivers currently assigned to the move (always follow it). */
  assignedUserIds: readonly string[]
}

/**
 * Who gets a push for a new message: (followers ∪ mentioned ∪ assigned) minus
 * the author. Muting silences everything except a direct mention. Sorted so the
 * result is deterministic.
 */
export function resolveRecipients(input: RecipientInput): string[] {
  const muted = new Set(input.mutedIds)
  const mentioned = new Set(input.mentionedIds)
  const out = new Set<string>()
  for (const id of [...input.followerIds, ...input.assignedUserIds]) {
    if (!muted.has(id)) out.add(id)
  }
  for (const id of mentioned) out.add(id)
  out.delete(input.authorId)
  return [...out].sort()
}

/**
 * Push copy for a chat message. It never contains the message text (D5): staff
 * type customer details into chat, and a lock screen is not the place for them.
 */
export function chatPushContent(input: {
  orderNum: string
  authorName: string
  mentioned: boolean
}): { title: string; body: string } {
  const author = input.authorName.trim() || 'a teammate'
  return {
    title: `#${input.orderNum}`,
    body: input.mentioned ? `${author} mentioned you` : `New message from ${author}`,
  }
}

/**
 * Push copy for a driver-room message. The driver sees it as coming from
 * "Dispatch"; the office sees which driver's room it is. Never the text.
 */
export function driverChatPushContent(input: {
  driverName: string
  authorName: string
  mentioned: boolean
  recipientIsDriver: boolean
}): { title: string; body: string } {
  const author = input.authorName.trim() || 'a teammate'
  const driver = input.driverName.trim() || 'a driver'
  return {
    title: input.recipientIsDriver ? 'Dispatch' : `Driver chat · ${driver}`,
    body: input.mentioned ? `${author} mentioned you` : `New message from ${author}`,
  }
}
