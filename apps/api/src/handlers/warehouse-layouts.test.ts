// ---------------------------------------------------------------------------
// Unit tests for the warehouse-layouts handler. The repository and the site gateway are mocked;
// dualAuthMiddleware is stubbed to inject the context; requirePermission is NOT mocked, so real
// Cedar RBAC runs. The repository's own concurrency and tenant isolation are tested against
// Postgres in warehouse-layout.repository.test.ts.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type { WarehouseLayout } from '@pegasus/domain'
import type { AppEnv } from '../types'
import { registerTestErrorHandler } from '../test-helpers'
import { _clearAuthzCache } from '../lib/authz'
import { PegiiApiError } from '../lib/pegii-api-client'

const { repo, gateway } = vi.hoisted(() => ({
  repo: {
    publish: vi.fn(),
    rollback: vi.fn(),
    findActive: vi.fn(),
    listActive: vi.fn(),
    listVersions: vi.fn(),
    findVersion: vi.fn(),
  },
  gateway: { listLocations: vi.fn(), unlocatedCount: vi.fn(), unitsAt: vi.fn(), find: vi.fn() },
}))

vi.mock('../repositories/warehouse-layout.repository', () => ({
  createWarehouseLayoutRepository: vi.fn(() => repo),
}))
vi.mock('../gateways/warehouse-gateway.factory', () => ({
  resolveWarehouseGateway: vi.fn(async (_db, _t, callerOf: () => Promise<unknown>) => {
    await callerOf()
    return gateway
  }),
}))
vi.mock('../lib/pegii-request-context', () => ({
  resolvePegiiCaller: vi.fn(async () => ({ correlationId: 'c' })),
}))
vi.mock('../middleware/dual-auth', () => ({
  dualAuthMiddleware: vi.fn(async (_c, next) => {
    await next()
  }),
}))

import { warehouseLayoutsHandler } from './warehouse-layouts'
import { dualAuthMiddleware } from '../middleware/dual-auth'
import { resolvePegiiCaller } from '../lib/pegii-request-context'

type Body = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const json = (res: Response) => res.json() as Promise<Body>
const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: typeof body === 'string' ? body : JSON.stringify(body),
})

const companyFindFirst = vi.fn()

function app(roles: readonly string[] = ['sdk_admin'], userId: string | null = 'user-1') {
  const db = { company: { findFirst: companyFindFirst } } as unknown as PrismaClient
  vi.mocked(dualAuthMiddleware).mockImplementation(async (c, next) => {
    c.set('tenantId', 'tenant-1')
    c.set('principal', { sub: 's', tenantId: 'tenant-1', roleNames: [...roles] })
    c.set('idToken', undefined)
    c.set('policyStoreId', undefined)
    c.set('db', db)
    c.set('userId', userId ?? undefined)
    await next()
  })
  const a = new Hono<AppEnv>()
  registerTestErrorHandler(a)
  a.route('/warehouse-layouts', warehouseLayoutsHandler)
  return a
}

const layout: WarehouseLayout = {
  formatVersion: 1,
  title: 'Main warehouse',
  racks: [{ id: 'A', runs: [{ start: [0, 0], dir: 'right', bay: [100, 40], levels: [2, 1] }] }],
  zones: [{ location: 'Bin 8', rect: [300, 0, 50, 50] }],
}

const locations = [
  { id: 1, code: 'LOC-1', name: 'A-1', onHandUnits: 2 },
  { id: 2, code: 'LOC-2', name: 'a-2', onHandUnits: 0 },
  { id: 3, code: 'LOC-3', name: 'Bin 8', onHandUnits: 5 },
]

function row(over: Body = {}) {
  return {
    id: 'wl-1',
    tenantId: 'tenant-1',
    layoutKey: 'main',
    companyId: 'co-1',
    version: 1,
    status: 'PUBLISHED',
    title: 'Main warehouse',
    definition: layout,
    bindings: {
      'A-1': { code: 'LOC-1', locationId: 1 },
      'A-2': { code: 'LOC-2', locationId: 2 },
      'Bin 8': { code: 'LOC-3', locationId: 3 },
    },
    report: {},
    publishedBy: 'user-1',
    createdAt: new Date('2026-12-21T00:00:00Z'),
    ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  _clearAuthzCache()
  process.env['AUTHZ_OFFLINE'] = 'true'
  companyFindFirst.mockResolvedValue({ id: 'co-1', code: 'RVS' })
  gateway.listLocations.mockResolvedValue(locations)
})

