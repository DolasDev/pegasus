import type { OrderApprovals } from '@pegasus/domain'
import { getApiClient } from '../api/client'

// ---------------------------------------------------------------------------
// A shipment's accessorial approvals, third-party services and crates, read live
// from MoveManager and already grouped by the API. View-only.
// ---------------------------------------------------------------------------

export const ApprovalsService = {
  async get(orderNum: string | number): Promise<OrderApprovals> {
    return getApiClient().fetch<OrderApprovals>(
      `/api/v1/onprem/longhaul/driver/shipments/${encodeURIComponent(String(orderNum))}/approvals`,
    )
  },
}
