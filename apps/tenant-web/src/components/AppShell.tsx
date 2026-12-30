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
import type { FeatureKey } from '@pegasus/auth'
import { cn } from '@/lib/utils'
import { getSession, clearSession } from '@/auth/session'
import { getCognitoConfig, buildLogoutUrl } from '@/auth/cognito'
import { usePermissions } from '@/auth/permissions'
import { ChatAlerts } from '@/features/chat/alerts/ChatAlerts'
import { ChatUnreadBadge } from '@/features/chat/components/ChatUnreadBadge'
import { SupportUnreadBadge } from '@/features/support/components/SupportUnreadBadge'
import { ActivityBell } from '@/features/activity/ActivityBell'

const SIDEBAR_COLLAPSED_KEY = 'pegasus.sidebar.collapsed'

// Each entry names the feature the API must grant for it to show; `null` is for
// everyone. The routes in router.tsx require the same keys (AppShell.test.tsx checks
// that they agree). Who gets each feature: apps/api/src/lib/screen-access.txt.
const OPERATIONS_CHILDREN = [
  {
    to: '/driver-planning' as const,
    label: 'Availability',
    exact: true,
    feature: 'operations.availability' as const,
  },
  {
    to: '/driver-planning/planning' as const,
    label: 'Planning',
    exact: false,
    feature: 'operations.planning' as const,
  },
  {
    to: '/driver-planning/trips' as const,
    label: 'Trips',
    exact: false,
    feature: 'operations.trips' as const,
  },
  {
    to: '/driver-planning/shipments' as const,
    label: 'Shipments',
    exact: false,
    feature: 'operations.shipments' as const,
  },
  {
    to: '/driver-planning/activities' as const,
    label: 'Services',
    exact: false,
    feature: 'operations.services' as const,
  },
  {
    to: '/driver-planning/itinerary' as const,
    label: 'Itinerary',
    exact: false,
    feature: 'operations.itinerary' as const,
  },
  {
    to: '/driver-planning/local-dispatch' as const,
    label: 'Local Dispatch',
    exact: false,
    feature: 'operations.local_dispatch' as const,
  },
  {
    to: '/driver-planning/labor' as const,
    label: 'Labor',
    exact: false,
    feature: 'operations.labor' as const,
  },
] as const

