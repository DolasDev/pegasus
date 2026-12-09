// ---------------------------------------------------------------------------
// Driver order memos —
//   GET  /onprem/longhaul/driver/shipments/:orderNum/memos
//   POST /onprem/longhaul/driver/shipments/:orderNum/memos
//
// A driver writes a MoveManager order memo to one of the order's three
// coordinators (ops / customer service / finance), and sees the memos drivers
// sent on that order. Only drivers' memos are listed (DriverMemo rows): the
// order's other memos (billing, claims, internal notes) are never shown.
//
//   - off unless the tenant opted in (operations.driverMemos) AND the site
//     advertises pegii.memos.v1;
//   - identity is the caller's own TenantUser; ownership is the shipment
//     screen's rule (lib/longhaul-order-ownership), as for paperwork;
//   - the app names a recipient ROLE; the person is resolved from `sales` here,
//     so a client never chooses a salesman code;
//   - the subject is "DRIVER MEMO - <driver name>": a driver has no MoveManager
//     employee code, so the site signs the memo PEGASUS;
//   - `clientKey` is the app's per-compose key: a retry returns the same row,
//     and a row left `pending` resumes with the same idempotencyKey, so
//     MoveManager never gets two memos for one send.
// ---------------------------------------------------------------------------

import type { Context, Handler } from 'hono'
import { z } from 'zod'
import {
  DRIVER_MEMO_RECIPIENTS,
  DRIVER_MEMO_RECIPIENT_LABELS,
  DRIVER_MEMO_TEXT_MAX,
  driverMemoSubject,
  driverMemoTextBlocker,
  memoRecipientsFromOrder,
  resolveMemoRecipient,
  type DriverMemoTextBlocker,
} from '@pegasus/domain'
import type { AppEnv } from '../../types'
import { executeSql, MssqlExecError } from '../../lib/mssql-executor-client'
import { getAppSettings, isDriverMemosEnabled } from '../../lib/app-settings'
import { orderScopeForIds } from '../../lib/longhaul-read-scope'
import { driverOwnsOrder } from '../../lib/longhaul-order-ownership'
import {
  DRIVER_MEMO_LIST_LIMIT,
  DRIVER_MEMO_PENDING_STALE_MS,
  cachedMemoTypes,
  readDriverName,
  readMemoStatuses,
  readOrderCoordinators,
  siteMemosReady,
  toDriverMemoResponse,
} from '../../lib/driver-memos'
import { resolveMemoGateway } from '../../gateways/memo-gateway.factory'
import type { MemoGateway } from '../../gateways/memo.gateway'
import { buildPegiiCaller } from '../../lib/pegii-request-context'
import { PegiiApiError } from '../../lib/pegii-api-error'
import { logger } from '../../lib/logger'

const INT32_MAX = 2_147_483_647
const SHIPMENTS = 'v_longhaul_shipments_v2'

const SendBody = z
  .object({
    clientKey: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'expected 8-64 letters, digits, - or _'),
    recipient: z.enum(DRIVER_MEMO_RECIPIENTS),
    memoType: z.number().int().min(1).max(7),
    // Checked again after trimming (driverMemoTextBlocker); this bounds the raw body.
    text: z.string().max(DRIVER_MEMO_TEXT_MAX * 2),
  })
  .strict()

type Fail = { status: 400 | 403 | 404 | 409 | 422 | 500 | 502 | 503; code: string; error: string }

const fail = (c: Context<AppEnv>, f: Fail) =>
  c.json({ error: f.error, code: f.code, correlationId: c.get('correlationId') }, f.status)

const TEXT_BLOCKER_FAIL: Record<DriverMemoTextBlocker, Fail> = {
  EMPTY: { status: 422, code: 'MEMO_TEXT_EMPTY', error: 'Write a message first.' },
  TOO_LONG: {
    status: 422,
    code: 'MEMO_TEXT_TOO_LONG',
    error: `A memo can be at most ${DRIVER_MEMO_TEXT_MAX} characters.`,
  },
  CONTAINS_REJECTED: {
    status: 422,
    code: 'MEMO_TEXT_TRIGGERS_REJECTION',
    error: 'MoveManager won\'t accept a memo containing the word "rejected". Please reword it.',
  },
}

/** A site refusal (its 4xx), as the driver should read it. */
function siteRefusal(code: string | undefined): Fail {
  switch (code) {
    case 'MEMO_TEXT_TRIGGERS_REJECTION':
      return TEXT_BLOCKER_FAIL.CONTAINS_REJECTED
    case 'UNKNOWN_PERSON':
      return {
        status: 422,
        code: 'RECIPIENT_NOT_IN_MOVEMANAGER',
        error: "That coordinator isn't in MoveManager any more. Contact the office.",
      }
    case 'INVALID_MEMO_TYPE':
      return { status: 422, code: 'INVALID_MEMO_TYPE', error: 'Pick a memo type from the list.' }
    default:
      return {
        status: 422,
        code: 'MEMO_REFUSED',
        error: 'MoveManager refused this memo. Contact the office.',
      }
  }
}

