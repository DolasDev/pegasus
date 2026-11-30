// ---------------------------------------------------------------------------
// /api/v1/driver-ratings — the machine feed for the Availability screen's
// driver rating.
//
//   GET  /   ReadDriverRating    active drivers with their rating
//   PUT  /   WriteDriverRating   set ratings for up to 200 drivers (billable)
//
// The rating is `DriverConfirmedAvailability.rating decimal(3,2)` in the
// tenant's legacy MSSQL, keyed by `v_longhaul_drivers.driver_id`. Planners own
// every other column of that row, so the write touches `rating` and the row's
// audit pair only — unlike PATCH /onprem/longhaul/driver-planning/:driverId,
// which overwrites the whole row and accepts Cognito sessions only.
//
// `resolveLonghaulUser` is deliberately not used: m2m-app-auth sets `userId` to
// the key's service account, so that resolver would take its Cognito branch and
// 422 every API key as LONGHAUL_USER_NOT_MAPPED. There is no salesman to stamp,
// so `updated_by` is NULL and the caller is logged.
// ---------------------------------------------------------------------------

import { Hono, type Context } from 'hono'
import { validator } from 'hono/validator'
import { z } from 'zod'
import type { AppEnv } from '../types'
import { Actions } from '../authz/actions'
import { dualAuthMiddleware } from '../middleware/dual-auth'
import { requirePermission } from '../middleware/rbac'
import { meterUsage } from '../middleware/meter-usage'
import { executeSql, MssqlExecError, type SqlParam } from '../lib/mssql-executor-client'
import { logger } from '../lib/logger'
import { activeDriverFilter, availabilityDriverFilter } from './longhaul-cloud/driver-filter'
import { ENSURE_CONFIRMED_TABLE_SQL } from './longhaul-cloud/driver-confirmed-availability-schema'

/** Two parameters per item; SQL Server allows 2,100 per request. */
export const MAX_DRIVER_RATINGS = 200

const INT32_MAX = 2_147_483_647

// Compared with a tolerance: `multipleOf(0.01)` trips on binary float noise.
const rating = z
  .number()
  .min(0)
  .max(5)
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-9, {
    message: 'rating must have at most 2 decimal places',
  })

