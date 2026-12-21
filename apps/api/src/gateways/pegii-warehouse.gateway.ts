// ---------------------------------------------------------------------------
// pegII-backed WarehouseGateway over the WireGuard tunnel. The location list and the summary
// count need only the site's Locations build; unit details and search need
// `pegii.warehouse.map.v1` (movemanager plan warehouse-map-lookup).
// ---------------------------------------------------------------------------

import type { z } from 'zod'
import type { PegiiCaller } from '../lib/pegii-request-context'
import {
  createPegiiApiClient,
  isPegiiNotFound,
  PegiiApiError,
  type PegiiApiClient,
} from '../lib/pegii-api-client'
import { requirePegiiCapabilities, PegiiCapabilities } from '../lib/pegii-capabilities'
import type { WarehouseGateway } from './warehouse.gateway'
import {
  PegiiLocationListSchema,
  PegiiUnitListSchema,
  PegiiWorkspaceSummarySchema,
} from './pegii/pegii-warehouse.dto'

const BASE = '/api/v1/pegii/warehouse'

export interface PegiiWarehouseGatewayOptions {
  tenantId: string
  baseUrl: string
  /** Test seam: inject a stub PegiiApiClient instead of the tunnel-backed one. */
  client?: PegiiApiClient
  caller?: PegiiCaller
  /** Test seam: the /version capability gate. */
  requireCapabilities?: typeof requirePegiiCapabilities
}

function parse<S extends z.ZodTypeAny>(schema: S, raw: unknown, what: string): z.output<S> {
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new PegiiApiError(
      'PEGII_API_BAD_ENVELOPE',
      `${what} reply is malformed at ${issue?.path.join('.') || '(root)'}: ${issue?.message ?? ''}`,
    )
  }
  return parsed.data
}

export function createPegiiWarehouseGateway(opts: PegiiWarehouseGatewayOptions): WarehouseGateway {
  const client =
    opts.client ??
    createPegiiApiClient({
      tenantId: opts.tenantId,
      baseUrl: opts.baseUrl,
      ...(opts.caller ? { caller: opts.caller } : {}),
    })
  const requireCaps = opts.requireCapabilities ?? requirePegiiCapabilities
  const requireMap = () =>
    requireCaps(opts.baseUrl, [PegiiCapabilities.WarehouseMap], {
      ...(opts.caller ? { correlationId: opts.caller.correlationId } : {}),
    })

  return {
    async listLocations() {
      let raw: unknown
      try {
        // No skip/take: the site then returns every location. With `take` it caps at 200.
        raw = await client.get<unknown>(`${BASE}/locations`)
      } catch (err) {
        if (isPegiiNotFound(err)) {
          throw new PegiiApiError(
            'PEGII_API_CAPABILITY_MISSING',
            'the site build does not serve warehouse locations yet; update MoveManager on the site',
          )
        }
        throw err
      }
      return parse(PegiiLocationListSchema, raw, 'warehouse locations')
    },

    async unlocatedCount() {
      const raw = await client.get<unknown>(`${BASE}/workspace/summary`)
      return parse(PegiiWorkspaceSummarySchema, raw, 'warehouse summary').unlocated_units
    },

    async unitsAt(locationId) {
      await requireMap()
      let raw: unknown
      try {
        raw = await client.get<unknown>(`${BASE}/locations/${locationId}/handling-units`)
      } catch (err) {
        if (isPegiiNotFound(err)) return null
        throw err
      }
      return parse(PegiiUnitListSchema, raw, 'warehouse units')
    },

    async find(query) {
      await requireMap()
      const raw = await client.get<unknown>(`${BASE}/handling-units/find`, query)
      return parse(PegiiUnitListSchema, raw, 'warehouse search')
    },
  }
}
