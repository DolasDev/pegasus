// ---------------------------------------------------------------------------
// AppShell tests — focus on Settings nav visibility by role.
//
// Server-side Cedar already 403s the underlying calls; here we pin the
// sidebar behavior so non-admins don't see dead-end Settings entries and
// the "Settings" section header doesn't render orphaned.
// ---------------------------------------------------------------------------

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'

// Mock router primitives — AppShell only uses `Link` (rendered as <a>) and
// `useRouterState({ select })` (for reactive active-link styling). `currentPathname`
// is mutable so a test can point the "current route" at a submenu child.
let currentPathname = '/dashboard'
vi.mock('@tanstack/react-router', () => ({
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

// Permissions hook — overridden per-test via `mockPermissions`.
// `capabilities` is optional; the real `hasCapability` fails open, so an absent
// flag → true and only an explicit `false` gates a feature off.
let mockPermissions: {
  isLoading: boolean
  roles: string[]
  capabilities?: Record<string, boolean>
  /** Permissions `has` denies; everything else is granted. */
  denied?: string[]
} = {
  isLoading: false,
  roles: ['tenant_admin'],
}
vi.mock('@/auth/permissions', () => ({
  usePermissions: () => ({
    isLoading: mockPermissions.isLoading,
    has: (p: string) => !(mockPermissions.denied ?? []).includes(p),
    allOf: () => true,
    anyOf: () => true,
    permissions: new Set<string>(),
    roles: mockPermissions.roles,
    hasCapability: (c: string) => mockPermissions.capabilities?.[c] !== false,
    isCapabilityOn: (c: string) => mockPermissions.capabilities?.[c] === true,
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

const SETTINGS_LABELS = ['Users', 'SSO Providers', 'Developer', 'Automations']

describe('AppShell — Settings nav visibility', () => {
  beforeEach(() => {
    mockPermissions = { isLoading: false, roles: ['tenant_admin'] }
    currentPathname = '/dashboard'
  })

  it('shows the Settings header and all four items for tenant_admin', () => {
    mockPermissions = { isLoading: false, roles: ['tenant_admin'] }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )

    expect(screen.getByText('Settings')).toBeInTheDocument()
    // getAllByText: 'Automations' is ALSO a main-nav entry (the read-only
    // /automations view) for an admin; the href check pins the Settings one.
    for (const label of SETTINGS_LABELS) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0)
    }
    expect(document.querySelector('a[href="/settings/automations"]')).not.toBeNull()
  })

  it('hides the Settings header and all four items for a non-admin role', () => {
    mockPermissions = { isLoading: false, roles: ['long_distance_dispatch'] }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )

    expect(screen.queryByText('Settings')).not.toBeInTheDocument()
    for (const label of SETTINGS_LABELS) {
      expect(screen.queryByText(label)).not.toBeInTheDocument()
    }
  })

  it('hides the Settings section when the user has no roles', () => {
    mockPermissions = { isLoading: false, roles: [] }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )

    expect(screen.queryByText('Settings')).not.toBeInTheDocument()
    for (const label of SETTINGS_LABELS) {
      expect(screen.queryByText(label)).not.toBeInTheDocument()
    }
  })

  it('hides the Settings section while permissions are still loading', () => {
    // Avoids a flash of Settings links between mount and the permissions
    // query resolving for a real non-admin.
    mockPermissions = { isLoading: true, roles: [] }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )

    expect(screen.queryByText('Settings')).not.toBeInTheDocument()
    for (const label of SETTINGS_LABELS) {
      expect(screen.queryByText(label)).not.toBeInTheDocument()
    }
  })
})

describe('AppShell — Operations nav capability gate', () => {
  beforeEach(() => {
    mockPermissions = { isLoading: false, roles: ['tenant_admin'] }
    currentPathname = '/dashboard'
  })

  it('shows Operations when the tenant has the longhaul capability', () => {
    mockPermissions = {
      isLoading: false,
      roles: ['tenant_admin'],
      capabilities: { longhaul: true },
    }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    expect(screen.getByText('Operations')).toBeInTheDocument()
  })

  it('hides Operations when the tenant explicitly lacks longhaul, even for an admin', () => {
    mockPermissions = {
      isLoading: false,
      roles: ['tenant_admin'],
      capabilities: { longhaul: false },
    }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    expect(screen.queryByText('Operations')).not.toBeInTheDocument()
    // A role-only item is unaffected by the capability gate.
    expect(screen.getByText('Dashboard')).toBeInTheDocument()
  })

  it('shows Operations when the capability flag is absent (fail-open on rollout skew)', () => {
    // No `capabilities` — an older API that has not shipped the field yet must
    // not transiently hide a real tenant's Operations.
    mockPermissions = { isLoading: false, roles: ['tenant_admin'] }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    expect(screen.getByText('Operations')).toBeInTheDocument()
  })
})

describe('AppShell — Operations submenu role gate', () => {
  // Children only render while the group is expanded, which happens when the
  // current route is inside the section. Point it at Availability (reachable by
  // every operations role) so the Planning/Trips children are in the DOM to
  // assert on — mirrors how the highlight tests below open the group.
  beforeEach(() => {
    currentPathname = '/driver-planning'
  })

  it('shows Planning and Trips to operations_admin', () => {
    mockPermissions = {
      isLoading: false,
      roles: ['operations_admin'],
      capabilities: { longhaul: true },
    }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    expect(screen.getByText('Planning')).toBeInTheDocument()
    expect(screen.getByText('Trips')).toBeInTheDocument()
    expect(screen.getByText('Services')).toBeInTheDocument()
    expect(screen.getByText('Labor')).toBeInTheDocument()
  })

  it('shows Planning and Trips to tenant_admin', () => {
    mockPermissions = {
      isLoading: false,
      roles: ['tenant_admin'],
      capabilities: { longhaul: true },
    }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    expect(screen.getByText('Planning')).toBeInTheDocument()
    expect(screen.getByText('Trips')).toBeInTheDocument()
    expect(screen.getByText('Services')).toBeInTheDocument()
    expect(screen.getByText('Labor')).toBeInTheDocument()
  })

  it('shows the whole Operations section to long_distance_dispatch', () => {
    mockPermissions = {
      isLoading: false,
      roles: ['long_distance_dispatch'],
      capabilities: { longhaul: true },
    }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    expect(screen.getByText('Operations')).toBeInTheDocument()
    expect(screen.getByText('Availability')).toBeInTheDocument()
    expect(screen.getByText('Shipments')).toBeInTheDocument()
    // Planning and Trips used to be filtered out here; the grant lifted that.
    expect(screen.getByText('Planning')).toBeInTheDocument()
    expect(screen.getByText('Trips')).toBeInTheDocument()
    // Services was narrowed to the admins until the dispatch personas were
    // granted it; it now inherits the group's gate like every other child.
    expect(screen.getByText('Services')).toBeInTheDocument()
    expect(screen.getByText('Labor')).toBeInTheDocument()
    expect(screen.getByText('Local Dispatch')).toBeInTheDocument()
  })

  it('shows the whole Operations section to central_planning_dispatch as well', () => {
    mockPermissions = {
      isLoading: false,
      roles: ['central_planning_dispatch'],
      capabilities: { longhaul: true },
    }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    expect(screen.getByText('Operations')).toBeInTheDocument()
    expect(screen.getByText('Availability')).toBeInTheDocument()
    expect(screen.getByText('Shipments')).toBeInTheDocument()
    expect(screen.getByText('Planning')).toBeInTheDocument()
    expect(screen.getByText('Trips')).toBeInTheDocument()
    expect(screen.getByText('Services')).toBeInTheDocument()
    expect(screen.getByText('Labor')).toBeInTheDocument()
  })

  it('still hides the Operations section from a role outside it', () => {
    // The grant widened the section's audience; it did not open it to everyone.
    mockPermissions = {
      isLoading: false,
      roles: ['sales'],
      capabilities: { longhaul: true },
    }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    expect(screen.queryByText('Operations')).not.toBeInTheDocument()
    expect(screen.queryByText('Planning')).not.toBeInTheDocument()
    expect(screen.queryByText('Trips')).not.toBeInTheDocument()
    expect(screen.queryByText('Labor')).not.toBeInTheDocument()
    expect(screen.queryByText('Local Dispatch')).not.toBeInTheDocument()
  })

  it('gives local_dispatch only Local Dispatch, and points the Operations header at it', () => {
    // local_dispatch is not an Operations role: it reaches this one board.
    // Availability and Shipments have no route guard, so the nav is what keeps
    // them away; the group header must not land on Availability either.
    currentPathname = '/driver-planning/local-dispatch'
    mockPermissions = {
      isLoading: false,
      roles: ['local_dispatch'],
      capabilities: { longhaul: true },
    }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    expect(screen.getByText('Operations').closest('a')).toHaveAttribute(
      'href',
      '/driver-planning/local-dispatch',
    )
    expect(screen.getByText('Local Dispatch')).toBeInTheDocument()
    for (const hidden of [
      'Availability',
      'Planning',
      'Trips',
      'Shipments',
      'Services',
      'Itinerary',
      'Labor',
    ]) {
      expect(screen.queryByText(hidden)).not.toBeInTheDocument()
    }
  })

  it('keeps the Operations header on Availability for Operations roles', () => {
    mockPermissions = {
      isLoading: false,
      roles: ['local_dispatch', 'long_distance_dispatch'],
      capabilities: { longhaul: true },
    }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    expect(screen.getByText('Operations').closest('a')).toHaveAttribute('href', '/driver-planning')
    expect(screen.getByText('Availability')).toBeInTheDocument()
  })
})

describe('AppShell — submenu active highlight follows the current route', () => {
  beforeEach(() => {
    mockPermissions = {
      isLoading: false,
      roles: ['tenant_admin'],
      capabilities: { longhaul: true },
    }
  })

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
    const { container } = render(
      <AppShell>
        <div />
      </AppShell>,
    )

    expect(isLinkActive(container, '/settings/app/quotes')).toBe(true)
    expect(isLinkActive(container, '/settings/app/moves')).toBe(false)
  })

  it('moves the App Settings highlight when the pathname points at a different child', () => {
    currentPathname = '/settings/app/moves'
    const { container } = render(
      <AppShell>
        <div />
      </AppShell>,
    )

    expect(isLinkActive(container, '/settings/app/moves')).toBe(true)
    expect(isLinkActive(container, '/settings/app/quotes')).toBe(false)
  })

  it('lists both Developer children, and highlights only the active one', () => {
    // The Developer submenu IS the "tabs" mechanism under Settings → Developer;
    // a missing entry silently strands a whole page.
    currentPathname = '/settings/developer/integrations'
    const { container } = render(
      <AppShell>
        <div />
      </AppShell>,
    )

    expect(container.querySelector('a[href="/settings/developer/configs"]')).not.toBeNull()
    expect(isLinkActive(container, '/settings/developer/integrations')).toBe(true)
    expect(isLinkActive(container, '/settings/developer/configs')).toBe(false)
  })

  it('highlights the matching Operations child and not its siblings', () => {
    currentPathname = '/driver-planning/trips'
    const { container } = render(
      <AppShell>
        <div />
      </AppShell>,
    )

    expect(isLinkActive(container, '/driver-planning/trips')).toBe(true)
    // A sibling sub-route stays inactive. (The `/driver-planning` href is shared
    // by the group parent and the exact `Availability` child, so it's asserted
    // via the browser check, not here.)
    expect(isLinkActive(container, '/driver-planning/planning')).toBe(false)
  })
})

