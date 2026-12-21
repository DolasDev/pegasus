// Whether the tenant's MoveManager site can answer the driver Approvals tab.

import { PegiiCapabilities } from './pegii-capabilities'
import type { PegiiOverlayDb } from './pegii-overlay-target'
import { siteHasCapability } from './site-capability'

/** `pegii.orders.services.v1`; false on any failure. */
export function siteApprovalsReady(
  db: PegiiOverlayDb,
  tenantId: string,
  correlationId?: string,
): Promise<boolean> {
  return siteHasCapability(db, tenantId, PegiiCapabilities.OrdersServices, correlationId)
}
