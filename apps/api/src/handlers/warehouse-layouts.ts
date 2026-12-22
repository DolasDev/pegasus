// ---------------------------------------------------------------------------
// Warehouse layouts — /api/v1/warehouse-layouts (plans/in-progress/warehouse-map.md).
//
// A tenant publishes a warehouse map (a layout file) through the SDK, and staff view it in
// tenant-web with live MoveManager stock. Dual-auth (vnd_ key or session) + Cedar:
//   PublishWarehouseLayout: preview, validate, publish, rollback
//   ReadWarehouseMap: list, get, versions, locations, stock, units, find
//
// GET /schema is public and lives in warehouse-layout-schema-handler.ts, mounted ahead of this.
//
// Publish reads every location of the layout's company from the site and links positions to
// them by name. It never creates or renames a location, and if the site can't be reached
// nothing is saved. Rollback reuses the saved links, so it needs no site. The site's errors
// map through pegiiApiErrorToHttp: unreachable 502, not configured or too old 503.
// ---------------------------------------------------------------------------

import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Prisma, PrismaClient } from '@prisma/client'
import {
  DomainError,
  expandLayout,
  layoutToShapes,
  normalizeLocationName,
  WAREHOUSE_LAYOUT_LIMITS,
  type ExpandedLayout,
} from '@pegasus/domain'
import type { AppEnv } from '../types'
import { Actions } from '../authz/actions'
import { dualAuthMiddleware } from '../middleware/dual-auth'
import { requirePermission } from '../middleware/rbac'
import { logger } from '../lib/logger'
import { PegiiApiError, pegiiApiErrorToHttp } from '../lib/pegii-api-client'
import { resolvePegiiCaller } from '../lib/pegii-request-context'
import { parseWarehouseLayout } from '../lib/warehouse-layout-schema'
import { bindLocations, layoutReport, type LocationBinding } from '../lib/warehouse-layout-bindings'
import { renderPreviewSvg } from '../lib/warehouse-layout-svg'
import { resolveWarehouseGateway } from '../gateways/warehouse-gateway.factory'
import type { WarehouseGateway, WarehouseUnit } from '../gateways/warehouse.gateway'
import {
  createWarehouseLayoutRepository,
  type WarehouseLayoutRow,
} from '../repositories/warehouse-layout.repository'

type Ctx = Context<AppEnv>

/** Layout-key slug. `schema`, `preview` and `locations` name routes, so they can't be keys. */
const KEY_RE = /^[a-z][a-z0-9_-]{0,63}$/
const RESERVED_KEYS = new Set(['schema', 'preview', 'locations'])

const limitBody = bodyLimit({
  maxSize: WAREHOUSE_LAYOUT_LIMITS.bytes + 4096,
  onError: (c) =>
    c.json(
      {
        error: `The layout is over ${WAREHOUSE_LAYOUT_LIMITS.bytes / 1024} KB.`,
        code: 'LAYOUT_TOO_LARGE',
      },
      413,
    ),
})

function fail(c: Ctx, status: 400 | 404 | 409, code: string, error: string, extra: object = {}) {
  return c.json({ error, code, ...extra }, status)
}

function siteFailure(c: Ctx, err: unknown) {
  if (!(err instanceof PegiiApiError)) throw err
  const http = pegiiApiErrorToHttp(err)
  logger.warn('warehouse layout: site call failed', { code: err.code, message: err.message })
  return c.json({ error: http.message, code: http.code }, http.status as 404 | 502 | 503)
}

function keyOf(c: Ctx): string | null {
  const key = c.req.param('key') ?? ''
  return KEY_RE.test(key) && !RESERVED_KEYS.has(key) ? key : null
}

const badKey = (c: Ctx) =>
  fail(
    c,
    400,
    'VALIDATION_ERROR',
    'The key must be a lowercase slug, and not schema, preview or locations.',
  )

async function readBody(c: Ctx): Promise<Record<string, unknown> | null> {
  const body: unknown = await c.req.json().catch(() => null)
  return body && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null
}

/** The company a layout is for: `company` (a Company code) or the tenant's default. */
async function findCompany(db: PrismaClient, tenantId: string, code: unknown) {
  if (code !== undefined && typeof code !== 'string') return null
  return db.company.findFirst({
    where: { tenantId, isActive: true, ...(code ? { code } : { isDefault: true }) },
    select: { id: true, code: true },
  })
}