describe('AppShell — Messages nav', () => {
  beforeEach(() => {
    currentPathname = '/dashboard'
  })

  const renderShell = () =>
    render(
      <AppShell>
        <div />
      </AppShell>,
    )

  it('shows Messages with its unread badge to any role holding chat:read, drivers included', () => {
    mockPermissions = { isLoading: false, roles: ['driver'] }
    renderShell()
    const link = screen.getByText('Messages').closest('a')
    expect(link?.getAttribute('href')).toBe('/messages')
    expect(link?.querySelector('[data-testid="chat-unread-badge"]')).not.toBeNull()
  })

  it('hides Messages without chat:read', () => {
    mockPermissions = { isLoading: false, roles: ['viewer'], denied: ['chat:read'] }
    renderShell()
    expect(screen.queryByText('Messages')).not.toBeInTheDocument()
  })

  it('hides Messages when the tenant has no legacy database (rooms are legacy orders)', () => {
    mockPermissions = {
      isLoading: false,
      roles: ['tenant_admin'],
      capabilities: { longhaul: false },
    }
    renderShell()
    expect(screen.queryByText('Messages')).not.toBeInTheDocument()
  })

  it('puts no badge on other items', () => {
    mockPermissions = { isLoading: false, roles: ['tenant_admin'] }
    renderShell()
    expect(screen.getAllByTestId('chat-unread-badge')).toHaveLength(1)
  })
})

