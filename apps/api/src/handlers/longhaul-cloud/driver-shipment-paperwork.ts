// ---------------------------------------------------------------------------
// Driver "paperwork submitted" —
//   GET  /onprem/longhaul/driver/shipments/:orderNum/paperwork
//   POST /onprem/longhaul/driver/shipments/:orderNum/paperwork
//
// A driver says a shipment's paperwork went to the van line (its portal, email
// or another way). POST creates a "Paperwork Submitted" task in MoveManager for
// the move's financial coordinator (`sales.fc_id`), else its dispatcher
// (`sales.operations_id`), due the driver's today, and emits
// `shipment.paperwork_submitted`. The task's completion comes back as
// `pegii.task.completed` (lib/driver-paperwork applyPaperworkTaskCompleted).
//
//   - off unless the tenant opted in (operations.driverPaperworkSubmit) AND the
//     site advertises pegii.tasks.paperwork.v1;
//   - identity is the caller's own TenantUser; ownership is the shipment
//     screen's rule (lib/longhaul-order-ownership), as for actual weight;
//   - one open submission per order: a new one is refused while the latest is
//     being created or has waited under 24 hours (@pegasus/domain
//     paperworkSubmitBlocker);
//   - `clientKey` is the app's per-tap key: a retry returns the same row, and a
//     row left `pending` by a failed create resumes with the same
//     idempotencyKey, so MoveManager never gets a second task for one tap.
//
// pegII calls act as the driver's own TenantUser: the site's task routes accept
// any cloud-issued token, and the route checks ownership itself.
// ---------------------------------------------------------------------------

import type { Context, Handler } from 'hono'
import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import {
  choosePaperworkAssignees,
  paperworkSubmitBlocker,
  PAPERWORK_METHODS,
  type PaperworkAssignee,
} from '@pegasus/domain'
import type { AppEnv } from '../../types'
import { executeSql, MssqlExecError } from '../../lib/mssql-executor-client'
import { getAppSettings, isDriverPaperworkEnabled } from '../../lib/app-settings'
import { orderScopeForIds } from '../../lib/longhaul-read-scope'
import { driverOwnsOrder } from '../../lib/longhaul-order-ownership'
import { emitDomainEvent } from '../../lib/domain-events'
import {
  PAPERWORK_TASK_TYPE,
  readOrderPeople,
  sitePaperworkReady,
  toPaperworkState,
} from '../../lib/driver-paperwork'
import { resolveTaskGateway } from '../../gateways/task-gateway.factory'
import { buildPegiiCaller } from '../../lib/pegii-request-context'
import { PegiiApiError } from '../../lib/pegii-api-error'
import { driverDay } from '../me-tasks'
import { logger } from '../../lib/logger'

const INT32_MAX = 2_147_483_647
const SHIPMENTS = 'v_longhaul_shipments_v2'

const SubmitBody = z
  .object({
    clientKey: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'expected 8-64 letters, digits, - or _'),
    method: z.enum(PAPERWORK_METHODS),
    note: z.string().trim().max(500).optional(),
    /** The driver's local day: the task is due that day. */
    today: driverDay,
  })
  .strict()

const METHOD_LABEL: Record<(typeof PAPERWORK_METHODS)[number], string> = {
  portal: "the van line's portal",
  email: 'email',
  other: 'another way',
}

type Fail = { status: 400 | 403 | 404 | 409 | 422 | 500 | 502 | 503; code: string; error: string }

const fail = (c: Context<AppEnv>, f: Fail) =>
  c.json({ error: f.error, code: f.code, correlationId: c.get('correlationId') }, f.status)

interface Caller {
  userId: string
  email: string
  longhaulDriverId: number | null
  connectionString: string
}

