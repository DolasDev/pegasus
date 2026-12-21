// ---------------------------------------------------------------------------
// The planner's side of driver trip accept / decline —
//   GET  /onprem/longhaul/trip-responses               — the caller's pending ones
//   GET  /onprem/longhaul/trip-responses?tripId=N      — one trip's responses
//   POST /onprem/longhaul/trip-responses/:id/approve   — { note? }
//   POST /onprem/longhaul/trip-responses/:id/reject    — { note? }
//
// A driver's Accept or Decline (handlers/longhaul-cloud/driver-trip-response.ts)
// waits here for the trip's planner. Plan: plans/*/driver-trip-accept-decline.md.
//
//   - Only the planner the response was routed to answers it (D2): 403
//     NOT_TRIP_PLANNER for anyone else. A trip's responses are readable by that
//     planner and by Operations users (the trip screen's banner, read-only).
//   - Both answers re-read the trip first. A response whose trip left Offered or
//     changed driver is superseded (D5) and the answer is refused with 409.
//   - The row is claimed `pending → approved|rejected` with a conditional write
//     before anything else, so a double click acts once.
//   - Approving an Accept runs the shared status change to Accepted
//     (lib/longhaul-trip-status.ts): the ready-date clear, My Crew auto-assign
//     and `trip.accepted` happen exactly as for a dispatcher accept. If that
//     fails, the claim is put back to `pending` and the answer is a 500.
//   - Every other answer writes nothing to the trip. An approved Decline is the
//     planner's cue to reassign through the normal trip save (D8).
//   - The driver is told (`trip.response_decided`), with the planner's note.
// ---------------------------------------------------------------------------

import type { Context, Handler } from 'hono'
import type { TripResponse } from '@prisma/client'
import { z } from 'zod'
import { TRIP_RESPONSE_TEXT_MAX, TRIP_STATUS_ACCEPTED, isTripResponseStale } from '@pegasus/domain'
import type { AppEnv } from '../../types'
import { MssqlExecError } from '../../lib/mssql-executor-client'
import { resolveLonghaulUser } from '../../lib/longhaul-cloud-user'
import { hasOperationsRole } from '../../lib/longhaul-read-scope'
import { changeTripStatus } from '../../lib/longhaul-trip-status'
import {
  readResponseTrip,
  supersedeStale,
  toTripResponseWire,
  tripLabel,
} from '../../lib/trip-response'
import { notify } from '../../lib/notify'
import { kickPushForwarder } from '../../lib/push-forward-invoke'
import { logger } from '../../lib/logger'

const INT32_MAX = 2_147_483_647

const DecideBody = z
  .object({ note: z.string().trim().max(TRIP_RESPONSE_TEXT_MAX).optional() })
  .strict()

type Fail = { status: 400 | 403 | 404 | 409 | 422 | 500 | 503; code: string; error: string }

const fail = (c: Context<AppEnv>, f: Fail) =>
  c.json({ error: f.error, code: f.code, correlationId: c.get('correlationId') }, f.status)

const errDetail = (err: unknown) => (err instanceof MssqlExecError ? err.message : String(err))

export const listTripResponsesHandler: Handler<AppEnv> = async (c) => {
  const userId = c.get('userId')
  if (!userId) return fail(c, { status: 403, code: 'FORBIDDEN', error: 'Sign in to see responses' })
  const db = c.get('db')

  const rawTrip = c.req.query('tripId')
  try {
    if (rawTrip === undefined) {
      const rows = await db.tripResponse.findMany({
        where: { plannerUserId: userId, status: 'pending' },
        orderBy: { createdAt: 'asc' },
        take: 200,
      })
      return c.json({ data: rows.map(toTripResponseWire) })
    }

    const tripId = /^\d+$/.test(rawTrip) ? Number(rawTrip) : 0
    if (tripId < 1 || tripId > INT32_MAX) {
      return fail(c, { status: 400, code: 'VALIDATION_ERROR', error: 'Invalid tripId' })
    }
    const isOperations = hasOperationsRole(c.get('principal')?.roleNames ?? [])
    const rows = await db.tripResponse.findMany({
      where: { tripId, ...(isOperations ? {} : { plannerUserId: userId }) },
      orderBy: { createdAt: 'desc' },
      take: 20,
    })
    return c.json({
      data: rows.map((r) => ({ ...toTripResponseWire(r), canDecide: r.plannerUserId === userId })),
    })
  } catch (err) {
    logger.error('trip responses list failed', {
      error: errDetail(err),
      correlationId: c.get('correlationId'),
    })
    return fail(c, { status: 500, code: 'INTERNAL_ERROR', error: 'Failed to load responses' })
  }
}

/** The driver's push + feed row for the planner's answer. */
function decidedCopy(
  row: TripResponse,
  approve: boolean,
  label: string,
  note: string | null,
): { title: string; body: string } {
  const withNote = (s: string) => (note ? `${s} Note: ${note}` : s)
  if (row.kind === 'accept') {
    return approve
      ? { title: 'Trip accepted', body: withNote(`Your planner approved: ${label} is yours.`) }
      : {
          title: 'Trip acceptance not approved',
          body: withNote(`Your planner did not approve your acceptance of ${label}.`),
        }
  }
  return approve
    ? {
        title: 'Trip decline approved',
        body: withNote(`Your planner approved your decline of ${label}.`),
      }
    : {
        title: 'Trip still offered to you',
        body: withNote(`Your planner kept ${label} offered to you. Tap to review it.`),
      }
}

