// ---------------------------------------------------------------------------
// Driver approvals — GET /onprem/longhaul/driver/shipments/:orderNum/approvals
//
// A shipment's accessorial approvals, third-party services and crates, read live
// from the site (`GET /orders/{n}/services`) and grouped for a phone by
// @pegasus/domain buildOrderApprovals. Read-only; nothing is stored, so a site
// that can't be reached answers 503 rather than an old approval.
//
//   - off unless the tenant opted in (operations.driverApprovals) AND the site
//     advertises pegii.orders.services.v1;
//   - only for the driver's own shipments (lib/driver-shipment-access);
//   - no prices, payers or office notes: the site never sends them, and the
//     gateway drops any field it doesn't know.
// ---------------------------------------------------------------------------

import type { Handler } from 'hono'
import { buildOrderApprovals } from '@pegasus/domain'
import type { AppEnv } from '../../types'
import { isDriverApprovalsEnabled } from '../../lib/app-settings'
import { authorizeDriverShipment, driverShipmentFail } from '../../lib/driver-shipment-access'
import { resolveOrderServicesGateway } from '../../gateways/order-services-gateway.factory'
import { buildPegiiCaller } from '../../lib/pegii-request-context'
import { PegiiApiError } from '../../lib/pegii-api-error'
import { logger } from '../../lib/logger'

export const getDriverShipmentApprovalsHandler: Handler<AppEnv> = async (c) => {
  const db = c.get('db')
  const tenantId = c.get('tenantId')
  const correlationId = c.get('correlationId')
  try {
    const auth = await authorizeDriverShipment(c, {
      feature: 'driver approvals',
      isEnabled: isDriverApprovalsEnabled,
      disabled: {
        status: 403,
        code: 'DRIVER_APPROVALS_DISABLED',
        error: 'Approvals are turned off for your company. Contact the office directly.',
      },
    })
    if (!auth.ok) return driverShipmentFail(c, auth.fail)

    const gateway = await resolveOrderServicesGateway(db, tenantId, () =>
      buildPegiiCaller(db, { tenantId, tenantUserId: auth.caller.userId, correlationId }),
    )
    const services = await gateway.getOrderServices(auth.orderNum)
    if (!services) {
      return driverShipmentFail(c, { status: 404, code: 'NOT_FOUND', error: 'Shipment not found' })
    }
    return c.json({ data: buildOrderApprovals(services) })
  } catch (err) {
    logger.error('driver approvals read failed', {
      ...(err instanceof PegiiApiError ? { code: err.code } : {}),
      error: err instanceof Error ? err.message : String(err),
      correlationId,
    })
    return err instanceof PegiiApiError
      ? driverShipmentFail(c, {
          status: 503,
          code: 'APPROVALS_NOT_AVAILABLE',
          error:
            "Your office's MoveManager can't be reached right now. Try again in a few minutes.",
        })
      : driverShipmentFail(c, {
          status: 500,
          code: 'INTERNAL_ERROR',
          error: 'Failed to load approvals',
        })
  }
}