interface Caller {
  userId: string
  email: string
  longhaulDriverId: number | null
  localDriverEmployeeId: number | null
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

  if (!isDriverMemosEnabled(await getAppSettings(db, tenantId))) {
    return {
      ok: false,
      fail: {
        status: 403,
        code: 'DRIVER_MEMOS_DISABLED',
        error: 'Memos from the app are turned off for your company. Contact the office directly.',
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
    logger.warn('driver memos rejected — order not found or not theirs', {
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
      localDriverEmployeeId: scope.localDriverEmployeeId,
      connectionString: tenant.mssqlConnectionString,
    },
  }
}

function memoGatewayFor(c: Context<AppEnv>, userId: string): Promise<MemoGateway> {
  const db = c.get('db')
  const tenantId = c.get('tenantId')
  return resolveMemoGateway(db, tenantId, () =>
    buildPegiiCaller(db, { tenantId, tenantUserId: userId, correlationId: c.get('correlationId') }),
  )
}

export const getDriverShipmentMemosHandler: Handler<AppEnv> = async (c) => {
  const correlationId = c.get('correlationId')
  const db = c.get('db')
  const tenantId = c.get('tenantId')
  try {
    const auth = await authorize(c)
    if (!auth.ok) return fail(c, auth.fail)
    const { orderNum, caller } = auth

    // Sent memos (any driver's), plus the caller's own recent unfinished sends.
    // Failed rows stay for audit but aren't listed: the app showed the refusal
    // at send. An abandoned pending row drops off after DRIVER_MEMO_PENDING_STALE_MS.
    const rows = await db.driverMemo.findMany({
      where: {
        orderNum,
        OR: [
          { status: 'sent' },
          {
            status: 'pending',
            tenantUserId: caller.userId,
            createdAt: { gt: new Date(Date.now() - DRIVER_MEMO_PENDING_STALE_MS) },
          },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: DRIVER_MEMO_LIST_LIMIT,
    })

    const legacyIds = rows.flatMap((r) => (r.legacyMemoId !== null ? [r.legacyMemoId] : []))
    const [statuses, people, ready] = await Promise.all([
      readMemoStatuses(caller.connectionString, legacyIds).catch((err: unknown) => {
        logger.warn('driver memos: memo status read failed; showing status unknown', {
          orderNum,
          error: err instanceof Error ? err.message : String(err),
          correlationId,
        })
        return null
      }),
      readOrderCoordinators(caller.connectionString, orderNum),
      siteMemosReady(db, tenantId, correlationId),
    ])

    // The types come from the site; without them the driver can read but not write.
    let memoTypes: { code: number; label: string }[] = []
    if (ready) {
      try {
        const gateway = await memoGatewayFor(c, caller.userId)
        memoTypes = (await cachedMemoTypes(tenantId, () => gateway.listMemoTypes())).items
      } catch (err) {
        logger.warn('driver memos: memo types unavailable', {
          error: err instanceof Error ? err.message : String(err),
          correlationId,
        })
      }
    }

    return c.json({
      data: {
        memos: rows.map((r) => toDriverMemoResponse(r, statuses)),
        recipients: memoRecipientsFromOrder(people).map(({ role, label, name, assigned }) => ({
          role,
          label,
          name,
          assigned,
        })),
        memoTypes,
        canSend: memoTypes.length > 0,
      },
    })
  } catch (err) {
    logger.error('driver memos read failed', {
      error: err instanceof MssqlExecError ? err.message : String(err),
      correlationId,
    })
    return fail(c, { status: 500, code: 'INTERNAL_ERROR', error: 'Failed to load memos' })
  }
}

export const postDriverShipmentMemoHandler: Handler<AppEnv> = async (c) => {
  const correlationId = c.get('correlationId')
  const parsed = SendBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return fail(c, {
      status: 400,
      code: 'VALIDATION_ERROR',
      error: parsed.error.issues[0]?.message ?? 'Invalid request',
    })
  }
  const body = parsed.data
  const text = body.text.trim()
  const db = c.get('db')
  const tenantId = c.get('tenantId')

  try {
    const auth = await authorize(c)
    if (!auth.ok) return fail(c, auth.fail)
    const { orderNum, caller } = auth

    // A retried send: answer the row it made, or resume its unfinished create.
    let row = await db.driverMemo.findFirst({ where: { clientKey: body.clientKey } })
    if (
      row &&
      (row.orderNum !== orderNum ||
        row.tenantUserId !== caller.userId ||
        row.recipientRole !== body.recipient ||
        row.memoType !== body.memoType ||
        row.text !== text)
    ) {
      return fail(c, {
        status: 409,
        code: 'CLIENT_KEY_REUSED',
        error: 'This request key was already used for another memo.',
      })
    }
    if (row?.status === 'sent') {
      return c.json({ data: toDriverMemoResponse(row, null) })
    }
    if (row?.status === 'failed') {
      return fail(c, siteRefusal(row.errorCode ?? undefined))
    }

    const blocker = driverMemoTextBlocker(text)
    if (blocker !== null) return fail(c, TEXT_BLOCKER_FAIL[blocker])

    if (!(await siteMemosReady(db, tenantId, correlationId))) {
      return fail(c, {
        status: 503,
        code: 'MEMOS_NOT_AVAILABLE',
        error:
          "Your office's MoveManager can't take memos from the app yet. Contact the office directly.",
      })
    }

    const gateway = await memoGatewayFor(c, caller.userId)

    if (!row) {
      const people = await readOrderCoordinators(caller.connectionString, orderNum)
      const recipient = resolveMemoRecipient(people, body.recipient)
      if (!recipient) {
        return fail(c, {
          status: 422,
          code: 'RECIPIENT_NOT_ASSIGNED',
          error: `This order has no ${DRIVER_MEMO_RECIPIENT_LABELS[body.recipient].toLowerCase()} assigned.`,
        })
      }
      const types = await cachedMemoTypes(tenantId, () => gateway.listMemoTypes())
      const type = types.items.find((t) => t.code === body.memoType)
      if (!type) return fail(c, siteRefusal('INVALID_MEMO_TYPE'))

      const driverName =
        (await readDriverName(caller.connectionString, caller).catch(() => null)) ?? caller.email
      row = await db.driverMemo.create({
        data: {
          tenantId,
          orderNum,
          tenantUserId: caller.userId,
          longhaulDriverId: caller.longhaulDriverId,
          driverName: driverName.slice(0, 100),
          clientKey: body.clientKey,
          recipientRole: recipient.role,
          personCode: recipient.code,
          personName: recipient.name?.slice(0, 100) ?? null,
          memoType: type.code,
          memoTypeLabel: type.label.slice(0, 100),
          subject: driverMemoSubject(driverName),
          text,
        },
      })
    }

    try {
      const outcome = await gateway.createMemo(orderNum, {
        memoType: row.memoType,
        subject: row.subject,
        text: row.text,
        personCode: row.personCode,
        idempotencyKey: `drvmemo:${row.id}`,
      })
      if (!outcome.found) {
        await db.driverMemo.delete({ where: { id: row.id } })
        return fail(c, { status: 404, code: 'NOT_FOUND', error: 'Shipment not found' })
      }
      const sent = await db.driverMemo.update({
        where: { id: row.id },
        data: {
          status: 'sent',
          legacyMemoId: outcome.memo.id,
          sentAt: new Date(),
          errorCode: null,
        },
      })
      logger.info('driver memo sent', {
        orderNum,
        driverMemoId: sent.id,
        legacyMemoId: outcome.memo.id,
        recipientRole: sent.recipientRole,
        correlationId,
      })
      return c.json({ data: toDriverMemoResponse(sent, null) }, 201)
    } catch (err) {
      // The site's own 4xx is a refusal: final for this key. Anything else leaves
      // the row `pending`, and the app retries with the same clientKey.
      const refused =
        err instanceof PegiiApiError &&
        err.code === 'PEGII_API_HTTP_ERROR' &&
        err.status !== undefined &&
        err.status >= 400 &&
        err.status < 500
      if (refused) {
        const code = (err.upstreamCode ?? 'MEMO_REFUSED').slice(0, 64)
        await db.driverMemo.update({
          where: { id: row.id },
          data: { status: 'failed', errorCode: code },
        })
        logger.warn('driver memo refused by MoveManager', {
          orderNum,
          driverMemoId: row.id,
          upstreamCode: code,
          correlationId,
        })
        return fail(c, siteRefusal(code))
      }
      throw err
    }
  } catch (err) {
    const detail =
      err instanceof MssqlExecError || err instanceof PegiiApiError ? err.message : String(err)
    logger.error('driver memo send failed', { error: detail, correlationId })
    if (err instanceof PegiiApiError) {
      return fail(c, {
        status: 502,
        code: 'MEMO_SEND_FAILED',
        error: "Couldn't reach your office's MoveManager. Try again.",
      })
    }
    return fail(c, { status: 500, code: 'INTERNAL_ERROR', error: 'Failed to send memo' })
  }
}
