/**
 * /driver-ratings through the REAL m2mV1 router — real `vnd_` auth, real Cedar
 * (offline wasm), real tenant lookup, real meter, real database. Only the legacy
 * SQL transport is stubbed. Proven here, not in Playwright: its local API runs
 * with SKIP_AUTH, which never takes the API-key path.
 *
 * Requires a live PostgreSQL database. Skipped when DATABASE_URL is not set.
 */
import crypto from 'node:crypto'
import { describe, it, expect, afterAll, beforeAll, beforeEach, vi, type Mock } from 'vitest'
import type * as MssqlClient from '../lib/mssql-executor-client'
import { db } from '../db'
import { m2mV1 } from '../app'
import { _clearAuthzCache } from '../lib/authz'

vi.mock('../lib/mssql-executor-client', async (orig) => ({
  ...(await orig<typeof MssqlClient>()),
  executeSql: vi.fn(),
}))
import { executeSql } from '../lib/mssql-executor-client'

const executeSqlMock = executeSql as unknown as Mock
const hasDb = Boolean(process.env['DATABASE_URL'])
const SLUG = 'test-driver-ratings-e2e'
const CONNECTION = 'Server=legacy.invalid,1433'
const savedSkipAuth = process.env['SKIP_AUTH']
const savedOffline = process.env['AUTHZ_OFFLINE']

let tenantId: string
const keys: Record<string, string> = {}

const put = (role: string) =>
  m2mV1.request('/driver-ratings', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${keys[role]}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ratings: [{ driverId: 75, rating: 4.75 }] }),
  })

const answers = (status: string) => {
  const rows = [{ driver_id: 75, status }]
  executeSqlMock.mockResolvedValue({ recordset: rows, recordsets: [rows], rowsAffected: [] })
}

const metered = () => db.usageEvent.findMany({ where: { tenantId } })

async function issueKey(role: string, createdById: string) {
  const svc = await db.tenantUser.create({
    data: {
      tenantId,
      email: `svc-${role}@svc.invalid`,
      isServiceAccount: true,
      roleNames: [role],
      status: 'ACTIVE',
      activatedAt: new Date(),
    },
  })
  const key = `vnd_${crypto.randomBytes(24).toString('hex')}`
  await db.apiClient.create({
    data: {
      tenantId,
      name: `driver-ratings-${role}`,
      keyPrefix: key.slice(0, 12),
      keyHash: crypto.createHash('sha256').update(key).digest('hex'),
      scopes: [],
      createdById,
      actsAsUserId: svc.id,
    },
  })
  keys[role] = key
}

async function clear() {
  await db.usageEvent.deleteMany({ where: { tenantId } })
  await db.apiClient.deleteMany({ where: { tenantId } })
  await db.tenantUser.deleteMany({ where: { tenantId } })
}

afterAll(async () => {
  if (savedSkipAuth === undefined) delete process.env['SKIP_AUTH']
  else process.env['SKIP_AUTH'] = savedSkipAuth
  if (savedOffline === undefined) delete process.env['AUTHZ_OFFLINE']
  else process.env['AUTHZ_OFFLINE'] = savedOffline
  if (hasDb) {
    await clear().catch(() => undefined)
    await db.$disconnect()
  }
})

describe.skipIf(!hasDb)('driver ratings through the real m2m stack (integration)', () => {
  beforeAll(async () => {
    delete process.env['SKIP_AUTH']
    process.env['AUTHZ_OFFLINE'] = 'true'
    _clearAuthzCache()
    const tenant = await db.tenant.upsert({
      where: { slug: SLUG },
      create: {
        name: 'Test Tenant (Driver Ratings)',
        slug: SLUG,
        mssqlConnectionString: CONNECTION,
      },
      update: { mssqlConnectionString: CONNECTION },
    })
    tenantId = tenant.id
    await clear()
    const creator = await db.tenantUser.create({
      data: { tenantId, email: 'admin-ratings@test.invalid', roleNames: ['tenant_admin'] },
    })
    for (const role of ['integrations', 'workflow_runtime', 'workflow_developer']) {
      await issueKey(role, creator.id)
    }
  })

  beforeEach(async () => {
    executeSqlMock.mockReset()
    await db.usageEvent.deleteMany({ where: { tenantId } })
  })

  it.each(['integrations', 'workflow_runtime'])(
    "a %s key writes to its own tenant's database and is billed once",
    async (role) => {
      answers('updated')
      const res = await put(role)
      expect(res.status).toBe(200)
      expect(executeSqlMock.mock.calls[1]![0]).toBe(CONNECTION)
      expect((await metered()).map((e) => e.action)).toEqual(['WriteDriverRating'])
    },
  )

  it('a request that changes nothing is not billed', async () => {
    answers('unchanged')
    expect((await put('integrations')).status).toBe(200)
    expect(await metered()).toEqual([])
  })

  it('a key without the grant is refused before any SQL', async () => {
    expect((await put('workflow_developer')).status).toBe(403)
    expect(executeSqlMock).not.toHaveBeenCalled()
  })

  it('an unknown key is 401', async () => {
    const res = await m2mV1.request('/driver-ratings', {
      headers: { Authorization: 'Bearer vnd_000000000000000000000000' },
    })
    expect(res.status).toBe(401)
    expect(executeSqlMock).not.toHaveBeenCalled()
  })
})
