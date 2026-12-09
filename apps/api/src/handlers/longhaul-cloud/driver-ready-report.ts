// ---------------------------------------------------------------------------
// The driver's own Ready Date / Ready State / Ready City (mobile driver app).
//
//   GET    /api/v1/me/driver/ready  what Operations → Availability shows for
//                                   the caller, and the caller's own report
//   PUT    /api/v1/me/driver/ready  { date, city, state }: report it
//   DELETE /api/v1/me/driver/ready  withdraw the report
//
// The read uses the board's own loader (driver-planning.ts
// loadDriverPlanningRows) and the shared ladder (@pegasus/longhaul-contracts
// resolveReadyDisplay), so the app shows exactly what dispatch sees. On that
// ladder a driver report ranks one step below the planner's manual entry and
// above every activity-derived date. A trip being confirmed for the driver
// clears both, as stale (trips-write.ts STATUS_WRITE_SQL).
//
// The write is the narrow-driver-write pattern (PATTERNS: driver writes;
// a machine write to a planner-owned legacy row):
//   - identity is TenantUser.longhaulDriverId, never the request; 0 is refused;
//   - a .strict() body, so no driver id or planner column can be sent;
//   - it touches ONLY driver_reported_date / _location / _at. The planner's
//     whole-row PATCH lists its own columns, so neither side clobbers the other;
//   - updated_by / updated_at stay the planner's audit; driver_reported_at is
//     the driver's own (UTC), and the driver id is logged;
//   - the tenant opt-in `operations.driverReadySubmission` gates the writes
//     only. Every driver can see their ready info.
// ---------------------------------------------------------------------------

import type { Context, Handler } from 'hono'
import { z } from 'zod'
import {
  formatReadyLocation,
  resolveReadyDisplay,
  type DriverReadyReport,
  type ReadyKind,
} from '@pegasus/longhaul-contracts'
import type { AppEnv } from '../../types'
import { executeSql } from '../../lib/mssql-executor-client'
import { logger } from '../../lib/logger'
import { isDriverReadyEnabled, parseAppSettings } from '../../lib/app-settings'
import { realDriverId } from '../../lib/longhaul-driver-activity'
import { ENSURE_CONFIRMED_TABLE_SQL } from './driver-confirmed-availability-schema'
import { loadDriverPlanningRows } from './driver-planning'

export const DRIVER_READY_DISABLED_MESSAGE =
  'Reporting your ready date is turned off for your company. Ask your dispatcher to update it.'

/** How far back / ahead a reported ready date may be. A typo'd year is the
 *  usual reason to land outside this. */
const MAX_DAYS_PAST = 14
const MAX_DAYS_AHEAD = 365

const DAY_MS = 86_400_000

function isRealIsoDay(value: string): boolean {
  const d = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
}

