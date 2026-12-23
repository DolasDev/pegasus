import { lazy } from 'react'
import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router'

import { RootLayout } from '@/routes/__root'
import { LandingPage } from '@/routes/landing'
import { LoginPage } from '@/routes/login'
import { LoginCallbackPage } from '@/routes/login.callback'
import { LoginSignedOutPage } from '@/routes/login.signed-out'
import { AuthLayout } from '@/routes/_auth'
import { authGuard } from '@/auth/guard'
import {
  redirectLegacyWorkflowDetail,
  redirectLegacyWorkflowsList,
  validateAutomationDetailSearch,
} from '@/lib/legacy-workflow-redirects'
import {
  requireRole,
  AUTOMATION_VIEW_ROLES,
  INTEGRATION_VIEW_ROLES,
  LOCAL_DISPATCH_ROLES,
  OPERATIONS_ROLES,
} from '@/auth/role-guard'
import { DashboardPage } from '@/routes/index'
import { MovesPage } from '@/routes/moves.index'
import { MessagesPage } from '@/routes/messages'
import { SupportPage } from '@/routes/support'
import { rememberPage } from '@/features/support/context'
import { NotificationSettingsPage } from '@/routes/notifications.settings'
import { AssistantLabPage } from '@/routes/assistant-lab'
import { MoveDetailPage } from '@/routes/moves.$moveId'
import { QuotesPage } from '@/routes/quotes.index'
import { QuoteDetailPage } from '@/routes/quotes.$quoteId'
import { CustomersPage } from '@/routes/customers.index'
import { CustomerDetailPage } from '@/routes/customers.$customerId'
import { DispatchPage } from '@/routes/dispatch.index'
import { InvoicesPage } from '@/routes/invoices.index'
import { WarehousePage } from '@/routes/warehouse'
import { ReportingPage } from '@/routes/reporting'
import { ReportingEditPage } from '@/routes/reporting.edit'
import { IntegrationsIndexPage } from '@/routes/integrations.index'
import { IntegrationDetailPage } from '@/routes/integrations.$integrationId'
import { AutomationsIndexPage } from '@/routes/automations.index'
import { AutomationDetailPage } from '@/routes/automations.$workflowId'
import { WorkflowsIndexPage } from '@/routes/workflows.index'
import { WorkflowInstancePage } from '@/routes/workflows.$executionId'
import { SsoConfigPage } from '@/routes/sso-config'
import { UsersPage } from '@/routes/users'
import { CompaniesSettingsPage } from '@/routes/settings.companies'
import { DeveloperSettingsPage } from '@/routes/settings.developer'
import { ConfigsSettingsPage } from '@/routes/settings.developer.configs'
import { DeveloperIntegrationsPage } from '@/routes/settings.developer.integrations'
import { DeveloperUsagePage } from '@/routes/settings.developer.usage'
import { WorkflowsSettingsPage } from '@/routes/settings.workflows'
import { WorkflowDetailPage } from '@/routes/settings.workflows.$workflowId'
import { EventTypesSettingsPage } from '@/routes/settings.event-types'
import { FeedbackFormsSettingsPage } from '@/routes/settings.feedback-forms'
import { PublicFeedbackPage } from '@/routes/f.$token'
import { CrewLinkPage } from '@/routes/c.$token'
import { CustomerPortalPage } from '@/routes/portal.$token'
import { RingCentralIntegrationPage } from '@/routes/settings.integrations.ringcentral'
import { AppSettingsLayout } from '@/features/settings/app/AppSettingsLayout'
import { AppSettingsIndexPage } from '@/routes/settings.app.index'
import { AppSettingsDashboardPage } from '@/routes/settings.app.dashboard'
import { AppSettingsMovesPage } from '@/routes/settings.app.moves'
import { AppSettingsQuotesPage } from '@/routes/settings.app.quotes'
import { AppSettingsCustomersPage } from '@/routes/settings.app.customers'
import { AppSettingsDispatchPage } from '@/routes/settings.app.dispatch'
import { AppSettingsBillingPage } from '@/routes/settings.app.billing'
import { AppSettingsOperationsPage } from '@/routes/settings.app.operations'
import { DriverPlanningPage } from '@/routes/driver-planning.index'
import { DriverPlanningLayout } from '@/features/driver-planning/DriverPlanningLayout'

