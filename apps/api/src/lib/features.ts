// ---------------------------------------------------------------------------
// Which screens a user gets: the one place that decides, for web and mobile.
//
// Each rule combines the caller's roles, Cedar permissions, driver identity and
// the tenant's capabilities. Clients receive only the resulting keys, so a rule can
// change without an app-store release. This is UX, not enforcement: every endpoint
// still authorizes its own requests.
//
// The keys are the @pegasus/auth catalog (packages/auth/src/features.ts), which the
// API does not depend on; features.agree.test.ts asserts the two match. The
// role-by-screen result is pinned in screen-access.txt.
//
// Rules that name a role do so because no Cedar action covers that screen: the
// dispatcher personas grant nothing today, so a permission check would lock them out.
// ---------------------------------------------------------------------------

import { Actions } from '../authz/actions'
import { hasLocalDispatchRole, hasOperationsRole } from './longhaul-read-scope'

export type FeatureCapabilities = Readonly<
  Record<'longhaul' | 'reporting' | 'assistant' | 'support' | 'warehouseMap', boolean>
>

export interface FeatureInput {
  roleNames: readonly string[]
  /** Public permission strings, from listAllowedPermissions. */
  permissions: readonly string[]
  capabilities: FeatureCapabilities
  /** The login is mapped to a longhaul driver or a local crew member. */
  driverMapped: boolean
}

type Rule = (x: FeatureInput) => boolean

const admin: Rule = (x) => x.roleNames.includes('tenant_admin')
const operations: Rule = (x) => hasOperationsRole(x.roleNames)
const driver: Rule = (x) => x.driverMapped || x.roleNames.includes('driver')
const can =
  (action: { permission: string }): Rule =>
  (x) =>
    x.permissions.includes(action.permission)
const on =
  (capability: keyof FeatureCapabilities): Rule =>
  (x) =>
    x.capabilities[capability]
const all =
  (...rules: Rule[]): Rule =>
  (x) =>
    rules.every((r) => r(x))
const any =
  (...rules: Rule[]): Rule =>
  (x) =>
    rules.some((r) => r(x))
const not =
  (rule: Rule): Rule =>
  (x) =>
    !rule(x)

// The Operations screens read the tenant's legacy database.
const operationsScreen = all(operations, on('longhaul'))
// The app's driver screens show for everyone except an Operations user who isn't a driver.
const driverScreen = any(driver, not(operations))

export const FEATURE_RULES = {
  moves: any(admin, (x) => x.roleNames.includes('driver')),
  quotes: admin,
  customers: admin,
  dispatch: admin,
  billing: admin,
  settings: admin,
  messages: all(can(Actions.ReadChat), on('longhaul')),
  reporting: all(can(Actions.ReadReportingDataset), on('reporting')),
  'operations.availability': operationsScreen,
  'operations.planning': operationsScreen,
  'operations.trips': operationsScreen,
  'operations.shipments': operationsScreen,
  'operations.services': operationsScreen,
  'operations.itinerary': operationsScreen,
  'operations.local_dispatch': all((x) => hasLocalDispatchRole(x.roleNames), on('longhaul')),
  'operations.labor': operationsScreen,
  warehouse: all(can(Actions.ReadWarehouseMap), on('warehouseMap')),
  integrations: can(Actions.ReadIntegrationConfig),
  automations: can(Actions.ReadWorkflow),
  workflows: can(Actions.ReadWorkflow),
  assistant: all(can(Actions.UseAssistant), on('assistant')),
  support: all(can(Actions.ReadSupport), on('support')),
  'driver.dashboard': driverScreen,
  'driver.itinerary': driverScreen,
  'driver.trips': driverScreen,
  'driver.account': driverScreen,
  'labor.mine': driver,
  'labor.company': any(driver, operations),
} satisfies Record<string, Rule>

/** The feature keys this user gets, in catalog order. */
export function resolveFeatures(input: FeatureInput): string[] {
  return Object.entries(FEATURE_RULES)
    .filter(([, rule]) => rule(input))
    .map(([key]) => key)
}
