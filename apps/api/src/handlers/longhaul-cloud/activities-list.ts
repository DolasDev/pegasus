// ---------------------------------------------------------------------------
// Cloud-direct longhaul `GET /activities` (LIST) handler.
//
// Backs the Services board (formerly "Dispatch Activities") — the first Operations screen whose unit
// of work is the ACTIVITY rather than the shipment. Every other longhaul list
// endpoint answers "which orders/trips match?"; this one answers "what has to
// happen on these dates?", which is the question a dispatcher actually opens
// their morning with.
//
// Mounted in app.ts ahead of the /onprem/longhaul/* wildcard proxy, like every
// other cloud-direct GET, so Hono route precedence lands it here.
//
// ONE round trip. `LongDistanceDispatchActivity` joins straight to
// `v_longhaul_shipments_v2` on order_num, and that join is what makes the
// shipment-level filters (dispatcher, short haul) expressible in SQL on an
// activity query — no post-fetch pass, no second query, and `meta.count` stays
// truthful for free.
//
// Two deliberate departures from shipments-list.ts, both scars:
//   - EXPLICIT column list, never `a.*` alongside aliases. A projected column
//     whose name an alias reuses makes the mssql driver hand back an ARRAY for
//     that key instead of a scalar (#575).
//   - Plain SELECT, no `FOR JSON`. FOR JSON omits NULL-valued keys unless told
//     otherwise, which is the whole #629/#634 family of bugs. Nothing here needs
//     JSON aggregation, so the trap is simply not entered.
//
// READ-ONLY. `LongDistanceDispatchActivity` carries enabled AFTER triggers, but
// those only bite writes that use a bare OUTPUT clause.
// ---------------------------------------------------------------------------

import type { Handler } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type { LonghaulShipmentViewColumn } from '@pegasus/longhaul-contracts'
import type { AppEnv } from '../../types'
import { db } from '../../db'
import { executeSql, type SqlParam } from '../../lib/mssql-executor-client'
import { logger } from '../../lib/logger'
import { resolveLonghaulReadScope } from '../../lib/longhaul-read-scope'
import { CATALOG_SQL, catalogFrom } from '../../lib/itinerary/fetch'
import { arrivalsByKey } from '../../lib/itinerary/act-facts'
import { longhaulActivityKey } from '../../lib/itinerary/longhaul-activity-rows'
import { actualWeight } from '../../lib/itinerary/values'
import { laborByActivity, type BoardLabor } from '../../lib/labor-on-activities'
import {
  buildLocalBoardSql,
  localBoardRows,
  sortBoardRows,
} from '../../lib/itinerary/services-board-local'

/**
 * Hard cap on returned activities. Mirrors the shipments board's contract: past
 * this the response is a 400 telling the user to narrow, not a truncated list
 * that silently lies about what is scheduled.
 *
 * Activities outnumber shipments several-to-one (one order yields a PACK, a
 * LOAD, a DELIVERY and any extras), so the UI seeds a default date range rather
 * than opening on everything — see ACTIVITIES_DEFAULT_RANGE_DAYS in the client.
 */
const ACTIVITY_RESULT_LIMIT = 1000
// One more than the limit, so a run-away query still comes back small enough to
// answer with the 400 instead of dragging 100k rows through the executor.
const ACTIVITY_ROW_CAP = ACTIVITY_RESULT_LIMIT + 1

const A = 'a' // LongDistanceDispatchActivity
const S = 's' // v_longhaul_shipments_v2
const TM = 'tm' // TripMaster (joined only for driver-scoped callers)

/**
 * The day an activity is scheduled for — what the board filters, sorts, and
 * prints as "Date".
 *
 * `estimated_date` alone is NOT that day. It is the ETA, and the catalog only
 * gives an ETA to types flagged `isHasETA`; origin-side work (PACK, LOAD, XPU,
 * R19I on NW) is `isHasETA = 0` and never gets one. On NW prod 13,831 of
 * 13,897 PACKs and 14,176 of 14,235 LOADs have a NULL `estimated_date`, so a
 * range on it alone made those types disappear from the board ("not all
 * activity types are showing"). Those rows are scheduled by `planned_start`,
 * the same fallback the Gantt's arrival-window field uses
 * (`estimated_date ?? planned_start`).
 *
 * A point date, not a span: see buildActivitiesSql on why `planned_end` stays
 * out of it.
 */
