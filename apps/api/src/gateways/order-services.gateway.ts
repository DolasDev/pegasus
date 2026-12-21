// ---------------------------------------------------------------------------
// OrderServicesGateway — an order's service authorizations, third-party services
// and crates, which live only on the tenant's pegII site. See
// pegii-order-services.gateway.ts and order-services-gateway.factory.ts.
// ---------------------------------------------------------------------------

import type { OrderServicesSource } from '@pegasus/domain'

export interface OrderServicesGateway {
  /** Null when the site has no such order. Requires `pegii.orders.services.v1`. */
  getOrderServices(orderNumber: number): Promise<OrderServicesSource | null>
}
