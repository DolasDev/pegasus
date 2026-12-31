// ---------------------------------------------------------------------------
// Unit tests for the /api/v1/me handler.
//
// Runs against the offline (wasm) authz backend so no AVP is involved. The
// shape returned by GET /permissions is the public contract — keep this test
// in step with the SPA's permission gate consumers when adding actions.
// ---------------------------------------------------------------------------

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type { AppEnv } from '../types'

const { mockSiteReady, mockMemosReady, mockApprovalsReady, mockPayDetailReady } = vi.hoisted(
  () => ({
    mockSiteReady: vi.fn(),
    mockMemosReady: vi.fn(),
    mockApprovalsReady: vi.fn(),
    mockPayDetailReady: vi.fn(),
  }),
)
vi.mock('../lib/driver-paperwork', () => ({ sitePaperworkReady: mockSiteReady }))
vi.mock('../lib/driver-memos', () => ({ siteMemosReady: mockMemosReady }))
vi.mock('../lib/driver-approvals', () => ({ siteApprovalsReady: mockApprovalsReady }))
vi.mock('../lib/driver-pay-detail', () => ({ sitePayDetailReady: mockPayDetailReady }))

import { meHandler } from './me'
import { ALL_ACTIONS, Actions } from '../authz/actions'
import { _clearAuthzCache } from '../lib/authz'
import { seedPrincipal } from '../__tests__/_principal'

// `/permissions` now reads the tenant's `mssqlConnectionString` to derive the
// `longhaul` capability, so the harness seeds a tenant-scoped `db`. Default:
// no connection string (longhaul:false). Pass a value to exercise longhaul:true.
function buildApp(
  roleNames: string[],
  mssqlConnectionString: string | null = null,
  publishedLayouts = 0,
) {
  const tenantFindUnique = vi.fn().mockResolvedValue({ mssqlConnectionString })
  const layoutCount = vi.fn().mockResolvedValue(publishedLayouts)
  const app = new Hono<AppEnv>()
  app.use('*', seedPrincipal({ roleNames }))
  app.use('*', async (c, next) => {
    c.set('db', {
      tenant: { findUnique: tenantFindUnique },
      warehouseLayout: { count: layoutCount },
    } as unknown as PrismaClient)
    await next()
  })
  app.route('/', meHandler)
  return { app, tenantFindUnique, layoutCount }
}

beforeEach(() => {
  process.env['AUTHZ_OFFLINE'] = 'true'
  _clearAuthzCache()
})