describe('permissions', () => {
  it.each([['warehouse'], ['viewer']])('%s can read a map', async (role) => {
    repo.findActive.mockResolvedValue(row())
    expect((await app([role]).request('/warehouse-layouts/main')).status).toBe(200)
  })

  it.each([['warehouse'], ['viewer'], ['integration_publisher']])(
    '%s cannot publish',
    async (role) => {
      const res = await app([role]).request('/warehouse-layouts/main', post({ layout }))
      expect(res.status).toBe(403)
      expect(repo.publish).not.toHaveBeenCalled()
    },
  )

  it.each([['sdk_admin'], ['workflow_developer'], ['tenant_admin']])(
    '%s can publish',
    async (role) => {
      repo.publish.mockResolvedValue({ ok: true, row: row() })
      expect((await app([role]).request('/warehouse-layouts/main', post({ layout }))).status).toBe(
        201,
      )
    },
  )

  it('sales can do neither', async () => {
    expect((await app(['sales']).request('/warehouse-layouts')).status).toBe(403)
  })
})

describe('POST /:key — publish', () => {
  it('links positions to locations by name and saves the links', async () => {
    repo.publish.mockResolvedValue({ ok: true, row: row() })
    const res = await app().request('/warehouse-layouts/main', post({ layout, company: 'RVS' }))
    expect(res.status).toBe(201)
    const saved = repo.publish.mock.calls[0]![0]
    expect(saved).toMatchObject({
      tenantId: 'tenant-1',
      layoutKey: 'main',
      companyId: 'co-1',
      publishedBy: 'user-1',
    })
    expect(saved.bindings).toEqual({
      'A-1': { code: 'LOC-1', locationId: 1 },
      'A-2': { code: 'LOC-2', locationId: 2 },
      'Bin 8': { code: 'LOC-3', locationId: 3 },
    })
    expect(saved.report).toMatchObject({ positions: 3, zones: 1, linked: 3, unmatched: ['A-3'] })
    expect(companyFindFirst.mock.calls[0]![0].where).toMatchObject({
      tenantId: 'tenant-1',
      code: 'RVS',
    })
    expect(vi.mocked(resolvePegiiCaller).mock.calls[0]![1]).toEqual({ companyId: 'co-1' })
  })

  it('uses the default company when none is named', async () => {
    repo.publish.mockResolvedValue({ ok: true, row: row() })
    await app().request('/warehouse-layouts/main', post({ layout }))
    expect(companyFindFirst.mock.calls[0]![0].where).toMatchObject({ isDefault: true })
  })

  it('404s an unknown company', async () => {
    companyFindFirst.mockResolvedValue(null)
    const res = await app().request('/warehouse-layouts/main', post({ layout, company: 'NOPE' }))
    expect(res.status).toBe(404)
    expect((await json(res)).code).toBe('COMPANY_NOT_FOUND')
  })

  it('validate answers valid: false with the errors, like the other validate routes', async () => {
    const res = await app().request(
      '/warehouse-layouts/main/validate',
      post({ layout: { ...layout, formatVersion: 2 } }),
    )
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body.data.valid).toBe(false)
    expect(body.data.errors[0].message).toContain('formatVersion')
    expect(gateway.listLocations).not.toHaveBeenCalled()
  })

  it('validate reports rule errors and warnings as valid: false too', async () => {
    const dup = { ...layout, zones: [{ location: 'a-1', rect: [300, 0, 5, 5] }] }
    const body = await json(
      await app().request('/warehouse-layouts/main/validate', post({ layout: dup })),
    )
    expect(body.data).toMatchObject({ valid: false, errors: [{ code: 'DUPLICATE_POSITION_NAME' }] })
  })

  it('refuses a malformed layout with where it is wrong, calling no site', async () => {
    const res = await app().request(
      '/warehouse-layouts/main',
      post({ layout: { ...layout, formatVersion: 2 } }),
    )
    expect(res.status).toBe(400)
    const body = await json(res)
    expect(body.code).toBe('INVALID_LAYOUT')
    expect(body.errors[0].message).toContain('formatVersion')
    expect(gateway.listLocations).not.toHaveBeenCalled()
  })

  it('refuses a layout with rule errors and returns its warnings too', async () => {
    const dup = { ...layout, zones: [{ location: 'a-1', rect: [300, 0, 5, 5] }] }
    const body = await json(await app().request('/warehouse-layouts/main', post({ layout: dup })))
    expect(body.errors.map((e: Body) => e.code)).toEqual(['DUPLICATE_POSITION_NAME'])
  })

  it.each([
    ['unreachable', new PegiiApiError('PEGII_API_TUNNEL_ERROR', 'down'), 502],
    ['too old', new PegiiApiError('PEGII_API_CAPABILITY_MISSING', 'old build'), 503],
    ['not configured', new PegiiApiError('PEGII_API_NOT_CONFIGURED', 'none'), 503],
  ])('saves nothing when the site is %s', async (_, err, status) => {
    gateway.listLocations.mockRejectedValue(err)
    const res = await app().request('/warehouse-layouts/main', post({ layout }))
    expect(res.status).toBe(status)
    expect(repo.publish).not.toHaveBeenCalled()
  })

  it('409s a key that belongs to another company', async () => {
    repo.publish.mockResolvedValue({ ok: false, code: 'COMPANY_MISMATCH', companyId: 'co-2' })
    const res = await app().request('/warehouse-layouts/main', post({ layout }))
    expect(res.status).toBe(409)
    expect(await json(res)).toMatchObject({ code: 'COMPANY_MISMATCH', companyId: 'co-2' })
  })

  it.each(['schema', 'preview', 'locations', 'Main', '1st', 'a/b'])(
    'refuses %s as a key',
    async (key) => {
      const res = await app().request(`/warehouse-layouts/${key}/validate`, post({ layout }))
      expect([400, 404]).toContain(res.status)
      expect(gateway.listLocations).not.toHaveBeenCalled()
    },
  )

  it('refuses a body over the size limit', async () => {
    const big = { layout: { ...layout, title: 'x'.repeat(600 * 1024) } }
    const res = await app().request('/warehouse-layouts/main', post(big))
    expect(res.status).toBe(413)
    expect(repo.publish).not.toHaveBeenCalled()
  })

  it('400s a body that is not an object', async () => {
    expect((await app().request('/warehouse-layouts/main', post('[1]'))).status).toBe(400)
  })
})