// Lazy-loaded sub-pages — the longhaul Redux/react-datepicker/react-select
// bundle only loads when a user navigates to one of these.
const PlanningModuleLazy = lazy(() =>
  import('@/features/driver-planning/routes/PlanningModule').then((m) => ({
    default: m.PlanningModule,
  })),
)
const TripsModuleLazy = lazy(() =>
  import('@/features/driver-planning/routes/TripsModule').then((m) => ({
    default: m.TripsModule,
  })),
)
const ShipmentModuleLazy = lazy(() =>
  import('@/features/driver-planning/routes/ShipmentModule').then((m) => ({
    default: m.ShipmentModule,
  })),
)
const ActivitiesModuleLazy = lazy(() =>
  import('@/features/driver-planning/routes/ActivitiesModule').then((m) => ({
    default: m.ActivitiesModule,
  })),
)
const LaborModuleLazy = lazy(() =>
  import('@/features/driver-planning/routes/LaborModule').then((m) => ({
    default: m.LaborModule,
  })),
)
const ItineraryModuleLazy = lazy(() =>
  import('@/features/driver-planning/routes/ItineraryModule').then((m) => ({
    default: m.ItineraryModule,
  })),
)
const LocalDispatchModuleLazy = lazy(() =>
  import('@/features/driver-planning/routes/LocalDispatchModule').then((m) => ({
    default: m.LocalDispatchModule,
  })),
)
const TripDetailLazy = lazy(() =>
  import('@/features/driver-planning/containers/Trip').then((m) => ({ default: m.Trip })),
)

// ---------------------------------------------------------------------------
// Root
// ---------------------------------------------------------------------------
const rootRoute = createRootRoute({ component: RootLayout })

// ---------------------------------------------------------------------------
// Public routes
// ---------------------------------------------------------------------------
const landingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: LandingPage,
})

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: LoginPage,
})

const loginCallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login/callback',
  component: LoginCallbackPage,
})

// Landing point for Cognito's /logout during the wrong-account recovery chain.
// Registered as a sign-out URL on the tenant app client (packages/infra).
const loginSignedOutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login/signed-out',
  component: LoginSignedOutPage,
})

// Public feedback form — a customer/driver opens a capability link (`/f/<token>`).
// No auth: it hangs off the root route (not authLayout), and the API resolves the
// tenant from the token in the path. See handlers/feedback-public.ts.
const publicFeedbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/f/$token',
  component: PublicFeedbackPage,
})

// Crew link — a crew leader (no login) opens a link their driver shared
// (`/c/<token>`). No auth, like `/f`: the API resolves the tenant from the token
// and a texted one-time code gates the session. See handlers/crew-link-public.ts.
const crewLinkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/c/$token',
  component: CrewLinkPage,
})

// Customer portal — a tenant's customer (no login) opens the link their moving
// company sent (`/portal/<token>`). No auth, like `/c`: the API resolves the
// tenant from the token and a one-time code gates the session. See
// handlers/portal-public.ts.
const customerPortalRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/portal/$token',
  component: CustomerPortalPage,
})

// ---------------------------------------------------------------------------
// Auth-guarded layout — all protected routes nest inside this
// ---------------------------------------------------------------------------
const authLayout = createRoute({
  getParentRoute: () => rootRoute,
  id: '_auth',
  beforeLoad: authGuard,
  component: AuthLayout,
})

// ---------------------------------------------------------------------------
// Protected routes (children of authLayout)
// ---------------------------------------------------------------------------
const indexRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/dashboard',
  component: DashboardPage,
})

const movesIndexRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/moves',
  component: MovesPage,
})

const movesDetailRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/moves/$moveId',
  component: MoveDetailPage,
})

// Move chat. Open to every signed-in user — the API scopes each room (D1/D2 in
// plans/in-progress/move-chat-api.md), so there is no role guard here.
const messagesRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/messages',
  component: MessagesPage,
})

const messagesRoomRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/messages/shipment/$orderNum',
  component: MessagesPage,
})

// A driver room (plans/completed/eb40b2ae-driver-chat.md): the API admits only that
// driver and Operations roles, so again no role guard here.
const messagesDriverRoomRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/messages/driver/$userId',
  component: MessagesPage,
})

// Help: the support channel. Every signed-in user; the API shows each user only
// the threads they opened (plans/*/support-channel.md, D9).
const supportRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/support',
  component: SupportPage,
})

const supportThreadRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/support/$threadId',
  component: SupportPage,
})

// The signed-in user's own notification channels — every role (task queue
// plan Phase 2b). Reached from the header bell's Activity panel.
const notificationSettingsRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/notifications/settings',
  component: NotificationSettingsPage,
})

const quotesIndexRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/quotes',
  component: QuotesPage,
})

const quotesDetailRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/quotes/$quoteId',
  component: QuoteDetailPage,
})

const customersIndexRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/customers',
  component: CustomersPage,
})

const customersDetailRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/customers/$customerId',
  component: CustomerDetailPage,
})

const dispatchRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/dispatch',
  component: DispatchPage,
})

const invoicesRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/invoices',
  component: InvoicesPage,
})

// The warehouse map. No role guard, like Reporting: `warehouse_map:read` and the
// `warehouseMap` capability hide the nav entry, Cedar guards the API, and the
// page explains itself when there is no map or no access.
const warehouseRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/warehouse',
  component: WarehousePage,
  // ?map=<key> links to one warehouse. An unknown key falls back to the first.
  validateSearch: (search: Record<string, unknown>) => ({
    ...(typeof search['map'] === 'string' ? { map: search['map'] } : {}),
  }),
})

// Reporting deliberately carries NO requireRole guard. The action is granted to
// the viewer baseline and every human persona, so a role list here would be
// vacuous. The meaningful gates are server-side: the Cedar action and each
// dataset's own permission. The nav entry is hidden via `report:read` + the
// `reporting` capability (AppShell), and the page degrades to a "not available"
// message if the catalog endpoint fails.
const reportingRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/reporting',
  component: ReportingPage,
  // ?dashboard=<slug> makes a particular dashboard linkable. Unvalidated on
  // purpose: an unknown slug falls through to the user's default and then the
  // built-in, so a stale link degrades instead of erroring.
  validateSearch: (search: Record<string, unknown>) => ({
    ...(typeof search['dashboard'] === 'string' ? { dashboard: search['dashboard'] } : {}),
  }),
})

// Authoring routes. Both render the same editor; /new starts from an empty
// canvas, /edit/$slug seeds from the stored (or built-in) document. Server-side
// ManageDashboards is the real gate — these are reachable but publish will 403
// for a user without it.
const reportingNewRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/reporting/new',
  component: ReportingEditPage,
})

const reportingEditRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/reporting/edit/$slug',
  component: ReportingEditPage,
})

// AI assistant Lab (plans/*/ai-chat-assistant.md, 1e). Hangs off
// authLayout, NOT settingsLayout (which is tenant_admin-only — an operations
// admin would never reach it there). The guard mirrors the Cedar grant of
// UseAssistant (policies/60-assistant.cedar + tenant_admin permit-all); Cedar
// and ASSISTANT_ENABLED remain the real gates server-side.
const ASSISTANT_LAB_ROLES = ['operations_admin', 'tenant_admin'] as const

const assistantLabRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/assistant-lab',
  beforeLoad: requireRole(...ASSISTANT_LAB_ROLES),
  component: AssistantLabPage,
})

// Integrations — read-only mapping/ruleset visualization. Hangs off authLayout
// (NOT settingsLayout, so it's not admin-only) but guarded to the roles that
// hold ReadIntegrationConfig (INTEGRATION_VIEW_ROLES, shared with the AppShell
// nav). Non-granted users redirect to the
// dashboard instead of loading a page that 403s on its first fetch.
const integrationsIndexRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/integrations',
  beforeLoad: requireRole(...INTEGRATION_VIEW_ROLES),
  component: IntegrationsIndexPage,
})

const integrationDetailRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/integrations/$integrationId',
  beforeLoad: requireRole(...INTEGRATION_VIEW_ROLES),
  component: IntegrationDetailPage,
})

// Automations — read-only status view of the tenant's own automations (the
// `/workflows` API), for any employee who wants to check on them. Same shape as
// Integrations above: off authLayout (NOT settingsLayout), guarded to the roles
// that hold ReadWorkflow (AUTOMATION_VIEW_ROLES, shared with the AppShell nav).
// Every read the pages make is ReadWorkflow; run/cancel/retry controls are
// hidden by their own permissions.
const automationsIndexRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/automations',
  beforeLoad: requireRole(...AUTOMATION_VIEW_ROLES),
  component: AutomationsIndexPage,
})

const automationViewDetailRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/automations/$workflowId',
  beforeLoad: requireRole(...AUTOMATION_VIEW_ROLES),
  component: AutomationDetailPage,
  validateSearch: validateAutomationDetailSearch,
})

// Workflows — the tenant's durable (long-running) Workflow instances, by
// execution id (plans/completed/92d35285-tenant-web-workflows-section.md). Same
// audience as Automations: every read is ReadWorkflow; the query / cancel /
// terminate controls are hidden by their own permissions.
const workflowsIndexRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/workflows',
  beforeLoad: requireRole(...AUTOMATION_VIEW_ROLES),
  component: WorkflowsIndexPage,
})

const workflowInstanceRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/workflows/$executionId',
  beforeLoad: requireRole(...AUTOMATION_VIEW_ROLES),
  component: WorkflowInstancePage,
})

// ---------------------------------------------------------------------------
// Settings subtree — pathless layout that restricts every `/settings/*` route
// to tenant_admin. New settings pages should hang off `settingsLayout` so they
// inherit the role guard without each route having to remember `beforeLoad`.
// ---------------------------------------------------------------------------
const settingsLayout = createRoute({
  getParentRoute: () => authLayout,
  id: '_settings',
  beforeLoad: requireRole('tenant_admin'),
})

const ssoConfigRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/sso',
  component: SsoConfigPage,
})

const usersRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/users',
  component: UsersPage,
})

// Companies (legacy company databases) and their employee memberships —
// cloud identity I3.
const companiesSettingsRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/companies',
  component: CompaniesSettingsPage,
})

const developerSettingsRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/developer',
  component: DeveloperSettingsPage,
})

const developerConfigsRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/developer/configs',
  component: ConfigsSettingsPage,
})

const developerIntegrationsRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/developer/integrations',
  component: DeveloperIntegrationsPage,
})

// Billable automated actions against the tenant's automation plan.
const developerUsageRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/developer/usage',
  component: DeveloperUsagePage,
})

// Automations — the short, sandboxed runs (the `workflows` table / `/workflows`
// API). The product concept was renamed from "Workflows" to "Automations"; the
// wire names were deliberately kept (plans/in-progress/
// long-running-workflows-and-automations.md, D3). "Workflows" is reserved for
// the upcoming long-running, durable kind.
const automationsSettingsRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/automations',
  component: WorkflowsSettingsPage,
})

const automationDetailRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/automations/$workflowId',
  component: WorkflowDetailPage,
  // Optional `?tab=executions` deep-links straight to the Executions tab (e.g.
  // the "View executions" link on the automations list). Anything else is dropped.
  validateSearch: validateAutomationDetailSearch,
})

// Pre-rename paths redirect so existing bookmarks and links keep working. They
// stay: long-running Workflows live at the top-level /workflows, so nothing
// else claims these paths.
const legacyWorkflowsSettingsRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/workflows',
  beforeLoad: redirectLegacyWorkflowsList,
})

const legacyWorkflowDetailRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/workflows/$workflowId',
  validateSearch: validateAutomationDetailSearch,
  beforeLoad: redirectLegacyWorkflowDetail,
})

const eventTypesSettingsRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/event-types',
  component: EventTypesSettingsPage,
})

const feedbackFormsSettingsRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/feedback-forms',
  component: FeedbackFormsSettingsPage,
})

const ringCentralRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/integrations/ringcentral',
  component: RingCentralIntegrationPage,
})

// ---------------------------------------------------------------------------
// /settings/app — tenant-wide UI preferences. One landing route hosting the
// shared left-rail layout, plus seven children (one per main-menu section).
// Each child is a thin route component reading/writing /api/v1/settings/app.
// New sections: add a route below + register on this layout's addChildren.
// ---------------------------------------------------------------------------
const appSettingsLayoutRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/app',
  component: AppSettingsLayout,
})

const appSettingsIndexRoute = createRoute({
  getParentRoute: () => appSettingsLayoutRoute,
  path: '/',
  component: AppSettingsIndexPage,
})

const appSettingsDashboardRoute = createRoute({
  getParentRoute: () => appSettingsLayoutRoute,
  path: 'dashboard',
  component: AppSettingsDashboardPage,
})

const appSettingsMovesRoute = createRoute({
  getParentRoute: () => appSettingsLayoutRoute,
  path: 'moves',
  component: AppSettingsMovesPage,
})

const appSettingsQuotesRoute = createRoute({
  getParentRoute: () => appSettingsLayoutRoute,
  path: 'quotes',
  component: AppSettingsQuotesPage,
})

const appSettingsCustomersRoute = createRoute({
  getParentRoute: () => appSettingsLayoutRoute,
  path: 'customers',
  component: AppSettingsCustomersPage,
})

const appSettingsDispatchRoute = createRoute({
  getParentRoute: () => appSettingsLayoutRoute,
  path: 'dispatch',
  component: AppSettingsDispatchPage,
})

const appSettingsBillingRoute = createRoute({
  getParentRoute: () => appSettingsLayoutRoute,
  path: 'billing',
  component: AppSettingsBillingPage,
  // ?stripe=return|refresh — where Stripe's hosted onboarding sends the admin
  // back (apps/api/src/handlers/payments-setup.ts). Anything else is dropped.
  validateSearch: (search: Record<string, unknown>) => ({
    ...(search['stripe'] === 'return' || search['stripe'] === 'refresh'
      ? { stripe: search['stripe'] as 'return' | 'refresh' }
      : {}),
  }),
})

const appSettingsOperationsRoute = createRoute({
  getParentRoute: () => appSettingsLayoutRoute,
  path: 'operations',
  component: AppSettingsOperationsPage,
})

const driverPlanningRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/driver-planning',
  component: DriverPlanningLayout,
})

const dpAvailabilityRoute = createRoute({
  getParentRoute: () => driverPlanningRoute,
  path: '/',
  component: DriverPlanningPage,
})

const dpPlanningRoute = createRoute({
  getParentRoute: () => driverPlanningRoute,
  path: 'planning',
  beforeLoad: requireRole(...OPERATIONS_ROLES),
  component: PlanningModuleLazy,
})

const dpTripsIndexRoute = createRoute({
  getParentRoute: () => driverPlanningRoute,
  path: 'trips',
  beforeLoad: requireRole(...OPERATIONS_ROLES),
  component: TripsModuleLazy,
})

const dpTripDetailRoute = createRoute({
  getParentRoute: () => driverPlanningRoute,
  path: 'trips/$tripId',
  beforeLoad: requireRole(...OPERATIONS_ROLES),
  component: TripDetailLazy,
})

// Read-only view of a rejected-trip snapshot. The static `rejected` segment
// wins over `trips/$tripId` (TanStack prefers literal over param segments), so
// `$rejectedId` never collides with a live trip id. Reuses the Trip component,
// which switches to read-only mode when the `rejectedId` param is present.
const dpRejectedTripRoute = createRoute({
  getParentRoute: () => driverPlanningRoute,
  path: 'trips/rejected/$rejectedId',
  beforeLoad: requireRole(...OPERATIONS_ROLES),
  component: TripDetailLazy,
})

// Services (formerly Dispatch Activities). Same gate as its Operations siblings.
const dpActivitiesRoute = createRoute({
  getParentRoute: () => driverPlanningRoute,
  path: 'activities',
  beforeLoad: requireRole(...OPERATIONS_ROLES),
  component: ActivitiesModuleLazy,
})

