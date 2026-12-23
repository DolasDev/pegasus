import { useEffect, useState } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import {
  LayoutDashboard,
  Truck,
  FileText,
  Users,
  Calendar,
  BarChart3,
  Receipt,
  MapPinned,
  LogOut,
  ShieldCheck,
  UserCog,
  Building2,
  Key,
  Zap,
  Workflow as WorkflowIcon,
  Phone,
  MessageSquareText,
  LifeBuoy,
  MessagesSquare,
  Blocks,
  SlidersHorizontal,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Sparkles,
  Warehouse,
  type LucideIcon,
} from 'lucide-react'
import { Separator } from '@/components/ui/separator'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { getSession, clearSession } from '@/auth/session'
import { getCognitoConfig, buildLogoutUrl } from '@/auth/cognito'
import { usePermissions } from '@/auth/permissions'
import {
  AUTOMATION_VIEW_ROLES,
  INTEGRATION_VIEW_ROLES,
  LOCAL_DISPATCH_ROLES,
  OPERATIONS_ROLES,
} from '@/auth/role-guard'
import { ChatAlerts } from '@/features/chat/alerts/ChatAlerts'
import { ChatUnreadBadge } from '@/features/chat/components/ChatUnreadBadge'
import { SupportUnreadBadge } from '@/features/support/components/SupportUnreadBadge'
import { ActivityBell } from '@/features/activity/ActivityBell'

const SIDEBAR_COLLAPSED_KEY = 'pegasus.sidebar.collapsed'

const ADMIN_ONLY = ['tenant_admin'] as const
// Drivers get the Moves nav alongside admins — the list and detail screens are
// read-only and the API scopes a driver to their own assigned trips.
const MOVES_VIEW_ROLES = ['tenant_admin', 'driver'] as const
// The section is shown to LOCAL_DISPATCH_ROLES (the Operations roles plus
// `local_dispatch`), and every child except Local Dispatch narrows itself back
// to OPERATIONS_ROLES (auth/role-guard.ts). The route `beforeLoad` guards in
// router.tsx use the same lists. So a `local_dispatch`-only user sees Operations
// with one child, Local Dispatch, and the group header takes them there (see
// groupLandingPath). Availability and Shipments have no route guard, so this
// `roles` is all that keeps them out of that user's nav.
const OPERATIONS_CHILDREN = [
  {
    to: '/driver-planning' as const,
    label: 'Availability',
    exact: true,
    roles: OPERATIONS_ROLES,
  },
  {
    to: '/driver-planning/planning' as const,
    label: 'Planning',
    exact: false,
    roles: OPERATIONS_ROLES,
  },
  { to: '/driver-planning/trips' as const, label: 'Trips', exact: false, roles: OPERATIONS_ROLES },
  {
    to: '/driver-planning/shipments' as const,
    label: 'Shipments',
    exact: false,
    roles: OPERATIONS_ROLES,
  },
  {
    to: '/driver-planning/activities' as const,
    label: 'Services',
    exact: false,
    roles: OPERATIONS_ROLES,
  },
  {
    to: '/driver-planning/itinerary' as const,
    label: 'Itinerary',
    exact: false,
    roles: OPERATIONS_ROLES,
  },
  { to: '/driver-planning/local-dispatch' as const, label: 'Local Dispatch', exact: false },
  { to: '/driver-planning/labor' as const, label: 'Labor', exact: false, roles: OPERATIONS_ROLES },
] as const

