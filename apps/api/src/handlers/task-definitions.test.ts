/**
 * Integration tests for /api/v1/pegii/task-definitions (task queue Phase 3c-1).
 *
 * The real router, real Cedar RBAC and real TaskDefinition writes run against
 * Postgres through `createTenantDb`. Requires a live PostgreSQL database;
 * skipped when DATABASE_URL is not set.
 */
import { describe, it, expect, vi, afterAll, beforeAll, beforeEach } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type { AppEnv } from '../types'
import { db } from '../db'
import { createTenantDb } from '../lib/prisma'
import { registerTestErrorHandler } from '../test-helpers'
import { _clearAuthzCache } from '../lib/authz'

vi.mock('../middleware/dual-auth', () => ({
  dualAuthMiddleware: vi.fn(async (_c, next) => {
    await next()
  }),
}))

import { pegiiRuntimeHandler } from './pegii-runtime'
import { dualAuthMiddleware } from '../middleware/dual-auth'

const hasDb = Boolean(process.env['DATABASE_URL'])

const SLUG = 'test-task-defs'
const SLUG_OTHER = 'test-task-defs-other'
let tenantId = ''
let otherTenantId = ''

function appAs(tid: string, roleNames: readonly string[], userId = 'dev-user') {
  vi.mocked(dualAuthMiddleware).mockImplementation(async (c, next) => {
    c.set('tenantId', tid)
    c.set('userId', userId)
    c.set('principal', { sub: userId, tenantId: tid, roleNames: [...roleNames] })
    c.set('idToken', undefined)
    c.set('policyStoreId', undefined)
    c.set('db', createTenantDb(db as unknown as PrismaClient, tid) as unknown as PrismaClient)
    await next()
  })
  const app = new Hono<AppEnv>()
  registerTestErrorHandler(app)
  app.route('/pegii', pegiiRuntimeHandler)
  return app
}

