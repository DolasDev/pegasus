// ---------------------------------------------------------------------------
// "Does this tenant's MoveManager site have feature X?" for the driver app's
// opt-in features. False on any failure, remembered for a minute per tenant, so
// an unreachable site doesn't make every /me/driver wait out the probe's timeout.
// (A successful /version answer is cached in pegii-capabilities.)
// ---------------------------------------------------------------------------

import { getPegiiVersionInfo } from './pegii-capabilities'
import { resolvePegiiOverlayTarget, type PegiiOverlayDb } from './pegii-overlay-target'
import { logger } from './logger'

/** How long a failed probe answers "not ready" without asking the site again. */
const FAILED_PROBE_TTL_MS = 60 * 1000
const failedProbes = new Map<string, number>()

/** Test seam. */
export function __resetSiteCapabilityCacheForTests(): void {
  failedProbes.clear()
}

export async function siteHasCapability(
  db: PegiiOverlayDb,
  tenantId: string,
  capability: string,
  correlationId?: string,
  now: () => number = Date.now,
): Promise<boolean> {
  const failedAt = failedProbes.get(tenantId)
  if (failedAt !== undefined && now() - failedAt < FAILED_PROBE_TTL_MS) return false
  try {
    const target = await resolvePegiiOverlayTarget(db, tenantId)
    if (!target.ok) return false
    const info = await getPegiiVersionInfo(target.target.base, {
      timeoutMs: 3000,
      ...(correlationId ? { correlationId } : {}),
    })
    return info.capabilities.includes(capability)
  } catch (err) {
    failedProbes.set(tenantId, now())
    logger.warn('site capability check failed; reporting it unavailable', {
      tenantId,
      capability,
      error: err instanceof Error ? err.message : String(err),
    })
    return false
  }
}
