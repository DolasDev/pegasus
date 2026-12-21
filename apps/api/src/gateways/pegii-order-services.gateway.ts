// ---------------------------------------------------------------------------
// pegII-backed OrderServicesGateway — `GET /api/v1/pegii/orders/{n}/services`
// (movemanager OrderServicesEndpoints) over the WireGuard tunnel, gated on
// `pegii.orders.services.v1`. Read-only.
// ---------------------------------------------------------------------------

import type { PegiiCaller } from '../lib/pegii-request-context'
import {
  createPegiiApiClient,
  isPegiiNotFound,
  PegiiApiError,
  type PegiiApiClient,
} from '../lib/pegii-api-client'
import { requirePegiiCapabilities, PegiiCapabilities } from '../lib/pegii-capabilities'
import type { OrderServicesGateway } from './order-services.gateway'
import { PegiiOrderServicesSchema } from './pegii/pegii-order-services.dto'

export interface PegiiOrderServicesGatewayOptions {
  tenantId: string
  baseUrl: string
  /** Test seam: inject a stub PegiiApiClient instead of the tunnel-backed one. */
  client?: PegiiApiClient
  caller?: PegiiCaller
  /** Test seam: the /version capability gate. */
  requireCapabilities?: typeof requirePegiiCapabilities
}

export function createPegiiOrderServicesGateway(
  opts: PegiiOrderServicesGatewayOptions,
): OrderServicesGateway {
  const client =
    opts.client ??
    createPegiiApiClient({
      tenantId: opts.tenantId,
      baseUrl: opts.baseUrl,
      ...(opts.caller ? { caller: opts.caller } : {}),
    })
  const requireCaps = opts.requireCapabilities ?? requirePegiiCapabilities

  return {
    async getOrderServices(orderNumber) {
      await requireCaps(opts.baseUrl, [PegiiCapabilities.OrdersServices], {
        ...(opts.caller ? { correlationId: opts.caller.correlationId } : {}),
      })
      let raw: unknown
      try {
        raw = await client.get<unknown>(`/api/v1/pegii/orders/${orderNumber}/services`)
      } catch (err) {
        if (isPegiiNotFound(err)) return null
        throw err
      }
      const parsed = PegiiOrderServicesSchema.safeParse(raw)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        throw new PegiiApiError(
          'PEGII_API_BAD_ENVELOPE',
          `order services reply is malformed at ${issue?.path.join('.') ?? '(root)'}: ${issue?.message ?? ''}`,
        )
      }
      return parsed.data
    },
  }
}