async function call(
  method: string,
  path: string,
  body?: unknown,
  opts: { tid?: string; roles?: readonly string[] } = {},
) {
  const app = appAs(opts.tid ?? tenantId, opts.roles ?? ['workflow_developer'])
  const res = await app.request(`/pegii/task-definitions${path}`, {
    method,
    ...(body !== undefined
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

const data = (b: Record<string, unknown>) => b['data'] as Record<string, unknown>
const list = (b: Record<string, unknown>) => b['data'] as Record<string, unknown>[]

const CONFIRM = {
  title: 'Confirm OA services',
  owningRole: 'coordinator',
  description: 'Call the origin agent.',
  priority: 'high',
  dueInDays: 2,
}

async function wipe(tid: string) {
  await db.taskDefinition.deleteMany({ where: { tenantId: tid } })
}

afterAll(async () => {
  if (!hasDb) return
  for (const t of [tenantId, otherTenantId].filter(Boolean)) await wipe(t).catch(() => undefined)
  await db.$disconnect()
})

describe.skipIf(!hasDb)('/pegii/task-definitions (integration)', () => {
  beforeAll(async () => {
    const upsert = (slug: string) =>
      db.tenant.upsert({ where: { slug }, create: { name: slug, slug }, update: {} })
    tenantId = (await upsert(SLUG)).id
    otherTenantId = (await upsert(SLUG_OTHER)).id
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    _clearAuthzCache()
    await wipe(tenantId)
    await wipe(otherTenantId)
  })

  describe('PUT /:key', () => {
    it('creates version 1, recording who wrote it', async () => {
      const res = await call('PUT', '/confirm-oa', CONFIRM)
      expect(res.status).toBe(201)
      expect(data(res.body)).toMatchObject({
        key: 'confirm-oa',
        version: 1,
        created: true,
        retired: false,
        createdByUserId: 'dev-user',
        ...CONFIRM,
      })
    })

    it('the same content again is a no-op: 200, created: false, still version 1', async () => {
      await call('PUT', '/confirm-oa', CONFIRM)
      const res = await call('PUT', '/confirm-oa', CONFIRM)
      expect(res.status).toBe(200)
      expect(data(res.body)).toMatchObject({ version: 1, created: false })
      expect(await db.taskDefinition.count({ where: { tenantId } })).toBe(1)
    })

    it('changed content writes version 2 and keeps version 1 unchanged', async () => {
      await call('PUT', '/confirm-oa', CONFIRM)
      const res = await call('PUT', '/confirm-oa', { ...CONFIRM, dueInDays: 5 })
      expect(res.status).toBe(201)
      expect(data(res.body)).toMatchObject({ version: 2, dueInDays: 5 })
      const v1 = await call('GET', '/confirm-oa?version=1')
      expect(data(v1.body)).toMatchObject({ version: 1, dueInDays: 2 })
    })

    it('defaults priority to normal and the optional fields to null', async () => {
      const res = await call('PUT', '/minimal', { title: 'Minimal', owningRole: 'operations' })
      expect(data(res.body)).toMatchObject({
        priority: 'normal',
        description: null,
        dueInDays: null,
      })
    })

    it.each([
      ['an unknown role', { ...CONFIRM, owningRole: 'janitor' }],
      ['a negative dueInDays', { ...CONFIRM, dueInDays: -1 }],
      ['a fractional dueInDays', { ...CONFIRM, dueInDays: 1.5 }],
      ['no title', { owningRole: 'coordinator' }],
      ['an unknown field', { ...CONFIRM, appliesWhen: { path: 'x', op: 'exists' } }],
    ])('400 VALIDATION_ERROR for %s', async (_name, body) => {
      const res = await call('PUT', '/confirm-oa', body)
      expect(res.status).toBe(400)
      expect(res.body['code']).toBe('VALIDATION_ERROR')
    })

    it.each(['Confirm-OA', '-lead', 'a'.repeat(65), 'has space'])(
      '400 for the key %j',
      async (key) => {
        const res = await call('PUT', `/${encodeURIComponent(key)}`, CONFIRM)
        expect(res.status).toBe(400)
      },
    )
  })

  describe('reads', () => {
    it('GET / lists the latest version of each live key', async () => {
      await call('PUT', '/b-def', CONFIRM)
      await call('PUT', '/b-def', { ...CONFIRM, title: 'B v2' })
      await call('PUT', '/a-def', CONFIRM)
      const res = await call('GET', '')
      expect(res.status).toBe(200)
      expect(list(res.body).map((d) => [d['key'], d['version']])).toEqual([
        ['a-def', 1],
        ['b-def', 2],
      ])
    })

    it('GET /:key carries the version list, newest first', async () => {
      await call('PUT', '/confirm-oa', CONFIRM)
      await call('PUT', '/confirm-oa', { ...CONFIRM, title: 'v2' })
      const res = await call('GET', '/confirm-oa')
      expect(data(res.body)['version']).toBe(2)
      expect((data(res.body)['versions'] as { version: number }[]).map((v) => v.version)).toEqual([
        2, 1,
      ])
    })

    it('404 for an unknown key or version', async () => {
      expect((await call('GET', '/nope')).status).toBe(404)
      await call('PUT', '/confirm-oa', CONFIRM)
      expect((await call('GET', '/confirm-oa?version=9')).status).toBe(404)
    })

    it("another tenant's definitions are invisible", async () => {
      await call('PUT', '/confirm-oa', CONFIRM, { tid: otherTenantId })
      expect(list((await call('GET', '')).body)).toHaveLength(0)
      expect((await call('GET', '/confirm-oa')).status).toBe(404)
    })
  })

  describe('POST /:key/retire', () => {
    it('hides the key from the list (unless includeRetired) and is idempotent', async () => {
      await call('PUT', '/confirm-oa', CONFIRM)
      const first = await call('POST', '/confirm-oa/retire')
      expect(data(first.body)).toEqual({ key: 'confirm-oa', retired: true, alreadyRetired: false })
      const again = await call('POST', '/confirm-oa/retire')
      expect(data(again.body)['alreadyRetired']).toBe(true)

      expect(list((await call('GET', '')).body)).toHaveLength(0)
      const all = list((await call('GET', '?includeRetired=true')).body)
      expect(all.map((d) => [d['key'], d['retired']])).toEqual([['confirm-oa', true]])
    })

    it('a later PUT revives the key as a new live version, even with the same content', async () => {
      await call('PUT', '/confirm-oa', CONFIRM)
      await call('POST', '/confirm-oa/retire')
      const res = await call('PUT', '/confirm-oa', CONFIRM)
      expect(res.status).toBe(201)
      expect(data(res.body)).toMatchObject({ version: 2, retired: false })
    })

    it('404 for an unknown key', async () => {
      expect((await call('POST', '/nope/retire')).status).toBe(404)
    })
  })

  describe('who may call', () => {
    it('a workflow runtime key may read but not write', async () => {
      await call('PUT', '/confirm-oa', CONFIRM)
      const runtime = { roles: ['workflow_runtime'] as const }
      expect((await call('GET', '', undefined, runtime)).status).toBe(200)
      expect((await call('PUT', '/confirm-oa', CONFIRM, runtime)).status).toBe(403)
      expect((await call('POST', '/confirm-oa/retire', undefined, runtime)).status).toBe(403)
    })

    it('tenant_admin may write', async () => {
      expect((await call('PUT', '/confirm-oa', CONFIRM, { roles: ['tenant_admin'] })).status).toBe(
        201,
      )
    })

    it('a role with neither action is refused both', async () => {
      const viewer = { roles: ['viewer'] as const }
      expect((await call('GET', '', undefined, viewer)).status).toBe(403)
      expect((await call('PUT', '/confirm-oa', CONFIRM, viewer)).status).toBe(403)
    })
  })
})
