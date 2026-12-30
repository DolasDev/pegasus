import { redirect } from '@tanstack/react-router'
import { featureVisible, type FeatureKey } from '@pegasus/auth'
import { queryClient } from '@/lib/query-client'
import { mePermissionsQueryOptions } from './permissions'
import { getSession } from './session'

/**
 * TanStack Router `beforeLoad` guard for a screen, or a layout route's whole
 * subtree. The API decides who gets a feature (apps/api/src/lib/features.ts); the
 * nav entry in AppShell asks for the same key.
 *
 * - No session: redirect to `/login` (mirrors `authGuard`).
 * - Feature not granted: redirect to `/dashboard`.
 * - No answer (failed call): the feature's `whenUnknown` decides.
 *
 * The answer is the cached one the shell already loads, so only the first guarded
 * page of a session waits for it. This is UX; the API authorizes each request.
 */
export function requireFeature(feature: FeatureKey) {
  const guard = async (): Promise<void> => {
    if (!getSession()) throw redirect({ to: '/login' })
    const me = await queryClient.ensureQueryData(mePermissionsQueryOptions).catch(() => undefined)
    if (!featureVisible(feature, me?.features)) throw redirect({ to: '/dashboard' })
  }
  // Readable by route-features.test.ts, which checks every route has a decision.
  return Object.assign(guard, { feature })
}