/** Order number, driver identity, tenant opt-in, legacy DB and ownership — shared by GET and POST. */
async function authorize(
  c: Context<AppEnv>,
): Promise<{ ok: true; orderNum: number; caller: Caller } | { ok: false; fail: Fail }> {
  const rawOrder = c.req.param('orderNum') ?? ''
  const orderNum = /^\d+$/.test(rawOrder) ? Number(rawOrder) : 0
  if (orderNum < 1 || orderNum > INT32_MAX) {
    return {
      ok: false,
      fail: { status: 400, code: 'VALIDATION_ERROR', error: 'Invalid order number' },
    }
  }

  const db = c.get('db')
  const tenantId = c.get('tenantId')
  const userId = c.get('userId')
  const user = userId
    ? await db.tenantUser.findUnique({
        where: { id: userId },
        select: { email: true, longhaulDriverId: true, localDriverEmployeeId: true },
      })
    : null
  const scope = orderScopeForIds(user?.longhaulDriverId, user?.localDriverEmployeeId)
  if (!userId || !user || scope.kind !== 'driver') {
    return {
      ok: false,
      fail: {
        status: 403,
        code: 'DRIVER_NOT_MAPPED',
        error:
          'This login is not linked to a driver. Ask a tenant administrator to set the driver on the Users settings page.',
      },
    }
  }

  if (!isDriverPaperworkEnabled(await getAppSettings(db, tenantId))) {
    return {
      ok: false,
      fail: {
        status: 403,
        code: 'DRIVER_PAPERWORK_DISABLED',
        error: 'Paperwork submission is turned off for your company. Tell the office directly.',
      },
    }
  }
  const tenant = await db.tenant.findUnique({
    where: { id: tenantId },
    select: { mssqlConnectionString: true },
  })
  if (!tenant?.mssqlConnectionString) {
    logger.warn('Tenant has no mssqlConnectionString configured', { tenantId })
    return {
      ok: false,
      fail: {
        status: 422,
        code: 'MSSQL_NOT_CONFIGURED',
        error: 'Legacy database not configured for this tenant',
      },
    }
  }

  const owns = driverOwnsOrder(SHIPMENTS, scope)
  const { recordset: owned } = await executeSql(
    tenant.mssqlConnectionString,
    `SELECT TOP (1) ${SHIPMENTS}.order_num FROM ${SHIPMENTS}` +
      ` WHERE ${SHIPMENTS}.order_num = @orderNum AND ${owns.condition}`,
    { params: [{ name: 'orderNum', value: orderNum }, ...owns.params] },
  )
  if (owned.length === 0) {
    // One answer for "no such order" and "not yours": order numbers are guessable.
    logger.warn('driver paperwork rejected — order not found or not theirs', {
      orderNum,
      longhaulDriverId: scope.longhaulDriverId,
      localDriverEmployeeId: scope.localDriverEmployeeId,
      correlationId: c.get('correlationId'),
    })
    return {
      ok: false,
      fail: {
        status: 403,
        code: 'NOT_YOUR_SHIPMENT',
        error: 'This shipment is not assigned to you',
      },
    }
  }

  return {
    ok: true,
    orderNum,
    caller: {
      userId,
      email: user.email,
      longhaulDriverId: scope.longhaulDriverId,
      connectionString: tenant.mssqlConnectionString,
    },
  }
}

const latestFor = (db: PrismaClient, orderNum: number) =>
  db.paperworkSubmission.findFirst({ where: { orderNum }, orderBy: { createdAt: 'desc' } })

export const getDriverShipmentPaperworkHandler: Handler<AppEnv> = async (c) => {
  try {
    const auth = await authorize(c)
    if (!auth.ok) return fail(c, auth.fail)
    const latest = await latestFor(c.get('db'), auth.orderNum)
    return c.json({ data: toPaperworkState(latest, new Date()) })
  } catch (err) {
    logger.error('driver paperwork read failed', {
      error: err instanceof MssqlExecError ? err.message : String(err),
      correlationId: c.get('correlationId'),
    })
    return fail(c, {
      status: 500,
      code: 'INTERNAL_ERROR',
      error: 'Failed to load paperwork status',
    })
  }
}