function withinWindow(value: string): boolean {
  const day = Date.parse(`${value}T00:00:00Z`)
  const today = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`)
  return day >= today - MAX_DAYS_PAST * DAY_MS && day <= today + MAX_DAYS_AHEAD * DAY_MS
}

const ReadyBody = z
  .object({
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD')
      .refine(isRealIsoDay, 'date is not a real calendar day')
      .refine(
        withinWindow,
        `date must be within ${MAX_DAYS_PAST} days ago and ${MAX_DAYS_AHEAD} days ahead`,
      ),
    city: z
      .string()
      .trim()
      .min(1, 'city is required')
      .max(100)
      // Stored as "ST, City" and split on the first comma.
      .refine((v) => !v.includes(','), 'city must not contain a comma'),
    state: z.string().regex(/^[A-Za-z]{2}$/, 'state must be a 2-letter code'),
  })
  .strict()

// Separate executeSql call from ENSURE_CONFIRMED_TABLE_SQL: SQL Server resolves
// column names at parse time, so naming driver_reported_* in the same batch as
// the ALTER that adds them fails on a table that predates them.
// UPDATE-else-INSERT under UPDLOCK, HOLDLOCK so a concurrent planner insert
// can't race this into a primary-key violation.
const UPSERT_REPORT_SQL = `
SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRANSACTION;
UPDATE DriverConfirmedAvailability WITH (UPDLOCK, HOLDLOCK)
SET driver_reported_date = @date,
    driver_reported_location = @location,
    driver_reported_at = GETUTCDATE()
WHERE driver_id = @driver_id;
IF @@ROWCOUNT = 0
  INSERT INTO DriverConfirmedAvailability
    (driver_id, driver_reported_date, driver_reported_location, driver_reported_at)
  VALUES (@driver_id, @date, @location, GETUTCDATE());
COMMIT TRANSACTION;
`

const CLEAR_REPORT_SQL = `
SET NOCOUNT ON;
UPDATE DriverConfirmedAvailability
SET driver_reported_date = NULL,
    driver_reported_location = NULL,
    driver_reported_at = NULL
WHERE driver_id = @driver_id;
`

/** The wire shape of GET (and of a successful PUT / DELETE). */
export interface DriverReadyView {
  kind: ReadyKind
  /** YYYY-MM-DD, or null. */
  date: string | null
  state: string | null
  city: string | null
  /** The caller's own report, even when a planner entry outranks it. */
  driverReport: DriverReadyReport | null
  /** Whether the tenant lets drivers report (operations.driverReadySubmission). */
  canSubmit: boolean
}

type Resolved =
  | { ok: true; driverId: number; connectionString: string; canSubmit: boolean }
  | { ok: false; response: Response }

/** Driver identity, then the tenant's legacy connection + opt-in. */
async function resolveDriver(c: Context<AppEnv>): Promise<Resolved> {
  const correlationId = c.get('correlationId')
  const db = c.get('db')
  const userId = c.get('userId')
  const tenantUser = userId
    ? await db.tenantUser.findUnique({ where: { id: userId }, select: { longhaulDriverId: true } })
    : null
  const driverId = realDriverId(tenantUser?.longhaulDriverId)
  if (driverId == null) {
    return {
      ok: false,
      response: c.json(
        {
          error:
            'This login is not linked to a driver. Ask a tenant administrator to set the driver on the Users settings page.',
          code: 'DRIVER_NOT_MAPPED',
          correlationId,
        },
        403,
      ),
    }
  }

  const tenantId = c.get('tenantId')
  const tenant = await db.tenant.findUnique({
    where: { id: tenantId },
    select: { mssqlConnectionString: true, appSettings: true },
  })
  const canSubmit = isDriverReadyEnabled(parseAppSettings(tenant?.appSettings))
  if (!tenant?.mssqlConnectionString) {
    logger.warn('Tenant has no mssqlConnectionString configured', { tenantId })
    return {
      ok: false,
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
  return { ok: true, driverId, connectionString: tenant.mssqlConnectionString, canSubmit }
}

function disabled(c: Context<AppEnv>) {
  return c.json(
    {
      error: DRIVER_READY_DISABLED_MESSAGE,
      code: 'DRIVER_READY_DISABLED',
      correlationId: c.get('correlationId'),
    },
    403,
  )
}

/**
 * YYYY-MM-DD for the app. Activity dates come back from the executor as
 * midnight-UTC ISO strings; confirmed_date is varchar(50), so it may hold
 * another format ("7/4/2026") that the board reads with new Date(). Parse
 * those the same way and keep the calendar day they name. Unparseable → null.
 */
function dayOf(value: string | null): string | null {
  if (!value) return null
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10)
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return null
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

async function readView(
  connectionString: string,
  driverId: number,
  canSubmit: boolean,
): Promise<DriverReadyView> {
  const [row] = await loadDriverPlanningRows(connectionString, { kind: 'driver', driverId })
  if (!row) {
    // Not on the board (e.g. an inactive driver): nothing to show.
    return { kind: 'none', date: null, state: null, city: null, driverReport: null, canSubmit }
  }
  const display = resolveReadyDisplay(row)
  return {
    kind: display.kind,
    date: dayOf(display.date),
    state: display.state,
    city: display.city,
    driverReport: display.driverReport
      ? { ...display.driverReport, date: dayOf(display.driverReport.date)! }
      : null,
    canSubmit,
  }
}

function failed(c: Context<AppEnv>, what: string, err: unknown, driverId: number) {
  logger.error(`driver ready ${what} failed`, { error: String(err), driverId })
  return c.json(
    {
      error: `Failed to ${what} your ready date`,
      code: 'INTERNAL_ERROR',
      correlationId: c.get('correlationId'),
    },
    500,
  )
}

export const getDriverReadyHandler: Handler<AppEnv> = async (c) => {
  const resolved = await resolveDriver(c)
  if (!resolved.ok) return resolved.response
  const { driverId, connectionString, canSubmit } = resolved
  try {
    return c.json({ data: await readView(connectionString, driverId, canSubmit) })
  } catch (err) {
    return failed(c, 'read', err, driverId)
  }
}

export const putDriverReadyHandler: Handler<AppEnv> = async (c) => {
  const correlationId = c.get('correlationId')
  const parsed = ReadyBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json({ error: parsed.error.message, code: 'VALIDATION_ERROR', correlationId }, 400)
  }

  const resolved = await resolveDriver(c)
  if (!resolved.ok) return resolved.response
  const { driverId, connectionString, canSubmit } = resolved
  if (!canSubmit) return disabled(c)

  const { date, city, state } = parsed.data
  try {
    await executeSql(connectionString, ENSURE_CONFIRMED_TABLE_SQL)
    await executeSql(connectionString, UPSERT_REPORT_SQL, {
      params: [
        { name: 'driver_id', value: driverId },
        { name: 'date', value: date },
        { name: 'location', value: formatReadyLocation(state, city) },
      ],
    })
    logger.info('driver reported ready date', { driverId, date, correlationId })
    return c.json({ data: await readView(connectionString, driverId, canSubmit) })
  } catch (err) {
    return failed(c, 'save', err, driverId)
  }
}

export const deleteDriverReadyHandler: Handler<AppEnv> = async (c) => {
  const resolved = await resolveDriver(c)
  if (!resolved.ok) return resolved.response
  const { driverId, connectionString, canSubmit } = resolved
  if (!canSubmit) return disabled(c)

  try {
    await executeSql(connectionString, ENSURE_CONFIRMED_TABLE_SQL)
    await executeSql(connectionString, CLEAR_REPORT_SQL, {
      params: [{ name: 'driver_id', value: driverId }],
    })
    logger.info('driver withdrew ready date', { driverId, correlationId: c.get('correlationId') })
    return c.json({ data: await readView(connectionString, driverId, canSubmit) })
  } catch (err) {
    return failed(c, 'clear', err, driverId)
  }
}
