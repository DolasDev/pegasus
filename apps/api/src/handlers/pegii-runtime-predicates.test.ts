/**
 * Integration tests for task queue Phase 3c-2 on the API: predicates on task
 * definitions, GET /pegii/tasks/facts, and POST /pegii/tasks with predicates
 * (the snapshot, create-time appliesWhen, replay before appliesWhen).
 *
 * Real router, real Cedar RBAC, real cloud gateway and Postgres through
 * `createTenantDb`. The test tenant has no WireGuard peer, so it has no
 * MoveManager site: `order.*` facts are unknown, and only cloud facts decide.
 *
 * Requires a live PostgreSQL database; skipped when DATABASE_URL is not set.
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
vi.mock('../lib/push-forward-invoke', () => ({ kickPushForwarder: vi.fn(async () => undefined) }))

import { pegiiRuntimeHandler } from './pegii-runtime'
import { dualAuthMiddleware } from '../middleware/dual-auth'

const hasDb = Boolean(process.env['DATABASE_URL'])
const SLUG = 'test-task-predicates'
let tenantId = ''

function appAs(roleNames: readonly string[]) {
  vi.mocked(dualAuthMiddleware).mockImplementation(async (c, next) => {
    c.set('tenantId', tenantId)
    c.set('userId', 'svc-pred')
    c.set('principal', { sub: 'svc-pred', tenantId, roleNames: [...roleNames] })
    c.set('idToken', undefined)
    c.set('policyStoreId', undefined)
    c.set('db', createTenantDb(db as unknown as PrismaClient, tenantId) as unknown as PrismaClient)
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
  roles: readonly string[] = ['workflow_runtime'],
) {
  const res = await appAs(roles).request(`/pegii${path}`, {
    method,
    ...(body !== undefined
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

const data = (b: Record<string, unknown>) => b['data'] as Record<string, unknown>

const BOL_DONE = { path: 'documents.bol', op: 'eq', value: true }
const NO_SIBLING = { path: 'tasks.paperwork.status', op: 'eq', value: 'none' }
const ORDER_DELIVERED = { path: 'order.delivery.actualSet', op: 'eq', value: true }

async function putDefinition(key: string, over: Record<string, unknown> = {}) {
  return call(
    'PUT',
    `/task-definitions/${key}`,
    { title: `Def ${key}`, owningRole: 'coordinator', ...over },
    ['tenant_admin'],
  )
}

async function wipe() {
  await db.workItem.deleteMany({ where: { tenantId } })
  await db.taskDefinition.deleteMany({ where: { tenantId } })
  await db.document.deleteMany({ where: { tenantId } }).catch(() => undefined)
}

afterAll(async () => {
  if (!hasDb) return
  if (tenantId) await wipe().catch(() => undefined)
  await db.$disconnect()
})

describe.skipIf(!hasDb)('task queue 3c-2 predicates on /pegii (integration)', () => {
  beforeAll(async () => {
    tenantId = (
      await db.tenant.upsert({
        where: { slug: SLUG },
        create: { name: SLUG, slug: SLUG },
        update: {},
      })
    ).id
    await db.tenant.update({
      where: { id: tenantId },
      data: { appSettings: { operations: { taskRouting: { coordinator: 'cloud' } } } },
    })
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    _clearAuthzCache()
    await wipe()
  })

  describe('definitions carry predicates', () => {
    it('stores and returns appliesWhen / satisfiedWhen', async () => {
      const res = await putDefinition('confirm-oa', {
        appliesWhen: NO_SIBLING,
        satisfiedWhen: { all: [BOL_DONE] },
      })
      expect(res.status).toBe(201)
      expect(data(res.body)).toMatchObject({
        appliesWhen: NO_SIBLING,
        satisfiedWhen: { all: [BOL_DONE] },
      })
    })

    it('a change only to a predicate is a new version; reordered keys are not', async () => {
      await putDefinition('confirm-oa', { satisfiedWhen: BOL_DONE })
      const reordered = await putDefinition('confirm-oa', {
        satisfiedWhen: { value: true, op: 'eq', path: 'documents.bol' },
      })
      expect(data(reordered.body)).toMatchObject({ version: 1, created: false })
      const changed = await putDefinition('confirm-oa', {
        satisfiedWhen: { ...BOL_DONE, value: false },
      })
      expect(data(changed.body)).toMatchObject({ version: 2, created: true })
    })

    it.each([
      ['an unknown fact', { path: 'documents.BOL', op: 'eq', value: true }, 'UNKNOWN_TASK_FACT'],
      [
        'a wrong operator for the type',
        { path: 'documents.bol', op: 'gt', value: 1 },
        'VALIDATION_ERROR',
      ],
      ['exists', { path: 'documents.bol', op: 'exists', value: true }, 'VALIDATION_ERROR'],
    ])('400 for %s', async (_name, satisfiedWhen, code) => {
      const res = await putDefinition('confirm-oa', { satisfiedWhen })
      expect(res.status).toBe(400)
      expect(res.body['code']).toBe(code)
      expect(String(res.body['error'])).toMatch(/^satisfiedWhen: /)
    })
  })

  describe('GET /tasks/facts', () => {
    it('serves the catalog and the operators per type', async () => {
      const res = await call('GET', '/tasks/facts')
      expect(res.status).toBe(200)
      const body = data(res.body)
      expect((body['facts'] as { pattern: string }[]).map((f) => f.pattern)).toContain(
        'documents.<type>',
      )
      expect(body['operators']).toMatchObject({ bool: ['eq', 'neq'] })
    })

    it('needs ReadTaskDefinition', async () => {
      expect((await call('GET', '/tasks/facts', undefined, ['viewer'])).status).toBe(403)
    })
  })

  describe('POST /tasks with predicates', () => {
    it("snapshots the definition's predicates and schedules an evaluation", async () => {
      await putDefinition('confirm-oa', { appliesWhen: NO_SIBLING, satisfiedWhen: BOL_DONE })
      const res = await call('POST', '/tasks', { orderId: '500123', definition: 'confirm-oa' })
      expect(res.status).toBe(201)
      const row = await db.workItem.findFirstOrThrow({ where: { tenantId } })
      expect(row.appliesWhen).toEqual(NO_SIBLING)
      expect(row.satisfiedWhen).toEqual(BOL_DONE)
      expect(row.nextEvalAt).toBeInstanceOf(Date)
      // The snapshot is on the wire, so an author can see what the task is judged by.
      expect(data(res.body)['appliesWhen']).toEqual(NO_SIBLING)
      expect(data(res.body)['satisfiedWhen']).toEqual(BOL_DONE)
      const got = await call('GET', `/tasks/${row.id}`)
      expect(data(got.body)['satisfiedWhen']).toEqual(BOL_DONE)
      expect(data(got.body)).not.toHaveProperty('nextEvalAt')

      // A later edit doesn't touch the open task.
      await putDefinition('confirm-oa', { appliesWhen: NO_SIBLING, satisfiedWhen: ORDER_DELIVERED })
      const again = await db.workItem.findFirstOrThrow({ where: { tenantId } })
      expect(again.satisfiedWhen).toEqual(BOL_DONE)
    })

    it("the task's own satisfiedWhen wins over the definition's", async () => {
      await putDefinition('confirm-oa', { satisfiedWhen: BOL_DONE })
      await call('POST', '/tasks', {
        orderId: '500123',
        definition: 'confirm-oa',
        satisfiedWhen: ORDER_DELIVERED,
      })
      const row = await db.workItem.findFirstOrThrow({ where: { tenantId } })
      expect(row.satisfiedWhen).toEqual(ORDER_DELIVERED)
    })

    it('a task with no predicate is never scheduled', async () => {
      await call('POST', '/tasks', {
        orderId: '500123',
        role: 'coordinator',
        taskType: 't',
        title: 'Plain',
      })
      const row = await db.workItem.findFirstOrThrow({ where: { tenantId } })
      expect(row.nextEvalAt).toBeNull()
      expect(row.satisfiedWhen).toBeNull()
    })

    it('satisfiedWhen on a legacy-routed role is 400 UNSUPPORTED_ON_LEGACY_STORE', async () => {
      const res = await call('POST', '/tasks', {
        orderId: '500123',
        role: 'sales',
        taskType: 'Pulse Follow-Up',
        title: 'x',
        dueDate: '2027-01-01',
        satisfiedWhen: BOL_DONE,
      })
      expect(res.status).toBe(400)
      expect(res.body['code']).toBe('UNSUPPORTED_ON_LEGACY_STORE')
    })

    it('an invalid satisfiedWhen is a 400, nothing created', async () => {
      const res = await call('POST', '/tasks', {
        orderId: '500123',
        role: 'coordinator',
        taskType: 't',
        title: 'x',
        satisfiedWhen: { path: 'nope', op: 'eq', value: 1 },
      })
      expect(res.status).toBe(400)
      expect(res.body['code']).toBe('UNKNOWN_TASK_FACT')
      expect(await db.workItem.count({ where: { tenantId } })).toBe(0)
    })

    it('409 TASK_NOT_APPLICABLE when appliesWhen is definitely false', async () => {
      // Applies only while the order has no BOL; it has one.
      await db.document.create({
        data: documentRow({ entityId: '500123', documentType: 'bol' }),
      })
      await putDefinition('upload-bol', {
        appliesWhen: { path: 'documents.bol', op: 'eq', value: false },
      })
      const res = await call('POST', '/tasks', { orderId: '500123', definition: 'upload-bol' })
      expect(res.status).toBe(409)
      expect(res.body['code']).toBe('TASK_NOT_APPLICABLE')
      expect(await db.workItem.count({ where: { tenantId } })).toBe(0)
    })

    it('an unknown appliesWhen (no MoveManager site) creates the task', async () => {
      await putDefinition('after-delivery', { appliesWhen: ORDER_DELIVERED })
      const res = await call('POST', '/tasks', { orderId: '500123', definition: 'after-delivery' })
      expect(res.status).toBe(201)
    })

    it('a dedupKey replay is answered before appliesWhen, even after the facts changed', async () => {
      await putDefinition('confirm-oa', { appliesWhen: NO_SIBLING })
      const body = { orderId: '500123', definition: 'confirm-oa', dedupKey: 'oa:500123' }
      const first = await call('POST', '/tasks', body)
      expect(first.status).toBe(201)

      // Now a `paperwork` task exists on the order, so appliesWhen is false.
      await putDefinition('paperwork')
      await call('POST', '/tasks', { orderId: '500123', definition: 'paperwork' })

      const replay = await call('POST', '/tasks', body)
      expect(replay.status).toBe(200)
      expect(data(replay.body)).toMatchObject({ id: data(first.body)['id'], alreadyExists: true })
      // A new key, though, is refused.
      const fresh = await call('POST', '/tasks', { ...body, dedupKey: 'oa:500123:2' })
      expect(fresh.status).toBe(409)
    })
  })
})

function documentRow(over: { entityId: string; documentType: string }) {
  return {
    tenantId,
    entityType: 'shipment',
    entityId: over.entityId,
    documentType: over.documentType,
    status: 'ACTIVE' as const,
    filename: 'bol.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 10,
    uploadedBy: 'test',
    s3Bucket: 'test-bucket',
    s3Key: `t/${over.entityId}/${over.documentType}`,
  }
}