export const postDriverShipmentPaperworkHandler: Handler<AppEnv> = async (c) => {
  const correlationId = c.get('correlationId')
  const parsed = SubmitBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return fail(c, {
      status: 400,
      code: 'VALIDATION_ERROR',
      error: parsed.error.issues[0]?.message ?? 'Invalid request',
    })
  }
  const body = parsed.data
  const db = c.get('db')
  const tenantId = c.get('tenantId')

  try {
    const auth = await authorize(c)
    if (!auth.ok) return fail(c, auth.fail)
    const { orderNum, caller } = auth

    // A retried tap: answer the row it made, or resume its unfinished create.
    let row = await db.paperworkSubmission.findFirst({ where: { clientKey: body.clientKey } })
    if (row && (row.orderNum !== orderNum || row.tenantUserId !== caller.userId)) {
      return fail(c, {
        status: 409,
        code: 'CLIENT_KEY_REUSED',
        error: 'This request key was already used for another submission.',
      })
    }
    if (row && row.status !== 'pending') {
      return c.json({ data: toPaperworkState(row, new Date()) })
    }

    if (!row) {
      const now = new Date()
      const latest = await latestFor(db, orderNum)
      const blocker = paperworkSubmitBlocker(latest, now)
      if (blocker !== null) {
        return c.json(
          {
            error:
              blocker === 'WAITING'
                ? 'This paperwork is already waiting for the office to confirm it.'
                : 'This paperwork is already being submitted.',
            code: 'PAPERWORK_ALREADY_SUBMITTED',
            correlationId,
            data: toPaperworkState(latest, now),
          },
          409,
        )
      }
    }

    if (!(await sitePaperworkReady(db, tenantId, correlationId))) {
      return fail(c, {
        status: 503,
        code: 'PAPERWORK_NOT_AVAILABLE',
        error:
          "Your office's MoveManager can't take paperwork submissions yet. Tell the office directly.",
      })
    }

    const people = await readOrderPeople(caller.connectionString, orderNum)
    const assignees = choosePaperworkAssignees(people ?? {})
    if (assignees.length === 0) {
      if (row) await db.paperworkSubmission.delete({ where: { id: row.id } })
      return fail(c, {
        status: 409,
        code: 'NO_PAPERWORK_ASSIGNEE',
        error: 'This order has no financial coordinator or dispatcher. Contact the office.',
      })
    }

    row ??= await db.paperworkSubmission.create({
      data: {
        tenantId,
        orderNum,
        tenantUserId: caller.userId,
        longhaulDriverId: caller.longhaulDriverId,
        clientKey: body.clientKey,
        method: body.method,
        note: body.note && body.note !== '' ? body.note : null,
      },
    })

    const gateway = await resolveTaskGateway(db, tenantId, () =>
      buildPegiiCaller(db, { tenantId, tenantUserId: caller.userId, correlationId }),
    )
    const description = [
      `Driver ${caller.email}${caller.longhaulDriverId !== null ? ` (driver ${caller.longhaulDriverId})` : ''} says the paperwork for order ${orderNum} was submitted through ${METHOD_LABEL[body.method]}.`,
      ...(row.note ? [`Driver's note: ${row.note}`] : []),
      'Mark this task complete once the paperwork is received; the driver is notified.',
    ].join('\n')

    let created: { taskId: string; assignee: PaperworkAssignee } | null = null
    for (const assignee of assignees) {
      try {
        const outcome = await gateway.createTask(String(orderNum), {
          taskType: PAPERWORK_TASK_TYPE,
          title: `Paperwork submitted, order ${orderNum}`,
          description,
          dueDate: body.today,
          assigneeCode: assignee.code,
          idempotencyKey: `paperwork:${row.id}`,
        })
        if (!outcome.found) {
          await db.paperworkSubmission.delete({ where: { id: row.id } })
          return fail(c, { status: 404, code: 'NOT_FOUND', error: 'Shipment not found' })
        }
        created = { taskId: outcome.task.id, assignee }
        break
      } catch (err) {
        // MoveManager doesn't know this code (an ex-employee): try the next person.
        if (err instanceof PegiiApiError && err.upstreamCode === 'UNKNOWN_ASSIGNEE') {
          logger.warn('paperwork assignee rejected by MoveManager; trying the next', {
            orderNum,
            assigneeKind: assignee.kind,
            assigneeCode: assignee.code,
            correlationId,
          })
          continue
        }
        throw err
      }
    }
    if (!created) {
      await db.paperworkSubmission.delete({ where: { id: row.id } })
      return fail(c, {
        status: 409,
        code: 'NO_PAPERWORK_ASSIGNEE',
        error: 'This order has no financial coordinator or dispatcher. Contact the office.',
      })
    }

    const { taskId, assignee } = created
    const submitted = await db.$transaction(async (tx) => {
      const updated = await tx.paperworkSubmission.update({
        where: { id: row.id },
        data: {
          status: 'submitted',
          legacyTaskId: taskId,
          assigneeCode: assignee.code,
          assigneeKind: assignee.kind,
          assigneeName: assignee.name,
          submittedAt: new Date(),
        },
      })
      await emitDomainEvent(tx, {
        tenantId,
        eventType: 'shipment.paperwork_submitted',
        payload: {
          orderNum,
          submissionId: updated.id,
          method: updated.method,
          note: updated.note,
          driverId: caller.longhaulDriverId,
          assigneeKind: assignee.kind,
          assigneeCode: assignee.code,
          taskId,
        },
      })
      return updated
    })
    logger.info('driver paperwork submitted', {
      orderNum,
      submissionId: submitted.id,
      taskId,
      assigneeKind: assignee.kind,
      correlationId,
    })
    return c.json({ data: toPaperworkState(submitted, new Date()) }, 201)
  } catch (err) {
    const detail =
      err instanceof MssqlExecError || err instanceof PegiiApiError ? err.message : String(err)
    logger.error('driver paperwork submit failed', { error: detail, correlationId })
    if (err instanceof PegiiApiError) {
      // The row (if any) stays `pending`: the app retries with the same clientKey.
      return fail(c, {
        status: 502,
        code: 'PAPERWORK_TASK_FAILED',
        error: "Couldn't reach your office's MoveManager. Try again.",
      })
    }
    return fail(c, { status: 500, code: 'INTERNAL_ERROR', error: 'Failed to submit paperwork' })
  }
}
