// ---------------------------------------------------------------------------
// pegII-backed DriverGateway — a driver's financials from the on-prem
// `Pegasus.Api` via the WireGuard tunnel. Mirrors pegii-salesman.gateway.ts.
//
// Each read is gated on its own capability so a site running an older build fails
// with a stable PEGII_API_CAPABILITY_MISSING rather than an ambiguous 404.
// ---------------------------------------------------------------------------

import type { DriverGateway } from './driver.gateway'
import type { PegiiCaller } from '../lib/pegii-request-context'
import { createPegiiApiClient, type PegiiApiClient } from '../lib/pegii-api-client'
import { mapPegiiDriverFinancials, mapPegiiDriverPayDetail } from './pegii/pegii-driver.mapper'
import type { PegiiDriverFinancialsDto, PegiiDriverPayDetailDto } from './pegii/pegii-driver.dto'
import { requirePegiiCapabilities, PegiiCapabilities } from '../lib/pegii-capabilities'

export interface PegiiDriverGatewayOptions {
  tenantId: string
  baseUrl: string
  /** Test seam: inject a stub PegiiApiClient instead of the tunnel-backed one. */
  client?: PegiiApiClient
  /** Who is calling (cloud-issued token + x-correlation-id). */
  caller?: PegiiCaller
  /** Test seam: the /version capability gate. */
  requireCapabilities?: typeof requirePegiiCapabilities
}

export function createPegiiDriverGateway(opts: PegiiDriverGatewayOptions): DriverGateway {
  const client =
    opts.client ??
    createPegiiApiClient({
      tenantId: opts.tenantId,
      baseUrl: opts.baseUrl,
      ...(opts.caller ? { caller: opts.caller } : {}),
    })
  const requireCaps = opts.requireCapabilities ?? requirePegiiCapabilities

  return {
    async getFinancials(driverId) {
      await requireCaps(opts.baseUrl, [PegiiCapabilities.DriversFinancials], {
        ...(opts.caller ? { correlationId: opts.caller.correlationId } : {}),
      })
      const dto = await client.get<PegiiDriverFinancialsDto>(
        `/api/v1/pegii/drivers/${encodeURIComponent(String(driverId))}/financials`,
      )
      return mapPegiiDriverFinancials(dto)
    },

    async getPayDetail(driverId) {
      await requireCaps(opts.baseUrl, [PegiiCapabilities.DriversFinancialsDetails], {
        ...(opts.caller ? { correlationId: opts.caller.correlationId } : {}),
      })
      const dto = await client.get<PegiiDriverPayDetailDto>(
        `/api/v1/pegii/drivers/${encodeURIComponent(String(driverId))}/financials/details`,
      )
      return mapPegiiDriverPayDetail(dto)
    },
  }
}
