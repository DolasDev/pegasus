// ---------------------------------------------------------------------------
// Move chat — /api/v1/chat
//
// Two room kinds:
//   • `shipment/:orderNum` — a chat room per move (a legacy order). Every tenant
//     employee can read and post in every room; a driver-scoped login (a login
//     whose only role is `driver`, employee or contractor alike) only in the
//     moves they are assigned to — longhaul trips or local dispatch driver
//     slots. Plan: plans/in-progress/move-chat-api.md (D1–D6).
//   • `driver/:userId` — a chat room per mapped driver (keyed by the driver's
//     TenantUser id). Only that driver and Operations-role users
//     (OPERATIONS_ROLES) may use it — being an employee is NOT enough, so every
//     "employees see everything" path below branches on the room kind. No
//     legacy database on this path. Plan: plans/completed/eb40b2ae-driver-chat.md.
//
// GET /inbox returns driver rooms only to clients that ask (`types=…,driver`):
// shipped app builds read every inbox entry's id as an order number.
//
// Mounted on the Cognito-only tenant router, so API clients and service
// accounts can't reach it; the handler also refuses an `apiClient` caller.
//
// Access for driver-scoped callers needs the legacy database (lib/chat-access).
// The 3-second poll must not go there each time, so a passing check is stamped
// on the caller's ChatRoomMember row (`accessCheckedAt`) and trusted for
// ACCESS_CACHE_MS. Employees never touch the legacy database to read.
//
// Files: a client reserves an upload (POST …/attachments/upload-url), PUTs the
// bytes to S3, then names the upload in the message. The bytes are Document rows
// with entityType `chat`, which the generic documents routes refuse to serve:
// only GET /attachments/:id/url does, after the room's access check. Messages
// carry the files' metadata, never a URL (they expire in minutes).
// Plan: plans/*/chat-files.md.
//
// Posting writes the message, the room's last-message pointer, the author's and
// any mentioned users' follow rows and one push outbox row per recipient in a
// single transaction, then kicks the push forwarder Lambda asynchronously
// (lib/push-forward-invoke) so they arrive in seconds rather than on the next
// minute's cron tick. The API never calls Expo itself: its SDK is ESM-only and
// would crash this CommonJS Lambda at INIT.
// ---------------------------------------------------------------------------

import { randomUUID } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { Prisma, type PrismaClient } from '@prisma/client'
import {
  DomainError,
  parseChatRoomRef,
  validateChatMessageBody,
  validateChatAttachment,
  chatAttachmentKind,
  chatAttachmentHasPreview,
  attachmentPlaceholder,
  MAX_CHAT_ATTACHMENTS,
  isValidClientMessageId,
  parseMentions,
  resolveChatScope,
  resolveRecipients,
  driverRoomAccess,
  isMappedDriver,
  CHAT_ENTITY_TYPES,
  type ChatEntityType,
  type ChatRoomRef,
  type ChatAttachmentInput,
} from '@pegasus/domain'
import type { AppEnv } from '../types'
import { requirePermission } from '../middleware/rbac'
import { Actions } from '../authz/actions'
import {
  legacyConnectionString,
  driverCanReadOrder,
  driverReadableOrders,
  assignedDriverIds,
  orderExists,
  orderSummaries,
  type DriverIds,
} from '../lib/chat-access'
import { logger } from '../lib/logger'
import { enqueueChatMessagePush, enqueueDriverChatMessagePush } from '../lib/push-triggers'
import { hasOperationsRole } from '../lib/longhaul-read-scope'
import { kickPushForwarder } from '../lib/push-forward-invoke'
import {
  MESSAGE_INCLUDE,
  displayName,
  findRoom,
  ensureRoom,
  findMember,
  upsertMember,
  findMessage,
  findMessageByClientId,
  listMessages,
  countUnread,
  unreadCountsByRoom,
  chatDocumentEntityId,
  findChatUploads,
  createMessage,
  anyUploadAttached,
  findAttachment,
  softDeleteMessage,
  type ChatMessageRow,
} from '../repositories/chat.repository'
import { CHAT_DOCUMENT_ENTITY, createPendingDocument } from '../repositories/document.repository'
import { findVariantWithLocation } from '../repositories/document-variant.repository'
import {
  buildS3Key,
  documentsBucketName,
  headObject,
  presignDownload,
  presignUpload,
} from '../lib/documents-s3'

/** How long a passing driver access check is trusted (ChatRoomMember.accessCheckedAt). */
export const ACCESS_CACHE_MS = 5 * 60_000
/**
 * How long after a message a missing preview still counts as "being made". The
 * converter normally takes seconds; past this it has died or never ran.
 */
export const PREVIEW_WAIT_MS = 15 * 60_000
/** Presigned URL lifetimes, as set in lib/documents-s3. */
const UPLOAD_URL_TTL_SECONDS = 15 * 60
const DOWNLOAD_URL_TTL_SECONDS = 5 * 60
const DEFAULT_PAGE = 50
const MAX_PAGE = 100
const INBOX_LIMIT = 100
const PREVIEW_CHARS = 140
const SUMMARY_LIMIT = 100

type C = Context<AppEnv>

// ---------------------------------------------------------------------------
// Caller + access
// ---------------------------------------------------------------------------

type Caller =
  | { scope: 'employee'; userId: string; isOperations: boolean }
  | ({ scope: 'driver'; userId: string; isOperations: false } & DriverIds)

class ChatHttpError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

async function resolveCaller(c: C): Promise<Caller> {
  if (c.get('apiClient')) {
    throw new ChatHttpError(403, 'CHAT_HUMANS_ONLY', 'Move chat is for signed-in users only')
  }
  const userId = c.get('userId')
  if (!userId) throw new ChatHttpError(403, 'USER_NOT_FOUND', 'No user record for this login')
  const roleNames = c.get('principal')?.roleNames ?? []
  if (resolveChatScope(roleNames) === 'employee') {
    return { scope: 'employee', userId, isOperations: hasOperationsRole(roleNames) }
  }
  // TenantUser is not auto-scoped by the tenant client — name the tenant.
  const user = await c.get('db').tenantUser.findFirst({
    where: { id: userId, tenantId: c.get('tenantId') },
    select: { longhaulDriverId: true, localDriverEmployeeId: true },
  })
  return {
    scope: 'driver',
    userId,
    isOperations: false,
    longhaulDriverId: user?.longhaulDriverId ?? null,
    localDriverEmployeeId: user?.localDriverEmployeeId ?? null,
  }
}