describe('GET /permissions', () => {
  it('returns the full action catalog for tenant_admin', async () => {
    const res = await buildApp(['tenant_admin']).app.request('/permissions')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { roles: string[]; permissions: string[] }
    expect(body.roles).toEqual(['tenant_admin'])
    expect(new Set(body.permissions)).toEqual(new Set(ALL_ACTIONS.map((a) => a.permission)))
  })

  it("returns the caller's own TenantUser id, and null without one", async () => {
    const withUser = new Hono<AppEnv>()
    withUser.use('*', seedPrincipal({ roleNames: ['viewer'] }))
    withUser.use('*', async (c, next) => {
      c.set('userId', 'user-123')
      await next()
    })
    withUser.route('/', meHandler)
    const res = await withUser.request('/permissions')
    expect(((await res.json()) as { userId: unknown }).userId).toBe('user-123')

    const anon = await buildApp(['viewer']).app.request('/permissions')
    expect(((await anon.json()) as { userId: unknown }).userId).toBeNull()
  })

  it('returns the viewer read set plus the shared document baseline', async () => {
    const res = await buildApp(['viewer']).app.request('/permissions')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { roles: string[]; permissions: string[] }
    expect(body.roles).toEqual(['viewer'])
    expect(new Set(body.permissions)).toEqual(
      new Set([
        Actions.ReadQuote.permission,
        Actions.ListMoves.permission,
        Actions.ReadMove.permission,
        Actions.ReadInvoice.permission,
        Actions.ReadCustomer.permission,
        Actions.ReadPortalLink.permission,
        Actions.ReadWorkflow.permission,
        Actions.ReadIntegrationConfig.permission,
        Actions.ReadIntegrationProjection.permission,
        Actions.ReadFeedbackForms.permission,
        Actions.ReadWarehouseMap.permission,
        Actions.RateShipment.permission,
        Actions.ReadTariff.permission,
        Actions.ReadReportingDataset.permission,
        // Document read/upload, move chat and labor are granted to every authenticated user.
        Actions.ReadDocument.permission,
        Actions.UploadDocument.permission,
        Actions.ReadChat.permission,
        Actions.PostChat.permission,
        Actions.ReadLabor.permission,
        Actions.WriteLabor.permission,
        Actions.ReadSupport.permission,
        Actions.PostSupport.permission,
      ]),
    )
  })

  it('returns only the shared baseline for an empty-roles principal', async () => {
    const res = await buildApp([]).app.request('/permissions')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { roles: string[]; permissions: string[] }
    expect(body.roles).toEqual([])
    expect(new Set(body.permissions)).toEqual(
      new Set([
        Actions.ReadDocument.permission,
        Actions.UploadDocument.permission,
        Actions.ReadChat.permission,
        Actions.PostChat.permission,
        Actions.ReadLabor.permission,
        Actions.WriteLabor.permission,
        Actions.ReadSupport.permission,
        Actions.PostSupport.permission,
      ]),
    )
  })

  describe('features', () => {
    const features = async (app: Hono<AppEnv>) =>
      ((await (await app.request('/permissions')).json()) as { features: string[] }).features

    it('combines the role with the tenant capability', async () => {
      const on = await features(buildApp(['operations_admin'], 'Server=legacy;').app)
      expect(on).toContain('operations.planning')
      expect(on).not.toContain('settings')
      const off = await features(buildApp(['operations_admin'], null).app)
      expect(off).not.toContain('operations.planning')
    })

    it('counts a mapped driver, and still answers when that lookup fails', async () => {
      const find = vi.fn().mockResolvedValue({ longhaulDriverId: 7, localDriverEmployeeId: null })
      const app = new Hono<AppEnv>()
      app.use('*', seedPrincipal({ roleNames: ['viewer'] }))
      app.use('*', async (c, next) => {
        c.set('userId', 'user-1')
        c.set('db', {
          tenant: { findUnique: vi.fn().mockResolvedValue({ mssqlConnectionString: null }) },
          warehouseLayout: { count: vi.fn().mockResolvedValue(0) },
          tenantUser: { findUnique: find },
        } as unknown as PrismaClient)
        await next()
      })
      app.route('/', meHandler)
      expect(await features(app)).toContain('labor.mine')

      find.mockRejectedValue(new Error('db blip'))
      const degraded = await features(app)
      expect(degraded).toContain('integrations')
      expect(degraded).not.toContain('labor.mine')
    })
  })

  describe('capabilities.support', () => {
    afterEach(() => {
      delete process.env['SUPPORT_ENABLED']
    })

    it('follows SUPPORT_ENABLED, since support:read is granted either way', async () => {
      process.env['SUPPORT_ENABLED'] = 'true'
      const res = await buildApp(['sales'], null).app.request('/permissions')
      const body = (await res.json()) as { capabilities: { support: boolean } }
      expect(body.capabilities.support).toBe(true)
    })
  })

  describe('capabilities.payments', () => {
    afterEach(() => {
      delete process.env['PAYMENTS_ENABLED']
    })

    it('follows PAYMENTS_ENABLED', async () => {
      process.env['PAYMENTS_ENABLED'] = 'true'
      const res = await buildApp(['tenant_admin'], null).app.request('/permissions')
      const body = (await res.json()) as { capabilities: { payments: boolean } }
      expect(body.capabilities.payments).toBe(true)
    })
  })

  describe('capabilities.warehouseMap', () => {
    it('is true when the tenant has a published warehouse layout', async () => {
      const { app, layoutCount } = buildApp(['viewer'], null, 1)
      const body = (await (await app.request('/permissions')).json()) as {
        capabilities: { warehouseMap: boolean }
      }
      expect(body.capabilities.warehouseMap).toBe(true)
      expect(layoutCount).toHaveBeenCalledWith({
        where: { tenantId: 'test-tenant-id', status: 'PUBLISHED' },
      })
    })

    it('is false, not a failed request, when the count fails (table not migrated yet)', async () => {
      const { app, layoutCount } = buildApp(['viewer'])
      layoutCount.mockRejectedValue(new Error('relation "warehouse_layouts" does not exist'))
      const res = await app.request('/permissions')
      expect(res.status).toBe(200)
      expect(
        ((await res.json()) as { capabilities: { warehouseMap: boolean } }).capabilities
          .warehouseMap,
      ).toBe(false)
    })

    it('is false when it has none', async () => {
      const body = (await (await buildApp(['viewer']).app.request('/permissions')).json()) as {
        capabilities: { warehouseMap: boolean }
      }
      expect(body.capabilities.warehouseMap).toBe(false)
    })
  })

  describe('capabilities.longhaul', () => {
    it('is true when the tenant has a mssqlConnectionString', async () => {
      const { app, tenantFindUnique } = buildApp(['tenant_admin'], 'Server=legacy;Database=lh;')
      const res = await app.request('/permissions')
      const body = (await res.json()) as { capabilities: { longhaul: boolean } }
      expect(body.capabilities).toEqual({
        longhaul: true,
        reporting: true,
        assistant: false,
        support: false,
        payments: false,
        warehouseMap: false,
      })
      expect(tenantFindUnique).toHaveBeenCalledWith({
        where: { id: 'test-tenant-id' },
        select: { mssqlConnectionString: true },
      })
    })

    it('is false when the tenant has no mssqlConnectionString', async () => {
      const res = await buildApp(['tenant_admin'], null).app.request('/permissions')
      const body = (await res.json()) as { capabilities: { longhaul: boolean } }
      expect(body.capabilities).toEqual({
        longhaul: false,
        reporting: true,
        assistant: false,
        support: false,
        payments: false,
        warehouseMap: false,
      })
    })

    it('is false (no throw) for a principal with no tenant-scoped db', async () => {
      // M2M / service-account principals resolve no `db` in context.
      const app = new Hono<AppEnv>()
      app.use('*', seedPrincipal({ roleNames: ['tenant_admin'] }))
      app.route('/', meHandler)
      const res = await app.request('/permissions')
      expect(res.status).toBe(200)
      const body = (await res.json()) as { capabilities: { longhaul: boolean } }
      expect(body.capabilities).toEqual({
        longhaul: false,
        reporting: true,
        assistant: false,
        support: false,
        payments: false,
        warehouseMap: false,
      })
    })
  })
})