describe('POST /:key/validate', () => {
  it('reports what publish would do, and writes nothing', async () => {
    const res = await app().request('/warehouse-layouts/main/validate', post({ layout }))
    expect(res.status).toBe(200)
    expect((await json(res)).data).toMatchObject({
      valid: true,
      company: 'RVS',
      report: { linked: 3 },
    })
    expect(repo.publish).not.toHaveBeenCalled()
  })
})

describe('POST /preview', () => {
  it('returns an escaped SVG without calling the site', async () => {
    const evil = { ...layout, title: '<script>x</script>' }
    const body = await json(
      await app().request('/warehouse-layouts/preview', post({ layout: evil })),
    )
    expect(body.data.svg).toContain('&lt;script&gt;')
    expect(body.data.svg).not.toContain('<script>')
    expect(body.data.positions).toBe(3)
    expect(gateway.listLocations).not.toHaveBeenCalled()
  })

  it('400s an invalid layout', async () => {
    expect((await app().request('/warehouse-layouts/preview', post({}))).status).toBe(400)
  })
})

describe('POST /:key/rollback/:version', () => {
  it('publishes a copy without calling the site', async () => {
    repo.rollback.mockResolvedValue({ ok: true, row: row({ version: 3 }) })
    const res = await app().request('/warehouse-layouts/main/rollback/1', { method: 'POST' })
    expect(res.status).toBe(201)
    expect(repo.rollback).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      layoutKey: 'main',
      version: 1,
      publishedBy: 'user-1',
    })
    expect(gateway.listLocations).not.toHaveBeenCalled()
  })

  it('404s a missing version and 400s a bad one', async () => {
    repo.rollback.mockResolvedValue(null)
    expect(
      (await app().request('/warehouse-layouts/main/rollback/9', { method: 'POST' })).status,
    ).toBe(404)
    expect(
      (await app().request('/warehouse-layouts/main/rollback/x', { method: 'POST' })).status,
    ).toBe(400)
  })
})

describe('reads', () => {
  it('GET /:key returns the stored layout expanded and drawn', async () => {
    repo.findActive.mockResolvedValue(row())
    const body = await json(await app(['viewer']).request('/warehouse-layouts/main'))
    expect(body.data.positions.map((p: Body) => p.name)).toEqual(['A-1', 'A-2', 'A-3'])
    expect(body.data.drawing.shapes.some((s: Body) => s.id === 'A:1')).toBe(true)
  })

  it('GET /:key 404s an unknown key', async () => {
    repo.findActive.mockResolvedValue(null)
    expect((await app(['viewer']).request('/warehouse-layouts/nope')).status).toBe(404)
  })

  it('GET / lists warehouses; GET /:key/versions lists history', async () => {
    repo.listActive.mockResolvedValue([row()])
    repo.listVersions.mockResolvedValue([row({ version: 2 }), row({ status: 'SUPERSEDED' })])
    expect((await json(await app(['viewer']).request('/warehouse-layouts'))).meta.count).toBe(1)
    const v = await json(await app(['viewer']).request('/warehouse-layouts/main/versions'))
    expect(v.data.map((r: Body) => r.version)).toEqual([2, 1])
  })

  it('GET /locations lists the company’s locations', async () => {
    const body = await json(
      await app(['viewer']).request('/warehouse-layouts/locations?company=RVS'),
    )
    expect(body.meta).toEqual({ count: 3, company: 'RVS' })
  })
})

