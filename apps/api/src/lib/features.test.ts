// ---------------------------------------------------------------------------
// Who sees which screen. Permissions come from the real .cedar files through the
// offline backend, so a policy change that moves a screen shows up here too.
//
// screen-access.txt is the generated role-by-screen table. When a change to it is
// intended, update it with `npx vitest run src/lib/features.test.ts -u` and review
// the diff: every changed mark is a role gaining or losing a screen.
// ---------------------------------------------------------------------------

import { beforeAll, describe, expect, it } from 'vitest'
import { ROLE_OPTIONS } from '../authz/role-options'
import { _clearAuthzCache, listAllowedPermissions } from './authz'
import { FEATURE_RULES, resolveFeatures, type FeatureCapabilities } from './features'

const ALL_ON: FeatureCapabilities = {
  longhaul: true,
  reporting: true,
  assistant: true,
  support: true,
  warehouseMap: true,
}
const ALL_OFF: FeatureCapabilities = {
  longhaul: false,
  reporting: false,
  assistant: false,
  support: false,
  warehouseMap: false,
}
const ROLES = ROLE_OPTIONS.map((r) => r.name)

// Evaluating the whole action catalog is slow in the wasm backend, so each set of
// roles is evaluated once for the file.
const permissionsByRoles = new Map<string, Promise<string[]>>()
function permissionsFor(roleNames: string[]): Promise<string[]> {
  const key = roleNames.join()
  let found = permissionsByRoles.get(key)
  if (!found) {
    found = listAllowedPermissions(
      { sub: 'sub-test', tenantId: 'tenant-test', roleNames },
      undefined,
      undefined,
    )
    permissionsByRoles.set(key, found)
  }
  return found
}

async function featuresFor(
  roleNames: string[],
  { capabilities = ALL_ON, driverMapped = false } = {},
): Promise<string[]> {
  const permissions = await permissionsFor(roleNames)
  return resolveFeatures({ roleNames, permissions, capabilities, driverMapped })
}

async function rolesWith(key: string): Promise<string[]> {
  const out: string[] = []
  for (const role of ROLES) if ((await featuresFor([role])).includes(key)) out.push(role)
  return out.sort()
}

beforeAll(async () => {
  process.env['AUTHZ_OFFLINE'] = 'true'
  _clearAuthzCache()
  for (const role of ROLES) await permissionsFor([role])
}, 60_000)

describe('resolveFeatures', () => {
  // The role lists tenant-web hard-coded before feature keys existed. Integrations,
  // Automations, Workflows and Assistant now follow the permission instead, which
  // must reach the same roles.
  const OPS = [
    'central_planning_dispatch',
    'long_distance_dispatch',
    'operations_admin',
    'tenant_admin',
  ]
  it.each([
    ['moves', ['driver', 'tenant_admin']],
    ['quotes', ['tenant_admin']],
    ['customers', ['tenant_admin']],
    ['dispatch', ['tenant_admin']],
    ['billing', ['tenant_admin']],
    ['settings', ['tenant_admin']],
    ['operations.availability', OPS],
    ['operations.planning', OPS],
    ['operations.trips', OPS],
    ['operations.shipments', OPS],
    ['operations.services', OPS],
    ['operations.itinerary', OPS],
    ['operations.labor', OPS],
    ['operations.local_dispatch', [...OPS, 'local_dispatch']],
    ['integrations', ['integration_publisher', 'sdk_admin', 'tenant_admin', 'viewer']],
    ['automations', ['sdk_admin', 'tenant_admin', 'viewer', 'workflow_developer']],
    ['workflows', ['sdk_admin', 'tenant_admin', 'viewer', 'workflow_developer']],
    ['assistant', ['operations_admin', 'tenant_admin']],
  ])('%s reaches the same roles as before', async (key, roles) => {
    expect(await rolesWith(key)).toEqual([...roles].sort())
  })

  it('hides tenant-dependent screens from everyone, admins included, when off', async () => {
    const got = await featuresFor(['tenant_admin'], { capabilities: ALL_OFF })
    expect(got.filter((k) => k.startsWith('operations.'))).toEqual([])
    for (const k of ['messages', 'reporting', 'warehouse', 'assistant', 'support']) {
      expect(got).not.toContain(k)
    }
    expect(got).toContain('quotes')
  })

  it('treats a mapped user without the driver role as a driver', async () => {
    const got = await featuresFor(['viewer'], { driverMapped: true })
    expect(got).toEqual(expect.arrayContaining(['driver.trips', 'labor.mine', 'labor.company']))
  })

  it('gives an Operations user who is not a driver only company labor on mobile', async () => {
    const mobile = (got: string[]) =>
      got.filter((k) => k.startsWith('driver.') || k.startsWith('labor.'))
    expect(mobile(await featuresFor(['operations_admin']))).toEqual(['labor.company'])
    expect(mobile(await featuresFor(['operations_admin', 'driver']))).toContain('driver.trips')
  })

  it('keeps mobile labor on for a tenant with no legacy database', async () => {
    const got = await featuresFor(['operations_admin'], { capabilities: ALL_OFF })
    expect(got).toContain('labor.company')
    expect(got).not.toContain('operations.labor')
  })

  it('matches the reviewed role-by-screen table', async () => {
    const rows: [string, string[]][] = []
    for (const role of ROLES) rows.push([role, await featuresFor([role])])
    rows.push(['(no role)', await featuresFor([])])
    rows.push(['(no role, mapped driver)', await featuresFor([], { driverMapped: true })])

    const lines = [
      'Who sees which screen. Generated by features.test.ts; do not edit by hand.',
      'Shown with every tenant feature switched on.',
    ]
    for (const key of Object.keys(FEATURE_RULES)) {
      lines.push('', key)
      const who = rows.filter(([, got]) => got.includes(key)).map(([name]) => name)
      if (who.length === rows.length) lines.push('  everyone')
      else lines.push(...who.map((name) => `  ${name}`))
    }
    await expect(lines.join('\n') + '\n').toMatchFileSnapshot('./screen-access.txt')
  })
})