const NAV_ITEMS = [
  {
    to: '/dashboard' as const,
    label: 'Dashboard',
    icon: LayoutDashboard,
    exact: true,
    roles: null,
    children: null,
  },
  {
    // Move chat: every signed-in user (the API scopes each room). Rooms are
    // legacy orders, so it needs the tenant's legacy database like Operations.
    to: '/messages' as const,
    label: 'Messages',
    icon: MessagesSquare,
    exact: false,
    roles: null,
    permission: 'chat:read' as const,
    capability: 'longhaul' as const,
    badge: 'chat' as const,
    children: null,
  },
  {
    to: '/moves' as const,
    label: 'Moves',
    icon: Truck,
    exact: false,
    roles: MOVES_VIEW_ROLES,
    children: null,
  },
  {
    to: '/quotes' as const,
    label: 'Quotes',
    icon: FileText,
    exact: false,
    roles: ADMIN_ONLY,
    children: null,
  },
  {
    to: '/customers' as const,
    label: 'Customers',
    icon: Users,
    exact: false,
    roles: ADMIN_ONLY,
    children: null,
  },
  {
    to: '/dispatch' as const,
    label: 'Dispatch',
    icon: Calendar,
    exact: false,
    roles: ADMIN_ONLY,
    children: null,
  },
  {
    to: '/invoices' as const,
    label: 'Billing',
    icon: Receipt,
    exact: false,
    roles: ADMIN_ONLY,
    children: null,
  },
  {
    to: '/reporting' as const,
    label: 'Reporting',
    icon: BarChart3,
    exact: false,
    // Gated by PERMISSION rather than a role list: `report:read` is granted to
    // the viewer baseline and every human persona, so enumerating roles here
    // would be both vacuous and a second place to keep in sync.
    roles: null,
    permission: 'report:read' as const,
    // ...and by the deployment flag, since Cedar grants the permission whether
    // or not the surface is deployed. During a rolled deploy an older API sends
    // neither the permission nor the capability, so the pair fails safe.
    capability: 'reporting' as const,
    children: null,
  },
  {
    to: '/driver-planning' as const,
    label: 'Operations',
    icon: MapPinned,
    exact: false,
    roles: LOCAL_DISPATCH_ROLES,
    children: OPERATIONS_CHILDREN,
    // Operations (longhaul driver planning) hits legacy-MSSQL endpoints that
    // 422 without a `mssqlConnectionString`. Hide the whole section on tenants
    // that have no legacy DB — see `hasCapability` (fails open on absence).
    capability: 'longhaul' as const,
  },
  {
    // The warehouse map (plans/*/warehouse-map.md): only for tenants that have
    // published one, so the capability must be an explicit `true`.
    to: '/warehouse' as const,
    label: 'Warehouse',
    icon: Warehouse,
    exact: false,
    roles: null,
    permission: 'warehouse_map:read' as const,
    capabilityOn: 'warehouseMap' as const,
    children: null,
  },
  {
    // Read-only mapping/ruleset viewer for published integrations. Shown to the
    // roles that hold ReadIntegrationConfig (viewer/admin/publisher) so the nav
    // matches the API grant and non-granted personas don't hit a dead end.
    to: '/integrations' as const,
    label: 'Integrations',
    icon: Blocks,
    exact: false,
    roles: INTEGRATION_VIEW_ROLES,
    children: null,
  },
  {
    // Read-only status view of the tenant's own automations — diagram and run
    // history for anyone who holds ReadWorkflow. Managing them (upload, run,
    // triggers) stays under Settings → Automations.
    to: '/automations' as const,
    label: 'Automations',
    icon: Zap,
    exact: false,
    roles: AUTOMATION_VIEW_ROLES,
    children: null,
  },
  {
    // Durable (long-running) Workflow instances: status, delivered signals,
    // steps, cancel / terminate. Same audience as Automations.
    to: '/workflows' as const,
    label: 'Workflows',
    icon: WorkflowIcon,
    exact: false,
    roles: AUTOMATION_VIEW_ROLES,
    children: null,
  },
  {
    // AI assistant Lab (plans/*/ai-chat-assistant.md). Gated by the
    // Cedar permission (fails closed: absent on an older API) AND the deployment
    // flag, since the grant exists whether or not ASSISTANT_ENABLED is on. The
    // route guard in router.tsx carries the matching role list.
    to: '/assistant-lab' as const,
    label: 'Assistant Lab',
    icon: Sparkles,
    exact: false,
    roles: null,
    permission: 'assistant:use' as const,
    capability: 'assistant' as const,
    children: null,
  },
  {
    // Help: the support channel to Pegasus (plans/*/support-channel.md). Cedar
    // grants `support:read` to everyone, so the deployment flag (SUPPORT_ENABLED,
    // surfaced as the `support` capability) is what hides it; an older API sends
    // neither, so the pair fails safe, as with Reporting.
    to: '/support' as const,
    label: 'Help',
    icon: LifeBuoy,
    exact: false,
    roles: null,
    permission: 'support:read' as const,
    capability: 'support' as const,
    badge: 'support' as const,
    children: null,
  },
] as const

// Submenu under the Developer settings group.
const DEVELOPER_CHILDREN = [
  { to: '/settings/developer/configs' as const, label: 'Configs', exact: false },
  // The admin view of the integration catalog (floors / platform / built-in /
  // owned) with fork + delete. The all-user `/integrations` entry above is the
  // operator view of the same data, narrowed to what is live.
  { to: '/settings/developer/integrations' as const, label: 'Integrations', exact: false },
  // Billable automated actions against the automation plan.
  { to: '/settings/developer/usage' as const, label: 'Usage', exact: false },
] as const

