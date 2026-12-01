// ---------------------------------------------------------------------------
// Driver actual-weight entry — PATCH /onprem/longhaul/driver/shipments/:orderNum/weight.
//
// The mobile driver app lets a driver record a shipment's actual weight
// (`sales.weight`, the "Actual Weight" dispatch and MoveManager edit). Every
// successful save emits `shipment.actual_weight_entered`.
//
// Why not PATCH /shipments/:id/shadow: that route resolves a salesman (drivers
// have none), accepts other columns, checks no ownership and can INSERT a bare
// `sales` row. This one:
//
//   - is off unless the tenant opted in (operations.driverWeightEntry);
//   - takes identity from the caller's own TenantUser ids — an Operations role
//     does not widen it;
//   - checks ownership with the rule that opens the shipment screen
//     (lib/longhaul-order-ownership);
//   - UPDATEs `weight` alone and never inserts. No OUTPUT clause: `sales` has
//     enabled triggers.
//
// MoveManager's BranchBookedWeightPolicy (no actual weight on a branch-booked
// order without an estimate) is deliberately not enforced, as in the web editor
// (Steve, 2026-12-01).
//
// The weight lives in MSSQL and the event in Postgres, so they cannot commit
// together. The event is emitted on EVERY save, changed or not, and a failed
// emit answers 500: the driver's retry rewrites the same weight and emits. Were
// it emitted only on a change, that retry would see none and the event would be
// lost. If the emit fails and the driver never retries, the weight stands with
// no event. `previousWeight === weight` is a repeat entry.
// ---------------------------------------------------------------------------

import type { Handler } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../../types'
import { executeSql, MssqlExecError } from '../../lib/mssql-executor-client'
import { recomputeTripSummaryCloud } from '../../lib/longhaul-cloud-trip-summary'
import { isDriverWeightEnabled, parseAppSettings } from '../../lib/app-settings'
import { orderScopeForIds } from '../../lib/longhaul-read-scope'
import { driverOwnsOrder } from '../../lib/longhaul-order-ownership'
import { emitDomainEvent } from '../../lib/domain-events'
import { logger } from '../../lib/logger'

/** Pounds. Above any one shipment; catches a slipped extra digit. Mirrored in the mobile app. */
export const MAX_ACTUAL_WEIGHT = 99_999

const INT32_MAX = 2_147_483_647

const WeightBody = z.object({ weight: z.number().int().min(1).max(MAX_ACTUAL_WEIGHT) }).strict()

const SHIPMENTS = 'v_longhaul_shipments_v2'

// The variable assignment reads the old value inside the same atomic UPDATE.
const WEIGHT_UPDATE_SQL = `
SET NOCOUNT ON;
DECLARE @previous int, @rows int;
UPDATE sales SET @previous = weight, weight = @weight WHERE order_num = @orderNum;
SET @rows = @@ROWCOUNT;
SELECT @previous AS previous_weight, @rows AS updated_rows;`

const ORDER_TRIPS_SQL = `
SELECT DISTINCT TripMaster_id
FROM LongDistanceDispatchActivity
WHERE order_num = @orderNum AND TripMaster_id IS NOT NULL`

