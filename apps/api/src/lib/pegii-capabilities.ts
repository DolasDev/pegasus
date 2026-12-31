// ---------------------------------------------------------------------------
// pegII capability probe — what a tenant's on-prem pegII API build supports.
//
// Sites auto-update on their own cadence, and features that need auth are only
// mapped when the site has cloud auth configured, so "the route 404'd" is
// ambiguous: an old build, an unconfigured site, or a real not-found. `GET
// /api/v1/pegii/version` (deliberately unauthenticated on the pegII side)
// resolves it: it lists the capabilities this site serves right now, e.g.
// `pegii.cloud-auth.v1`, `pegii.email.v1`. A bridge call that needs a capability
// asks here first and fails with PEGII_API_CAPABILITY_MISSING (→ 503) instead of
// a confusing 404.
//
// Cached per site for a few minutes; a site without /version (an older build)
// reports no capabilities at all.
// ---------------------------------------------------------------------------

import { tunnelFetch, TunnelError } from './tunnel-client'
import { PegiiApiError } from './pegii-api-error'

/** Capability strings the platform currently depends on (see movemanager VersionEndpoints). */
export const PegiiCapabilities = {
  Version: 'pegii.version.v1',
  Idempotency: 'pegii.idempotency.v1',
  Email: 'pegii.email.v1',
  /** The site verifies cloud-issued tokens (lib/pegii-token.ts) and routes by `cid`. */
  CloudAuth: 'pegii.cloud-auth.v1',
  /** `GET /api/v1/pegii/salesmen` — the paged salesman directory (cloud identity I3). */
  SalesmenList: 'pegii.salesmen.list.v1',
  /** `GET /api/v1/pegii/orders/search` — live order search over `sales` (NW pulse Phase 5). */
  OrdersSearch: 'pegii.orders.search.v1',
  /**
   * v1 plus `dateField` del_date | plan_del | sit_date | lng_dis_del_plan and the
   * `longDistancePlanned` result field. Required only for the new date fields.
   */
  OrdersSearchV2: 'pegii.orders.search.v2',
  /** `PATCH /api/v1/pegii/orders/{n}` — allowlisted order write-back (sdk-feedback 0044). */
  OrdersWrite: 'pegii.orders.write.v1',
  /**
   * `GET /api/v1/pegii/drivers/{driverId}/financials` — a driver's running balance,
   * escrow held, last month-end and pending settlement (driver dashboard). Service-only
   * auth on the site: a cloud token with no `scp`.
   */
  DriversFinancials: 'pegii.drivers.financials.v1',
  /**
   * `GET /api/v1/pegii/drivers/{driverId}/financials/details` — the settlements and
   * deductions behind those balances (driver pay detail). Same service-only auth.
   */
  DriversFinancialsDetails: 'pegii.drivers.financials.details.v1',
  /**
   * Task create / read / close: `/api/v1/pegii/orders/{n}/tasks` and `/api/v1/pegii/tasks[...]`
   * (NW pulse Phase 6). Required on reads too: without it the site has no task routes.
   */
  Tasks: 'pegii.tasks.v1',
  /**
   * The `Paperwork Submitted` task type, and the `Task.Completed` outbox event for
   * tasks Pegasus created (driver "paperwork submitted"). Both ship in one build.
   */
  TasksPaperwork: 'pegii.tasks.paperwork.v1',
  /**
   * `POST /api/v1/pegii/orders/{n}/memos` + `GET /api/v1/pegii/memo-types` — add a
   * desktop order memo; the site's memo-type labels (NW pulse Phase 7).
   */
  Memos: 'pegii.memos.v1',
  /**
   * `GET /api/v1/pegii/orders/{n}/services` — an order's service authorizations,
   * third-party services and crates (driver Approvals tab). Read-only.
   */
  OrdersServices: 'pegii.orders.services.v1',
  /**
   * `POST /api/v1/pegii/text-messages/{id}/read` (the desktop store's read mirror) +
   * `GET /api/v1/pegii/text-messages/{id}/links` (conversation → orders/employees).
   * Keyed by the RingCentral message id (NW pulse Phase 7).
   */
  TextMessages: 'pegii.text-messages.v1',
  /**
   * The cloud warehouse map: e-ticket and piece type on located units, and
   * `GET /api/v1/pegii/warehouse/handling-units/find` (search by e-ticket or code).
   * The location list and unit counts don't need it; unit details and search do.
   */
  WarehouseMap: 'pegii.warehouse.map.v1',
} as const

export interface PegiiVersionInfo {
  version: string | null
  capabilities: string[]
}

const CACHE_TTL_MS = 5 * 60 * 1000
const cache = new Map<string, { info: PegiiVersionInfo; fetchedAt: number }>()

/** Test seam. */
export function __resetPegiiCapabilityCacheForTests(): void {
  cache.clear()
}

export interface PegiiProbeOptions {
  now?: () => number
  timeoutMs?: number
  /** Forwarded as `x-correlation-id` so the site's logs join back to the cloud request. */
  correlationId?: string
}

export async function getPegiiVersionInfo(
  baseUrl: string,
  opts: PegiiProbeOptions = {},
): Promise<PegiiVersionInfo> {
  const now = opts.now ?? Date.now
  const hit = cache.get(baseUrl)
  if (hit && now() - hit.fetchedAt < CACHE_TTL_MS) return hit.info

  let res
  try {
    res = await tunnelFetch(`${baseUrl}/api/v1/pegii/version`, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        ...(opts.correlationId ? { 'x-correlation-id': opts.correlationId } : {}),
      },
      ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    })
  } catch (err) {
    if (err instanceof TunnelError) {
      throw new PegiiApiError('PEGII_API_TUNNEL_ERROR', `${err.code}: ${err.message}`)
    }
    throw err
  }

  let info: PegiiVersionInfo
  if (res.status === 404) {
    info = { version: null, capabilities: [] }
  } else if (!res.ok) {
    throw new PegiiApiError(
      'PEGII_API_HTTP_ERROR',
      `pegII /version returned ${res.status}`,
      res.status,
    )
  } else {
    let json: { data?: { version?: unknown; capabilities?: unknown } }
    try {
      json = (await res.json()) as typeof json
    } catch {
      throw new PegiiApiError(
        'PEGII_API_BAD_ENVELOPE',
        'pegII /version returned a non-JSON body',
        res.status,
      )
    }
    const caps = json.data?.capabilities
    info = {
      version: typeof json.data?.version === 'string' ? json.data.version : null,
      capabilities: Array.isArray(caps)
        ? caps.filter((c): c is string => typeof c === 'string')
        : [],
    }
  }
  cache.set(baseUrl, { info, fetchedAt: now() })
  return info
}

/** Throws PEGII_API_CAPABILITY_MISSING unless the site advertises every capability given. */
export async function requirePegiiCapabilities(
  baseUrl: string,
  required: readonly string[],
  opts: PegiiProbeOptions = {},
): Promise<void> {
  const info = await getPegiiVersionInfo(baseUrl, opts)
  const missing = required.filter((c) => !info.capabilities.includes(c))
  if (missing.length > 0) {
    throw new PegiiApiError(
      'PEGII_API_CAPABILITY_MISSING',
      `this site's pegII API (${info.version ?? 'unknown version'}) does not support: ${missing.join(', ')}`,
    )
  }
}