function parseRef(c: C): ChatRoomRef {
  try {
    return parseChatRoomRef(c.req.param('entityType') ?? '', c.req.param('entityId') ?? '')
  } catch (err) {
    if (err instanceof DomainError) throw new ChatHttpError(400, err.code, err.message)
    throw err
  }
}

const orderNumOf = (ref: ChatRoomRef): number => Number(ref.entityId)

const SUBJECT_SELECT = {
  id: true,
  email: true,
  roleNames: true,
  longhaulDriverId: true,
  localDriverEmployeeId: true,
  crewMember: { select: { name: true } },
} as const

type DriverSubject = {
  id: string
  email: string
  roleNames: string[]
  longhaulDriverId: number | null
  localDriverEmployeeId: number | null
  crewMember: { name: string } | null
}

/**
 * The driver a driver room is about, when they still qualify for one: same
 * tenant (TenantUser is not auto-scoped — name it), active, human, driver
 * scope, and mapped to a legacy driver id. Null otherwise.
 */
async function findDriverSubject(c: C, userId: string): Promise<DriverSubject | null> {
  const u = await c.get('db').tenantUser.findFirst({
    where: {
      id: userId,
      tenantId: c.get('tenantId'),
      isServiceAccount: false,
      status: { not: 'DEACTIVATED' },
    },
    select: SUBJECT_SELECT,
  })
  if (!u || resolveChatScope(u.roleNames) !== 'driver' || !isMappedDriver(u)) return null
  return u
}

/**
 * Driver-room access (plan D2): Operations users and the subject driver only.
 * An Operations user may open an existing room even after its driver stopped
 * qualifying (history stays readable); creating a room, and the driver's own
 * access, need the subject to qualify now. Returns the subject when it does.
 */
async function assertDriverRoomAccess(
  c: C,
  caller: Caller,
  ref: ChatRoomRef,
  room: { id: string } | null,
): Promise<DriverSubject | null> {
  const access = driverRoomAccess(caller, ref.entityId)
  if (!access) {
    throw new ChatHttpError(403, 'CHAT_FORBIDDEN', 'You do not have access to this driver chat')
  }
  const subject = await findDriverSubject(c, ref.entityId)
  if (subject) return subject
  if (access === 'self') {
    throw new ChatHttpError(403, 'CHAT_FORBIDDEN', 'Your login is not mapped to a driver')
  }
  if (!room) throw new ChatHttpError(404, 'CHAT_DRIVER_NOT_FOUND', 'No such mapped driver')
  return null
}

/** Whether `caller` may see the driver room about `subjectUserId` in a list. */
function canListDriverRoom(caller: Caller, subjectUserId: string): boolean {
  const access = driverRoomAccess(caller, subjectUserId)
  if (access === 'ops') return true
  return access === 'self' && caller.scope === 'driver' && isMappedDriver(caller)
}

/**
 * Throws 403 unless `caller` may use the room. Driver rooms: see
 * assertDriverRoomAccess (returns the subject). Shipment rooms: employees pass;
 * a driver's check is served from their member row when it is fresh; otherwise
 * it goes to the legacy database and, when the room exists, stamps the row
 * (creating it as a follow — assigned drivers follow their moves' rooms).
 */
async function assertAccess(
  c: C,
  caller: Caller,
  ref: ChatRoomRef,
  room: { id: string } | null,
): Promise<DriverSubject | null> {
  if (ref.entityType === 'driver') return assertDriverRoomAccess(c, caller, ref, room)
  if (caller.scope === 'employee') return null
  const db = c.get('db')
  if (room) {
    const member = await findMember(db, room.id, caller.userId)
    if (
      member?.accessCheckedAt &&
      Date.now() - member.accessCheckedAt.getTime() < ACCESS_CACHE_MS
    ) {
      return null
    }
  }
  const cs = await legacyConnectionString(c.get('tenantId'))
  if (!cs || !(await driverCanReadOrder(cs, orderNumOf(ref), caller))) {
    throw new ChatHttpError(403, 'CHAT_FORBIDDEN', 'You are not assigned to this move')
  }
  if (room) {
    await upsertMember(db, c.get('tenantId'), room.id, caller.userId, {
      create: { following: true },
      set: { accessCheckedAt: new Date() },
    })
  }
  return null
}

/** Runs a route body, mapping ChatHttpError to its JSON response. */
async function guarded(c: C, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof ChatHttpError) {
      return c.json(
        { error: err.message, code: err.code, correlationId: c.get('correlationId') },
        err.status,
      )
    }
    throw err
  }
}

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

/** The stored text is empty when only files were sent. */
const hasOnlyFiles = (m: ChatMessageRow): boolean =>
  !m.deletedAt && m.body === '' && m.attachments.length > 0

/** What to show as the message's text: null once deleted, a stand-in for files only. */
function messageText(m: ChatMessageRow): string | null {
  if (m.deletedAt) return null
  return hasOnlyFiles(m) ? attachmentPlaceholder(m.attachments.map((a) => a.document)) : m.body
}

function messageDto(m: ChatMessageRow) {
  return {
    id: m.id,
    clientMessageId: m.clientMessageId,
    body: messageText(m),
    bodyIsPlaceholder: hasOnlyFiles(m),
    attachments: m.deletedAt
      ? []
      : m.attachments.map((a) => ({
          id: a.id,
          filename: a.document.filename,
          mimeType: a.document.mimeType,
          sizeBytes: a.document.sizeBytes,
          kind: chatAttachmentKind(a.document.mimeType),
        })),
    author: { id: m.author.id, name: displayName(m.author) },
    mentionedUserIds: m.mentionedUserIds,
    createdAt: m.createdAt.toISOString(),
    deletedAt: m.deletedAt?.toISOString() ?? null,
  }
}