// Labor: the company crew list. Operations-only, like its siblings.
const dpLaborRoute = createRoute({
  getParentRoute: () => driverPlanningRoute,
  path: 'labor',
  beforeLoad: requireRole(...OPERATIONS_ROLES),
  component: LaborModuleLazy,
})

// Itinerary: one driver's work across trips, order assignments and local jobs.
// Operations-only, like its siblings (the API enforces the same gate).
const dpItineraryRoute = createRoute({
  getParentRoute: () => driverPlanningRoute,
  path: 'itinerary',
  beforeLoad: requireRole(...OPERATIONS_ROLES),
  component: ItineraryModuleLazy,
})

// Local Dispatch: a read-only day board of legacy local dispatch jobs. Wider
// than its siblings: the Operations roles plus `local_dispatch`
// (LOCAL_DISPATCH_ROLES; the API enforces the same gate).
const dpLocalDispatchRoute = createRoute({
  getParentRoute: () => driverPlanningRoute,
  path: 'local-dispatch',
  beforeLoad: requireRole(...LOCAL_DISPATCH_ROLES),
  component: LocalDispatchModuleLazy,
})

const dpShipmentsRoute = createRoute({
  getParentRoute: () => driverPlanningRoute,
  path: 'shipments',
  component: ShipmentModuleLazy,
})

// ---------------------------------------------------------------------------
// Route tree + router
// ---------------------------------------------------------------------------
const routeTree = rootRoute.addChildren([
  landingRoute,
  loginRoute,
  loginCallbackRoute,
  loginSignedOutRoute,
  publicFeedbackRoute,
  crewLinkRoute,
  customerPortalRoute,
  authLayout.addChildren([
    indexRoute,
    movesIndexRoute,
    movesDetailRoute,
    messagesRoute,
    messagesRoomRoute,
    messagesDriverRoomRoute,
    supportRoute,
    supportThreadRoute,
    notificationSettingsRoute,
    quotesIndexRoute,
    quotesDetailRoute,
    customersIndexRoute,
    customersDetailRoute,
    dispatchRoute,
    invoicesRoute,
    warehouseRoute,
    reportingRoute,
    reportingNewRoute,
    reportingEditRoute,
    assistantLabRoute,
    integrationsIndexRoute,
    integrationDetailRoute,
    automationsIndexRoute,
    automationViewDetailRoute,
    workflowsIndexRoute,
    workflowInstanceRoute,
    driverPlanningRoute.addChildren([
      dpAvailabilityRoute,
      dpPlanningRoute,
      dpTripsIndexRoute,
      dpRejectedTripRoute,
      dpTripDetailRoute,
      dpShipmentsRoute,
      dpActivitiesRoute,
      dpItineraryRoute,
      dpLocalDispatchRoute,
      dpLaborRoute,
    ]),
    settingsLayout.addChildren([
      ssoConfigRoute,
      usersRoute,
      companiesSettingsRoute,
      developerSettingsRoute,
      developerConfigsRoute,
      developerIntegrationsRoute,
      developerUsageRoute,
      automationsSettingsRoute,
      automationDetailRoute,
      legacyWorkflowsSettingsRoute,
      legacyWorkflowDetailRoute,
      eventTypesSettingsRoute,
      feedbackFormsSettingsRoute,
      ringCentralRoute,
      appSettingsLayoutRoute.addChildren([
        appSettingsIndexRoute,
        appSettingsDashboardRoute,
        appSettingsMovesRoute,
        appSettingsQuotesRoute,
        appSettingsCustomersRoute,
        appSettingsDispatchRoute,
        appSettingsBillingRoute,
        appSettingsOperationsRoute,
      ]),
    ]),
  ]),
])

export const router = createRouter({ routeTree })

// A new support request attaches the page the user was on before opening Help.
router.subscribe('onResolved', ({ toLocation }) => {
  rememberPage(window.location.origin + toLocation.href)
})

/**
 * Register the router type globally so TanStack Router can provide full type
 * safety for `<Link to="...">`, `useNavigate`, `useParams`, etc.
 */
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
