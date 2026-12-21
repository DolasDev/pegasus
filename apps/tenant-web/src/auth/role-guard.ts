import { redirect } from '@tanstack/react-router'
import { getSession } from './session'

/**
 * Factory for TanStack Router `beforeLoad` guards that restrict a route (or
 * route subtree) to one or more roles.
 *
 * - Unauthenticated callers are redirected to `/login` (mirrors `authGuard`).
 * - Authenticated callers whose `session.roleNames` does not intersect
 *   `allowedRoles` are redirected to `/dashboard`.
 *
 * Reads from `getSession().roleNames` (authoritative — see `session.ts`)
 * synchronously, so the guard fires before the protected route's component
 * mounts and there is no flash of unauthorized content. Server-side Cedar
 * policies remain the source of truth for permission enforcement; this guard
 * is client-side hardening and UX.
 *
 * Usage:
 *   const settingsLayout = createRoute({
 *     getParentRoute: () => authLayout,
 *     id: '_settings',
 *     beforeLoad: requireRole('tenant_admin'),
 *   })
 */
/**
 * Roles that can reach the Operations section — Availability, Shipments,
 * Planning, Trips, Services, Labor, and the two trip-detail screens.
 *
 * Enforced in two places that must agree: the route `beforeLoad` guards in
 * router.tsx and the nav entries in AppShell.tsx. The list itself lives in
 * @pegasus/auth so the mobile app gates its Labor management on the same roles.
 *
 * Server-side Cedar policies remain the source of truth; this is client-side
 * hardening and UX.
 */
export { OPERATIONS_ROLES } from '@pegasus/auth'

/**
 * Roles that can reach the Local Dispatch board: the Operations roles plus
 * `local_dispatch`. Gates that one route and the Operations nav group (whose
 * other children narrow back to OPERATIONS_ROLES). The API enforces the same
 * list on the board's endpoints.
 */
export { LOCAL_DISPATCH_ROLES, hasOperationsRole } from '@pegasus/auth'

/**
 * Roles that can reach the read-only Automations view (`/automations` and
 * `/automations/$workflowId`) — the holders of Cedar `ReadWorkflow`: the viewer
 * baseline (20-viewer.cedar), the workflow_developer and sdk_admin personas, and
 * tenant_admin via permit-all. Shared by the route guards in router.tsx and the nav entry in
 * AppShell.tsx so the two cannot drift.
 */
export const AUTOMATION_VIEW_ROLES = [
  'tenant_admin',
  'viewer',
  'workflow_developer',
  'sdk_admin',
] as const

/**
 * Roles that can reach the read-only Integrations view (`/integrations`) — the
 * holders of Cedar `ReadIntegrationConfig`: the viewer baseline, the
 * integration_publisher and sdk_admin personas, and tenant_admin via permit-all.
 * Shared by the route guards and the nav entry, like AUTOMATION_VIEW_ROLES.
 */
export const INTEGRATION_VIEW_ROLES = [
  'tenant_admin',
  'viewer',
  'integration_publisher',
  'sdk_admin',
] as const

export function requireRole(...allowedRoles: string[]): () => void {
  return () => {
    const session = getSession()
    if (!session) {
      throw redirect({ to: '/login' })
    }
    const allowed = session.roleNames.some((r) => allowedRoles.includes(r))
    if (!allowed) {
      throw redirect({ to: '/dashboard' })
    }
  }
}