describe('GET /driver', () => {
  const mockFindUnique = vi.fn()
  const mockTenantFind = vi.fn()

  function buildDriverApp(userId: string | undefined) {
    const app = new Hono<AppEnv>()
    app.use('*', async (c, next) => {
      c.set('userId', userId as string)
      c.set('tenantId', 'tenant-1')
      c.set('db', {
        tenant: { findUniqueOrThrow: mockTenantFind },
        tenantUser: { findUnique: mockFindUnique },
      } as unknown as PrismaClient)
      await next()
    })
    app.route('/', meHandler)
    return app
  }

  beforeEach(() => {
    mockFindUnique.mockReset()
    mockTenantFind.mockReset()
    mockTenantFind.mockResolvedValue({ appSettings: {} })
  })

  it('returns the mapped longhaul driver id for the calling user', async () => {
    mockFindUnique.mockResolvedValue({ longhaulDriverId: 4231, localDriverEmployeeId: 3097 })
    const res = await buildDriverApp('user-1').request('/driver')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      data: {
        longhaulDriverId: 4231,
        localDriverEmployeeId: 3097,
        userId: 'user-1',
        driverEtaEnabled: false,
        driverWeightEnabled: false,
        driverPaperworkEnabled: false,
        driverReadyEnabled: false,
        driverMemosEnabled: false,
        driverApprovalsEnabled: false,
        driverPayDetailEnabled: false,
        driverDocumentsEnabled: true,
        driverTripAcceptEnabled: false,
      },
    })
    expect(mockFindUnique).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      select: { longhaulDriverId: true, localDriverEmployeeId: true },
    })
  })

  describe('features', () => {
    const tenantRead = vi.fn()

    function buildFeatureApp(roleNames: string[], userId: string | undefined = 'user-1') {
      const app = new Hono<AppEnv>()
      app.use('*', seedPrincipal({ roleNames }))
      app.use('*', async (c, next) => {
        c.set('userId', userId)
        c.set('db', {
          tenant: { findUniqueOrThrow: mockTenantFind, findUnique: tenantRead },
          warehouseLayout: { count: vi.fn().mockResolvedValue(0) },
          tenantUser: { findUnique: mockFindUnique },
        } as unknown as PrismaClient)
        await next()
      })
      app.route('/', meHandler)
      return app
    }
    const data = async (app: Hono<AppEnv>) =>
      ((await (await app.request('/driver')).json()) as { data: Record<string, unknown> }).data

    beforeEach(() => {
      tenantRead.mockReset()
      tenantRead.mockResolvedValue({ mssqlConnectionString: null })
      mockFindUnique.mockResolvedValue({ longhaulDriverId: 4231, localDriverEmployeeId: null })
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it('uses the driver mapping it just read', async () => {
      expect((await data(buildFeatureApp(['viewer'])))['features']).toEqual(
        expect.arrayContaining(['driver.trips', 'labor.mine']),
      )
    })

    it('answers for a login with no TenantUser row', async () => {
      const app = new Hono<AppEnv>()
      app.use('*', seedPrincipal({ roleNames: ['driver'] }))
      app.route('/', meHandler)
      expect((await data(app))['features']).toContain('driver.trips')
    })

    it('omits features, and keeps the mapping, when they cannot be resolved', async () => {
      tenantRead.mockRejectedValue(new Error('db blip'))
      const got = await data(buildFeatureApp(['viewer']))
      expect(got['longhaulDriverId']).toBe(4231)
      expect(got).not.toHaveProperty('features')
    })

    it('does not hold the mapping for a lookup that hangs', async () => {
      vi.useFakeTimers()
      tenantRead.mockReturnValue(new Promise(() => {}))
      const pending = data(buildFeatureApp(['viewer']))
      await vi.advanceTimersByTimeAsync(3_000)
      const got = await pending
      expect(got['longhaulDriverId']).toBe(4231)
      expect(got).not.toHaveProperty('features')
    })
  })

  it('returns null when the user has no driver mapping', async () => {
    mockFindUnique.mockResolvedValue({ longhaulDriverId: null, localDriverEmployeeId: null })
    const res = await buildDriverApp('user-1').request('/driver')
    expect(await res.json()).toEqual({
      data: {
        longhaulDriverId: null,
        localDriverEmployeeId: null,
        userId: 'user-1',
        driverEtaEnabled: false,
        driverWeightEnabled: false,
        driverPaperworkEnabled: false,
        driverReadyEnabled: false,
        driverMemosEnabled: false,
        driverApprovalsEnabled: false,
        driverPayDetailEnabled: false,
        driverDocumentsEnabled: true,
        driverTripAcceptEnabled: false,
      },
    })
  })

  it('still returns the mapping, with ETAs off, when the settings read fails', async () => {
    mockFindUnique.mockResolvedValue({ longhaulDriverId: 4231, localDriverEmployeeId: null })
    mockTenantFind.mockRejectedValue(new Error('db blip'))
    const res = await buildDriverApp('user-1').request('/driver')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Record<string, unknown> }
    expect(body.data).toMatchObject({
      longhaulDriverId: 4231,
      driverEtaEnabled: false,
      driverDocumentsEnabled: true,
    })
  })

  it('turns documents off only when the tenant explicitly opts out', async () => {
    mockFindUnique.mockResolvedValue({ longhaulDriverId: 4231, localDriverEmployeeId: null })
    const documents = async () => {
      const res = await buildDriverApp('user-1').request('/driver')
      return ((await res.json()) as { data: Record<string, unknown> }).data[
        'driverDocumentsEnabled'
      ]
    }

    mockTenantFind.mockResolvedValue({ appSettings: { operations: {} } })
    expect(await documents()).toBe(true)

    mockTenantFind.mockResolvedValue({ appSettings: { operations: { driverDocuments: false } } })
    expect(await documents()).toBe(false)
  })

  it("carries the tenant's driver trip accept opt-in (off unless explicitly true)", async () => {
    mockFindUnique.mockResolvedValue({ longhaulDriverId: 4231, localDriverEmployeeId: null })
    const tripAccept = async () => {
      const res = await buildDriverApp('user-1').request('/driver')
      return ((await res.json()) as { data: Record<string, unknown> }).data[
        'driverTripAcceptEnabled'
      ]
    }
    mockTenantFind.mockResolvedValue({ appSettings: { operations: {} } })
    expect(await tripAccept()).toBe(false)
    mockTenantFind.mockResolvedValue({ appSettings: { operations: { driverTripAccept: true } } })
    expect(await tripAccept()).toBe(true)
  })

  it("carries the tenant's driver ETA opt-in", async () => {
    mockFindUnique.mockResolvedValue({ longhaulDriverId: 4231, localDriverEmployeeId: null })
    mockTenantFind.mockResolvedValue({ appSettings: { operations: { driverEtaSubmission: true } } })
    const res = await buildDriverApp('user-1').request('/driver')
    const body = (await res.json()) as { data: { driverEtaEnabled: boolean } }
    expect(body.data.driverEtaEnabled).toBe(true)
    expect(mockTenantFind).toHaveBeenCalledWith({
      where: { id: 'tenant-1' },
      select: { appSettings: true },
    })
  })

  it("carries the tenant's driver weight opt-in, independent of the ETA one", async () => {
    mockFindUnique.mockResolvedValue({ longhaulDriverId: 4231, localDriverEmployeeId: null })
    mockTenantFind.mockResolvedValue({ appSettings: { operations: { driverWeightEntry: true } } })
    const res = await buildDriverApp('user-1').request('/driver')
    const body = (await res.json()) as { data: Record<string, unknown> }
    expect(body.data).toMatchObject({ driverEtaEnabled: false, driverWeightEnabled: true })
  })

  it("carries the tenant's driver ready-date opt-in, independent of the others", async () => {
    mockFindUnique.mockResolvedValue({ longhaulDriverId: 4231, localDriverEmployeeId: null })
    mockTenantFind.mockResolvedValue({
      appSettings: { operations: { driverReadySubmission: true } },
    })
    const res = await buildDriverApp('user-1').request('/driver')
    const body = (await res.json()) as { data: Record<string, unknown> }
    expect(body.data).toMatchObject({ driverEtaEnabled: false, driverReadyEnabled: true })
  })

  it('turns paperwork on only with the opt-in AND a site that has the paperwork build', async () => {
    mockFindUnique.mockResolvedValue({ longhaulDriverId: 4231, localDriverEmployeeId: null })
    const paperwork = async () => {
      const res = await buildDriverApp('user-1').request('/driver')
      return ((await res.json()) as { data: Record<string, unknown> }).data[
        'driverPaperworkEnabled'
      ]
    }

    mockTenantFind.mockResolvedValue({ appSettings: { operations: {} } })
    mockSiteReady.mockResolvedValue(true)
    expect(await paperwork()).toBe(false)
    expect(mockSiteReady).not.toHaveBeenCalled()

    mockTenantFind.mockResolvedValue({
      appSettings: { operations: { driverPaperworkSubmit: true } },
    })
    expect(await paperwork()).toBe(true)
    expect(mockSiteReady).toHaveBeenCalledWith(expect.anything(), 'tenant-1', undefined)

    mockSiteReady.mockResolvedValue(false)
    expect(await paperwork()).toBe(false)
  })

  it('turns memos on only with the opt-in AND a site that has pegii.memos.v1', async () => {
    mockFindUnique.mockResolvedValue({ longhaulDriverId: 4231, localDriverEmployeeId: null })
    const memos = async () => {
      const res = await buildDriverApp('user-1').request('/driver')
      return ((await res.json()) as { data: Record<string, unknown> }).data['driverMemosEnabled']
    }

    mockTenantFind.mockResolvedValue({ appSettings: { operations: {} } })
    mockMemosReady.mockResolvedValue(true)
    expect(await memos()).toBe(false)
    expect(mockMemosReady).not.toHaveBeenCalled()

    mockTenantFind.mockResolvedValue({ appSettings: { operations: { driverMemos: true } } })
    expect(await memos()).toBe(true)
    expect(mockMemosReady).toHaveBeenCalledWith(expect.anything(), 'tenant-1', undefined)

    mockMemosReady.mockResolvedValue(false)
    expect(await memos()).toBe(false)
  })

  it('turns approvals on only with the opt-in AND a site that serves them', async () => {
    mockFindUnique.mockResolvedValue({ longhaulDriverId: 4231, localDriverEmployeeId: null })
    const approvals = async () => {
      const res = await buildDriverApp('user-1').request('/driver')
      return ((await res.json()) as { data: Record<string, unknown> }).data[
        'driverApprovalsEnabled'
      ]
    }

    mockTenantFind.mockResolvedValue({ appSettings: { operations: {} } })
    mockApprovalsReady.mockResolvedValue(true)
    expect(await approvals()).toBe(false)
    expect(mockApprovalsReady).not.toHaveBeenCalled()

    mockTenantFind.mockResolvedValue({ appSettings: { operations: { driverApprovals: true } } })
    expect(await approvals()).toBe(true)

    mockApprovalsReady.mockResolvedValue(false)
    expect(await approvals()).toBe(false)
  })

  it('turns pay detail on only with the opt-in AND a site that serves it', async () => {
    mockFindUnique.mockResolvedValue({ longhaulDriverId: 4231, localDriverEmployeeId: null })
    const payDetail = async () => {
      const res = await buildDriverApp('user-1').request('/driver')
      return ((await res.json()) as { data: Record<string, unknown> }).data[
        'driverPayDetailEnabled'
      ]
    }

    mockTenantFind.mockResolvedValue({ appSettings: { operations: {} } })
    mockPayDetailReady.mockResolvedValue(true)
    expect(await payDetail()).toBe(false)
    expect(mockPayDetailReady).not.toHaveBeenCalled()

    mockTenantFind.mockResolvedValue({ appSettings: { operations: { driverPayDetail: true } } })
    expect(await payDetail()).toBe(true)

    mockPayDetailReady.mockResolvedValue(false)
    expect(await payDetail()).toBe(false)
  })

  it('returns null without a DB lookup for an unresolved user (M2M / service account)', async () => {
    const res = await buildDriverApp(undefined).request('/driver')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      data: {
        longhaulDriverId: null,
        localDriverEmployeeId: null,
        userId: null,
        driverEtaEnabled: false,
        driverWeightEnabled: false,
        driverPaperworkEnabled: false,
        driverReadyEnabled: false,
        driverMemosEnabled: false,
        driverApprovalsEnabled: false,
        driverPayDetailEnabled: false,
        driverDocumentsEnabled: true,
        driverTripAcceptEnabled: false,
      },
    })
    expect(mockFindUnique).not.toHaveBeenCalled()
  })
})