async function gatewayFor(c: Ctx, companyId: string): Promise<WarehouseGateway> {
  return resolveWarehouseGateway(c.get('db'), c.get('tenantId'), () =>
    resolvePegiiCaller(c, { companyId }),
  )
}

function toSummary(row: WarehouseLayoutRow) {
  return {
    key: row.layoutKey,
    version: row.version,
    status: row.status,
    title: row.title,
    companyId: row.companyId,
    publishedBy: row.publishedBy,
    createdAt: row.createdAt.toISOString(),
  }
}

/** The stored layout, re-expanded, with its drawing. Clients never parse the file themselves. */
function toFull(row: WarehouseLayoutRow) {
  const expanded = expandLayout(row.definition as never)
  return {
    ...toSummary(row),
    definition: row.definition,
    bindings: row.bindings,
    report: row.report,
    positions: expanded.positions,
    zones: expanded.zones,
    drawing: layoutToShapes(expanded),
  }
}

/** Parse + expand a posted layout; a failure is the 400 response. */
/**
 * Parse + expand a posted layout. A failure is answered like the other validate routes do:
 * validate gets 200 `{ valid: false, errors, warnings }`, publish gets 400 INVALID_LAYOUT.
 */
function prepare(
  c: Ctx,
  raw: unknown,
  write: boolean,
): { expanded: ExpandedLayout } | { response: Response } {
  const parsed = parseWarehouseLayout(raw)
  const problems = parsed.ok
    ? (() => {
        const expanded = expandLayout(parsed.layout)
        return expanded.errors.length
          ? { errors: expanded.errors, warnings: expanded.warnings, expanded: null }
          : { errors: [], warnings: [], expanded }
      })()
    : { errors: parsed.errors, warnings: [], expanded: null }
  if (problems.expanded) return { expanded: problems.expanded }
  const { errors, warnings } = problems
  return {
    response: write
      ? fail(c, 400, 'INVALID_LAYOUT', 'The layout has errors.', { errors, warnings })
      : c.json({ data: { valid: false, errors, warnings } }),
  }
}

export const warehouseLayoutsHandler = new Hono<AppEnv>()
warehouseLayoutsHandler.use('*', dualAuthMiddleware)

// ── POST /preview — draw a layout as SVG; no site, no write ──────────────────
warehouseLayoutsHandler.post(
  '/preview',
  limitBody,
  requirePermission(Actions.PublishWarehouseLayout),
  async (c) => {
    const body = await readBody(c)
    const parsed = parseWarehouseLayout(body?.['layout'])
    if (!parsed.ok) {
      return fail(c, 400, 'INVALID_LAYOUT', 'The layout file is not valid.', {
        errors: parsed.errors,
      })
    }
    const expanded = expandLayout(parsed.layout)
    return c.json({
      data: {
        svg: renderPreviewSvg(layoutToShapes(expanded), parsed.layout.title),
        positions: expanded.positions.length,
        zones: expanded.zones.length,
        errors: expanded.errors,
        warnings: expanded.warnings,
      },
    })
  },
)

// ── GET /locations?company= — the company's MoveManager locations (for `init`) ──
warehouseLayoutsHandler.get(
  '/locations',
  requirePermission(Actions.ReadWarehouseMap),
  async (c) => {
    const company = await findCompany(c.get('db'), c.get('tenantId'), c.req.query('company'))
    if (!company) return fail(c, 404, 'COMPANY_NOT_FOUND', 'No such active company.')
    try {
      const locations = await (await gatewayFor(c, company.id)).listLocations()
      return c.json({ data: locations, meta: { count: locations.length, company: company.code } })
    } catch (err) {
      return siteFailure(c, err)
    }
  },
)

// ── GET / — every published warehouse ────────────────────────────────────────
warehouseLayoutsHandler.get('/', requirePermission(Actions.ReadWarehouseMap), async (c) => {
  const rows = await createWarehouseLayoutRepository(c.get('db')).listActive()
  return c.json({ data: rows.map(toSummary), meta: { count: rows.length } })
})