const PutRatingsBody = z
  .object({
    ratings: z
      .array(
        z
          .object({
            // 0 is the legacy placeholder driver.
            driverId: z.number().int().min(1).max(INT32_MAX),
            /** null clears the rating. */
            rating: rating.nullable(),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_DRIVER_RATINGS)
      .refine((items) => new Set(items.map((i) => i.driverId)).size === items.length, {
        message: 'each driverId may appear only once',
      }),
  })
  .strict()

type RatingInput = z.infer<typeof PutRatingsBody>['ratings'][number]
type RatingStatus = 'updated' | 'unchanged' | 'unknown_driver'

const LIST_SQL = `
SELECT
  d.DRIVER_ID   AS driver_id,
  d.DRIVER_NAME AS driver_name,
  d.AGENT_CODE  AS agent_code,
  dca.rating    AS rating
FROM v_longhaul_drivers d
LEFT JOIN DriverConfirmedAvailability dca ON dca.driver_id = d.DRIVER_ID
WHERE ${availabilityDriverFilter('d')}
ORDER BY d.DRIVER_ID
`

/**
 * One batch, one transaction. The SELECT reports a status per input driver.
 * `EXISTS (a EXCEPT b)` is a NULL-safe "differs", so an equal value is never
 * rewritten; clearing a driver with no row is a no-op rather than an empty row.
 * UPDLOCK + HOLDLOCK keep two concurrent batches from both inserting a driver.
 */
export function buildWriteSql(items: readonly RatingInput[]): { sql: string; params: SqlParam[] } {
  const params = items.flatMap((item, i) => [
    { name: `d${i}`, value: item.driverId },
    { name: `r${i}`, value: item.rating },
  ])
  const values = items.map((_, i) => `(@d${i}, CAST(@r${i} AS decimal(3,2)), 0)`).join(', ')
  const sql = `
SET NOCOUNT ON;
SET XACT_ABORT ON;
DECLARE @input TABLE (driver_id int NOT NULL PRIMARY KEY, rating decimal(3,2) NULL, known bit NOT NULL);
DECLARE @changed TABLE (driver_id int NOT NULL PRIMARY KEY);
INSERT INTO @input (driver_id, rating, known) VALUES ${values};
UPDATE i SET known = 1
FROM @input i
WHERE EXISTS (
  SELECT 1 FROM v_longhaul_drivers d
  WHERE d.DRIVER_ID = i.driver_id AND ${activeDriverFilter('d')}
);
BEGIN TRANSACTION;
UPDATE dca
SET rating = i.rating, updated_by = NULL, updated_at = GETDATE()
OUTPUT inserted.driver_id INTO @changed (driver_id)
FROM DriverConfirmedAvailability dca WITH (UPDLOCK, HOLDLOCK)
JOIN @input i ON i.driver_id = dca.driver_id
WHERE i.known = 1 AND EXISTS (SELECT i.rating EXCEPT SELECT dca.rating);
INSERT INTO DriverConfirmedAvailability (driver_id, rating, updated_by, updated_at)
OUTPUT inserted.driver_id INTO @changed (driver_id)
SELECT i.driver_id, i.rating, NULL, GETDATE()
FROM @input i
WHERE i.known = 1 AND i.rating IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM DriverConfirmedAvailability dca WITH (UPDLOCK, HOLDLOCK)
    WHERE dca.driver_id = i.driver_id
  );
COMMIT TRANSACTION;
SELECT i.driver_id,
  CASE WHEN c.driver_id IS NOT NULL THEN 'updated'
       WHEN i.known = 1 THEN 'unchanged'
       ELSE 'unknown_driver' END AS status
FROM @input i
LEFT JOIN @changed c ON c.driver_id = i.driver_id;
`
  return { sql, params }
}

async function legacyConnectionString(c: Context<AppEnv>): Promise<string | null> {
  const tenant = await c.get('db').tenant.findUnique({
    where: { id: c.get('tenantId') },
    select: { mssqlConnectionString: true },
  })
  return tenant?.mssqlConnectionString || null
}

const notConfigured = (c: Context<AppEnv>) =>
  c.json(
    {
      error: 'Legacy database not configured for this tenant',
      code: 'MSSQL_NOT_CONFIGURED',
      correlationId: c.get('correlationId'),
    },
    422,
  )

export const driverRatingsHandler = new Hono<AppEnv>()

// The executor reports an unreachable site and a failed query alike, so both
// are 503. The database's own message is logged, never returned.
driverRatingsHandler.onError((err, c) => {
  if (err instanceof MssqlExecError) {
    const correlationId = c.get('correlationId') ?? 'unknown'
    logger.error('driver ratings: legacy database call failed', {
      tenantId: c.get('tenantId'),
      code: err.code,
      error: err.message,
      correlationId,
    })
    return c.json(
      {
        error: 'The legacy database could not be reached or refused the request',
        code: 'MSSQL_UNAVAILABLE',
        correlationId,
      },
      503,
    )
  }
  throw err
})

driverRatingsHandler.use('*', dualAuthMiddleware)

driverRatingsHandler.get('/', requirePermission(Actions.ReadDriverRating), async (c) => {
  const connectionString = await legacyConnectionString(c)
  if (connectionString === null) return notConfigured(c)

  // Separate call: SQL Server resolves columns at parse time (see driver-planning.ts).
  await executeSql(connectionString, ENSURE_CONFIRMED_TABLE_SQL)
  const { recordset } = await executeSql(connectionString, LIST_SQL)
  const data = (
    recordset as Array<{
      driver_id: number
      driver_name: string | null
      agent_code: string | null
      rating: number | null
    }>
  ).map((row) => ({
    driverId: row.driver_id,
    driverName: row.driver_name,
    agentCode: row.agent_code,
    rating: row.rating,
  }))
  return c.json({ data, meta: { count: data.length } })
})

driverRatingsHandler.put(
  '/',
  requirePermission(Actions.WriteDriverRating),
  meterUsage(Actions.WriteDriverRating),
  validator('json', (value, c) => {
    const parsed = PutRatingsBody.safeParse(value)
    if (!parsed.success) {
      const message = parsed.error.issues
        .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
        .join('; ')
      return c.json({ error: message, code: 'VALIDATION_ERROR' }, 400)
    }
    return parsed.data
  }),
  async (c) => {
    const { ratings } = c.req.valid('json')
    const connectionString = await legacyConnectionString(c)
    if (connectionString === null) return notConfigured(c)

    await executeSql(connectionString, ENSURE_CONFIRMED_TABLE_SQL)
    const { sql, params } = buildWriteSql(ratings)
    const { recordset } = await executeSql(connectionString, sql, { params })

    const statusById = new Map(
      (recordset as Array<{ driver_id: number; status: RatingStatus }>).map((row) => [
        row.driver_id,
        row.status,
      ]),
    )
    const results = ratings.map(({ driverId }) => {
      const status = statusById.get(driverId)
      if (status === undefined) throw new Error(`driver ratings: no status for driver ${driverId}`)
      return { driverId, status }
    })
    const count = (status: RatingStatus) => results.filter((r) => r.status === status).length
    const data = {
      updated: count('updated'),
      unchanged: count('unchanged'),
      unknownDriver: count('unknown_driver'),
      results,
    }
    logger.info('driver ratings written', {
      tenantId: c.get('tenantId'),
      userId: c.get('userId'),
      apiClientId: c.get('apiClient')?.id,
      updated: data.updated,
      unchanged: data.unchanged,
      unknownDriver: data.unknownDriver,
      correlationId: c.get('correlationId'),
    })
    return c.json({ data })
  },
)
