// ---------------------------------------------------------------------------
// Operations → Local Dispatch — the day board's two reads.
//
//   GET /onprem/longhaul/local-dispatch/board?date=YYYY-MM-DD[&branchId=NN]
//     One service day of legacy LocalDispatchJobs, plus the crew pool and the
//     vehicles, in one executor batch (lib/local-dispatch/board-sql.ts).
//   GET /onprem/longhaul/local-dispatch/unsaved?date=YYYY-MM-DD&branchId=NN
//     Orders the legacy proc says have local work that day with no saved job
//     yet — one office at a time, because the proc costs ~2–3 s per agency on
//     QMM (plan step 0). Its own request, so it never holds up the lanes.
//
// Read-only. Gated by role name in the handler like the other longhaul reads
// (lib/longhaul-read-scope.ts says why it isn't Cedar): the Operations roles
// plus `local_dispatch` (LOCAL_DISPATCH_ROLES), the board's main audience.
// Plan: plans/completed/92c5c48e-local-dispatch-board.md.
// ---------------------------------------------------------------------------

import type { Context, Handler } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../../types'
import { legacyConnectionString } from '../../lib/chat-access'
import { logger } from '../../lib/logger'
import { hasLocalDispatchRole } from '../../lib/longhaul-read-scope'
import { executeSql } from '../../lib/mssql-executor-client'
import {
  JOB_ROW_CAP,
  UNSAVED_ROW_CAP,
  boardParams,
  buildBoardSql,
  buildUnsavedSql,
  unsavedParams,
} from '../../lib/local-dispatch/board-sql'
import {
  toCrewPool,
  toLocalJob,
  toPoolVehicles,
  toUnsavedJob,
} from '../../lib/local-dispatch/board-rows'
import type { LocalDispatchBoard, LocalJob, UnsavedLocalJobs } from '../../lib/local-dispatch/types'
import type { PrismaClient } from '@prisma/client'
import { arrivalsByKey } from '../../lib/itinerary/act-facts'
import { localJobTokenKey } from '../../lib/itinerary/local-job-tokens'
import { flag, text } from '../../lib/itinerary/values'

/** A real calendar day: `Date.parse` rolls Feb 30 over to March, so round-trip it (GOTCHAS). */
const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD')
  .refine((v) => {
    const t = Date.parse(`${v}T00:00:00Z`)
    return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v
  }, 'not a calendar day')

/** A legacy `branches.branch_id` — short alphanumeric codes ('01', '70'). */
const branchId = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z]{1,9}$/, 'expected an office code')

const BoardQuery = z.object({ date: isoDay, branchId: branchId.optional() })
const UnsavedQuery = z.object({ date: isoDay, branchId })

type Row = Record<string, unknown>

function validationError(c: Context<AppEnv>, error: z.ZodError) {
  return c.json(
    {
      error: error.issues.map((i) => `${i.path.join('.') || 'query'}: ${i.message}`).join('; '),
      code: 'VALIDATION_ERROR',
      correlationId: c.get('correlationId'),
    },
    400,
  )
}

function forbidden(c: Context<AppEnv>): Response | null {
  if (hasLocalDispatchRole(c.get('principal')?.roleNames ?? [])) return null
  return c.json(
    {
      error: 'Local Dispatch needs an Operations or Local Dispatch role',
      code: 'FORBIDDEN',
      correlationId: c.get('correlationId'),
    },
    403,
  )
}

/** The tenant's legacy connection string, or the 422 to answer with. */
async function legacyAccess(c: Context<AppEnv>): Promise<{ cs: string } | { response: Response }> {
  const correlationId = c.get('correlationId')
  const cs = await legacyConnectionString(c.get('tenantId'))
  if (!cs) {
    return {
      response: c.json(
        {
          error: 'Legacy database not configured for this tenant',
          code: 'MSSQL_NOT_CONFIGURED',
          correlationId,
        },
        422,
      ),
    }
  }
  return { cs }
}