// One submenu entry per main-menu section — mirrors NAV_ITEMS order so the
// rail inside /settings/app and the App Settings group here read the same.
const APP_SETTINGS_CHILDREN = [
  { to: '/settings/app/dashboard' as const, label: 'Dashboard', exact: false },
  { to: '/settings/app/moves' as const, label: 'Moves', exact: false },
  { to: '/settings/app/quotes' as const, label: 'Quotes', exact: false },
  { to: '/settings/app/customers' as const, label: 'Customers', exact: false },
  { to: '/settings/app/dispatch' as const, label: 'Dispatch', exact: false },
  { to: '/settings/app/billing' as const, label: 'Billing', exact: false },
  { to: '/settings/app/operations' as const, label: 'Operations', exact: false },
] as const

// Every page under Settings is tenant-admin-only. The role guard on
// `settingsLayout` in router.tsx is the authoritative enforcement; this list
// just decides which entries the sidebar renders so non-admins don't see
// dead-end links.
//
// Flat entries render via `NavItem`; entries with a `children` array render
// via `NavGroup` — the same component used by the main `Operations` nav above.
const SETTINGS_NAV_ITEMS = [
  {
    to: '/settings/users' as const,
    label: 'Users',
    icon: UserCog,
    exact: false,
    roles: ADMIN_ONLY,
    children: null,
  },
  {
    to: '/settings/companies' as const,
    label: 'Companies',
    icon: Building2,
    exact: false,
    roles: ADMIN_ONLY,
    children: null,
  },
  {
    to: '/settings/sso' as const,
    label: 'SSO Providers',
    icon: ShieldCheck,
    exact: false,
    roles: ADMIN_ONLY,
    children: null,
  },
  {
    to: '/settings/developer' as const,
    label: 'Developer',
    icon: Key,
    exact: false,
    roles: ADMIN_ONLY,
    children: DEVELOPER_CHILDREN,
  },
  {
    to: '/settings/automations' as const,
    label: 'Automations',
    icon: Zap,
    exact: false,
    roles: ADMIN_ONLY,
    children: null,
  },
  {
    to: '/settings/event-types' as const,
    label: 'Event Types',
    icon: Zap,
    exact: false,
    roles: ADMIN_ONLY,
    children: null,
  },
  {
    to: '/settings/feedback-forms' as const,
    label: 'Feedback Forms',
    icon: MessageSquareText,
    exact: false,
    roles: ADMIN_ONLY,
    children: null,
  },
  {
    to: '/settings/integrations/ringcentral' as const,
    label: 'RingCentral',
    icon: Phone,
    exact: false,
    roles: ADMIN_ONLY,
    children: null,
  },
  {
    to: '/settings/app' as const,
    label: 'App Settings',
    icon: SlidersHorizontal,
    exact: false,
    roles: ADMIN_ONLY,
    children: APP_SETTINGS_CHILDREN,
  },
] as const

type NavItemProps = {
  to: string
  label: string
  icon: LucideIcon
  exact: boolean
  collapsed: boolean
  /** A live count shown after the label (e.g. unread messages). */
  badge?: React.ReactNode
}

function NavItem({ to, label, icon: Icon, exact, collapsed, badge }: NavItemProps) {
  // Subscribe to the location reactively — `useRouter().state` is a non-reactive
  // read (plain context), so this layout-level component wouldn't re-render on
  // client-side navigation and the active highlight would stick.
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const isActive = exact ? pathname === to : pathname === to || pathname.startsWith(to + '/')

  return (
    <Link
      to={to}
      title={collapsed ? label : undefined}
      aria-label={collapsed ? label : undefined}
      className={cn(
        'relative flex items-center rounded-md text-sm transition-colors',
        collapsed ? 'justify-center px-0 py-2' : 'gap-3 px-3 py-2',
        isActive
          ? 'bg-accent text-accent-foreground font-medium'
          : 'text-muted-foreground hover:bg-accent/50 hover:text-accent-foreground',
      )}
    >
      <Icon size={16} />
      {!collapsed && label}
      {badge}
    </Link>
  )
}

// `roles` is optional: a child without it inherits the parent group's
// visibility; a child with it is additionally hidden unless the user holds one
// of the listed roles (e.g. Planning/Trips under Operations).
type NavChild = { to: string; label: string; exact: boolean; roles?: readonly string[] }

