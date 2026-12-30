// ---------------------------------------------------------------------------
// GET /api/v1/me/driver/pay-detail — the settlements and deductions behind the
// signed-in driver's pending and current balances, read live from the site.
//
//   - the driver id comes ONLY from the caller's TenantUser.longhaulDriverId, so
//     a driver can read nobody else's pay;
//   - off unless the tenant opted in (operations.driverPayDetail), enforced here
//     as well as in the app;
//   - nothing is stored: a site that can't answer gives 503, never old figures;
//   - no loan balances, pay percentages, company revenue or staff notes. The site
//     never sends them and the gateway mapper copies known fields only.
// ---------------------------------------------------------------------------

import type { Handler } from 'hono'
import type { AppEnv } from '../types'
import { getAppSettings, isDriverPayDetailEnabled } from '../lib/app-settings'
import { PegiiApiError } from '../lib/pegii-api-error'
import { resolvePegiiCaller } from '../lib/pegii-request-context'
import { resolveDriverGateway } from '../gateways/driver-gateway.factory'
import { logger } from '../lib/logger'

export const getDriverPayDetailHandler: Handler<AppEnv> = async (c) => {
  const db = c.get('db')
  const tenantId = c.get('tenantId')
  const userId = c.get('userId')
  const correlationId = c.get('correlationId')
  const fail = (status: 403 | 404 | 500 | 503, code: string, error: string) =>
    c.json({ error, code, correlationId }, status)

  try {
    const user = userId
      ? await db.tenantUser.findUnique({
          where: { id: userId },
          select: { longhaulDriverId: true },
        })
      : null
    const driverId = user?.longhaulDriverId ?? null
    if (driverId === null) {
      return fail(404, 'DRIVER_NOT_LINKED', 'This login is not linked to a driver')
    }
    if (!isDriverPayDetailEnabled(await getAppSettings(db, tenantId))) {
      return fail(
        403,
        'DRIVER_PAY_DETAIL_DISABLED',
        'Pay detail is turned off for your company. Contact the office directly.',
      )
    }

    const gateway = await resolveDriverGateway(db, tenantId, () => resolvePegiiCaller(c))
    return c.json({ data: await gateway.getPayDetail(driverId) })
  } catch (err) {
    // Code and message only: never a row, an amount or a token.
    logger.error('driver pay detail read failed', {
      ...(err instanceof PegiiApiError ? { code: err.code } : {}),
      error: err instanceof Error ? err.message : String(err),
      tenantId,
      correlationId,
    })
    return err instanceof PegiiApiError
      ? fail(
          503,
          'PAY_DETAIL_NOT_AVAILABLE',
          "Your office's MoveManager can't be reached right now. Try again in a few minutes.",
        )
      : fail(500, 'INTERNAL_ERROR', 'Failed to load pay detail')
  }
}
