// ---------------------------------------------------------------------------
// AppShell tests: which nav entries show for the features the API grants.
//
// Which roles get which feature is the API's business, pinned in
// apps/api/src/lib/screen-access.txt. Here a user is just a list of features.
// ---------------------------------------------------------------------------

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { FEATURE_KEYS, type FeatureKey } from '@pegasus/auth'

// Mock router primitives — AppShell only uses `Link` (rendered as <a>) and
// `useRouterState({ select })` (for reactive active-link styling). `currentPathname`
// is mutable so a test can point the "current route" at a submenu child.
let currentPathname = '/dashboard'
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  Link: ({
    to,
    children,
    ...rest
  }: { to: string; children: ReactNode } & Record<string, unknown>) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: currentPathname } }),
}))

// Mock session — minimal Session shape; AppShell reads `tenantName` and
// `email` for the header but the values don't drive any test assertions.
vi.mock('@/auth/session', () => ({
  getSession: () => ({
    sub: 'u-1',
    tenantId: 't-1',
    tenantName: 'Acme',
    roleNames: ['tenant_admin'],
    role: 'tenant_admin',
    email: 'user@example.com',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    ssoProvider: null,
    token: 'tok',
  }),
  clearSession: vi.fn(),
}))

// Cognito helpers are only invoked on logout — stub them so the import resolves.
vi.mock('@/auth/cognito', () => ({
  getCognitoConfig: () => {
    throw new Error('not used in tests')
  },
  buildLogoutUrl: vi.fn(),
}))

// Permissions hook, driven per test by the features granted.
let features: readonly FeatureKey[] = []
let isLoading = false
vi.mock('@/auth/permissions', () => ({
  usePermissions: () => ({
    isLoading,
    userId: null,
    hasFeature: (f: FeatureKey) => features.includes(f),
  }),
}))

// The unread badge polls the chat inbox through TanStack Query; stand it in
// with a marker so the shell renders without a QueryClient.
vi.mock('@/features/chat/components/ChatUnreadBadge', () => ({
  ChatUnreadBadge: ({ collapsed }: { collapsed: boolean }) => (
    <span data-testid="chat-unread-badge" data-collapsed={String(collapsed)} />
  ),
}))
vi.mock('@/features/support/components/SupportUnreadBadge', () => ({
  SupportUnreadBadge: () => <span data-testid="support-unread-badge" />,
}))
// The bell has its own tests (features/activity/ActivityBell.test.tsx).
vi.mock('@/features/activity/ActivityBell', () => ({
  ActivityBell: () => <span data-testid="activity-bell" />,
}))

import { AppShell } from '@/components/AppShell'

import { router } from '@/router'

const OPERATIONS = FEATURE_KEYS.filter((k) => k.startsWith('operations.'))

function renderShell(granted: readonly FeatureKey[]) {
  features = granted
  return render(
    <AppShell>
      <div />
    </AppShell>,
  )
}
const hrefs = () => [...document.querySelectorAll('nav a')].map((a) => a.getAttribute('href'))

beforeEach(() => {
  features = []
  isLoading = false
  currentPathname = '/dashboard'
})

describe('AppShell — nav follows the granted features', () => {
  it('shows only the Dashboard to a user with no features', () => {
    renderShell([])
    expect(hrefs()).toEqual(['/dashboard'])
    expect(screen.queryByText('Settings')).not.toBeInTheDocument()
  })

  it('shows nothing while loading, so no entry flashes up and disappears', () => {
    isLoading = true
    renderShell(FEATURE_KEYS)
    expect(hrefs()).toEqual([])
    expect(screen.queryByText('Settings')).not.toBeInTheDocument()
  })

  it.each([
    ['moves', '/moves'],
    ['quotes', '/quotes'],
    ['customers', '/customers'],
    ['dispatch', '/dispatch'],
    ['billing', '/invoices'],
    ['messages', '/messages'],
    ['reporting', '/reporting'],
    ['warehouse', '/warehouse'],
    ['integrations', '/integrations'],
    ['automations', '/automations'],
    ['workflows', '/workflows'],
    ['assistant', '/assistant-lab'],
    ['support', '/support'],
  ] as const)('%s shows %s and nothing else', (feature, href) => {
    renderShell([feature])
    expect(hrefs()).toEqual(['/dashboard', href])
  })

  it('shows the whole Settings section for the one settings feature', () => {
    renderShell(['settings'])
    expect(screen.getByText('Settings')).toBeInTheDocument()
    for (const label of ['Users', 'SSO Providers', 'Developer', 'Automations', 'App Settings']) {
      expect(screen.getByText(label)).toBeInTheDocument()
    }
  })

  it('gives mobile-only features no nav entry', () => {
    renderShell(['driver.trips', 'labor.mine', 'labor.company'])
    expect(hrefs()).toEqual(['/dashboard'])
  })
})