function roomDto(ref: ChatRoomRef, room: { id: string; lastMessageAt: Date | null } | null) {
  return {
    id: room?.id ?? null,
    entityType: ref.entityType,
    entityId: ref.entityId,
    lastMessageAt: room?.lastMessageAt?.toISOString() ?? null,
  }
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export const chatHandler = new Hono<AppEnv>()

const ROOM = '/rooms/:entityType/:entityId'

// GET /rooms/:entityType/:entityId — the room (or an empty one) + my membership.
chatHandler.get(ROOM, requirePermission(Actions.ReadChat), (c) =>
  guarded(c, async () => {
    const ref = parseRef(c)
    const caller = await resolveCaller(c)
    const db = c.get('db')
    const room = await findRoom(db, ref)
    await assertAccess(c, caller, ref, room)
    const member = room ? await findMember(db, room.id, caller.userId) : null
    const unreadCount = room
      ? await countUnread(db, room.id, caller.userId, member?.lastReadAt ?? null)
      : 0
    return c.json({
      data: {
        room: roomDto(ref, room),
        membership: member
          ? {
              following: member.following,
              muted: member.muted,
              lastReadAt: member.lastReadAt?.toISOString() ?? null,
            }
          : null,
        unreadCount,
      },
    })
  }),
)

const ListQuery = z.object({
  after: z.string().min(1).optional(),
  before: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE).optional(),
})

// GET /rooms/:entityType/:entityId/messages?after=&before=&limit=
chatHandler.get(`${ROOM}/messages`, requirePermission(Actions.ReadChat), (c) =>
  guarded(c, async () => {
    const ref = parseRef(c)
    const q = ListQuery.safeParse(c.req.query())
    if (!q.success || (q.data.after && q.data.before)) {
      throw new ChatHttpError(400, 'VALIDATION_ERROR', 'Pass at most one of after / before')
    }
    const caller = await resolveCaller(c)
    const db = c.get('db')
    const room = await findRoom(db, ref)
    // No room yet means no messages to protect — answer empty BEFORE the access
    // check. A driver's check on a room-less order can't be cached (there is
    // no member row to stamp), so checking first would send every 3-second
    // poll to the legacy database. The room summary still 403s an unassigned
    // driver; all this reveals is that nobody has posted on the order yet.
    // Driver rooms never touch the legacy database, so they check first.
    if (!room && ref.entityType === 'shipment') return c.json({ data: [] })
    await assertAccess(c, caller, ref, room)
    if (!room) return c.json({ data: [] })

    const cursorOf = async (id: string | undefined) => {
      if (!id) return undefined
      const m = await db.chatMessage.findFirst({
        where: { id, roomId: room.id },
        select: { id: true, createdAt: true },
      })
      if (!m) throw new ChatHttpError(400, 'CHAT_BAD_CURSOR', 'Unknown message cursor')
      return m
    }
    const after = await cursorOf(q.data.after)
    const before = await cursorOf(q.data.before)
    const rows = await listMessages(db, room.id, {
      ...(after ? { after } : {}),
      ...(before ? { before } : {}),
      limit: q.data.limit ?? DEFAULT_PAGE,
    })
    return c.json({ data: rows.map(messageDto) })
  }),
)

/** Refuses an order the legacy database doesn't know (rooms exist only for real orders). */
async function assertOrderExists(cs: string | null, ref: ChatRoomRef): Promise<void> {
  if (!cs) throw new ChatHttpError(422, 'MSSQL_NOT_CONFIGURED', 'Legacy database not configured')
  if (!(await orderExists(cs, orderNumOf(ref)))) {
    throw new ChatHttpError(404, 'ORDER_NOT_FOUND', `Order ${ref.entityId} not found`)
  }
}

// POST /rooms/:entityType/:entityId/attachments/upload-url
//   { filename, mimeType, sizeBytes } — reserve one file and get its PUT URL.
// Checked like a post, since that is what it leads to. It creates no room.
chatHandler.post(`${ROOM}/attachments/upload-url`, requirePermission(Actions.PostChat), (c) =>
  guarded(c, async () => {
    const ref = parseRef(c)
    const raw: unknown = await c.req.json().catch(() => null)
    let file: ChatAttachmentInput
    try {
      file = validateChatAttachment((raw ?? {}) as Record<string, unknown>)
    } catch (err) {
      if (err instanceof DomainError) throw new ChatHttpError(400, err.code, err.message)
      throw err
    }
    const caller = await resolveCaller(c)
    const db = c.get('db')
    const tenantId = c.get('tenantId')
    const room = await findRoom(db, ref)
    await assertAccess(c, caller, ref, room)
    if (!room && ref.entityType === 'shipment') {
      await assertOrderExists(await legacyConnectionString(tenantId), ref)
    }

    const uploadId = randomUUID()
    const entityId = chatDocumentEntityId(ref)
    const s3Key = buildS3Key({
      tenantId,
      entityType: CHAT_DOCUMENT_ENTITY,
      entityId,
      documentId: uploadId,
      filename: file.filename,
    })
    await createPendingDocument(db, {
      id: uploadId,
      tenantId,
      entityType: CHAT_DOCUMENT_ENTITY,
      entityId,
      documentType: 'chat-attachment',
      ...file,
      uploadedBy: caller.userId,
      s3Bucket: documentsBucketName(),
      s3Key,
    })
    const uploadUrl = await presignUpload({
      key: s3Key,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
    })
    return c.json({ data: { uploadId, uploadUrl, expiresInSeconds: UPLOAD_URL_TTL_SECONDS } }, 201)
  }),
)

const uploadUsed = () =>
  new ChatHttpError(409, 'CHAT_UPLOAD_USED', 'That file was already sent in another message')

/**
 * Checks that every id is this caller's upload for this room, unsent, with its
 * bytes in S3. Someone else's upload reads the same as one that doesn't exist.
 */
