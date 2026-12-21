// ---------------------------------------------------------------------------
// Who may use a driver feature on a shipment — the check shared by the memos and
// approvals routes: a valid order number, a login mapped to a driver, the
// tenant's opt-in, a legacy database, and the shipment screen's ownership rule
// (lib/longhaul-order-ownership).
// ---------------------------------------------------------------------------

import type { Context } from 'hono'
import type { AppEnv } from '../types'
import { executeSql } from './mssql-executor-client'
import { getAppSettings, type AppSettings } from './app-settings'
import { orderScopeForIds } from './longhaul-read-scope'
import { driverOwnsOrder } from './longhaul-order-ownership'
import { logger } from './logger'

const INT32_MAX = 2_147_483_647
const SHIPMENTS = 'v_longhaul_shipments_v2'

export type DriverShipmentFail = {
  status: 400 | 403 | 404 | 409 | 422 | 500 | 502 | 503
  code: string
  error: string
}

export const driverShipmentFail = (c: Context<AppEnv>, f: DriverShipmentFail) =>
  c.json({ error: f.error, code: f.code, correlationId: c.get('correlationId') }, f.status)

export interface DriverShipmentCaller {
  userId: string
  email: string
  longhaulDriverId: number | null
  localDriverEmployeeId: number | null
  connectionString: string
}

export async function authorizeDriverShipment(
  c: Context<AppEnv>,
  opts: {
    /** Names the feature in the log line. */
    feature: string
    isEnabled: (settings: AppSettings) => boolean
    disabled: DriverShipmentFail
  },
): Promise<
  | { ok: true; orderNum: number; caller: DriverShipmentCaller }
  | { ok: false; fail: DriverShipmentFail }
> {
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

  if (!opts.isEnabled(await getAppSettings(db, tenantId))) {
    return { ok: false, fail: opts.disabled }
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
    logger.warn(`${opts.feature} rejected — order not found or not theirs`, {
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