function decideHandler(approve: boolean): Handler<AppEnv> {
  return async (c) => {
    const parsed = DecideBody.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) {
      return fail(c, {
        status: 400,
        code: 'VALIDATION_ERROR',
        error: parsed.error.issues[0]?.message ?? 'Invalid request',
      })
    }
    const note = parsed.data.note && parsed.data.note !== '' ? parsed.data.note : null
    const db = c.get('db')
    const tenantId = c.get('tenantId')
    const userId = c.get('userId')
    const correlationId = c.get('correlationId')
    const id = c.req.param('id') ?? ''

    const row = await db.tripResponse.findFirst({ where: { id } })
    if (!row) return fail(c, { status: 404, code: 'NOT_FOUND', error: 'Response not found' })
    if (!userId || row.plannerUserId !== userId) {
      return fail(c, {
        status: 403,
        code: 'NOT_TRIP_PLANNER',
        error: "Only the trip's planner can answer this response",
      })
    }
    if (row.status !== 'pending') {
      return fail(c, {
        status: 409,
        code: 'ALREADY_DECIDED',
        error: `This response is already ${row.status}`,
      })
    }

    // The planner's legacy identity: the DB, and the code a status change stamps.
    const resolved = await resolveLonghaulUser({
      tenantId,
      userId,
      apiClient: c.get('apiClient'),
    })
    if (!resolved.ok) {
      return c.json({ error: resolved.error, code: resolved.code, correlationId }, resolved.status)
    }

    try {
      const trip = await readResponseTrip(resolved.connectionString, row.tripId)
      if (!trip || isTripResponseStale(trip, row.driverId)) {
        if (trip) await supersedeStale(db, trip, [row])
        else {
          await db.tripResponse.updateMany({
            where: { id: row.id, status: 'pending' },
            data: { status: 'superseded' },
          })
        }
        return fail(c, {
          status: 409,
          code: 'RESPONSE_SUPERSEDED',
          error:
            'The trip changed since the driver answered (status or driver), so this response no longer applies',
        })
      }

      const claimed = await db.tripResponse.updateMany({
        where: { id: row.id, status: 'pending' },
        data: {
          status: approve ? 'approved' : 'rejected',
          decidedAt: new Date(),
          decidedByUserId: userId,
          decisionNote: note,
        },
      })
      if (claimed.count === 0) {
        return fail(c, {
          status: 409,
          code: 'ALREADY_DECIDED',
          error: 'This response was just answered',
        })
      }

      if (approve && row.kind === 'accept') {
        let refused: Fail | null = null
        try {
          const result = await changeTripStatus({
            db,
            tenantId,
            connectionString: resolved.connectionString,
            tripId: row.tripId,
            statusId: TRIP_STATUS_ACCEPTED,
            code: resolved.code,
          })
          if (!result.ok)
            refused = { status: result.status, code: result.code, error: result.error }
        } catch (err) {
          logger.error('trip response approve — status change failed', {
            error: errDetail(err),
            responseId: row.id,
            tripId: row.tripId,
            correlationId,
          })
          refused = { status: 500, code: 'INTERNAL_ERROR', error: 'Failed to accept the trip' }
        }
        if (refused) {
          // Put the claim back: the trip is still Offered, so the planner can retry.
          await db.tripResponse.updateMany({
            where: { id: row.id, status: 'approved' },
            data: { status: 'pending', decidedAt: null, decidedByUserId: null, decisionNote: null },
          })
          return fail(c, refused)
        }
      }

      const decided = await db.tripResponse.findFirstOrThrow({ where: { id: row.id } })
      await tellDriver(c, decided, approve, tripLabel(trip), note)

      logger.info('trip response decided', {
        responseId: row.id,
        tripId: row.tripId,
        kind: row.kind,
        approved: approve,
        correlationId,
      })
      return c.json({ data: toTripResponseWire(decided) })
    } catch (err) {
      logger.error('trip response decide failed', {
        error: errDetail(err),
        responseId: row.id,
        correlationId,
      })
      return fail(c, {
        status: 500,
        code: 'INTERNAL_ERROR',
        error: 'Failed to answer the response',
      })
    }
  }
}

/** Best-effort: the answer is committed, so a failed notify is logged, never a 500. */
async function tellDriver(
  c: Context<AppEnv>,
  row: TripResponse,
  approve: boolean,
  label: string,
  note: string | null,
): Promise<void> {
  try {
    const { title, body } = decidedCopy(row, approve, label, note)
    const sent = await c.get('db').$transaction((tx) =>
      notify(tx, c.get('tenantId'), {
        type: 'trip.response_decided',
        recipient: { userId: row.driverUserId },
        actorUserId: row.decidedByUserId,
        title,
        body,
        data: {
          type: 'trip.response_decided',
          tripId: row.tripId,
          responseId: row.id,
          kind: row.kind,
          status: row.status,
        },
        entityType: 'trip',
        entityId: String(row.tripId),
        dedupeKey: `trip.response_decided:${row.id}`,
      }),
    )
    if (sent.pushId) await kickPushForwarder()
  } catch (err) {
    logger.error('trip response decided — driver notify failed', {
      error: errDetail(err),
      responseId: row.id,
      correlationId: c.get('correlationId'),
    })
  }
}

export const approveTripResponseHandler = decideHandler(true)
export const rejectTripResponseHandler = decideHandler(false)