async function assertUploadsReady(
  db: PrismaClient,
  ref: ChatRoomRef,
  userId: string,
  uploadIds: readonly string[],
): Promise<void> {
  if (uploadIds.length === 0) return
  const found = await findChatUploads(db, ref, userId, uploadIds)
  if (found.length !== uploadIds.length) {
    throw new ChatHttpError(404, 'CHAT_UPLOAD_NOT_FOUND', 'An attached file was not found')
  }
  if (found.some((d) => d.status !== 'PENDING_UPLOAD')) throw uploadUsed()
  const heads = await Promise.all(found.map((d) => headObject(d.s3Key)))
  if (found.some((d, i) => heads[i]?.sizeBytes !== d.sizeBytes)) {
    throw new ChatHttpError(
      422,
      'CHAT_UPLOAD_INCOMPLETE',
      'An attached file did not finish uploading',
    )
  }
}

/**
 * Turns a failed store into its answer. A concurrent resend of the same
 * clientMessageId that won is a replay, whatever error the loser hit (the
 * message's unique key, or its uploads already being taken). Failing that, a
 * unique violation with files means another message took one of them. The rows
 * are re-read rather than trusting the driver adapter's `meta.target`.
 */
async function answerStoreFailure(
  c: C,
  err: unknown,
  ref: ChatRoomRef,
  userId: string,
  clientMessageId: string,
  uploadIds: readonly string[],
): Promise<Response> {
  const unique = err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
  if (unique || err instanceof ChatHttpError) {
    const db = c.get('db')
    const winner = await findMessageByClientId(db, userId, clientMessageId)
    if (winner) return replayResponse(c, winner, ref)
    if (unique && (await anyUploadAttached(db, uploadIds))) throw uploadUsed()
  }
  throw err
}

const PostBody = z.object({
  clientMessageId: z.unknown(),
  // May be left out when files are attached (validateChatMessageBody decides).
  body: z.unknown().optional(),
  attachmentUploadIds: z
    .array(z.string().min(1).max(64))
    .max(MAX_CHAT_ATTACHMENTS)
    .refine((ids) => new Set(ids).size === ids.length)
    .optional(),
})

// POST /rooms/:entityType/:entityId/messages { clientMessageId, body, attachmentUploadIds? }
chatHandler.post(`${ROOM}/messages`, requirePermission(Actions.PostChat), (c) =>
  guarded(c, async () => {
    const ref = parseRef(c)
    const parsed = PostBody.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success && parsed.error.issues.some((i) => i.path[0] === 'attachmentUploadIds')) {
      throw new ChatHttpError(
        400,
        'VALIDATION_ERROR',
        `attachmentUploadIds is a list of at most ${MAX_CHAT_ATTACHMENTS} different upload ids`,
      )
    }
    if (!parsed.success || !isValidClientMessageId(parsed.data.clientMessageId)) {
      throw new ChatHttpError(
        400,
        'VALIDATION_ERROR',
        'clientMessageId must be 8–64 letters, digits, "_" or "-"',
      )
    }
    const clientMessageId = parsed.data.clientMessageId
    const uploadIds = parsed.data.attachmentUploadIds ?? []
    let body: string
    try {
      body = validateChatMessageBody(parsed.data.body, uploadIds.length)
    } catch (err) {
      if (err instanceof DomainError) throw new ChatHttpError(400, err.code, err.message)
      throw err
    }

    const caller = await resolveCaller(c)
    const db = c.get('db')
    const tenantId = c.get('tenantId')

    // Idempotent replay: the same clientMessageId from the same author is
    // answered with the stored message, never a second one.
    const replay = await findMessageByClientId(db, caller.userId, clientMessageId)
    if (replay) return replayResponse(c, replay, ref)

    let room = await findRoom(db, ref)
    const subject = await assertAccess(c, caller, ref, room)
    try {
      await assertUploadsReady(db, ref, caller.userId, uploadIds)
    } catch (err) {
      return answerStoreFailure(c, err, ref, caller.userId, clientMessageId, uploadIds)
    }
    if (ref.entityType === 'driver') {
      room ??= await ensureRoom(db, tenantId, ref)
      return postToDriverRoom(c, caller, ref, room.id, subject, clientMessageId, body, uploadIds)
    }

    const cs = await legacyConnectionString(tenantId)
    if (!room) {
      // The first post creates the room — only for an order that exists.
      await assertOrderExists(cs, ref)
      room = await ensureRoom(db, tenantId, ref)
    }

    // Who the move's drivers are right now: they can be mentioned and they
    // are notified. Best effort — a legacy outage never blocks the post.
    const assignedUsers = cs ? await assignedDriverUsers(db, tenantId, cs, orderNumOf(ref)) : []
    const employees = await activeEmployees(db, tenantId)
    const mentionable = new Set([...employees.map((u) => u.id), ...assignedUsers.map((u) => u.id)])
    const mentionedIds = parseMentions(body, mentionable)
    const roomId = room.id

    let created: ChatMessageRow
    let pushIds: string[]
    try {
      ;({ created, pushIds } = await (db as PrismaClient).$transaction(async (tx) => {
        const created = await createMessage(
          tx,
          {
            tenantId,
            roomId,
            authorUserId: caller.userId,
            clientMessageId,
            body,
            mentionedUserIds: mentionedIds,
          },
          uploadIds,
        )
        if (!created) throw uploadUsed()
        await tx.chatRoom.update({
          where: { id: roomId },
          data: { lastMessageAt: created.createdAt, lastMessageId: created.id },
        })
        // The author follows and has read up to their own message; anyone
        // mentioned starts following.
        await upsertMember(tx, tenantId, roomId, caller.userId, {
          set: { following: true, lastReadAt: created.createdAt },
        })
        for (const id of mentionedIds) {
          await upsertMember(tx, tenantId, roomId, id, { set: { following: true } })
        }

        const members = await tx.chatRoomMember.findMany({
          where: { roomId },
          select: {
            userId: true,
            following: true,
            muted: true,
            user: { select: { roleNames: true, status: true } },
          },
        })
        const assignedIds = new Set(assignedUsers.map((u) => u.id))
        // A follower who is no longer assigned to the move (a driver taken off
        // the trip) or is deactivated stops getting pushes.
        const followerIds = members
          .filter(
            (m) =>
              m.following &&
              m.user.status !== 'DEACTIVATED' &&
              (resolveChatScope(m.user.roleNames) === 'employee' || assignedIds.has(m.userId)),
          )
          .map((m) => m.userId)
        const recipients = resolveRecipients({
          authorId: caller.userId,
          followerIds,
          mutedIds: members.filter((m) => m.muted).map((m) => m.userId),
          mentionedIds,
          assignedUserIds: [...assignedIds],
        })
        const authorName = displayName(created.author)
        const pushIds: string[] = []
        for (const recipientUserId of recipients) {
          const pushId = await enqueueChatMessagePush(tx, tenantId, {
            messageId: created.id,
            orderNum: ref.entityId,
            authorName,
            authorUserId: caller.userId,
            recipientUserId,
            mentioned: mentionedIds.includes(recipientUserId),
          })
          if (pushId) pushIds.push(pushId)
        }
        return { created, pushIds }
      }))
    } catch (err) {
      return answerStoreFailure(c, err, ref, caller.userId, clientMessageId, uploadIds)
    }

    if (pushIds.length > 0) await kickPushForwarder()
    return c.json({ data: messageDto(created) }, 201)
  }),
)