const SCHEDULED_DATE = `COALESCE(${A}.estimated_date, ${A}.planned_start)`

/**
 * Filters the board sends, URL-encoded as `?filters=<json>`.
 *
 * The multi-selects arrive as react-select option objects (`{ label, value }`),
 * matching every other longhaul list endpoint. `date_range` is the exception:
 * it is a plain `[from, to]` pair of `YYYY-MM-DD` strings.
 */
interface ActivityFilters {
  /** Inclusive `[from, to]` of `YYYY-MM-DD` date-only strings. */
  date_range?: [string | null, string | null]
  /**
   * Activity-type ABBREVIATIONS, not codes.
   *
   * The client populates this control from `filterOptions.activityType`, which
   * reference-data.ts builds by de-duplicating `Longhaul_ActivityType`.
   * ABBREVIATION — so it is the abbreviation that arrives here, and filtering
   * on `ActivityType_code` would return nothing for every type whose code
   * differs from its abbreviation. Planning's "Last Activity" filter matches
   * the same token, for the same reason.
   *
   * One abbreviation can cover several codes (that is what the de-duplication
   * means); matching the abbreviation therefore selects all of them, which is
   * what a dispatcher picking "PACK" intends.
   */
  activity_type?: Array<{ value: string }>
  /** `v_longhaul_shipments_v2.haul_mode` values (the SHAUL_LIST codes). */
  short_haul?: Array<{ value: string }>
  /** `v_longhaul_shipments_v2.operations_id` — the dispatcher's salesman code. */
  operations_id?: Array<{ value: string }>
  /**
   * `branches.branch_id` codes, matched against the ORDER's branch
   * (`v_longhaul_shipments_v2.branch`, i.e. `sales.branch`) — the dimension the
   * legacy longhaul/CPnD browse filters with `Branch(xx)`. Local jobs match
   * their SERVICE branch instead; see services-board-local.ts.
   */
  office?: Array<{ value: string }>
}

interface ActivityQuery {
  filters?: ActivityFilters
  sortBy?: { value?: string; order?: string }
}

/**
 * Sortable columns, whitelisted: an ORDER BY identifier cannot be
 * parameterized, so the map is the only thing standing between `sortBy` and SQL
 * injection. Keys are what the UI's column headers emit.
 */
const SORTABLE_COLUMNS: Record<string, string> = {
  scheduled_date: SCHEDULED_DATE,
  actual_date: `${A}.actual_date`,
  activity_type: 'at.abbreviation',
  order_num: `${A}.order_num`,
  status: `${A}.status`,
  driver_name: 'drv.driver_name',
  city: `${A}.city`,
  state: `${A}.state`,
  shipper_name: `${S}.shipper_name`,
  dispatcher: `${S}.last_name`,
}

/** For the saved-filter schema's sort enum (lib/services-filter-query.ts), which a test pins to this. */
export const ACTIVITY_SORT_KEYS = Object.keys(SORTABLE_COLUMNS)

/**
 * Default ordering: the board is a work queue, so the soonest-dated activity
 * comes first, and `id` breaks ties so paging/caps are deterministic rather
 * than at the mercy of the query plan.
 */
const DEFAULT_ORDER_BY = `${SCHEDULED_DATE} ASC, ${A}.id ASC`

/** Accumulates WHERE clauses' bound params. Same pattern as shipments-list. */
class ParamBag {
  readonly params: SqlParam[] = []
  private seq = 0
  bind(value: unknown): string {
    const name = `p${this.seq++}`
    this.params.push({ name, value })
    return `@${name}`
  }
}

/**
 * Shipment-view columns this query reads, each paired with the alias it is
 * projected under.
 *
 * Typed as `LonghaulShipmentViewColumn` on purpose: that union is the checked-in
 * manifest of what `v_longhaul_shipments_v2` actually projects, and naming a
 * column the view does not have is the exact bug class that shipped four
 * production defects (#569-#571, #4) as blank cells. Here it is a compile error.
 *
 * Every one is aliased away from its source name so nothing in the output can
 * collide with an activity column — `${A}.state` and `${S}.consignee_state`
 * would otherwise both want to be `state`, and two output columns of one name
 * make the mssql driver return an ARRAY for that key (#575).
 *
 * (`last_name` really is the dispatcher's surname — the legacy entity exposed it
 * as `OpsLastName`, which is why #570 read a field that never existed.)
 */
