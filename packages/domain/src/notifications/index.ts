// ---------------------------------------------------------------------------
// Notifications — the Activity feed's type registry (task queue plan, TQ-D1).
//
// Activity is a feed with one row per recipient; push is one of its channels.
// Every notification has a registered type, and each type carries a label (for
// the preferences screen) and the channel it uses until the user changes it:
//
//   • push — a feed row AND a push to their phone;
//   • feed — a feed row only;
//   • off  — nothing.
//
// The types that already pushed before Activity existed default to `push`, so
// moving them onto notify() changes nobody's phone.
//
// Plan: plans/todo/task-queue-and-activity-feed.md §3 Phase 2.
// ---------------------------------------------------------------------------

export const NOTIFICATION_CHANNELS = ['push', 'feed', 'off'] as const
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number]

export const NOTIFICATION_TYPES = [
  'trip.assigned',
  'move.assigned',
  'chat.mention',
  'chat.driver_message',
  'staff.message',
  'task.blocked',
  'workflow.message',
  'support.reply',
  'paperwork.received',
  'trip.response_pending',
  'trip.response_decided',
] as const
export type NotificationType = (typeof NOTIFICATION_TYPES)[number]

export interface NotificationTypeInfo {
  label: string
  defaultChannel: NotificationChannel
}

export const NOTIFICATION_TYPE_INFO: Record<NotificationType, NotificationTypeInfo> = {
  'trip.assigned': { label: 'A trip is assigned to you', defaultChannel: 'push' },
  'move.assigned': { label: 'A move is assigned to you', defaultChannel: 'push' },
  'chat.mention': { label: 'Someone @mentions you in a move chat', defaultChannel: 'push' },
  // A driver wrote in their driver room and no Operations user follows it yet
  // (plans/*/driver-chat.md D4). Listed for Operations roles only.
  'chat.driver_message': {
    label: 'A driver writes to dispatch and nobody has picked it up',
    defaultChannel: 'push',
  },
  'staff.message': { label: 'The office sends you a message', defaultChannel: 'push' },
  // Andon: a stopped task should be heard, so this pushes by default. A driver's
  // To Do task, or (task queue 3c) any cloud task a Workflow or user blocks.
  'task.blocked': { label: 'A task is blocked', defaultChannel: 'push' },
  // Tenant Workflows can post often; feed-only until a user opts into push.
  'workflow.message': { label: 'Updates from your company’s automations', defaultChannel: 'feed' },
  // The operator answered the user's own support thread.
  'support.reply': { label: 'Pegasus support replies to you', defaultChannel: 'feed' },
  // The office confirmed a shipment's paperwork that the driver said was submitted.
  'paperwork.received': {
    label: 'The office confirms your paperwork was received',
    defaultChannel: 'push',
  },
  // A driver Accepted or Declined a trip you planned; it waits for your answer
  // (plans/*/driver-trip-accept-decline.md). Listed for Operations roles only.
  'trip.response_pending': {
    label: 'A driver accepts or declines a trip you planned',
    defaultChannel: 'push',
  },
  // The planner approved or rejected the driver's Accept / Decline.
  'trip.response_decided': {
    label: 'Your planner answers your trip accept or decline',
    defaultChannel: 'push',
  },
}

export function isNotificationType(v: unknown): v is NotificationType {
  return typeof v === 'string' && (NOTIFICATION_TYPES as readonly string[]).includes(v)
}

export function isNotificationChannel(v: unknown): v is NotificationChannel {
  return typeof v === 'string' && (NOTIFICATION_CHANNELS as readonly string[]).includes(v)
}

/** The channel a user gets for `type`: their own choice, else the type's default. */
export function effectiveChannel(
  type: NotificationType,
  preference: NotificationChannel | null | undefined,
): NotificationChannel {
  return preference ?? NOTIFICATION_TYPE_INFO[type].defaultChannel
}

/** What a channel writes. */
export function channelWrites(channel: NotificationChannel): { feed: boolean; push: boolean } {
  return { feed: channel !== 'off', push: channel === 'push' }
}