function legacyUnavailable(c: Context<AppEnv>) {
  return c.json(
    {
      error: 'The order database could not be read',
      code: 'LEGACY_UNAVAILABLE',
      correlationId: c.get('correlationId'),
    },
    503,
  )
}

/**
 * Each job with its drivers' "I've arrived" taps (ARRIVED act facts, keyed the
 * way the itinerary keys a local token). A failed fact read drops the arrivals,
 * never the board.
 */
async function withArrivals(db: PrismaClient, jobs: LocalJob[]): Promise<LocalJob[]> {
  const tokensOf = (j: LocalJob): Array<string | null> => (j.services.length ? j.services : [null])
  let arrivals = new Map<string, { at: string }>()
  try {
    arrivals = await arrivalsByKey(
      db,
      jobs.flatMap((j) => tokensOf(j).map((t) => localJobTokenKey(j.id, t))),
    )
  } catch (err) {
    logger.warn('local dispatch board: driver arrivals unavailable', { error: String(err) })
  }
  return jobs.map((j) => ({
    ...j,
    arrivals: tokensOf(j)
      .flatMap((token) => {
        const a = arrivals.get(localJobTokenKey(j.id, token))
        return a ? [{ token, at: a.at }] : []
      })
      .sort((a, b) => a.at.localeCompare(b.at)),
  }))
}

export const localDispatchBoardHandler: Handler<AppEnv> = async (c) => {
  const denied = forbidden(c)
  if (denied) return denied
  const parsed = BoardQuery.safeParse(c.req.query())
  if (!parsed.success) return validationError(c, parsed.error)
  const access = await legacyAccess(c)
  if ('response' in access) return access.response
  const { date } = parsed.data
  const office = parsed.data.branchId ?? null

  let recordsets: unknown[][]
  try {
    ;({ recordsets } = await executeSql(access.cs, buildBoardSql(), {
      params: boardParams(date, office),
    }))
  } catch (err) {
    logger.error('local dispatch board read failed', { error: String(err) })
    return legacyUnavailable(c)
  }

  const jobRows = (recordsets[0] ?? []) as Row[]
  const board: LocalDispatchBoard = {
    date,
    branchId: office,
    jobs: await withArrivals(c.get('db'), jobRows.slice(0, JOB_ROW_CAP).map(toLocalJob)),
    crew: toCrewPool((recordsets[1] ?? []) as Row[]),
    vehicles: toPoolVehicles((recordsets[2] ?? []) as Row[]),
    meta: { truncated: jobRows.length > JOB_ROW_CAP },
  }
  return c.json({ data: board })
}

export const localDispatchUnsavedHandler: Handler<AppEnv> = async (c) => {
  const denied = forbidden(c)
  if (denied) return denied
  const parsed = UnsavedQuery.safeParse(c.req.query())
  if (!parsed.success) return validationError(c, parsed.error)
  const access = await legacyAccess(c)
  if ('response' in access) return access.response
  const { date, branchId: office } = parsed.data

  let recordsets: unknown[][]
  try {
    ;({ recordsets } = await executeSql(access.cs, buildUnsavedSql(), {
      params: unsavedParams(date, office),
    }))
  } catch (err) {
    logger.error('local dispatch unsaved read failed', { error: String(err) })
    return legacyUnavailable(c)
  }

  const head = ((recordsets[0] ?? [])[0] ?? {}) as Row
  if (text(head['agency_code']) === null) {
    return c.json(
      {
        error: `Unknown office ${office}`,
        code: 'VALIDATION_ERROR',
        correlationId: c.get('correlationId'),
      },
      400,
    )
  }
  const procPresent = flag(head['proc_present'])
  const rows = (recordsets[1] ?? []) as Row[]
  const body: UnsavedLocalJobs = {
    date,
    branchId: office,
    data: procPresent ? rows.slice(0, UNSAVED_ROW_CAP).map((r) => toUnsavedJob(r, date)) : null,
    unavailable: !procPresent,
    meta: { truncated: rows.length > UNSAVED_ROW_CAP },
  }
  // Enveloped like every read, so the client's `{ data }` unwrap keeps `unavailable`.
  return c.json({ data: body })
}