const SHIPMENT_COLUMNS: ReadonlyArray<[LonghaulShipmentViewColumn, string]> = [
  ['shipper_name', 'shipper_name'],
  ['shipper_city', 'origin_city'],
  ['shipper_state', 'origin_state'],
  ['consignee_city', 'destination_city'],
  ['consignee_state', 'destination_state'],
  ['haul_mode', 'haul_mode'],
  ['shaul', 'shaul'],
  ['operations_id', 'operations_id'],
  ['last_name', 'dispatcher_last_name'],
  ['total_est_wt', 'total_est_wt'],
]

/**
 * The projection. Spelled out column by column — see the header note on #575.
 *
 * Everything the card renders comes from here; the board makes no second call
 * to resolve a type code, a driver name, or a dispatcher.
 */
const SELECT_COLUMNS = [
  `${A}.id`,
  `${A}.order_num`,
  `${A}.TripMaster_id`,
  `${A}.ActivityType_code`,
  `${A}.estimated_date`,
  `${A}.actual_date`,
  `${A}.planned_start`,
  `${A}.planned_end`,
  `${SCHEDULED_DATE} AS scheduled_date`,
  `${A}.status`,
  `${A}.street`,
  `${A}.unit`,
  `${A}.city`,
  `${A}.state`,
  `${A}.zip`,
  `${A}.is_active`,
  `${A}.is_confirmed`,
  `${A}.is_committed`,
  `${A}.assigned_driver_id`,
  `${A}.assigned_agent_code`,
  'at.name AS activity_type_name',
  'at.abbreviation AS activity_type_abbreviation',
  'drv.driver_name AS driver_name',
  ...SHIPMENT_COLUMNS.map(([col, alias]) => `${S}.${col} AS ${alias}`),
  'ps.weight AS actual_weight',
].join(', ')

const FROM_AND_JOINS =
  ` FROM LongDistanceDispatchActivity AS ${A}` +
  ` LEFT JOIN Longhaul_ActivityType AS at ON ${A}.ActivityType_code = at.code` +
  ` LEFT JOIN v_longhaul_drivers AS drv ON ${A}.assigned_driver_id = drv.driver_id` +
  ` LEFT JOIN v_longhaul_shipments_v2 AS ${S} ON ${A}.order_num = ${S}.order_num` +
  // The actual weight is `sales.weight`, NOT the view's own `weight` (a
  // different number; see ShipmentCard). TOP (1) because `sales` is 1:1 with an
  // order by convention only, and a stray second row must not double the card.
  ` OUTER APPLY (SELECT TOP (1) sal.weight FROM sales AS sal WHERE sal.order_num = ${A}.order_num) AS ps`

const TRIP_OWNER_JOIN = ` LEFT JOIN TripMaster AS ${TM} ON ${A}.TripMaster_id = ${TM}.id`

/**
 * Build the one query the handler runs.
 *
 * The date range filters SCHEDULED_DATE — the activity's scheduled day —
 * and deliberately not an overlap test against `planned_start`/`planned_end`.
 * On this data `planned_end < planned_start` is legitimate rather than corrupt
 * (#619/#622), so an overlap predicate quietly drops the inverted spans.
 */