/**
 * Where a group's header (and its collapsed-sidebar icon) links. Normally the
 * group's own path. But when that path is one of its children and the user
 * can't see that child, the header goes to the first child they can see. This
 * is how a `local_dispatch`-only user lands on Local Dispatch rather than on
 * Availability, which they can't use.
 */
function groupLandingPath(
  to: string,
  all: readonly NavChild[],
  visible: readonly NavChild[],
): string {
  const ownPathHidden = all.some((c) => c.to === to) && !visible.some((c) => c.to === to)
  return ownPathHidden && visible[0] ? visible[0].to : to
}

type NavGroupProps = {
  to: string
  label: string
  icon: LucideIcon
  exact: boolean
  collapsed: boolean
  items: readonly NavChild[]
}

function NavGroup({ to, label, icon: Icon, exact, collapsed, items }: NavGroupProps) {
  // Reactive location subscription (see NavItem) — also drives `isInSection`,
  // which the expander open-state below depends on.
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const isInSection = pathname === to || pathname.startsWith(to + '/')
  const isParentActive = exact ? pathname === to : isInSection
  const [open, setOpen] = useState<boolean>(isInSection)

  // Re-open the group whenever the user navigates into it (e.g. from another
  // section). Manual close still works while the user stays inside.
  useEffect(() => {
    if (isInSection) setOpen(true)
  }, [isInSection])

  // Collapsed sidebar — fall back to a single icon link; the sub-items live
  // inside the section page once the user navigates in.
  if (collapsed) {
    return <NavItem to={to} label={label} icon={Icon} exact={exact} collapsed={collapsed} />
  }

  return (
    <div>
      <div className="flex items-center">
        <Link
          to={to}
          className={cn(
            'flex flex-1 items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors',
            isParentActive
              ? 'bg-accent text-accent-foreground font-medium'
              : 'text-muted-foreground hover:bg-accent/50 hover:text-accent-foreground',
          )}
        >
          <Icon size={16} />
          {label}
        </Link>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-label={open ? `Collapse ${label}` : `Expand ${label}`}
          aria-expanded={open}
          className="ml-1 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent/50 hover:text-accent-foreground"
        >
          <ChevronDown
            size={14}
            className={cn('transition-transform', open ? 'rotate-0' : '-rotate-90')}
          />
        </button>
      </div>
      {open && (
        <div className="mt-1 ml-7 space-y-1 border-l pl-2">
          {items.map((child) => {
            const childActive = child.exact
              ? pathname === child.to
              : pathname === child.to || pathname.startsWith(child.to + '/')
            return (
              <Link
                key={child.to}
                to={child.to}
                className={cn(
                  'block rounded-md px-3 py-1.5 text-sm transition-colors',
                  childActive
                    ? 'bg-accent text-accent-foreground font-medium'
                    : 'text-muted-foreground hover:bg-accent/50 hover:text-accent-foreground',
                )}
              >
                {child.label}
              </Link>
            )
          })}
        </div>
      )}
    </div>
  )
}

type AppShellProps = {
  children: React.ReactNode
}