describe('GET /:key/stock', () => {
  it('counts units per linked position, plus units with no location', async () => {
    repo.findActive.mockResolvedValue(row())
    gateway.unlocatedCount.mockResolvedValue(9512)
    const body = await json(await app(['warehouse']).request('/warehouse-layouts/main/stock'))
    expect(body.data).toEqual({
      version: 1,
      units: { 'A-1': 2, 'A-2': 0, 'Bin 8': 5 },
      unlocated: 9512,
    })
  })

  it('says live stock is unavailable when the site is down', async () => {
    repo.findActive.mockResolvedValue(row())
    gateway.listLocations.mockRejectedValue(new PegiiApiError('PEGII_API_TUNNEL_ERROR', 'down'))
    expect((await app(['warehouse']).request('/warehouse-layouts/main/stock')).status).toBe(502)
  })

  it('reads the units at a linked location by its id', async () => {
    repo.findActive.mockResolvedValue(row())
    gateway.unitsAt.mockResolvedValue([{ huCode: 'HU-1' }])
    const res = await app(['warehouse']).request('/warehouse-layouts/main/stock/LOC-3')
    expect(res.status).toBe(200)
    expect(gateway.unitsAt).toHaveBeenCalledWith(3)
  })

  it('404s a location not on the map, or gone from MoveManager', async () => {
    repo.findActive.mockResolvedValue(row())
    expect((await app(['warehouse']).request('/warehouse-layouts/main/stock/LOC-99')).status).toBe(
      404,
    )
    gateway.unitsAt.mockResolvedValue(null)
    expect((await app(['warehouse']).request('/warehouse-layouts/main/stock/LOC-3')).status).toBe(
      404,
    )
  })

  it('503s unit details when the site lacks the capability', async () => {
    repo.findActive.mockResolvedValue(row())
    gateway.unitsAt.mockRejectedValue(new PegiiApiError('PEGII_API_CAPABILITY_MISSING', 'no map'))
    const res = await app(['warehouse']).request('/warehouse-layouts/main/stock/LOC-3')
    expect(res.status).toBe(503)
    expect((await json(res)).code).toBe('PEGII_CAPABILITY_MISSING')
  })
})

describe('GET /:key/find', () => {
  beforeEach(() => repo.findActive.mockResolvedValue(row()))
  const unit = (over: Body) => ({
    huCode: 'HU-1',
    status: 'InStorage',
    locationCode: 'LOC-1',
    ...over,
  })

  it('finds an e-ticket and places each unit on the map', async () => {
    gateway.find.mockResolvedValue([
      unit({}),
      unit({ huCode: 'HU-2', locationCode: null }),
      unit({ locationCode: 'LOC-77' }),
    ])
    const body = await json(await app(['viewer']).request('/warehouse-layouts/main/find?q=940181'))
    expect(gateway.find).toHaveBeenCalledWith({ eticket: 940181 })
    expect(body.data.kind).toBe('eticket')
    expect(body.data.units.map((u: Body) => u.position)).toEqual(['A-1', null, null])
  })

  it('finds an HU- or LOT- code, upper-cased', async () => {
    gateway.find.mockResolvedValue([])
    const body = await json(await app(['viewer']).request('/warehouse-layouts/main/find?q=lot-l1'))
    expect(gateway.find).toHaveBeenCalledWith({ code: 'LOT-L1' })
    expect(body.data.kind).toBe('code')
  })

  it('also matches an all-digit query against position names', async () => {
    const digits = row({
      definition: { ...layout, zones: [{ location: '12', rect: [300, 0, 5, 5] }] },
    })
    repo.findActive.mockResolvedValue(digits)
    gateway.find.mockResolvedValue([])
    const body = await json(await app(['viewer']).request('/warehouse-layouts/main/find?q=12'))
    expect(body.data).toMatchObject({ kind: 'eticket', positions: ['12'] })
  })

  it('matches a location name on the map without calling the site', async () => {
    const body = await json(await app(['viewer']).request('/warehouse-layouts/main/find?q=bin'))
    expect(body.data).toEqual({ kind: 'location', units: [], positions: ['Bin 8'] })
    expect(gateway.find).not.toHaveBeenCalled()
  })

  it('400s an empty query', async () => {
    expect((await app(['viewer']).request('/warehouse-layouts/main/find?q=')).status).toBe(400)
  })

  it('passes a site failure through as its status', async () => {
    gateway.find.mockRejectedValue(new PegiiApiError('PEGII_API_CAPABILITY_MISSING', 'no map'))
    expect((await app(['viewer']).request('/warehouse-layouts/main/find?q=1')).status).toBe(503)
  })
})