function buildActivitiesSql(query: ActivityQuery, bag: ParamBag, scopeDriverId?: number): string {
  const where: string[] = []
  // Driver-scoped caller: the row must be theirs by assignment or by trip
  // ownership. Applied regardless of client filters; the id is a bound param.
  if (scopeDriverId !== undefined) {
    const me = bag.bind(scopeDriverId)
    where.push(`(${A}.assigned_driver_id = ${me} OR ${TM}.driver_id = ${me})`)
  }
  const f = query.filters ?? {}

  if (f.date_range) {
    const [from, to] = f.date_range
    // Both bounds are INCLUSIVE whole days — "the 4th through the 8th" includes
    // the 8th.
    //
    // The upper bound is `< @to + 1 day` rather than `<= @to` because the column
    // holds a calendar day in a DATETIME. It is *supposed* to be a naive
    // midnight, and lib/longhaul-date-only.ts now normalizes every write to one
    // — but that guard landed in #534, and rows written before it (by the
    // tenant-web pickers that persisted `toISOString()` off a local Date) still
    // carry times like `05:00:00`. `<= '2026-09-17'` compares against
    // `2026-09-17 00:00:00` and silently drops every one of them, which on a
    // board whose entire job is "show me this date" is the worst possible way
    // to be wrong.
    if (from) where.push(`${SCHEDULED_DATE} >= ${bag.bind(from)}`)
    if (to) where.push(`${SCHEDULED_DATE} < DATEADD(day, 1, ${bag.bind(to)})`)
  }

  if (f.activity_type?.length) {
    const vals = f.activity_type.map((t) => t.value).filter(Boolean)
    if (vals.length) {
      // `at.abbreviation`, NOT `a.ActivityType_code` — see ActivityFilters above.
      where.push(`at.abbreviation IN (${vals.map((v) => bag.bind(v)).join(', ')})`)
    }
  }

  // Short haul and dispatcher are SHIPMENT attributes reached through the
  // order_num join. Filtering them in SQL (not in JS after the fetch) also
  // dodges the padded-nvarchar trap that silently dropped import_export codes
  // in #628: MSSQL's comparison ignores trailing spaces, `===` does not.
  if (f.short_haul?.length) {
    const vals = f.short_haul.map((s) => s.value).filter(Boolean)
    if (vals.length) {
      where.push(`${S}.haul_mode IN (${vals.map((v) => bag.bind(v)).join(', ')})`)
    }
  }

  if (f.operations_id?.length) {
    const vals = f.operations_id.map((o) => o.value).filter(Boolean)
    if (vals.length) {
      where.push(`${S}.operations_id IN (${vals.map((v) => bag.bind(v)).join(', ')})`)
    }
  }

  if (f.office?.length) {
    const vals = f.office.map((o) => o.value).filter(Boolean)
    if (vals.length) {
      where.push(`${S}.branch IN (${vals.map((v) => bag.bind(v)).join(', ')})`)
    }
  }

  // Object.hasOwn, not a bare index: a plain object literal inherits from
  // Object.prototype, so `sortBy.value = 'constructor'` (or toString/valueOf/
  // hasOwnProperty) returns a truthy *function* and would sail past the
  // whitelist, interpolating its source into the ORDER BY. `value` is also
  // type-checked at runtime because the whole query is `JSON.parse(...) as
  // ActivityQuery` — the cast erases, nothing validates it. Same guard as
  // shipments-list.ts (#736).
  const requested = query.sortBy?.value
  const sortCol =
    typeof requested === 'string' && Object.hasOwn(SORTABLE_COLUMNS, requested)
      ? SORTABLE_COLUMNS[requested]
      : undefined
  const orderBy = sortCol
    ? `${sortCol} ${query.sortBy?.order === 'desc' ? 'DESC' : 'ASC'}, ${A}.id ASC`
    : DEFAULT_ORDER_BY

  return (
    `SELECT TOP (${ACTIVITY_ROW_CAP}) ${SELECT_COLUMNS}` +
    FROM_AND_JOINS +
    (scopeDriverId !== undefined ? TRIP_OWNER_JOIN : '') +
    (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
    ` ORDER BY ${orderBy}`
  )
}

/**
 * Each row with `driver_arrived_at`: when a driver tapped "I've arrived" on that
 * act in the mobile app (an ARRIVED act fact, lib/itinerary/act-facts.ts), else
 * null. A failed fact read drops the badge, never the board.
 */
async function withDriverArrivals(
  db: PrismaClient,
  rows: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  const keyOf = (r: Record<string, unknown>) =>
    typeof r['row_key'] === 'string' ? r['row_key'] : longhaulActivityKey(String(r['id']))
  let arrivals = new Map<string, { at: string }>()
  try {
    arrivals = await arrivalsByKey(db, rows.map(keyOf))
  } catch (err) {
    logger.warn('activities-list: driver arrivals unavailable', { error: String(err) })
  }
  return rows.map((r) => ({ ...r, driver_arrived_at: arrivals.get(keyOf(r))?.at ?? null }))
}

/**
 * Each row with `labor`: who is assigned to it, by name, or null. A local row
 * already carries its job's helpers (services-board-local.ts) and is skipped
 * here, since a job id can equal an activity id. A failed read drops the icon,
 * never the board.
 */
async function withLabor(
  db: PrismaClient,
  tenantId: string,
  rows: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  const isLocal = (r: Record<string, unknown>) => r['source'] === 'local'
  let labor = new Map<number, BoardLabor>()
  try {
    labor = await laborByActivity(
      db,
      tenantId,
      rows.filter((r) => !isLocal(r)).map((r) => Number(r['id'])),
    )
  } catch (err) {
    logger.warn('activities-list: labor unavailable', { error: String(err) })
  }
  return rows.map((r) => (isLocal(r) ? r : { ...r, labor: labor.get(Number(r['id'])) ?? null }))
}

export const longhaulActivitiesListHandler: Handler<AppEnv> = async (c) => {
  const tenantId = c.get('tenantId')
  const correlationId = c.get('correlationId')

  const tenant = await db.tenant.findUnique({
    where: { id: tenantId },
    select: { mssqlConnectionString: true },
  })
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

  // No longhaulClient preflight, unlike shipments-list: nothing in this query
  // is per-client. That handler needs it only to resolve the client's
  // import/export code set, which has no analogue here.

  // Non-Operations callers only see their own driver's activities; an unmapped
  // one sees nothing (and costs no query).
  const scope = await resolveLonghaulReadScope(c)
  if (scope.kind === 'none') {
    return c.json({ data: [], meta: { count: 0 } })
  }

  let query: ActivityQuery = {}
  const rawFilters = c.req.query('filters')
  if (rawFilters) {
    try {
      query = JSON.parse(rawFilters) as ActivityQuery
    } catch {
      return c.json({ error: 'Invalid filters JSON', code: 'VALIDATION_ERROR', correlationId }, 400)
    }
  }

  // `?include=local` adds local dispatch jobs, one row per act
  // (lib/itinerary/services-board-local.ts). Operations callers only: a
  // driver-scoped caller is scoped by their LONGHAUL id here, and their local
  // work is on /me/itinerary, which knows both ids. Off, the handler is exactly
  // the longhaul-only query it always was.
  const includeLocal = c.req.query('include') === 'local' && scope.kind === 'all'

  try {
    const bag = new ParamBag()
    const sql = buildActivitiesSql(query, bag, scope.kind === 'driver' ? scope.driverId : undefined)
    let rows: unknown[]
    if (!includeLocal) {
      const { recordset } = await executeSql(tenant.mssqlConnectionString, sql, {
        params: bag.params,
      })
      rows = recordset as unknown[]
    } else {
      // One executor call: activities, the type catalog (to name and sequence
      // local tokens), and local jobs. The SQL ORDER BY no longer decides the
      // order of a merged list, so it is re-sorted on the same keys in JS.
      const filters = query.filters ?? {}
      const localSql = buildLocalBoardSql(filters, (v) => bag.bind(v))
      const { recordsets } = await executeSql(
        tenant.mssqlConnectionString,
        `${sql};\n${CATALOG_SQL};\n${localSql}`,
        { params: bag.params },
      )
      const activities = ((recordsets[0] ?? []) as Array<Record<string, unknown>>).map((r) => ({
        ...r,
        row_key: longhaulActivityKey(String(r['id'])),
        source: 'longhaul',
      }))
      const local = localBoardRows(recordsets[2] ?? [], catalogFrom(recordsets[1] ?? []), filters)
      rows = sortBoardRows([...activities, ...local], query.sortBy)
    }

    if (rows.length > ACTIVITY_RESULT_LIMIT) {
      return c.json(
        {
          error: 'Too many activities — please narrow your date range or filters.',
          code: 'RESULT_LIMIT_EXCEEDED',
          correlationId,
        },
        400,
      )
    }

    const boardRows = (rows as Array<Record<string, unknown>>).map((r) => ({
      ...r,
      actual_weight: actualWeight(r['actual_weight']) ?? null,
    }))
    const arrived = await withDriverArrivals(c.get('db'), boardRows)
    // Labor is for Operations callers only: a trip's driver also gets activities
    // assigned to another driver, whose crew the Labor tab would not show them.
    const data =
      scope.kind === 'all'
        ? await withLabor(c.get('db'), tenantId, arrived)
        : arrived.map((r) => ({ ...r, labor: null }))

    return c.json({
      data,
      meta: { count: rows.length },
    })
  } catch (err) {
    logger.error('longhaul cloud activities-list failed', { error: String(err) })
    return c.json(
      { error: 'Failed to fetch activities', code: 'INTERNAL_ERROR', correlationId },
      500,
    )
  }
}