// ── POST /:key/validate — what publish would say; no write ───────────────────
// ── POST /:key — publish a new version ───────────────────────────────────────
async function validateOrPublish(c: Ctx, write: boolean) {
  const key = keyOf(c)
  if (!key) return badKey(c)
  const body = await readBody(c)
  if (!body)
    return fail(c, 400, 'VALIDATION_ERROR', 'Send { "layout": { ... }, "company": "CODE" }.')
  const prepared = prepare(c, body['layout'], write)
  if ('response' in prepared) return prepared.response
  const { expanded } = prepared

  const tenantId = c.get('tenantId')
  const db = c.get('db')
  const company = await findCompany(db, tenantId, body['company'])
  if (!company) return fail(c, 404, 'COMPANY_NOT_FOUND', 'No such active company.')

  let binding
  try {
    binding = bindLocations(expanded, await (await gatewayFor(c, company.id)).listLocations())
  } catch (err) {
    return siteFailure(c, err)
  }
  const report = layoutReport(expanded, binding)
  if (!write) return c.json({ data: { valid: true, company: company.code, report } })

  const userId = c.get('userId')
  if (!userId)
    throw new DomainError('Authenticated user required to publish a layout', 'UNAUTHENTICATED')
  const result = await createWarehouseLayoutRepository(db).publish({
    tenantId,
    layoutKey: key,
    companyId: company.id,
    title: expanded.layout.title,
    definition: expanded.layout as unknown as Prisma.InputJsonValue,
    bindings: binding.bindings as unknown as Prisma.InputJsonValue,
    report: report as unknown as Prisma.InputJsonValue,
    publishedBy: userId,
  })
  if (!result.ok) {
    return fail(c, 409, 'COMPANY_MISMATCH', `Warehouse ${key} belongs to another company.`, {
      companyId: result.companyId,
    })
  }
  logger.info('warehouse layout published', { tenantId, key, version: result.row.version })
  return c.json({ data: { ...toSummary(result.row), report } }, 201)
}

warehouseLayoutsHandler.post(
  '/:key/validate',
  limitBody,
  requirePermission(Actions.PublishWarehouseLayout),
  (c) => validateOrPublish(c, false),
)

// ── POST /:key/rollback/:version — publish a copy of an older version ────────
warehouseLayoutsHandler.post(
  '/:key/rollback/:version',
  requirePermission(Actions.PublishWarehouseLayout),
  async (c) => {
    const key = keyOf(c)
    if (!key) return badKey(c)
    const version = Number(c.req.param('version'))
    if (!Number.isInteger(version) || version < 1) {
      return fail(c, 400, 'VALIDATION_ERROR', 'Invalid version.')
    }
    const userId = c.get('userId')
    if (!userId)
      throw new DomainError('Authenticated user required to publish a layout', 'UNAUTHENTICATED')
    const result = await createWarehouseLayoutRepository(c.get('db')).rollback({
      tenantId: c.get('tenantId'),
      layoutKey: key,
      version,
      publishedBy: userId,
    })
    if (!result) return fail(c, 404, 'NOT_FOUND', `Version ${version} not found.`)
    // A rollback copies a row of the same key, so its company always matches.
    if (!result.ok) return fail(c, 409, 'COMPANY_MISMATCH', 'Company mismatch.')
    return c.json({ data: toSummary(result.row) }, 201)
  },
)

warehouseLayoutsHandler.post(
  '/:key',
  limitBody,
  requirePermission(Actions.PublishWarehouseLayout),
  (c) => validateOrPublish(c, true),
)

// ── Reads of one warehouse ────────────────────────────────────────────────────

async function activeOr404(c: Ctx): Promise<WarehouseLayoutRow | Response> {
  const key = keyOf(c)
  if (!key) return badKey(c)
  const row = await createWarehouseLayoutRepository(c.get('db')).findActive(key)
  return row ?? fail(c, 404, 'NOT_FOUND', 'No published warehouse with that key.')
}

const bindingsOf = (row: WarehouseLayoutRow) =>
  row.bindings as unknown as Record<string, LocationBinding>

