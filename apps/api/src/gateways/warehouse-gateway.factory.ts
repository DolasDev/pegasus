// ---------------------------------------------------------------------------
// WarehouseGateway factory. One source and no fallback: a tenant with no reachable pegII target
// throws PEGII_API_NOT_CONFIGURED (-> 503). Same shape as order-services-gateway.factory.ts.
// The caller picks the company database: resolvePegiiCaller(c, { companyId }).
// ---------------------------------------------------------------------------

import type { PrismaClient } from '@prisma/client'
import type { PegiiCaller } from '../lib/pegii-request-context'
import { resolvePegiiOverlayTarget } from '../lib/pegii-overlay-target'
import { PegiiApiError } from '../lib/pegii-api-client'
import type { WarehouseGateway } from './warehouse.gateway'
import { createPegiiWarehouseGateway } from './pegii-warehouse.gateway'

export async function resolveWarehouseGateway(
  db: PrismaClient,
  tenantId: string,
  /** Resolves the calling principal + company; invoked only when a gateway is built. */
  callerOf: () => Promise<PegiiCaller>,
): Promise<WarehouseGateway> {
  const resolved = await resolvePegiiOverlayTarget(db, tenantId)
  if (!resolved.ok) {
    throw new PegiiApiError(
      'PEGII_API_NOT_CONFIGURED',
      `tenant ${tenantId} has no reachable pegII site: ${resolved.message}`,
    )
  }
  return createPegiiWarehouseGateway({
    tenantId,
    baseUrl: resolved.target.base,
    caller: await callerOf(),
  })
}
