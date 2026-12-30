// ---------------------------------------------------------------------------
// Every route either requires a feature key or is listed here on purpose, so a
// new page can't be added without deciding who gets it.
// ---------------------------------------------------------------------------

import { describe, expect, it } from 'vitest'
import type { FeatureKey } from '@pegasus/auth'
import { router } from '@/router'

/** Public pages, and pages every signed-in user may open. */
const OPEN = [
  '/',
  '/login',
  '/login/callback',
  '/login/signed-out',
  '/f/$token',
  '/c/$token',
  '/portal/$token',
  '/dashboard',
  '/notifications/settings',
  // Reached from links and alerts; the API scopes each room, thread and dataset,
  // and the pages explain themselves when there is nothing to show.
  '/messages',
  '/messages/shipment/$orderNum',
  '/messages/driver/$userId',
  '/support',
  '/support/$threadId',
  '/reporting',
  '/reporting/new',
  '/reporting/edit/$slug',
]

/** Hidden from the nav for some users but still open by URL. To be guarded (plan, 1D). */
const NOT_YET_GUARDED = [
  '/moves',
  '/moves/$moveId',
  '/quotes',
  '/quotes/$quoteId',
  '/customers',
  '/customers/$customerId',
  '/dispatch',
  '/invoices',
  '/warehouse',
  '/driver-planning',
  '/driver-planning/shipments',
]

type RouteNode = {
  parentRoute?: RouteNode
  options: { beforeLoad?: { feature?: FeatureKey } }
}

function requiredFeature(route: RouteNode | undefined): FeatureKey | undefined {
  return route && (route.options.beforeLoad?.feature ?? requiredFeature(route.parentRoute))
}

const routes = Object.entries(router.routesByPath as unknown as Record<string, RouteNode>)
const required = Object.fromEntries(
  routes.map(([path, r]) => [path.replace(/(.)\/$/, '$1'), requiredFeature(r)]),
)

describe('route features', () => {
  it('has a feature key on every route that is not listed as open', () => {
    const unguarded = Object.keys(required).filter((path) => !required[path])
    expect(unguarded.sort()).toEqual([...OPEN, ...NOT_YET_GUARDED].sort())
  })

  it('requires the expected key', () => {
    expect(
      Object.fromEntries(
        Object.entries(required).filter(([path, f]) => f && !path.startsWith('/settings')),
      ),
    ).toEqual({
      '/assistant-lab': 'assistant',
      '/integrations': 'integrations',
      '/integrations/$integrationId': 'integrations',
      '/automations': 'automations',
      '/automations/$workflowId': 'automations',
      '/workflows': 'workflows',
      '/workflows/$executionId': 'workflows',
      '/driver-planning/planning': 'operations.planning',
      '/driver-planning/trips': 'operations.trips',
      '/driver-planning/trips/$tripId': 'operations.trips',
      '/driver-planning/trips/rejected/$rejectedId': 'operations.trips',
      '/driver-planning/activities': 'operations.services',
      '/driver-planning/itinerary': 'operations.itinerary',
      '/driver-planning/labor': 'operations.labor',
      '/driver-planning/local-dispatch': 'operations.local_dispatch',
    })
  })

  it('keeps every Settings page behind the settings key', () => {
    const settings = Object.entries(required).filter(([path]) => path.startsWith('/settings'))
    expect(settings.length).toBeGreaterThan(15)
    for (const [path, feature] of settings) expect([path, feature]).toEqual([path, 'settings'])
  })
})