async function replayResponse(c: C, m: ChatMessageRow, ref: ChatRoomRef): Promise<Response> {
  const room = await findRoom(c.get('db'), ref)
  if (!room || room.id !== m.roomId) {
    throw new ChatHttpError(
      409,
      'CHAT_CLIENT_ID_REUSED',
      'clientMessageId was already used for a different room',
    )
  }
  return c.json({ data: messageDto(m) }, 200)
}

/**
 * Active, human tenant users with employee scope (D1). TenantUser is NOT in the
 * tenant client's auto-scoped models, so every user query here names tenantId.
 */
async function activeEmployees(db: PrismaClient, tenantId: string) {
  const users = await db.tenantUser.findMany({
    where: { tenantId, isServiceAccount: false, status: { not: 'DEACTIVATED' } },
    select: { id: true, email: true, roleNames: true, crewMember: { select: { name: true } } },
  })
  return users.filter((u) => resolveChatScope(u.roleNames) === 'employee')
}

/** Logins currently assigned to the order as a longhaul or local driver. */
async function assignedDriverUsers(
  db: PrismaClient,
  tenantId: string,
  cs: string,
  orderNum: number,
) {
  const ids = await assignedDriverIds(cs, orderNum)
  if (ids.longhaul.length === 0 && ids.local.length === 0) return []
  return db.tenantUser.findMany({
    where: {
      tenantId,
      isServiceAccount: false,
      status: { not: 'DEACTIVATED' },
      OR: [
        ...(ids.longhaul.length ? [{ longhaulDriverId: { in: ids.longhaul } }] : []),
        ...(ids.local.length ? [{ localDriverEmployeeId: { in: ids.local } }] : []),
      ],
    },
    select: { id: true, email: true, crewMember: { select: { name: true } } },
  })
}

/** Active, human tenant users holding an Operations role (driver-room audience). */
async function activeOperationsUsers(db: PrismaClient, tenantId: string) {
  const users = await db.tenantUser.findMany({
    where: { tenantId, isServiceAccount: false, status: { not: 'DEACTIVATED' } },
    select: { id: true, email: true, roleNames: true, crewMember: { select: { name: true } } },
  })
  return users.filter((u) => hasOperationsRole(u.roleNames))
}

/**
 * Posts in a driver room (plan D4). Audience = Operations users + the subject.
 * The subject is always notified (like an assigned driver); Operations users
 * are notified when they follow or are mentioned. When the DRIVER writes and
 * no Operations user follows the room yet, every Operations user is notified,
 * so a driver's first message isn't silently unread.
 */
async function postToDriverRoom(
  c: C,
  caller: Caller,
  ref: ChatRoomRef,
  roomId: string,
  subject: DriverSubject | null,
  clientMessageId: string,
  body: string,
  uploadIds: readonly string[],
): Promise<Response> {
  const db = c.get('db')
  const tenantId = c.get('tenantId')
  const ops = await activeOperationsUsers(db, tenantId)
  const opsIds = new Set(ops.map((u) => u.id))
  const audience = new Set([...opsIds, ...(subject ? [subject.id] : [])])
  const mentionedIds = parseMentions(body, audience)
  const driverName = subject ? displayName(subject) : ''

  let created: ChatMessageRow
  let pushIds: string[]
  try {
    ;({ created, pushIds } = await (db as PrismaClient).$transaction(async (tx) => {
      const created = await createMessage(
        tx,
        {
          tenantId,
          roomId,
          authorUserId: caller.userId,
          clientMessageId,
          body,
          mentionedUserIds: mentionedIds,
        },
        uploadIds,
      )
      if (!created) throw uploadUsed()
      await tx.chatRoom.update({
        where: { id: roomId },
        data: { lastMessageAt: created.createdAt, lastMessageId: created.id },
      })
      await upsertMember(tx, tenantId, roomId, caller.userId, {
        set: { following: true, lastReadAt: created.createdAt },
      })
      for (const id of mentionedIds) {
        await upsertMember(tx, tenantId, roomId, id, { set: { following: true } })
      }
      const members = await tx.chatRoomMember.findMany({
        where: { roomId },
        select: { userId: true, following: true, muted: true },
      })
      // A follower who has left the audience (lost the role, deactivated) stops getting pushes.
      const followerIds = members
        .filter((m) => m.following && audience.has(m.userId))
        .map((m) => m.userId)
      const opsFollowing = followerIds.some((id) => opsIds.has(id) && id !== caller.userId)
      const fallback = subject && caller.userId === subject.id && !opsFollowing ? [...opsIds] : []
      const recipients = resolveRecipients({
        authorId: caller.userId,
        followerIds: [...followerIds, ...fallback],
        mutedIds: members.filter((m) => m.muted).map((m) => m.userId),
        mentionedIds,
        assignedUserIds: subject ? [subject.id] : [],
      })
      const authorName = displayName(created.author)
      const pushIds: string[] = []
      for (const recipientUserId of recipients) {
        const pushId = await enqueueDriverChatMessagePush(tx, tenantId, {
          messageId: created.id,
          driverUserId: ref.entityId,
          driverName,
          authorName,
          authorUserId: caller.userId,
          recipientUserId,
          recipientIsDriver: recipientUserId === subject?.id,
          mentioned: mentionedIds.includes(recipientUserId),
          alertOffice: fallback.includes(recipientUserId),
        })
        if (pushId) pushIds.push(pushId)
      }
      return { created, pushIds }
    }))
  } catch (err) {
    return answerStoreFailure(c, err, ref, caller.userId, clientMessageId, uploadIds)
  }
  if (pushIds.length > 0) await kickPushForwarder()
  return c.json({ data: messageDto(created) }, 201)
}

