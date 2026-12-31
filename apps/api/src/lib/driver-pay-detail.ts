// Whether the tenant's MoveManager site can list the rows behind a driver's balances.

import { PegiiCapabilities } from './pegii-capabilities'
import type { PegiiOverlayDb } from './pegii-overlay-target'
import { siteHasCapability } from './site-capability'

/** `pegii.drivers.financials.details.v1`; false on any failure. */
export function sitePayDetailReady(
  db: PegiiOverlayDb,
  tenantId: string,
  correlationId?: string,
): Promise<boolean> {
  return siteHasCapability(db, tenantId, PegiiCapabilities.DriversFinancialsDetails, correlationId)
}
