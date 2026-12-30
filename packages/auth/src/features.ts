/**
 * Feature keys: the screens a user can be given, across tenant-web and mobile.
 *
 * The API decides which keys a user gets (apps/api/src/lib/features.ts holds the
 * rules) and returns them as `features` on GET /me/permissions and GET /me/driver.
 * Clients map their screens to a key and never look at a role name. Hiding a screen
 * is UX only; each endpoint does its own authorization.
 *
 * `whenUnknown` is what a client does with no answer at all: an API deployed before
 * `features` existed, or a failed call. An answer that lacks the key is a "no".
 *
 * A test in apps/api asserts that every key here has exactly one rule there.
 */
export const FEATURES = {
  moves: { whenUnknown: 'hide' },
  quotes: { whenUnknown: 'hide' },
  customers: { whenUnknown: 'hide' },
  dispatch: { whenUnknown: 'hide' },
  billing: { whenUnknown: 'hide' },
  settings: { whenUnknown: 'hide' },
  messages: { whenUnknown: 'hide' },
  reporting: { whenUnknown: 'hide' },
  'operations.availability': { whenUnknown: 'hide' },
  'operations.planning': { whenUnknown: 'hide' },
  'operations.trips': { whenUnknown: 'hide' },
  'operations.shipments': { whenUnknown: 'hide' },
  'operations.services': { whenUnknown: 'hide' },
  'operations.itinerary': { whenUnknown: 'hide' },
  'operations.local_dispatch': { whenUnknown: 'hide' },
  'operations.labor': { whenUnknown: 'hide' },
  warehouse: { whenUnknown: 'hide' },
  integrations: { whenUnknown: 'hide' },
  automations: { whenUnknown: 'hide' },
  workflows: { whenUnknown: 'hide' },
  assistant: { whenUnknown: 'hide' },
  support: { whenUnknown: 'hide' },
  // Mobile. A failed launch must never hide a driver's trips.
  'driver.dashboard': { whenUnknown: 'show' },
  'driver.itinerary': { whenUnknown: 'show' },
  'driver.trips': { whenUnknown: 'show' },
  'driver.account': { whenUnknown: 'show' },
  // Mobile Labor. Separate from operations.labor, whose audience is narrower and
  // which needs the tenant's legacy database.
  'labor.mine': { whenUnknown: 'hide' },
  'labor.company': { whenUnknown: 'hide' },
} as const satisfies Record<string, { whenUnknown: 'hide' | 'show' }>

export type FeatureKey = keyof typeof FEATURES

export const FEATURE_KEYS = Object.keys(FEATURES) as FeatureKey[]

/** Whether to show a screen, given the API's `features` (null/undefined = no answer). */
export function featureVisible(
  key: FeatureKey,
  features: readonly string[] | null | undefined,
): boolean {
  return features ? features.includes(key) : FEATURES[key].whenUnknown === 'show'
}
