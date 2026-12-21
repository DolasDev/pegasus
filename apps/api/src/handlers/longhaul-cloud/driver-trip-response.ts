// ---------------------------------------------------------------------------
// Driver trip accept / decline —
//   GET  /onprem/longhaul/driver/trips/:id/response
//   POST /onprem/longhaul/driver/trips/:id/response
//
// The driver Accepts or Declines a trip Offered to them. Both are provisional:
// the row waits for the trip's planner (handlers/longhaul-cloud/trip-responses.ts),
// who is notified (`trip.response_pending`). The trip stays Offered in MSSQL; only
// the planner approving an Accept moves it to Accepted.
// Plan: plans/*/driver-trip-accept-decline.md.
//
//   - off unless the tenant opted in (operations.driverTripAccept);
//   - identity is TenantUser.longhaulDriverId (same mapping as GET /me/driver);
//     the trip's driver_id must be the caller — the /onprem/longhaul reads are
//     not driver-scoped and this write must not inherit that;
//   - who may respond when: @pegasus/domain tripResponseBlocker;
//   - only the planner answers (D2), so a planner who can't be resolved to an
//     active login blocks the response (PLANNER_NOT_MAPPED) and the app says
//     "Contact dispatch to respond" (D9);
//   - `clientKey` is the app's per-tap key: a retry returns the same row. A
//     second response racing the first hits the one-pending-per-trip index.
// ---------------------------------------------------------------------------

import type { Context, Handler } from 'hono'
import { Prisma, type TripResponse } from '@prisma/client'
import { z } from 'zod'
import {
  TRIP_RESPONSE_KINDS,
  TRIP_RESPONSE_TEXT_MAX,
  tripResponseBlocker,
  latestResponse,
  type TripResponseBlocker,
} from '@pegasus/domain'
import type { AppEnv } from '../../types'
import { MssqlExecError } from '../../lib/mssql-executor-client'
import { getAppSettings, isDriverTripAcceptEnabled } from '../../lib/app-settings'
import { realDriverId } from '../../lib/longhaul-driver-activity'
import { resolveTripPlanner } from '../../lib/trip-planner-user'
import {
  readResponseTrip,
  supersedeStale,
  toTripResponseWire,
  tripLabel,
  type ResponseTrip,
} from '../../lib/trip-response'
import { notify } from '../../lib/notify'
import { kickPushForwarder } from '../../lib/push-forward-invoke'
import { logger } from '../../lib/logger'

const INT32_MAX = 2_147_483_647

const RespondBody = z
  .object({
    clientKey: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'expected 8-64 letters, digits, - or _'),
    action: z.enum(TRIP_RESPONSE_KINDS),
    reason: z.string().trim().max(TRIP_RESPONSE_TEXT_MAX).optional(),
  })
  .strict()

type Fail = { status: 400 | 403 | 404 | 409 | 422 | 500; code: string; error: string }

const fail = (c: Context<AppEnv>, f: Fail) =>
  c.json({ error: f.error, code: f.code, correlationId: c.get('correlationId') }, f.status)

/** Why the driver can't respond, as the app shows it. */
export type DriverResponseBlocker = TripResponseBlocker | 'PLANNER_NOT_MAPPED'

const BLOCKER_FAIL: Record<DriverResponseBlocker, Fail> = {
  NOT_YOUR_TRIP: { status: 403, code: 'NOT_YOUR_TRIP', error: 'This trip is not offered to you' },
  NOT_OFFERED: { status: 409, code: 'NOT_OFFERED', error: 'This trip is no longer offered' },
  RESPONSE_PENDING: {
    status: 409,
    code: 'RESPONSE_PENDING',
    error: 'Your answer is waiting for the planner',
  },
  ACCEPT_REJECTED: {
    status: 409,
    code: 'ACCEPT_REJECTED',
    error: 'The planner did not approve your acceptance of this trip',
  },
  DECLINE_APPROVED: {
    status: 409,
    code: 'DECLINE_APPROVED',
    error: 'You declined this trip and the planner approved it',
  },
  PLANNER_NOT_MAPPED: {
    status: 422,
    code: 'PLANNER_NOT_MAPPED',
    error: "This trip's planner can't be reached in the app. Contact dispatch to respond.",
  },
}

