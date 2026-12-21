// ---------------------------------------------------------------------------
// Push-notification triggers — the seam between domain events and the outbox.
//
// This is the SINGLE place notification copy + tap-action (deep link) for
// system-initiated pushes lives. Handlers/domain emitters call these helpers
// inside their own transaction so the push enqueue commits atomically with the
// state change that prompted it (true outbox — no dual-write). The actual
// delivery is done later by the scheduled push-forward Lambda.
//
// Content here is intentionally minimal/generic for the infrastructure cut —
// refine titles/bodies/categories/actions without touching the plumbing. The
// `data` block is the deep-link contract the mobile app reads on notification
// tap (see apps/mobile push tap handler): `{ type, ...targetIds }`.
// ---------------------------------------------------------------------------

import type { Prisma } from '@prisma/client'
import { chatPushContent, driverChatPushContent } from '@pegasus/domain'
import { enqueuePush } from '../repositories/push-outbox.repository'
import { notify } from './notify'

export type CrewAssignmentPushInput = {
  moveId: string
  crewMemberId: string
}

/**
 * Enqueues a "you've been assigned to a move" push for the assigned crew member.
 * Idempotent per (move, crew) via the dedupeKey, so re-running the idempotent
 * assignment upsert never produces a duplicate notification. The deep link
 * targets the order detail screen (`/order/[id]`).
 */
export async function enqueueCrewAssignmentPush(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: CrewAssignmentPushInput,
): Promise<void> {
  await notify(tx, tenantId, {
    type: 'move.assigned',
    recipient: { crewMemberId: input.crewMemberId },
    dedupeKey: `move.assigned:${input.moveId}:${input.crewMemberId}`,
    title: 'New assignment',
    body: 'You have been assigned to a move. Tap to view the details.',
    data: { type: 'move.assigned', moveId: input.moveId },
    entityType: 'move',
    entityId: input.moveId,
  })
}

export type TripAssignmentPushInput = {
  /** Legacy TripMaster id — the deep-link target (`/trip/[id]` in the app). */
  tripId: number
  /** v_longhaul_drivers.driver_id of the newly assigned driver. */
  longhaulDriverId: number
}

/**
 * Enqueues a "you've been assigned a trip" push for the driver a longhaul trip
 * was just assigned to (see handlers/longhaul-cloud/trip-save).
 *
 * Longhaul is the system drivers actually work out of, so the target is a
 * legacy `driver_id` rather than a cloud CrewMember. It resolves to a login via
 * `TenantUser.longhaulDriverId` — the same mapping `/api/v1/me/driver` uses to
 * scope My Trips. That mapping is set by a tenant admin and is nullable, so an
 * unmapped driver is a silent no-op (returns false): they can't see the trip in
 * the app either, so there is nothing to notify them about.
 *
 * Dedupe is per (trip, driver): saving the same trip repeatedly — the common
 * case, since every trip edit re-saves the header — can never double-notify.
 * The tradeoff is that reassigning A → B → A won't re-notify A; duplicate
 * suppression is the more valuable half of that trade.
 *
 * Returns whether a row was enqueued, so the caller can log the unmapped case.
 */
export async function enqueueTripAssignmentPush(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: TripAssignmentPushInput,
): Promise<boolean> {
  const user = await tx.tenantUser.findFirst({
    where: {
      tenantId,
      longhaulDriverId: input.longhaulDriverId,
      // A revoked login has no business receiving work, and a service account
      // is not a person holding a phone.
      isServiceAccount: false,
      status: { not: 'DEACTIVATED' },
    },
    select: { id: true },
  })
  if (!user) return false

  await notify(tx, tenantId, {
    type: 'trip.assigned',
    recipient: { userId: user.id },
    dedupeKey: `trip.assigned:${input.tripId}:${input.longhaulDriverId}`,
    title: 'New trip assigned',
    body: 'You have been assigned to a trip. Tap to view the details.',
    data: { type: 'trip.assigned', tripId: input.tripId },
    entityType: 'trip',
    entityId: String(input.tripId),
  })
  return true
}