export function AppShell({ children }: AppShellProps) {
  const session = getSession()
  const perms = usePermissions()
  const userRoles = new Set(perms.roles)
  // A submenu child with its own `roles` is hidden unless the user holds one of
  // them; children without `roles` inherit the parent group's visibility. This
  // lets a role that can see the Operations group still be denied specific
  // children (Planning/Trips) without hiding the whole section.
  const visibleChildren = (children: readonly NavChild[]) =>
    children.filter((c) => !c.roles || c.roles.some((r) => userRoles.has(r)))
  const visibleNavItems = perms.isLoading
    ? []
    : NAV_ITEMS.filter((item) => {
        const roleOk = item.roles === null || item.roles.some((r) => userRoles.has(r))
        // Capability gate is independent of roles: a capability-tagged item
        // (only Operations today) is hidden when the tenant lacks it, even for
        // an admin. `hasCapability` fails open, so untagged items are unaffected.
        const capOk = !('capability' in item) || perms.hasCapability(item.capability)
        // The fail-closed variant, for a feature most tenants don't have (Warehouse).
        const onOk = !('capabilityOn' in item) || perms.isCapabilityOn(item.capabilityOn)
        // Permission gate, for items whose audience is a permission rather than
        // a role list (Reporting). Untagged items are unaffected.
        const permOk = !('permission' in item) || perms.has(item.permission)
        return roleOk && capOk && onOk && permOk
      })
  const visibleSettingsItems = perms.isLoading
    ? []
    : SETTINGS_NAV_ITEMS.filter((item) => item.roles.some((r) => userRoles.has(r)))
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    try {
      return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1'
    } catch {
      // localStorage may be unavailable (private mode, SSR, restricted
      // sandboxes) — fall back to the expanded sidebar. Matches the
      // try/catch around the setItem call below.
      return false
    }
  })

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0')
      } catch {
        // localStorage may be unavailable (private mode) — ignore.
      }
      return next
    })
  }

  function handleLogout() {
    clearSession()
    // Redirect to the Cognito logout endpoint, which clears the Cognito SSO
    // cookie so the next login requires re-authentication with the IdP.
    // Falls back to /login if Cognito env vars are not configured (local dev).
    try {
      const config = getCognitoConfig()
      window.location.href = buildLogoutUrl(config)
    } catch {
      window.location.href = '/login'
    }
  }

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      {/* Sidebar */}
      <aside
        className={cn(
          'flex flex-col border-r bg-card transition-[width] duration-200 ease-out',
          collapsed ? 'w-14' : 'w-60',
        )}
      >
        <div
          className={cn(
            'flex h-14 items-center',
            collapsed ? 'justify-center px-0' : 'justify-between px-4',
          )}
        >
          {!collapsed && (
            <span className="text-lg font-bold tracking-tight text-foreground">Pegasus</span>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            onClick={toggleCollapsed}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
          </Button>
        </div>
        <Separator />
        <ScrollArea className="flex-1 py-2">
          <nav className={cn('space-y-1', collapsed ? 'px-1' : 'px-2')}>
            {visibleNavItems.map((item) =>
              item.children ? (
                <NavGroup
                  key={item.to}
                  to={groupLandingPath(item.to, item.children, visibleChildren(item.children))}
                  label={item.label}
                  icon={item.icon}
                  exact={item.exact}
                  collapsed={collapsed}
                  items={visibleChildren(item.children)}
                />
              ) : (
                <NavItem
                  key={item.to}
                  to={item.to}
                  label={item.label}
                  icon={item.icon}
                  exact={item.exact}
                  collapsed={collapsed}
                  badge={
                    'badge' in item && item.badge === 'chat' ? (
                      <ChatUnreadBadge collapsed={collapsed} />
                    ) : 'badge' in item && item.badge === 'support' ? (
                      <SupportUnreadBadge collapsed={collapsed} />
                    ) : undefined
                  }
                />
              ),
            )}
          </nav>
          {visibleSettingsItems.length > 0 && (
            <>
              {collapsed ? (
                <div className="px-2 py-3">
                  <Separator />
                </div>
              ) : (
                <div className="px-4 pb-1 pt-4">
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Settings
                  </p>
                </div>
              )}
              <nav className={cn('space-y-1', collapsed ? 'px-1' : 'px-2')}>
                {visibleSettingsItems.map((item) =>
                  item.children ? (
                    <NavGroup
                      key={item.to}
                      to={item.to}
                      label={item.label}
                      icon={item.icon}
                      exact={item.exact}
                      collapsed={collapsed}
                      items={visibleChildren(item.children)}
                    />
                  ) : (
                    <NavItem
                      key={item.to}
                      to={item.to}
                      label={item.label}
                      icon={item.icon}
                      exact={item.exact}
                      collapsed={collapsed}
                    />
                  ),
                )}
              </nav>
            </>
          )}
        </ScrollArea>
      </aside>

      {/* Main area */}
      <div className="flex flex-1 flex-col overflow-hidden">
        <header className="flex h-14 items-center justify-between border-b px-6">
          <span className="text-sm text-muted-foreground">{session?.tenantName ?? ''}</span>
          {session && (
            <div className="flex items-center gap-3">
              <ActivityBell />
              <span className="text-sm text-muted-foreground">{session.email}</span>
              <Button variant="ghost" size="sm" className="gap-1.5" onClick={handleLogout}>
                <LogOut size={14} />
                Sign out
              </Button>
            </div>
          )}
        </header>
        <main className="flex-1 overflow-y-auto p-6">{children}</main>
      </div>
      {perms.userId && visibleNavItems.some((i) => i.to === '/messages') && (
        <ChatAlerts userId={perms.userId} />
      )}
    </div>
  )
}