const NAV_ITEMS = [
  {
    to: '/dashboard' as const,
    label: 'Dashboard',
    icon: LayoutDashboard,
    exact: true,
    feature: null,
    children: null,
  },
  {
    // Move chat. Rooms are legacy orders; the API scopes each room.
    to: '/messages' as const,
    label: 'Messages',
    icon: MessagesSquare,
    exact: false,
    feature: 'messages' as const,
    badge: 'chat' as const,
    children: null,
  },
  {
    to: '/moves' as const,
    label: 'Moves',
    icon: Truck,
    exact: false,
    feature: 'moves' as const,
    children: null,
  },
  {
    to: '/quotes' as const,
    label: 'Quotes',
    icon: FileText,
    exact: false,
    feature: 'quotes' as const,
    children: null,
  },
  {
    to: '/customers' as const,
    label: 'Customers',
    icon: Users,
    exact: false,
    feature: 'customers' as const,
    children: null,
  },
  {
    to: '/dispatch' as const,
    label: 'Dispatch',
    icon: Calendar,
    exact: false,
    feature: 'dispatch' as const,
    children: null,
  },
  {
    to: '/invoices' as const,
    label: 'Billing',
    icon: Receipt,
    exact: false,
    feature: 'billing' as const,
    children: null,
  },
  {
    to: '/reporting' as const,
    label: 'Reporting',
    icon: BarChart3,
    exact: false,
    feature: 'reporting' as const,
    children: null,
  },
  {
    // Shown when the user gets at least one of its children.
    to: '/driver-planning' as const,
    label: 'Operations',
    icon: MapPinned,
    exact: false,
    feature: null,
    children: OPERATIONS_CHILDREN,
  },
  {
    // The warehouse map (plans/*/warehouse-map.md).
    to: '/warehouse' as const,
    label: 'Warehouse',
    icon: Warehouse,
    exact: false,
    feature: 'warehouse' as const,
    children: null,
  },
  {
    // Read-only mapping/ruleset viewer for published integrations.
    to: '/integrations' as const,
    label: 'Integrations',
    icon: Blocks,
    exact: false,
    feature: 'integrations' as const,
    children: null,
  },
  {
    // Read-only status view of the tenant's own automations. Managing them (upload,
    // run, triggers) stays under Settings → Automations.
    to: '/automations' as const,
    label: 'Automations',
    icon: Zap,
    exact: false,
    feature: 'automations' as const,
    children: null,
  },
  {
    // Durable (long-running) Workflow instances: status, delivered signals,
    // steps, cancel / terminate.
    to: '/workflows' as const,
    label: 'Workflows',
    icon: WorkflowIcon,
    exact: false,
    feature: 'workflows' as const,
    children: null,
  },
  {
    // AI assistant Lab (plans/*/ai-chat-assistant.md).
    to: '/assistant-lab' as const,
    label: 'Assistant Lab',
    icon: Sparkles,
    exact: false,
    feature: 'assistant' as const,
    children: null,
  },
  {
    // Help: the support channel to Pegasus (plans/*/support-channel.md).
    to: '/support' as const,
    label: 'Help',
    icon: LifeBuoy,
    exact: false,
    feature: 'support' as const,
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

// Every page under Settings needs the one `settings` feature, which `settingsLayout`
// in router.tsx requires too. The section shows or hides as a whole.
//
// Flat entries render via `NavItem`; entries with a `children` array render
// via `NavGroup` — the same component used by the main `Operations` nav above.
const SETTINGS_NAV_ITEMS = [
  {
    to: '/settings/users' as const,
    label: 'Users',
    icon: UserCog,
    exact: false,
    children: null,
  },
  {
    to: '/settings/companies' as const,
    label: 'Companies',
    icon: Building2,
    exact: false,
    children: null,
  },
  {
    to: '/settings/sso' as const,
    label: 'SSO Providers',
    icon: ShieldCheck,
    exact: false,
    children: null,
  },
  {
    to: '/settings/developer' as const,
    label: 'Developer',
    icon: Key,
    exact: false,
    children: DEVELOPER_CHILDREN,
  },
  {
    to: '/settings/automations' as const,
    label: 'Automations',
    icon: Zap,
    exact: false,
    children: null,
  },
  {
    to: '/settings/event-types' as const,
    label: 'Event Types',
    icon: Zap,
    exact: false,
    children: null,
  },
  {
    to: '/settings/feedback-forms' as const,
    label: 'Feedback Forms',
    icon: MessageSquareText,
    exact: false,
    children: null,
  },
  {
    to: '/settings/integrations/ringcentral' as const,
    label: 'RingCentral',
    icon: Phone,
    exact: false,
    children: null,
  },
  {
    to: '/settings/app' as const,
    label: 'App Settings',
    icon: SlidersHorizontal,
    exact: false,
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

// `feature` is optional: a child without it inherits the parent's visibility.
type NavChild = { to: string; label: string; exact: boolean; feature?: FeatureKey }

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
  const visibleChildren = (children: readonly NavChild[]) =>
    children.filter((c) => !c.feature || perms.hasFeature(c.feature))
  // Nothing while loading, so an entry never flashes up and disappears.
  const visibleNavItems = perms.isLoading
    ? []
    : NAV_ITEMS.filter((item) =>
        item.children
          ? visibleChildren(item.children).length > 0
          : item.feature === null || perms.hasFeature(item.feature),
      )
  const visibleSettingsItems =
    !perms.isLoading && perms.hasFeature('settings') ? SETTINGS_NAV_ITEMS : []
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