export type ChatMessagePushInput = {
  messageId: string
  /** The legacy order number — the room, and the deep-link target. */
  orderNum: string
  authorName: string
  recipientUserId: string
  /** The recipient was @mentioned in this message. */
  mentioned: boolean
  /** The message's author — the Activity row's actor on a mention. */
  authorUserId?: string
}

/**
 * Enqueues a "new message on #<order>" push for one recipient of a move chat
 * message. The copy never includes the message text (chatPushContent, D5).
 * Idempotent per (message, recipient). Deep link: the move's chat. Returns the
 * outbox row id (null when none was enqueued) so the caller can deliver it
 * immediately.
 *
 * A MENTION also goes to the recipient's Activity feed (notify(), type
 * `chat.mention`), and follows their channel for that type. Every other
 * message stays push-only: Messages has its own unread count, and a feed row
 * per message would double it.
 */
export async function enqueueChatMessagePush(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: ChatMessagePushInput,
): Promise<string | null> {
  const { title, body } = chatPushContent(input)
  const dedupeKey = `chat.message:${input.messageId}:${input.recipientUserId}`
  const data = { type: 'chat.message', orderNum: input.orderNum, messageId: input.messageId }
  if (input.mentioned) {
    const { pushId } = await notify(tx, tenantId, {
      type: 'chat.mention',
      recipient: { userId: input.recipientUserId },
      dedupeKey,
      title,
      body,
      data,
      actorUserId: input.authorUserId ?? null,
      entityType: 'order',
      entityId: input.orderNum,
      groupKey: `order:${input.orderNum}`,
    })
    return pushId
  }
  return enqueuePush(tx, tenantId, {
    userId: input.recipientUserId,
    dedupeKey,
    payload: { title, body, data },
  })
}

export type DriverChatMessagePushInput = {
  messageId: string
  /** The driver room's subject (its entityId) — the deep-link target. */
  driverUserId: string
  driverName: string
  authorName: string
  recipientUserId: string
  /** The recipient is the room's driver: the copy says "Dispatch". */
  recipientIsDriver: boolean
  mentioned: boolean
  /**
   * The driver wrote and no Operations user follows the room yet: this
   * Operations recipient gets an Activity row (`chat.driver_message`, push by
   * preference) so office users without the app still see it.
   */
  alertOffice?: boolean
  authorUserId?: string
}

/**
 * The driver-room counterpart of enqueueChatMessagePush
 * (plans/completed/eb40b2ae-driver-chat.md D4/D5). Same idempotency and the same
 * `chat.message` type, but the payload carries `roomType: 'driver'` and NO
 * `orderNum`: shipped app builds then fall back to their Messages list instead
 * of opening a bogus order. A mention also goes to the Activity feed.
 */
export async function enqueueDriverChatMessagePush(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: DriverChatMessagePushInput,
): Promise<string | null> {
  const { title, body } = driverChatPushContent(input)
  const dedupeKey = `chat.message:${input.messageId}:${input.recipientUserId}`
  const data = {
    type: 'chat.message',
    roomType: 'driver',
    driverUserId: input.driverUserId,
    messageId: input.messageId,
  }
  if (input.mentioned || input.alertOffice) {
    const { pushId } = await notify(tx, tenantId, {
      type: input.mentioned ? 'chat.mention' : 'chat.driver_message',
      recipient: { userId: input.recipientUserId },
      dedupeKey,
      title,
      body,
      data,
      actorUserId: input.authorUserId ?? null,
      entityType: 'driver',
      entityId: input.driverUserId,
      groupKey: `driver:${input.driverUserId}`,
    })
    return pushId
  }
  return enqueuePush(tx, tenantId, {
    userId: input.recipientUserId,
    dedupeKey,
    payload: { title, body, data },
  })
}
