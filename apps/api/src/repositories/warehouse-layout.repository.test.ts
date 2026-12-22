// Integration tests for the WarehouseLayout repository against real Postgres: versions are
// allocated under an advisory lock, so concurrent publishes never collide, and a key keeps the
// company of its first version even when two first publishes race. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest'
import { db } from '../db'
import { createTenantDb } from '../lib/prisma'
import {
  createWarehouseLayoutRepository,
  type PublishLayoutInput,
} from './warehouse-layout.repository'

const hasDb = Boolean(process.env['DATABASE_URL'])
const SLUG_A = 'warehouse-layout-repo-test-a'
const SLUG_B = 'warehouse-layout-repo-test-b'

describe.skipIf(!hasDb)('warehouse layout repository (integration)', () => {
  let tenantA: string
  let tenantB: string
  let companyA1: string
  let companyA2: string
  let companyB: string

  async function tenantWithCompanies(slug: string, codes: string[]) {
    const tenant = await db.tenant.upsert({
      where: { slug },
      create: { name: slug, slug },
      update: {},
    })
    await db.warehouseLayout.deleteMany({ where: { tenantId: tenant.id } })
    await db.company.deleteMany({ where: { tenantId: tenant.id } })
    await db.site.deleteMany({ where: { tenantId: tenant.id } })
    const site = await db.site.create({ data: { tenantId: tenant.id, name: `${slug}-site` } })
    const ids: string[] = []
    for (const code of codes) {
      const c = await db.company.create({
        data: {
          tenantId: tenant.id,
          siteId: site.id,
          code,
          displayName: code,
          dataSourceKey: code,
        },
      })
      ids.push(c.id)
    }
    return { tenantId: tenant.id, ids }
  }

  const repoFor = (tenantId: string) =>
    createWarehouseLayoutRepository(createTenantDb(db, tenantId) as unknown as typeof db)

  const input = (
    tenantId: string,
    companyId: string,
    over: Partial<PublishLayoutInput> = {},
  ): PublishLayoutInput => ({
    tenantId,
    layoutKey: 'main',
    companyId,
    title: 'Main warehouse',
    definition: { formatVersion: 1, title: 'Main warehouse', racks: [] },
    bindings: { 'A-1': { code: 'LOC-A1', locationId: 1 } },
    report: { positions: 1 },
    publishedBy: 'user-1',
    ...over,
  })

  beforeAll(async () => {
    const a = await tenantWithCompanies(SLUG_A, ['WH-A1', 'WH-A2'])
    tenantA = a.tenantId
    ;[companyA1, companyA2] = a.ids as [string, string]
    const b = await tenantWithCompanies(SLUG_B, ['WH-B'])
    tenantB = b.tenantId
    companyB = b.ids[0]!
  })

  beforeEach(async () => {
    await db.warehouseLayout.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } })
  })

  afterAll(async () => {
    for (const t of [tenantA, tenantB]) {
      await db.warehouseLayout.deleteMany({ where: { tenantId: t } })
      await db.company.deleteMany({ where: { tenantId: t } })
      await db.site.deleteMany({ where: { tenantId: t } })
    }
  })

  it('publishes version 1, then supersedes it with version 2', async () => {
    const repo = repoFor(tenantA)
    const first = await repo.publish(input(tenantA, companyA1))
    const second = await repo.publish(input(tenantA, companyA1, { title: 'v2' }))
    expect(first).toMatchObject({ ok: true, row: { version: 1 } })
    expect(second).toMatchObject({
      ok: true,
      row: { version: 2, title: 'v2', status: 'PUBLISHED' },
    })
    expect((await repo.listVersions('main')).map((r) => [r.version, r.status])).toEqual([
      [2, 'PUBLISHED'],
      [1, 'SUPERSEDED'],
    ])
    expect((await repo.findActive('main'))!.version).toBe(2)
  })

  it('refuses to publish a key for a second company', async () => {
    const repo = repoFor(tenantA)
    await repo.publish(input(tenantA, companyA1))
    expect(await repo.publish(input(tenantA, companyA2))).toEqual({
      ok: false,
      code: 'COMPANY_MISMATCH',
      companyId: companyA1,
    })
    expect(await repo.listVersions('main')).toHaveLength(1)
  })

  it('allocates distinct versions to concurrent publishes, with exactly one live', async () => {
    const repo = repoFor(tenantA)
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        repo.publish(input(tenantA, companyA1, { title: `t${i}` })),
      ),
    )
    const versions = results.map((r) => (r.ok ? r.row.version : 0)).sort((a, b) => a - b)
    expect(versions).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    const live = (await repo.listVersions('main')).filter((r) => r.status === 'PUBLISHED')
    expect(live).toHaveLength(1)
    expect(live[0]!.version).toBe(8)
  })

  it('lets exactly one of two racing first publishes for different companies win', async () => {
    const repo = repoFor(tenantA)
    const [x, y] = await Promise.all([
      repo.publish(input(tenantA, companyA1)),
      repo.publish(input(tenantA, companyA2)),
    ])
    expect([x.ok, y.ok].sort()).toEqual([false, true])
    const rows = await repo.listVersions('main')
    expect(rows).toHaveLength(1)
    const loser = x.ok ? y : x
    expect(loser).toEqual({ ok: false, code: 'COMPANY_MISMATCH', companyId: rows[0]!.companyId })
  })

  it('rolls back by publishing a copy of an older version, bindings included', async () => {
    const repo = repoFor(tenantA)
    await repo.publish(
      input(tenantA, companyA1, { bindings: { old: { code: 'LOC-OLD', locationId: 7 } } }),
    )
    await repo.publish(input(tenantA, companyA1, { title: 'v2', bindings: {} }))
    const back = await repo.rollback({
      tenantId: tenantA,
      layoutKey: 'main',
      version: 1,
      publishedBy: 'user-2',
    })
    expect(back).toMatchObject({
      ok: true,
      row: {
        version: 3,
        title: 'Main warehouse',
        publishedBy: 'user-2',
        bindings: { old: { code: 'LOC-OLD', locationId: 7 } },
      },
    })
    expect((await repo.findActive('main'))!.version).toBe(3)
  })

  it('returns null when rolling back to a version that does not exist', async () => {
    const repo = repoFor(tenantA)
    expect(
      await repo.rollback({ tenantId: tenantA, layoutKey: 'main', version: 4, publishedBy: 'u' }),
    ).toBeNull()
  })

  it('keeps tenants apart: the same key in another tenant is its own history', async () => {
    await repoFor(tenantA).publish(input(tenantA, companyA1))
    const b = await repoFor(tenantB).publish(input(tenantB, companyB))
    expect(b).toMatchObject({ ok: true, row: { version: 1, companyId: companyB } })
    expect(await repoFor(tenantB).findActive('main')).toMatchObject({ companyId: companyB })
    expect((await repoFor(tenantB).listActive()).map((r) => r.tenantId)).toEqual([tenantB])
    expect(await repoFor(tenantB).findVersion('main', 2)).toBeNull()
  })
})