describe('AppShell — Help (support) nav', () => {
  beforeEach(() => {
    currentPathname = '/dashboard'
  })

  const renderShell = () =>
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
  const helpLink = () => document.querySelector('a[href="/support"]')

  it('shows Help with its unread badge to any role when the deployment has support on', () => {
    mockPermissions = { isLoading: false, roles: ['driver'], capabilities: { support: true } }
    renderShell()
    expect(helpLink()?.textContent).toContain('Help')
    expect(helpLink()?.querySelector('[data-testid="support-unread-badge"]')).not.toBeNull()
  })

  it('hides Help when SUPPORT_ENABLED is off, even for an admin', () => {
    mockPermissions = {
      isLoading: false,
      roles: ['tenant_admin'],
      capabilities: { support: false },
    }
    renderShell()
    expect(helpLink()).toBeNull()
  })

  it('hides Help without support:read (an older API that sends neither)', () => {
    mockPermissions = { isLoading: false, roles: ['tenant_admin'], denied: ['support:read'] }
    renderShell()
    expect(helpLink()).toBeNull()
  })
})

describe('AppShell — read-only Integrations nav', () => {
  it.each([
    ['viewer', true],
    ['integration_publisher', true],
    ['sdk_admin', true],
    ['sales', false],
  ])('%s sees it: %s', (role, visible) => {
    currentPathname = '/dashboard'
    mockPermissions = { isLoading: false, roles: [role] }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    expect(document.querySelector('a[href="/integrations"]') !== null).toBe(visible)
  })
})

