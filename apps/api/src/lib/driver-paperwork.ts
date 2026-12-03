// ---------------------------------------------------------------------------
// Driver "paperwork submitted" — the legacy read, the site check and the
// response shape (plans/*-driver-paperwork-submitted.md).
//
// Flow: the driver says a shipment's paperwork went to the van line
// (handlers/longhaul-cloud/driver-shipment-paperwork.ts). That creates a
// "Paperwork Submitted" task in MoveManager for the move's financial
// coordinator (`sales.fc_id`), else its dispatcher (`sales.operations_id`).
// When the coordinator completes it in MoveManager, the site writes a
// `Task.Completed` outbox row; the relay publishes it, and
// lambda-integration-event-map turns it into `pegii.task.completed` and calls
// applyPaperworkTaskCompleted (lib/paperwork-received.ts) in the same
// transaction. That marks the submission received and notifies the driver.
//
// There is no polling (Steve, 2026-12-03): a lost event leaves the submission
// `submitted`, and the driver may submit again after 24 hours.
// ---------------------------------------------------------------------------

import type { PaperworkSubmission } from '@prisma/client'
import { paperworkSubmitBlocker, type PaperworkOrderPeople } from '@pegasus/domain'
import { executeSql } from './mssql-executor-client'
import { getPegiiVersionInfo, PegiiCapabilities } from './pegii-capabilities'
import { resolvePegiiOverlayTarget, type PegiiOverlayDb } from './pegii-overlay-target'
import { logger } from './logger'

/** The MoveManager task type (movemanager `ApiTaskTypes.PaperworkSubmitted`). */
export const PAPERWORK_TASK_TYPE = 'Paperwork Submitted'

const ORDER_PEOPLE_SQL =
  'SELECT TOP (1) fc_id, fc_name, operations_id, operations_name FROM sales WHERE order_num = @orderNum'

const textOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null)

/** The order's financial coordinator and dispatcher; null when there is no `sales` row. */
export async function readOrderPeople(
  connectionString: string,
  orderNum: number,
): Promise<PaperworkOrderPeople | null> {
  const { recordset } = await executeSql(connectionString, ORDER_PEOPLE_SQL, {
    params: [{ name: 'orderNum', value: orderNum }],
  })
  const row = recordset[0] as Record<string, unknown> | undefined
  if (!row) return null
  return {
    fcId: row['fc_id'],
    fcName: textOrNull(row['fc_name']),
    operationsId: row['operations_id'],
    operationsName: textOrNull(row['operations_name']),
  }
}

/** How long a failed probe answers "not ready" without asking the site again. */
const FAILED_PROBE_TTL_MS = 60 * 1000
const failedProbes = new Map<string, number>()

/** Test seam. */
export function __resetPaperworkProbeCacheForTests(): void {
  failedProbes.clear()
}

/**
 * Whether the tenant's MoveManager site has the paperwork task type (and the
 * Task.Completed event that ships with it). False on any failure: a site we
 * can't reach can't take the task either, and the app hides the button. A
 * failure is remembered for a minute, so an unreachable site doesn't make every
 * /me/driver wait out the probe's timeout. (Successes are cached by the probe.)
 */
export async function sitePaperworkReady(
  db: PegiiOverlayDb,
  tenantId: string,
  correlationId?: string,
  now: () => number = Date.now,
): Promise<boolean> {
  const failedAt = failedProbes.get(tenantId)
  if (failedAt !== undefined && now() - failedAt < FAILED_PROBE_TTL_MS) return false
  try {
    const target = await resolvePegiiOverlayTarget(db, tenantId)
    if (!target.ok) return false
    const info = await getPegiiVersionInfo(target.target.base, {
      timeoutMs: 3000,
      ...(correlationId ? { correlationId } : {}),
    })
    return (
      info.capabilities.includes(PegiiCapabilities.Tasks) &&
      info.capabilities.includes(PegiiCapabilities.TasksPaperwork)
    )
  } catch (err) {
    failedProbes.set(tenantId, now())
    logger.warn('paperwork: site capability check failed; reporting it unavailable', {
      tenantId,
      error: err instanceof Error ? err.message : String(err),
    })
    return false
  }
}

export interface PaperworkSubmissionResponse {
  id: string
  orderNum: number
  status: 'submitted' | 'received'
  method: string
  note: string | null
  assigneeKind: string | null
  assigneeName: string | null
  submittedAt: string | null
  receivedAt: string | null
  receivedByName: string | null
}

/** The shipment screen's view: the latest finished submission, and whether a new one may be made. */
export interface PaperworkStateResponse {
  submission: PaperworkSubmissionResponse | null
  canSubmit: boolean
}

type SubmissionRow = Pick<
  PaperworkSubmission,
  | 'id'
  | 'orderNum'
  | 'status'
  | 'method'
  | 'note'
  | 'assigneeKind'
  | 'assigneeName'
  | 'createdAt'
  | 'submittedAt'
  | 'receivedAt'
  | 'receivedByName'
>

export function toPaperworkState(latest: SubmissionRow | null, now: Date): PaperworkStateResponse {
  const canSubmit = paperworkSubmitBlocker(latest, now) === null
  // A `pending` row is an unfinished create: the driver hasn't submitted anything yet.
  if (!latest || latest.status === 'pending') return { submission: null, canSubmit }
  return {
    submission: {
      id: latest.id,
      orderNum: latest.orderNum,
      status: latest.status,
      method: latest.method,
      note: latest.note,
      assigneeKind: latest.assigneeKind,
      assigneeName: latest.assigneeName,
      submittedAt: latest.submittedAt?.toISOString() ?? null,
      receivedAt: latest.receivedAt?.toISOString() ?? null,
      receivedByName: latest.receivedByName,
    },
    canSubmit,
  }
}
