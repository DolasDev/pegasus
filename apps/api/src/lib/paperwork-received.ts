// ---------------------------------------------------------------------------
// pegii.task.completed → a driver's paperwork submission is received.
//
// Called by lambda-integration-event-map inside its claim transaction, so a
// redelivered event can neither skip nor repeat it. Kept apart from
// lib/driver-paperwork (legacy SQL, site probe) so that Lambda's bundle stays
// small. Flow: lib/driver-paperwork.ts.
// ---------------------------------------------------------------------------

import type { Prisma } from '@prisma/client'
import { toSalesmanCode } from '@pegasus/domain'
import { notify } from './notify'
import { logger } from './logger'

const str = (v: unknown): string | null => {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t === '' ? null : t
}

/**
 * Mark the submission whose MoveManager task completed as received, and tell
 * the driver. `tx` is the root client's transaction, so every query names
 * tenantId. A task Pegasus created for anything else matches no submission.
 */
export async function applyPaperworkTaskCompleted(
  tx: Prisma.TransactionClient,
  tenantId: string,
  payload: Record<string, unknown>,
): Promise<'received' | 'no-match'> {
  const rawTaskId = payload['taskId']
  const taskId =
    typeof rawTaskId === 'number' || typeof rawTaskId === 'string' ? String(rawTaskId).trim() : ''
  if (taskId === '') return 'no-match'

  const row = await tx.paperworkSubmission.findFirst({
    where: { tenantId, legacyTaskId: taskId, status: 'submitted' },
    select: { id: true, orderNum: true, tenantUserId: true },
  })
  if (!row) return 'no-match'

  const completedAt =
    typeof payload['completedAt'] === 'string' ? new Date(payload['completedAt']) : null
  const receivedAt = completedAt && !Number.isNaN(completedAt.getTime()) ? completedAt : new Date()
  const receivedByName = str(payload['completedByName'])
  const claimed = await tx.paperworkSubmission.updateMany({
    where: { id: row.id, tenantId, status: 'submitted' },
    data: {
      status: 'received',
      receivedAt,
      receivedByCode: toSalesmanCode(payload['completedByCode']),
      receivedByName,
    },
  })
  if (claimed.count === 0) return 'no-match'

  await notify(tx, tenantId, {
    type: 'paperwork.received',
    recipient: { userId: row.tenantUserId },
    title: 'Paperwork received',
    body: `${receivedByName ?? 'The office'} confirmed the paperwork for order ${row.orderNum}.`,
    data: { type: 'paperwork.received', orderNum: row.orderNum },
    entityType: 'order',
    entityId: String(row.orderNum),
    dedupeKey: `paperwork.received:${row.id}`,
  })
  logger.info('paperwork submission received', {
    tenantId,
    submissionId: row.id,
    orderNum: row.orderNum,
    taskId,
  })
  return 'received'
}