interface Caller {
  userId: string
  driverId: number
  connectionString: string
}

/** Trip id, driver identity, tenant opt-in and legacy DB — shared by GET and POST. */
async function authorize(
  c: Context<AppEnv>,
): Promise<{ ok: true; tripId: number; caller: Caller } | { ok: false; fail: Fail }> {
  const raw = c.req.param('id') ?? ''
  const tripId = /^\d+$/.test(raw) ? Number(raw) : 0
  if (tripId < 1 || tripId > INT32_MAX) {
    return { ok: false, fail: { status: 400, code: 'VALIDATION_ERROR', error: 'Invalid trip id' } }
  }

  const db = c.get('db')
  const tenantId = c.get('tenantId')
  const userId = c.get('userId')
  const user = userId
    ? await db.tenantUser.findUnique({ where: { id: userId }, select: { longhaulDriverId: true } })
    : null
  const driverId = realDriverId(user?.longhaulDriverId)
  if (!userId || driverId == null) {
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

  if (!isDriverTripAcceptEnabled(await getAppSettings(db, tenantId))) {
    return {
      ok: false,
      fail: {
        status: 403,
        code: 'DRIVER_TRIP_ACCEPT_DISABLED',
        error: 'Accepting trips in the app is turned off for your company. Tell dispatch directly.',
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
  return {
    ok: true,
    tripId,
    caller: { userId, driverId, connectionString: tenant.mssqlConnectionString },
  }
}

/** The caller's responses on the trip, stale pending ones superseded. */
async function driverResponses(
  c: Context<AppEnv>,
  trip: ResponseTrip,
  driverId: number,
): Promise<TripResponse[]> {
  const db = c.get('db')
  // The caller is the trip's driver here, so any other driver's pending
  // response is from before a reassignment: supersede it, or it would hold the
  // one-pending-per-trip slot and block this driver (and no planner could
  // clear it: the trip screen shows only the current driver's).
  const others = await db.tripResponse.findMany({
    where: { tripId: trip.id, status: 'pending', driverId: { not: driverId } },
  })
  await supersedeStale(db, trip, others)
  const rows = await db.tripResponse.findMany({
    where: { tripId: trip.id, driverId },
    orderBy: { createdAt: 'desc' },
    take: 50,
  })
  return supersedeStale(db, trip, rows)
}

/** The trip screen's state: the latest response, and whether the driver may respond now. */
function responseState(latest: TripResponse | null, blocker: DriverResponseBlocker | null) {
  return {
    latest: latest ? toTripResponseWire(latest) : null,
    canRespond: blocker === null,
    blocker,
  }
}

const internalError = (c: Context<AppEnv>, what: string, err: unknown, error: string) => {
  logger.error(what, {
    error: err instanceof MssqlExecError ? err.message : String(err),
    correlationId: c.get('correlationId'),
  })
  return fail(c, { status: 500, code: 'INTERNAL_ERROR', error })
}

export const getDriverTripResponseHandler: Handler<AppEnv> = async (c) => {
  try {
    const auth = await authorize(c)
    if (!auth.ok) return fail(c, auth.fail)
    const { tripId, caller } = auth

    const trip = await readResponseTrip(caller.connectionString, tripId)
    if (!trip) return fail(c, { status: 404, code: 'NOT_FOUND', error: 'Trip not found' })
    if (trip.driverId !== caller.driverId) return fail(c, BLOCKER_FAIL.NOT_YOUR_TRIP)

    const rows = await driverResponses(c, trip, caller.driverId)
    let blocker: DriverResponseBlocker | null = tripResponseBlocker(trip, caller.driverId, rows)
    if (blocker === null) {
      const planner = await resolveTripPlanner(
        c.get('db'),
        c.get('tenantId'),
        caller.connectionString,
        trip.createdById,
      )
      if (!planner.ok) blocker = 'PLANNER_NOT_MAPPED'
    }
    return c.json({ data: responseState(latestResponse(rows), blocker) })
  } catch (err) {
    return internalError(c, 'driver trip response read failed', err, 'Failed to load the trip')
  }
}

export const postDriverTripResponseHandler: Handler<AppEnv> = async (c) => {
  const parsed = RespondBody.safeParse(await c.req.json().catch(() => null))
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
  const correlationId = c.get('correlationId')

  try {
    const auth = await authorize(c)
    if (!auth.ok) return fail(c, auth.fail)
    const { tripId, caller } = auth

    // A retried tap: answer the row it made.
    const existing = await db.tripResponse.findFirst({ where: { clientKey: body.clientKey } })
    if (existing) {
      if (existing.tripId !== tripId || existing.driverUserId !== caller.userId) {
        return fail(c, {
          status: 409,
          code: 'CLIENT_KEY_REUSED',
          error: 'This request key was already used for another response.',
        })
      }
      return c.json({ data: responseState(existing, 'RESPONSE_PENDING') })
    }

    const trip = await readResponseTrip(caller.connectionString, tripId)
    if (!trip) return fail(c, { status: 404, code: 'NOT_FOUND', error: 'Trip not found' })
    const rows =
      trip.driverId === caller.driverId ? await driverResponses(c, trip, caller.driverId) : []
    const blocker = tripResponseBlocker(trip, caller.driverId, rows)
    if (blocker) return fail(c, BLOCKER_FAIL[blocker])

    const planner = await resolveTripPlanner(
      db,
      tenantId,
      caller.connectionString,
      trip.createdById,
    )
    if (!planner.ok) {
      logger.warn('driver trip response refused — planner not resolvable', {
        tripId,
        driverId: caller.driverId,
        reason: planner.reason,
        plannerCode: planner.code,
        correlationId,
      })
      return fail(c, BLOCKER_FAIL.PLANNER_NOT_MAPPED)
    }

    const reason = body.reason && body.reason !== '' ? body.reason : null
    let row: TripResponse
    let pushId: string | null = null
    try {
      ;({ row, pushId } = await db.$transaction(async (tx) => {
        const created = await tx.tripResponse.create({
          data: {
            tenantId,
            tripId,
            driverId: caller.driverId,
            driverUserId: caller.userId,
            kind: body.action,
            reason,
            plannerCode: planner.code,
            plannerUserId: planner.userId,
            clientKey: body.clientKey,
          },
        })
        const what = body.action === 'accept' ? 'accepted' : 'declined'
        const sent = await notify(tx, tenantId, {
          type: 'trip.response_pending',
          recipient: { userId: planner.userId },
          actorUserId: caller.userId,
          title: `Driver ${what} a trip`,
          body:
            `A driver ${what} ${tripLabel(trip)}. Approve or reject it.` +
            (reason ? ` Reason: ${reason}` : ''),
          data: { type: 'trip.response_pending', tripId, responseId: created.id },
          entityType: 'trip',
          entityId: String(tripId),
          dedupeKey: `trip.response_pending:${created.id}`,
        })
        return { row: created, pushId: sent.pushId }
      }))
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        // A double tap with the same key, or a second response racing the first.
        const same = await db.tripResponse.findFirst({ where: { clientKey: body.clientKey } })
        if (same && same.driverUserId === caller.userId && same.tripId === tripId) {
          return c.json({ data: responseState(same, 'RESPONSE_PENDING') })
        }
        return fail(c, BLOCKER_FAIL.RESPONSE_PENDING)
      }
      throw err
    }
    if (pushId) await kickPushForwarder()

    logger.info('driver trip response recorded', {
      tripId,
      driverId: caller.driverId,
      kind: row.kind,
      responseId: row.id,
      plannerCode: planner.code,
      correlationId,
    })
    return c.json({ data: responseState(row, 'RESPONSE_PENDING') }, 201)
  } catch (err) {
    return internalError(c, 'driver trip response failed', err, 'Failed to send your answer')
  }
}