// GET /drivers — Operations only: the mapped, active driver logins a driver
// room can be opened for (the web "New driver chat" picker).
chatHandler.get('/drivers', requirePermission(Actions.ReadChat), (c) =>
  guarded(c, async () => {
    const caller = await resolveCaller(c)
    if (!caller.isOperations) {
      throw new ChatHttpError(403, 'CHAT_FORBIDDEN', 'Driver chats are for Operations users')
    }
    const users = await c.get('db').tenantUser.findMany({
      where: {
        tenantId: c.get('tenantId'),
        isServiceAccount: false,
        status: { not: 'DEACTIVATED' },
        OR: [{ longhaulDriverId: { not: null } }, { localDriverEmployeeId: { not: null } }],
      },
      select: SUBJECT_SELECT,
    })
    const data = users
      .filter((u) => resolveChatScope(u.roleNames) === 'driver' && isMappedDriver(u))
      .map((u) => ({
        userId: u.id,
        name: displayName(u),
        longhaulDriverId: u.longhaulDriverId,
        localDriverEmployeeId: u.localDriverEmployeeId,
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
    return c.json({ data })
  }),
)

// DELETE /messages/:id — soft-delete your own message and its files (tenant_admin: any).
chatHandler.delete('/messages/:id', requirePermission(Actions.PostChat), (c) =>
  guarded(c, async () => {
    const caller = await resolveCaller(c)
    const db = c.get('db')
    const m = await findMessage(db, c.req.param('id') ?? '')
    if (!m) throw new ChatHttpError(404, 'NOT_FOUND', 'Message not found')
    const isAdmin = (c.get('principal')?.roleNames ?? []).includes('tenant_admin')
    if (m.authorUserId !== caller.userId && !isAdmin) {
      throw new ChatHttpError(403, 'CHAT_FORBIDDEN', 'You can only delete your own messages')
    }
    if (!m.deletedAt) {
      await (db as PrismaClient).$transaction((tx) => softDeleteMessage(tx, m.id))
    }
    const updated = await findMessage(db, m.id)
    return c.json({ data: messageDto(updated!) })
  }),
)

const AttachmentVariant = z.enum(['thumb', 'web', 'original']).default('original')

// GET /attachments/:id/url?variant=thumb|web|original — a short-lived URL for one
// file. Unlike the documents routes, a preview that isn't there is `url: null`
// (never the original), with whether asking again can help.
chatHandler.get('/attachments/:id/url', requirePermission(Actions.ReadChat), (c) =>
  guarded(c, async () => {
    const parsed = AttachmentVariant.safeParse(c.req.query('variant'))
    if (!parsed.success) {
      throw new ChatHttpError(400, 'VALIDATION_ERROR', 'variant is thumb, web or original')
    }
    const variant = parsed.data
    const caller = await resolveCaller(c)
    const db = c.get('db')
    const found = await findAttachment(db, c.req.param('id') ?? '')
    if (!found) throw new ChatHttpError(404, 'NOT_FOUND', 'File not found')
    const { message, document } = found
    const ref: ChatRoomRef = {
      entityType: message.room.entityType as ChatEntityType,
      entityId: message.room.entityId,
    }
    await assertAccess(c, caller, ref, message.room)
    if (message.deletedAt || document.status !== 'ACTIVE') {
      throw new ChatHttpError(404, 'NOT_FOUND', 'File not found')
    }

    const expiresInSeconds = DOWNLOAD_URL_TTL_SECONDS
    if (variant === 'original') {
      const url = await presignDownload(document.s3Key, { downloadFilename: document.filename })
      return c.json({ data: { url, variant, expiresInSeconds } })
    }
    const made = await findVariantWithLocation(
      db,
      document.id,
      variant === 'thumb' ? 'THUMB' : 'WEB',
    )
    if (made?.variant.status === 'READY' && made.s3Key) {
      const url = await presignDownload(made.s3Key)
      return c.json({ data: { url, variant, expiresInSeconds } })
    }
    // No row yet means the converter hasn't started, not that it failed.
    const pending =
      made?.variant.status !== 'FAILED' &&
      chatAttachmentHasPreview(document.mimeType) &&
      Date.now() - message.createdAt.getTime() < PREVIEW_WAIT_MS
    const variantStatus = pending ? ('pending' as const) : ('unavailable' as const)
    return c.json({ data: { url: null, variant, variantStatus, expiresInSeconds } })
  }),
)

const ReadBody = z.object({ at: z.string().datetime({ offset: true }).optional() })

// POST /rooms/:entityType/:entityId/read { at? } — advance my read cursor.
chatHandler.post(`${ROOM}/read`, requirePermission(Actions.ReadChat), (c) =>
  guarded(c, async () => {
    const ref = parseRef(c)
    const parsed = ReadBody.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success)
      throw new ChatHttpError(400, 'VALIDATION_ERROR', 'at must be an ISO timestamp')
    const caller = await resolveCaller(c)
    const db = c.get('db')
    const room = await findRoom(db, ref)
    await assertAccess(c, caller, ref, room)
    if (!room) return c.json({ data: { lastReadAt: null } })

    const now = new Date()
    const requested = parsed.data.at ? new Date(parsed.data.at) : now
    const target = requested > now ? now : requested
    const member = await findMember(db, room.id, caller.userId)
    // The cursor only moves forward.
    const lastReadAt = member?.lastReadAt && member.lastReadAt > target ? member.lastReadAt : target
    await upsertMember(db, c.get('tenantId'), room.id, caller.userId, {
      create: { following: caller.scope === 'driver' },
      set: { lastReadAt },
    })
    return c.json({ data: { lastReadAt: lastReadAt.toISOString() } })
  }),
)

const MembershipBody = z
  .object({ following: z.boolean().optional(), muted: z.boolean().optional() })
  .refine((b) => b.following !== undefined || b.muted !== undefined, {
    message: 'Pass following and/or muted',
  })

// PUT /rooms/:entityType/:entityId/membership { following?, muted? }
chatHandler.put(`${ROOM}/membership`, requirePermission(Actions.ReadChat), (c) =>
  guarded(c, async () => {
    const ref = parseRef(c)
    const parsed = MembershipBody.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      throw new ChatHttpError(400, 'VALIDATION_ERROR', 'Pass following and/or muted (booleans)')
    }
    const caller = await resolveCaller(c)
    const db = c.get('db')
    const tenantId = c.get('tenantId')
    let room = await findRoom(db, ref)
    await assertAccess(c, caller, ref, room)
    if (!room && ref.entityType === 'driver') {
      // assertAccess has checked the driver qualifies.
      room = await ensureRoom(db, tenantId, ref)
    }
    if (!room) {
      const cs = await legacyConnectionString(tenantId)
      if (!cs || !(await orderExists(cs, orderNumOf(ref)))) {
        throw new ChatHttpError(404, 'ORDER_NOT_FOUND', `Order ${ref.entityId} not found`)
      }
      room = await ensureRoom(db, tenantId, ref)
    }
    const set: Prisma.ChatRoomMemberUncheckedUpdateInput = {}
    if (parsed.data.following !== undefined) set.following = parsed.data.following
    if (parsed.data.muted !== undefined) set.muted = parsed.data.muted
    const member = await upsertMember(db, tenantId, room.id, caller.userId, { set })
    return c.json({ data: { following: member.following, muted: member.muted } })
  }),
)

// GET /rooms/:entityType/:entityId/mentionable — @-autocomplete candidates.
chatHandler.get(`${ROOM}/mentionable`, requirePermission(Actions.ReadChat), (c) =>
  guarded(c, async () => {
    const ref = parseRef(c)
    const caller = await resolveCaller(c)
    const db = c.get('db')
    const subject = await assertAccess(c, caller, ref, await findRoom(db, ref))
    const tenantId = c.get('tenantId')
    if (ref.entityType === 'driver') {
      const ops = await activeOperationsUsers(db, tenantId)
      const data: Array<{ userId: string; name: string; kind: 'employee' | 'driver' }> = ops
        .filter((u) => u.id !== subject?.id)
        .map((u) => ({ userId: u.id, name: displayName(u), kind: 'employee' as const }))
      if (subject) data.push({ userId: subject.id, name: displayName(subject), kind: 'driver' })
      data.sort((a, b) => a.name.localeCompare(b.name))
      return c.json({ data })
    }
    const cs = await legacyConnectionString(tenantId)
    const [employees, drivers] = await Promise.all([
      activeEmployees(db, tenantId),
      cs ? assignedDriverUsers(db, tenantId, cs, orderNumOf(ref)) : Promise.resolve([]),
    ])
    const seen = new Set<string>()
    const data: Array<{ userId: string; name: string; kind: 'employee' | 'driver' }> = []
    for (const u of drivers) {
      seen.add(u.id)
      data.push({ userId: u.id, name: displayName(u), kind: 'driver' })
    }
    for (const u of employees) {
      if (!seen.has(u.id)) data.push({ userId: u.id, name: displayName(u), kind: 'employee' })
    }
    data.sort((a, b) => a.name.localeCompare(b.name))
    return c.json({ data })
  }),
)

/** `?types=shipment,driver` → room kinds; default shipment (see file header). */
function parseInboxTypes(raw: string | undefined): ChatEntityType[] | null {
  const list = (raw ?? 'shipment').split(',').map((t) => t.trim())
  if (list.some((t) => !(CHAT_ENTITY_TYPES as readonly string[]).includes(t))) return null
  return [...new Set(list)] as ChatEntityType[]
}

const InboxQuery = z.object({
  filter: z.enum(['following', 'all']).optional(),
  types: z.string().optional(),
})

// GET /inbox?filter=following|all&types=shipment,driver — my conversations,
// newest activity first. `all` (employees only) lists every room with a
// message that the caller may see — driver rooms only for Operations users.
// Drivers always get the rooms they follow, re-checked against their current
// assignments, plus their own driver room once it exists.
chatHandler.get('/inbox', requirePermission(Actions.ReadChat), (c) =>
  guarded(c, async () => {
    const q = InboxQuery.safeParse(c.req.query())
    const requested = q.success ? parseInboxTypes(q.data.types) : null
    if (!q.success || !requested) {
      throw new ChatHttpError(
        400,
        'VALIDATION_ERROR',
        'filter is following or all; types is a comma list of shipment, driver',
      )
    }
    const caller = await resolveCaller(c)
    const db = c.get('db')
    const all = q.data.filter === 'all' && caller.scope === 'employee'
    const types = requested.filter(
      (t) => t !== 'driver' || caller.scope === 'driver' || caller.isOperations,
    )
    if (types.length === 0) return c.json({ data: [] })

    let rooms = all
      ? await db.chatRoom.findMany({
          where: { lastMessageAt: { not: null }, entityType: { in: types } },
          orderBy: { lastMessageAt: 'desc' },
          take: INBOX_LIMIT,
        })
      : (
          await db.chatRoomMember.findMany({
            where: { userId: caller.userId, following: true, room: { entityType: { in: types } } },
            include: { room: true },
            orderBy: { room: { lastMessageAt: { sort: 'desc', nulls: 'last' } } },
            take: INBOX_LIMIT,
          })
        ).map((m) => m.room)

    // A driver's own room shows even before they follow it (Ops wrote first).
    if (caller.scope === 'driver' && types.includes('driver')) {
      const own = await findRoom(db, { entityType: 'driver', entityId: caller.userId })
      if (own && !rooms.some((r) => r.id === own.id)) {
        rooms = [...rooms, own].sort(
          (a, b) => (b.lastMessageAt?.getTime() ?? 0) - (a.lastMessageAt?.getTime() ?? 0),
        )
      }
    }
    // A follow row outlives a lost Operations role: never list what can't be opened.
    rooms = rooms.filter((r) => r.entityType !== 'driver' || canListDriverRoom(caller, r.entityId))

    const members = new Map(
      (
        await db.chatRoomMember.findMany({
          where: { userId: caller.userId, roomId: { in: rooms.map((r) => r.id) } },
        })
      ).map((m) => [m.roomId, m]),
    )

    const visible =
      caller.scope === 'driver' ? await driverVisibleRooms(c, caller, rooms, members) : rooms

    const [counts, lastMessages] = await Promise.all([
      unreadCountsByRoom(
        db,
        caller.userId,
        visible.map((r) => ({ roomId: r.id, lastReadAt: members.get(r.id)?.lastReadAt ?? null })),
      ),
      db.chatMessage.findMany({
        where: { id: { in: visible.map((r) => r.lastMessageId).filter((x): x is string => !!x) } },
        include: MESSAGE_INCLUDE,
      }),
    ])
    const lastById = new Map(lastMessages.map((m) => [m.id, m]))

    return c.json({
      data: visible.map((r) => {
        const member = members.get(r.id)
        const last = r.lastMessageId ? lastById.get(r.lastMessageId) : undefined
        const count = counts.get(r.id) ?? { unread: 0, mentions: 0 }
        return {
          room: roomDto(
            { entityType: r.entityType as ChatRoomRef['entityType'], entityId: r.entityId },
            r,
          ),
          lastMessage: last
            ? {
                id: last.id,
                authorName: displayName(last.author),
                preview: messageText(last)?.slice(0, PREVIEW_CHARS) ?? null,
                createdAt: last.createdAt.toISOString(),
              }
            : null,
          unreadCount: count.unread,
          unreadMentionCount: count.mentions,
          following: member?.following ?? false,
          muted: member?.muted ?? false,
        }
      }),
    })
  }),
)

const SummariesQuery = z.object({
  entityType: z.string(),
  ids: z.string().min(1),
})

// GET /summaries?entityType=shipment&ids=1,2,3 — header details (shipper,
// origin → destination, dates) for the chat page's list and room header, in one
// legacy round trip. Not on any poll path: clients cache it per order. A driver
// gets only the orders they can read; the rest are simply absent.
chatHandler.get('/summaries', requirePermission(Actions.ReadChat), (c) =>
  guarded(c, async () => {
    const q = SummariesQuery.safeParse(c.req.query())
    if (!q.success) {
      throw new ChatHttpError(400, 'VALIDATION_ERROR', 'Pass entityType and ids (comma-separated)')
    }
    const raw = q.data.ids.split(',').map((s) => s.trim())
    if (raw.length > SUMMARY_LIMIT) {
      throw new ChatHttpError(400, 'VALIDATION_ERROR', `At most ${SUMMARY_LIMIT} ids`)
    }
    const refs = raw.map((id) => {
      try {
        return parseChatRoomRef(q.data.entityType, id)
      } catch (err) {
        if (err instanceof DomainError) throw new ChatHttpError(400, err.code, err.message)
        throw err
      }
    })
    const caller = await resolveCaller(c)
    if (q.data.entityType === 'driver') {
      // Names only, from our own database. Ids the caller can't see are absent.
      const ids = [...new Set(refs.map((r) => r.entityId))].filter(
        (id) => driverRoomAccess(caller, id) !== null,
      )
      const users = ids.length
        ? await c.get('db').tenantUser.findMany({
            where: { tenantId: c.get('tenantId'), id: { in: ids } },
            select: SUBJECT_SELECT,
          })
        : []
      return c.json({
        // Driver logins only: an Operations caller passes any id, and this
        // must not resolve an employee's name by id.
        data: users
          .filter((u) => resolveChatScope(u.roleNames) === 'driver')
          .map((u) => ({
            userId: u.id,
            name: displayName(u),
            longhaulDriverId: u.longhaulDriverId,
            localDriverEmployeeId: u.localDriverEmployeeId,
          })),
      })
    }
    const cs = await legacyConnectionString(c.get('tenantId'))
    if (!cs) {
      throw new ChatHttpError(422, 'MSSQL_NOT_CONFIGURED', 'No legacy database is configured')
    }
    const orderNums = [...new Set(refs.map(orderNumOf))]
    try {
      const data = await orderSummaries(cs, orderNums, caller.scope === 'driver' ? caller : null)
      return c.json({ data })
    } catch (err) {
      logger.warn('chat summaries read failed', { error: String(err) })
      throw new ChatHttpError(503, 'LEGACY_UNAVAILABLE', 'Move details are unavailable right now')
    }
  }),
)

/**
 * The rooms a driver may still see. Fresh `accessCheckedAt` stamps are trusted;
 * the rest are re-checked in ONE legacy query and re-stamped when they pass.
 */
async function driverVisibleRooms<R extends { id: string; entityType: string; entityId: string }>(
  c: C,
  caller: Extract<Caller, { scope: 'driver' }>,
  rooms: R[],
  members: Map<string, { accessCheckedAt: Date | null }>,
): Promise<R[]> {
  const now = Date.now()
  const fresh = (r: R) => {
    const at = members.get(r.id)?.accessCheckedAt
    return !!at && now - at.getTime() < ACCESS_CACHE_MS
  }
  // Driver rooms were already filtered by canListDriverRoom: no legacy check.
  const isDriverRoom = (r: R) => r.entityType === 'driver'
  const stale = rooms.filter((r) => !fresh(r) && r.entityType === 'shipment')
  let passed = new Set<number>()
  if (stale.length > 0) {
    const cs = await legacyConnectionString(c.get('tenantId'))
    if (cs) {
      passed = await driverReadableOrders(
        cs,
        stale.map((r) => Number(r.entityId)),
        caller,
      )
    }
    const stamp = stale.filter((r) => passed.has(Number(r.entityId))).map((r) => r.id)
    if (stamp.length > 0) {
      await c.get('db').chatRoomMember.updateMany({
        where: { userId: caller.userId, roomId: { in: stamp } },
        data: { accessCheckedAt: new Date(now) },
      })
    }
  }
  return rooms.filter((r) => isDriverRoom(r) || fresh(r) || passed.has(Number(r.entityId)))
}