export const driverShipmentWeightHandler: Handler<AppEnv> = async (c) => {
  const correlationId = c.get('correlationId')

  const rawOrder = c.req.param('orderNum') ?? ''
  const orderNum = /^\d+$/.test(rawOrder) ? Number(rawOrder) : 0
  if (orderNum < 1 || orderNum > INT32_MAX) {
    return c.json({ error: 'Invalid order number', code: 'VALIDATION_ERROR', correlationId }, 400)
  }
  const parsed = WeightBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json(
      {
        error: `Weight must be a whole number of pounds from 1 to ${MAX_ACTUAL_WEIGHT.toLocaleString('en-US')}`,
        code: 'VALIDATION_ERROR',
        correlationId,
      },
      400,
    )
  }
  const { weight } = parsed.data

  // --- Identity: the caller's own legacy driver ids. ---
  const db = c.get('db')
  const tenantId = c.get('tenantId')
  const userId = c.get('userId')
  const user = userId
    ? await db.tenantUser.findUnique({
        where: { id: userId },
        select: { longhaulDriverId: true, localDriverEmployeeId: true },
      })
    : null
  const scope = orderScopeForIds(user?.longhaulDriverId, user?.localDriverEmployeeId)
  if (scope.kind !== 'driver') {
    return c.json(
      {
        error:
          'This login is not linked to a driver. Ask a tenant administrator to set the driver on the Users settings page.',
        code: 'DRIVER_NOT_MAPPED',
        correlationId,
      },
      403,
    )
  }

  const tenant = await db.tenant.findUnique({
    where: { id: tenantId },
    select: { mssqlConnectionString: true, appSettings: true },
  })
  // Tenant opt-in (Settings → App → Operations); checked before any legacy SQL.
  if (!isDriverWeightEnabled(parseAppSettings(tenant?.appSettings))) {
    return c.json(
      {
        error:
          'Weight entry is turned off for your company. Ask your dispatcher to update the weight.',
        code: 'DRIVER_WEIGHT_DISABLED',
        correlationId,
      },
      403,
    )
  }
  if (!tenant?.mssqlConnectionString) {
    logger.warn('Tenant has no mssqlConnectionString configured', { tenantId })
    return c.json(
      {
        error: 'Legacy database not configured for this tenant',
        code: 'MSSQL_NOT_CONFIGURED',
        correlationId,
      },
      422,
    )
  }
  const connectionString = tenant.mssqlConnectionString
  const caller = {
    longhaulDriverId: scope.longhaulDriverId,
    localDriverEmployeeId: scope.localDriverEmployeeId,
  }

  try {
    const owns = driverOwnsOrder(SHIPMENTS, scope)
    const { recordset: owned } = await executeSql(
      connectionString,
      `SELECT TOP (1) ${SHIPMENTS}.order_num FROM ${SHIPMENTS}` +
        ` WHERE ${SHIPMENTS}.order_num = @orderNum AND ${owns.condition}`,
      { params: [{ name: 'orderNum', value: orderNum }, ...owns.params] },
    )
    if (owned.length === 0) {
      // One answer for "no such order" and "not yours": order numbers are guessable.
      logger.warn('driver weight write rejected — order not found or not theirs', {
        orderNum,
        ...caller,
        correlationId,
      })
      return c.json(
        { error: 'This shipment is not assigned to you', code: 'NOT_YOUR_SHIPMENT', correlationId },
        403,
      )
    }

    const { recordset } = await executeSql(connectionString, WEIGHT_UPDATE_SQL, {
      params: [
        { name: 'weight', value: weight },
        { name: 'orderNum', value: orderNum },
      ],
    })
    const result = recordset[0] as
      { previous_weight: number | null; updated_rows: number } | undefined
    if (!result || result.updated_rows < 1) {
      return c.json({ error: 'Shipment not found', code: 'NOT_FOUND', correlationId }, 404)
    }
    // Legacy 0 means "no weight recorded", as both UIs treat it.
    const previousWeight = result.previous_weight || null

    await emitDomainEvent(db, {
      tenantId,
      eventType: 'shipment.actual_weight_entered',
      payload: {
        orderNum,
        weight,
        previousWeight,
        driverId: caller.longhaulDriverId,
        localDriverEmployeeId: caller.localDriverEmployeeId,
      },
    })
    logger.info('driver actual weight saved', {
      orderNum,
      weight,
      previousWeight,
      ...caller,
      correlationId,
    })

    await recomputeOrderTrips(connectionString, orderNum)
    return c.json({ data: { orderNum, weight, previousWeight } })
  } catch (err) {
    const detail = err instanceof MssqlExecError ? err.message : String(err)
    logger.error('driver actual weight save failed', { error: detail, orderNum, correlationId })
    return c.json({ error: 'Failed to save weight', code: 'INTERNAL_ERROR', correlationId }, 500)
  }
}

/**
 * The weight feeds each trip's total_actual_lbs. Best-effort: the weight and its
 * event are already saved, and opening the trip recomputes the roll-up anyway.
 */
async function recomputeOrderTrips(connectionString: string, orderNum: number): Promise<void> {
  try {
    const { recordset } = await executeSql(connectionString, ORDER_TRIPS_SQL, {
      params: [{ name: 'orderNum', value: orderNum }],
    })
    for (const row of recordset as Array<{ TripMaster_id: number }>) {
      await recomputeTripSummaryCloud(connectionString, row.TripMaster_id)
    }
  } catch (err) {
    logger.warn('driver actual weight: trip summary recompute failed', {
      orderNum,
      error: err instanceof MssqlExecError ? err.message : String(err),
    })
  }
}