describe('AppShell — Operations group', () => {
  // The children render only while the group is open, i.e. on a route inside it.
  beforeEach(() => {
    currentPathname = '/driver-planning'
  })

  it.each([
    ['operations.availability', '/driver-planning'],
    ['operations.planning', '/driver-planning/planning'],
    ['operations.trips', '/driver-planning/trips'],
    ['operations.shipments', '/driver-planning/shipments'],
    ['operations.services', '/driver-planning/activities'],
    ['operations.itinerary', '/driver-planning/itinerary'],
    ['operations.local_dispatch', '/driver-planning/local-dispatch'],
    ['operations.labor', '/driver-planning/labor'],
  ] as const)('%s alone shows one child, and the header goes to it', (feature, href) => {
    currentPathname = href
    renderShell([feature])
    expect(screen.getByText('Operations').closest('a')).toHaveAttribute('href', href)
    expect(hrefs()).toEqual(['/dashboard', href, href])
  })

  it('shows every child, with the header on Availability, when all are granted', () => {
    renderShell(OPERATIONS)
    expect(screen.getByText('Operations').closest('a')).toHaveAttribute('href', '/driver-planning')
    expect(hrefs()).toHaveLength(2 + OPERATIONS.length)
  })

  it('disappears when no child is granted', () => {
    renderShell(['settings', 'reporting'])
    expect(screen.queryByText('Operations')).not.toBeInTheDocument()
  })
})

describe('AppShell — nav and route guards agree', () => {
  it.each(FEATURE_KEYS)('every entry %s shows opens a route that asks for it', (feature) => {
    currentPathname = '/driver-planning'
    renderShell([feature])
    type Node = { parentRoute?: Node; options: { beforeLoad?: { feature?: FeatureKey } } }
    const byPath = router.routesByPath as unknown as Record<string, Node | undefined>
    for (const href of hrefs()) {
      const route = byPath[href!] ?? byPath[`${href}/`]
      expect(route, `no route for ${href}`).toBeDefined()
      let node = route
      while (node && !node.options.beforeLoad?.feature) node = node.parentRoute
      const required = node?.options.beforeLoad?.feature
      if (required) expect(required).toBe(feature)
    }
  })
})

describe('AppShell — submenu active highlight follows the current route', () => {
  // Query by href so the assertion is unambiguous — labels like "Moves"/"Quotes"
  // appear both as top-level nav and as App Settings children. Compare on the
  // exact `bg-accent` class token: the inactive style contains `hover:bg-accent/50`,
  // so a substring check would false-positive — token membership does not.
  const isLinkActive = (container: HTMLElement, href: string): boolean => {
    const cls = container.querySelector(`a[href="${href}"]`)?.getAttribute('class') ?? ''
    return cls.split(/\s+/).includes('bg-accent')
  }

  it('highlights the App Settings child matching the pathname, not its siblings', () => {
    currentPathname = '/settings/app/quotes'
    const { container } = renderShell(['settings', ...OPERATIONS])

    expect(isLinkActive(container, '/settings/app/quotes')).toBe(true)
    expect(isLinkActive(container, '/settings/app/moves')).toBe(false)
  })

  it('moves the App Settings highlight when the pathname points at a different child', () => {
    currentPathname = '/settings/app/moves'
    const { container } = renderShell(['settings', ...OPERATIONS])

    expect(isLinkActive(container, '/settings/app/moves')).toBe(true)
    expect(isLinkActive(container, '/settings/app/quotes')).toBe(false)
  })

  it('lists both Developer children, and highlights only the active one', () => {
    // The Developer submenu IS the "tabs" mechanism under Settings → Developer;
    // a missing entry silently strands a whole page.
    currentPathname = '/settings/developer/integrations'
    const { container } = renderShell(['settings', ...OPERATIONS])

    expect(container.querySelector('a[href="/settings/developer/configs"]')).not.toBeNull()
    expect(isLinkActive(container, '/settings/developer/integrations')).toBe(true)
    expect(isLinkActive(container, '/settings/developer/configs')).toBe(false)
  })

  it('highlights the matching Operations child and not its siblings', () => {
    currentPathname = '/driver-planning/trips'
    const { container } = renderShell(['settings', ...OPERATIONS])

    expect(isLinkActive(container, '/driver-planning/trips')).toBe(true)
    // A sibling sub-route stays inactive. (The `/driver-planning` href is shared
    // by the group parent and the exact `Availability` child, so it's asserted
    // via the browser check, not here.)
    expect(isLinkActive(container, '/driver-planning/planning')).toBe(false)
  })
})

describe('AppShell — unread badges', () => {
  it('puts the chat badge on Messages and the support badge on Help only', () => {
    renderShell(['messages', 'support', 'moves'])
    const badges = (id: string) =>
      screen.getAllByTestId(id).map((b) => b.closest('a')?.getAttribute('href'))
    expect(badges('chat-unread-badge')).toEqual(['/messages'])
    expect(badges('support-unread-badge')).toEqual(['/support'])
  })
})