describe('AppShell — read-only Automations nav', () => {
  beforeEach(() => {
    currentPathname = '/dashboard'
  })

  const renderShell = () =>
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
  const mainNavLink = () => document.querySelector('a[href="/automations"]')
  const settingsLink = () => document.querySelector('a[href="/settings/automations"]')

  // The roles holding ReadWorkflow: the viewer baseline, workflow_developer, sdk_admin,
  // and tenant_admin via permit-all. Must match the /automations route guards.
  it.each(['viewer', 'workflow_developer', 'sdk_admin', 'tenant_admin'])(
    'shows it to %s',
    (role) => {
      mockPermissions = { isLoading: false, roles: [role] }
      renderShell()
      expect(mainNavLink()).not.toBeNull()
    },
  )

  it('shows it to a persona user who also holds viewer, without the admin Settings entry', () => {
    mockPermissions = { isLoading: false, roles: ['sales', 'viewer'] }
    renderShell()
    expect(mainNavLink()).not.toBeNull()
    expect(settingsLink()).toBeNull()
  })

  it.each([[['driver']], [['sales']], [[]]])(
    'hides it from roles without ReadWorkflow: %j',
    (roles: string[]) => {
      mockPermissions = { isLoading: false, roles }
      renderShell()
      expect(mainNavLink()).toBeNull()
    },
  )

  // The durable Workflows section sits next to Automations, for the same roles.
  const workflowsLink = () => document.querySelector('a[href="/workflows"]')

  it.each(['viewer', 'workflow_developer', 'tenant_admin'])('shows Workflows to %s', (role) => {
    mockPermissions = { isLoading: false, roles: [role] }
    renderShell()
    expect(workflowsLink()).not.toBeNull()
  })

  it.each([[['driver']], [['sales']], [[]]])('hides Workflows from %j', (roles: string[]) => {
    mockPermissions = { isLoading: false, roles }
    renderShell()
    expect(workflowsLink()).toBeNull()
  })
})

describe('AppShell — Warehouse nav visibility', () => {
  const renderNav = (over: Partial<typeof mockPermissions>) => {
    mockPermissions = { isLoading: false, roles: ['warehouse'], ...over }
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    return screen.queryByRole('link', { name: 'Warehouse' })
  }

  it('shows once the tenant has a published map', () => {
    expect(renderNav({ capabilities: { warehouseMap: true } })).toHaveAttribute(
      'href',
      '/warehouse',
    )
  })

  it('stays hidden when there is no map, or an older API sends no flag', () => {
    expect(renderNav({ capabilities: { warehouseMap: false } })).toBeNull()
    expect(renderNav({ capabilities: {} })).toBeNull()
  })

  it('stays hidden without warehouse_map:read', () => {
    expect(
      renderNav({ capabilities: { warehouseMap: true }, denied: ['warehouse_map:read'] }),
    ).toBeNull()
  })
})
