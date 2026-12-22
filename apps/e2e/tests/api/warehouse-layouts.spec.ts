// ---------------------------------------------------------------------------
// E2E coverage for the warehouse map API (/api/v1/warehouse-layouts).
//
// Real HTTP → Prisma. Publishing and live stock need a MoveManager site, which this
// suite doesn't have. So the published versions are seeded by SQL, and /stock is
// asserted to fail as "no site", with the map still readable. Handler tests in apps/api
// cover publish and stock against a fake site.
//
// Roles can't be tested here: with SKIP_AUTH=true these dual-auth routes ignore the key
// and sign everyone in as an admin. apps/api/src/lib/authz.test.ts covers who may view
// and who may publish.
//
// @local-only: seeds the local database.
// ---------------------------------------------------------------------------

import crypto from 'node:crypto'
import { test, expect } from '../../fixtures'

test.skip(!!process.env['E2E_SKIP'], 'Postgres unavailable — skipping E2E tests')

const DATABASE_URL = process.env['DATABASE_URL']
const TENANT_ID = process.env['TEST_TENANT_ID'] ?? 'e2e00000-0000-0000-0000-000000000001'
const TENANT_USER_ID = process.env['TEST_TENANT_USER_ID'] ?? 'e2e00000-0000-0000-0000-000000000002'

const RUN = `${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`
const KEY = `e2e-${RUN}`
const PATH = `/api/v1/warehouse-layouts/${KEY}`

const layout = (title: string) => ({
  formatVersion: 1,
  title,
  racks: [{ id: 'A', runs: [{ start: [0, 0], dir: 'right', bay: [40, 16], levels: [2, 1] }] }],
  zones: [{ location: 'Bin 8', rect: [100, 0, 30, 30] }],
})
const BINDINGS = { 'A-1': { code: 'LOC-1', locationId: 1 } }

type PrismaLike = {
  $executeRawUnsafe: (sql: string, ...params: unknown[]) => Promise<number>
  $disconnect: () => Promise<void>
}

async function getPrisma(): Promise<PrismaLike> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma 7 ESM export compat (mirrors other specs).
  const mod: Record<string, any> = await import('@prisma/client')
  const PrismaClient = mod['PrismaClient'] ?? mod['default']?.PrismaClient
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- adapter ESM export compat
  const adapterMod: Record<string, any> = await import('@prisma/adapter-pg')
  const PrismaPg = adapterMod['PrismaPg'] ?? adapterMod['default']?.PrismaPg
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: DATABASE_URL }),
  }) as PrismaLike
}

type ApiFetch = (path: string, init?: RequestInit) => Promise<Response>

async function call(apiFetch: ApiFetch, path: string, body?: unknown) {
  const res = await apiFetch(
    path,
    body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) },
  )
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- asserted field by field below
  return { status: res.status, body: (await res.json()) as any }
}

test.describe.serial('Warehouse map API @local-only', () => {
  let prisma: PrismaLike

  test.beforeAll(async () => {
    prisma = await getPrisma()
    await prisma.$executeRawUnsafe(
      `INSERT INTO public.sites (id, tenant_id, name, created_at, updated_at)
       VALUES ($1, $2, $1, NOW(), NOW())`,
      KEY,
      TENANT_ID,
    )
    await prisma.$executeRawUnsafe(
      `INSERT INTO public.companies
         (id, tenant_id, site_id, code, display_name, is_default, is_active, created_at, updated_at)
       VALUES ($1, $2, $1, $1, 'E2E warehouse co', false, true, NOW(), NOW())`,
      KEY,
      TENANT_ID,
    )
    for (const [version, status] of [
      [1, 'SUPERSEDED'],
      [2, 'PUBLISHED'],
    ] as const) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO public.warehouse_layouts
           (id, tenant_id, layout_key, company_id, version, status, title, definition, bindings,
            report, published_by, created_at)
         VALUES ($1, $2, $3, $3, $4, $5::"WarehouseLayoutStatus", $6, $7::jsonb, $8::jsonb,
                 '{}'::jsonb, $9, NOW())`,
        `${KEY}-v${version}`,
        TENANT_ID,
        KEY,
        version,
        status,
        `E2E map v${version}`,
        JSON.stringify(layout(`E2E map v${version}`)),
        JSON.stringify(BINDINGS),
        TENANT_USER_ID,
      )
    }
  })

  test.afterAll(async () => {
    for (const sql of [
      `DELETE FROM public.warehouse_layouts WHERE layout_key = $1`,
      `DELETE FROM public.companies WHERE id = $1`,
      `DELETE FROM public.sites WHERE id = $1`,
    ]) {
      await prisma.$executeRawUnsafe(sql, KEY).catch(() => {})
    }
    await prisma.$disconnect()
  })

  test('lists the live map and reads it, drawn', async ({ apiFetch }) => {
    const list = await call(apiFetch, '/api/v1/warehouse-layouts')
    expect(list.status).toBe(200)
    expect(list.body.data).toContainEqual(expect.objectContaining({ key: KEY, version: 2 }))

    const one = await call(apiFetch, PATH)
    expect(one.status).toBe(200)
    expect(one.body.data).toMatchObject({ title: 'E2E map v2', bindings: BINDINGS })
    expect(one.body.data.positions.map((p: { name: string }) => p.name)).toEqual([
      'A-1',
      'A-2',
      'A-3',
    ])
    expect(one.body.data.drawing.shapes).toContainEqual(
      expect.objectContaining({ role: 'zone', id: 'zone:Bin 8', positions: ['Bin 8'] }),
    )
    expect((await call(apiFetch, `${PATH}-nope`)).status).toBe(404)
  })

  test('a name search needs no site; live stock without one is a clear 503', async ({
    apiFetch,
  }) => {
    const find = await call(apiFetch, `${PATH}/find?q=bin`)
    expect(find.status).toBe(200)
    expect(find.body.data).toEqual({ kind: 'location', units: [], positions: ['Bin 8'] })

    const stock = await call(apiFetch, `${PATH}/stock`)
    expect(stock.status).toBe(503)
    expect(stock.body.code).toBe('PEGII_SOURCE_UNAVAILABLE')
    // Not on the map: answered from the saved links, before any site call.
    expect((await call(apiFetch, `${PATH}/stock/LOC-999`)).status).toBe(404)
  })

  test('previews a layout with its text escaped, and rolls back to an older version', async ({
    apiFetch,
  }) => {
    const preview = '/api/v1/warehouse-layouts/preview'
    const drawn = await call(apiFetch, preview, { layout: layout('<b>Main</b>') })
    expect(drawn.status).toBe(200)
    expect(drawn.body.data).toMatchObject({ positions: 3, zones: 1, errors: [] })
    expect(drawn.body.data.svg).toContain('&lt;b&gt;Main&lt;/b&gt;')

    const rolled = await call(apiFetch, `${PATH}/rollback/1`, {})
    expect(rolled.status).toBe(201)
    expect(rolled.body.data).toMatchObject({ version: 3, title: 'E2E map v1' })
    expect((await call(apiFetch, PATH)).body.data.bindings).toEqual(BINDINGS)
    const versions = await call(apiFetch, `${PATH}/versions`)
    expect(versions.body.data.map((v: { version: number }) => v.version)).toEqual([3, 2, 1])
  })
})
