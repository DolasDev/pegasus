// ---------------------------------------------------------------------------
// OrderServicesGateway factory. One source and no fallback: a tenant with no
// reachable pegII target throws PEGII_API_NOT_CONFIGURED (→ 503). Same shape as
// memo-gateway.factory.ts.
// ---------------------------------------------------------------------------

import type { PrismaClient } from '@prisma/client'
import type { PegiiCaller } from '../lib/pegii-request-context'
import { resolvePegiiOverlayTarget } from '../lib/pegii-overlay-target'
import { PegiiApiError } from '../lib/pegii-api-client'
import type { OrderServicesGateway } from './order-services.gateway'
import { createPegiiOrderServicesGateway } from './pegii-order-services.gateway'

export async function resolveOrderServicesGateway(
  db: PrismaClient,
  tenantId: string,
  /** Resolves the calling principal + company; invoked only when a gateway is built. */
  callerOf: () => Promise<PegiiCaller>,
): Promise<OrderServicesGateway> {
  const resolved = await resolvePegiiOverlayTarget(db, tenantId)
  if (!resolved.ok) {
    throw new PegiiApiError(
      'PEGII_API_NOT_CONFIGURED',
      `tenant ${tenantId} has no reachable pegII site: ${resolved.message}`,
    )
  }
  return createPegiiOrderServicesGateway({
    tenantId,
    baseUrl: resolved.target.base,
    caller: await callerOf(),
  })
}
