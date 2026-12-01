// ---------------------------------------------------------------------------
// Blocking a cloud task (andon, TQ-D2; task queue Phase 3c-1): who hears about
// it, and the Activity rows that tell them.
//
// The task's assignee hears first. A task with no assignee goes to its owning
// role: for `operations` (the move's dispatcher, unresolved here) that is the
// operations roles, as for a blocked driver task (handlers/me-tasks.ts); for any
// other role, the users holding it. A role nobody else holds falls back to the
// operations roles: a stopped task must reach someone. The person who blocked
// it never hears about their own block. TenantUser is not auto-scoped, so every
// query binds tenantId.
// ---------------------------------------------------------------------------

import type { Prisma, PrismaClient } from '@prisma/client'
import type { TaskRecord } from '../gateways/task.gateway'
import { OPERATIONS_TASK_ROLE } from './task-routing'
import { hasOperationsRole } from './longhaul-read-scope'
import { notify } from './notify'

export type BlockedTaskRecipients = {
  userIds: string[]
  via: 'assignee' | 'operations-roles' | 'owning-role' | 'operations-fallback'
}

export async function blockedCloudTaskRecipients(
  db: PrismaClient,
  tenantId: string,
  task: TaskRecord,
  actorUserId: string | null,
): Promise<BlockedTaskRecipients> {
  if (task.assigneeUserId && task.assigneeUserId !== actorUserId) {
    return { userIds: [task.assigneeUserId], via: 'assignee' }
  }
  const users = await db.tenantUser.findMany({
    where: {
      tenantId,
      status: { not: 'DEACTIVATED' },
      isServiceAccount: false,
      ...(actorUserId ? { id: { not: actorUserId } } : {}),
    },
    select: { id: true, roleNames: true },
  })
  if (task.role === OPERATIONS_TASK_ROLE || task.role === null) {
    return {
      userIds: users.filter((u) => hasOperationsRole(u.roleNames)).map((u) => u.id),
      via: 'operations-roles',
    }
  }
  const role = task.role
  const holders = users.filter((u) => u.roleNames.includes(role)).map((u) => u.id)
  if (holders.length > 0) return { userIds: holders, via: 'owning-role' }
  return {
    userIds: users.filter((u) => hasOperationsRole(u.roleNames)).map((u) => u.id),
    via: 'operations-fallback',
  }
}

/** One `task.blocked` Activity row (and push, by preference) per recipient. */
export async function notifyCloudTaskBlocked(
  tx: Prisma.TransactionClient,
  tenantId: string,
  task: TaskRecord,
  reason: string,
  recipients: string[],
  actorUserId: string | null,
): Promise<{ notified: number; pushed: number }> {
  let notified = 0
  let pushed = 0
  const blockedAt = task.blockedAt ?? new Date().toISOString()
  for (const recipientUserId of recipients) {
    const r = await notify(tx, tenantId, {
      type: 'task.blocked',
      recipient: { userId: recipientUserId },
      title: `A task is blocked on #${task.orderId}`,
      body: `${task.title}: ${reason}`,
      data: { type: 'task.blocked', orderNum: task.orderId, taskId: task.id },
      actorUserId,
      entityType: 'order',
      entityId: task.orderId,
      groupKey: `order:${task.orderId}`,
      dedupeKey: `task.blocked:${task.id}:${blockedAt}:${recipientUserId}`,
    })
    if (r.notificationId || r.pushId) notified += 1
    if (r.pushId) pushed += 1
  }
  return { notified, pushed }
}