warehouseLayoutsHandler.get(
  '/:key/versions',
  requirePermission(Actions.ReadWarehouseMap),
  async (c) => {
    const key = keyOf(c)
    if (!key) return badKey(c)
    const rows = await createWarehouseLayoutRepository(c.get('db')).listVersions(key)
    return c.json({ data: rows.map(toSummary), meta: { count: rows.length } })
  },
)

// ── GET /:key/stock — unit count per position, plus units with no location ───
warehouseLayoutsHandler.get(
  '/:key/stock',
  requirePermission(Actions.ReadWarehouseMap),
  async (c) => {
    const row = await activeOr404(c)
    if (row instanceof Response) return row
    try {
      const gateway = await gatewayFor(c, row.companyId)
      const [locations, unlocated] = await Promise.all([
        gateway.listLocations(),
        gateway.unlocatedCount(),
      ])
      const byCode = new Map(locations.map((l) => [l.code, l.onHandUnits]))
      const units: Record<string, number> = {}
      for (const [name, b] of Object.entries(bindingsOf(row))) units[name] = byCode.get(b.code) ?? 0
      return c.json({ data: { version: row.version, units, unlocated } })
    } catch (err) {
      return siteFailure(c, err)
    }
  },
)

// ── GET /:key/stock/:code — the units at one linked location ─────────────────
warehouseLayoutsHandler.get(
  '/:key/stock/:code',
  requirePermission(Actions.ReadWarehouseMap),
  async (c) => {
    const row = await activeOr404(c)
    if (row instanceof Response) return row
    const code = c.req.param('code')
    const binding = Object.values(bindingsOf(row)).find((b) => b.code === code)
    if (!binding) return fail(c, 404, 'NOT_FOUND', 'That location is not on this map.')
    try {
      const units = await (await gatewayFor(c, row.companyId)).unitsAt(binding.locationId)
      if (units === null)
        return fail(c, 404, 'NOT_FOUND', 'MoveManager no longer has that location.')
      return c.json({ data: units })
    } catch (err) {
      return siteFailure(c, err)
    }
  },
)

// ── GET /:key/find?q= — e-ticket, HU-/LOT- code, or a position name ───────────
warehouseLayoutsHandler.get(
  '/:key/find',
  requirePermission(Actions.ReadWarehouseMap),
  async (c) => {
    const row = await activeOr404(c)
    if (row instanceof Response) return row
    const q = (c.req.query('q') ?? '').trim()
    if (!q || q.length > 100)
      return fail(
        c,
        400,
        'VALIDATION_ERROR',
        'Give q: an e-ticket, an HU- or LOT- code, or a location name.',
      )

    const bindings = bindingsOf(row)
    const nameByCode = new Map(Object.entries(bindings).map(([name, b]) => [b.code, name]))
    const placed = (units: WarehouseUnit[]) =>
      units.map((u) => ({
        ...u,
        position: u.locationCode ? (nameByCode.get(u.locationCode) ?? null) : null,
      }))

    // Position names on the map always match locally, with no site call: a location can be
    // named "12", so an all-digit query is both an e-ticket and a name.
    const wanted = normalizeLocationName(q)
    const expanded = expandLayout(row.definition as never)
    const positions = [
      ...expanded.positions.map((p) => p.name),
      ...expanded.zones.map((z) => z.name),
    ]
      .filter((name) => normalizeLocationName(name).includes(wanted))
      .slice(0, 200)

    if (/^\d{1,9}$/.test(q) || /^(HU|LOT)-/i.test(q)) {
      try {
        const gateway = await gatewayFor(c, row.companyId)
        const isTicket = /^\d+$/.test(q)
        // MoveManager's canonical code form is upper case (TrackingCode.TryParse).
        const units = isTicket
          ? await gateway.find({ eticket: Number(q) })
          : await gateway.find({ code: q.toUpperCase() })
        return c.json({
          data: { kind: isTicket ? 'eticket' : 'code', units: placed(units), positions },
        })
      } catch (err) {
        return siteFailure(c, err)
      }
    }
    return c.json({ data: { kind: 'location', units: [], positions } })
  },
)

// ── GET /:key — the live version, expanded and drawn ─────────────────────────
warehouseLayoutsHandler.get('/:key', requirePermission(Actions.ReadWarehouseMap), async (c) => {
  const row = await activeOr404(c)
  if (row instanceof Response) return row
  return c.json({ data: toFull(row) })
})
