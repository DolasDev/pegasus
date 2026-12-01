/**
 * Integration tests for task queue Phase 3c-1 on the task routes:
 * `POST /pegii/tasks` with `definition`, and `POST /pegii/tasks/:id/block` /
 * `unblock`.
 *
 * The real router, real Cedar RBAC, the real cloud task gateway, TaskDefinition
 * rows and notify() run against Postgres through `createTenantDb`. The test
 * tenant has no WireGuard peer, so the cloud gateway's order check passes and
 * no legacy store is reachable. Only the push forwarder kick is mocked.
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
import { createCloudTaskGateway } from '../gateways/cloud-task.gateway'
import type * as CloudTaskBlock from '../lib/cloud-task-block'

vi.mock('../middleware/dual-auth', () => ({
  dualAuthMiddleware: vi.fn(async (_c, next) => {
    await next()
  }),
}))
vi.mock('../lib/push-forward-invoke', () => ({ kickPushForwarder: vi.fn(async () => undefined) }))
vi.mock('../lib/cloud-task-block', async (importOriginal) => {
  const actual = await importOriginal<typeof CloudTaskBlock>()
  return { ...actual, notifyCloudTaskBlocked: vi.fn(actual.notifyCloudTaskBlocked) }
})

import { pegiiRuntimeHandler } from './pegii-runtime'
import { dualAuthMiddleware } from '../middleware/dual-auth'
import { notifyCloudTaskBlocked } from '../lib/cloud-task-block'

const hasDb = Boolean(process.env['DATABASE_URL'])

const SLUG = 'test-task-defs-create'
const SLUG_OTHER = 'test-task-defs-create-other'
let tenantId = ''
let otherTenantId = ''
let dispatchUserId = ''
let svcUserId = ''
let coordinatorUserId = ''

function appAs(roleNames: readonly string[], tid = tenantId) {
  vi.mocked(dualAuthMiddleware).mockImplementation(async (c, next) => {
    c.set('tenantId', tid)
    c.set('userId', svcUserId)
    c.set('principal', { sub: svcUserId, tenantId: tid, roleNames: [...roleNames] })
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
  roles: readonly string[] = ['workflow_runtime'],
  tid?: string,
) {
  const res = await appAs(roles, tid).request(`/pegii${path}`, {
    method,
    ...(body !== undefined
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

const data = (b: Record<string, unknown>) => b['data'] as Record<string, unknown>

/** `today` (UTC) plus `days`, as `YYYY-MM-DD`. */
function utcDayPlus(days: number): string {
  const now = new Date()
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

async function putDefinition(key: string, over: Record<string, unknown> = {}) {
  const res = await call(
    'PUT',
    `/task-definitions/${key}`,
    {
      title: 'Confirm OA services',
      owningRole: 'coordinator',
      description: 'Call the origin agent.',
      priority: 'high',
      dueInDays: 2,
      ...over,
    },
    ['tenant_admin'],
  )
  expect([200, 201]).toContain(res.status)
  return data(res.body)
}

async function wipe() {
  for (const t of [tenantId, otherTenantId].filter(Boolean)) {
    await db.notification.deleteMany({ where: { tenantId: t } })
    await db.pushNotificationOutbox.deleteMany({ where: { tenantId: t } }).catch(() => undefined)
    await db.workItem.deleteMany({ where: { tenantId: t } })
    await db.taskDefinition.deleteMany({ where: { tenantId: t } })
  }
}

afterAll(async () => {
  if (!hasDb) return
  if (tenantId) {
    await wipe().catch(() => undefined)
    await db.tenantUser.deleteMany({ where: { tenantId } }).catch(() => undefined)
  }
  await db.$disconnect()
})

describe.skipIf(!hasDb)('task queue 3c-1 on /pegii/tasks (integration)', () => {
  beforeAll(async () => {
    const tenant = await db.tenant.upsert({
      where: { slug: SLUG },
      create: { name: SLUG, slug: SLUG },
      update: {},
    })
    tenantId = tenant.id
    otherTenantId = (
      await db.tenant.upsert({
        where: { slug: SLUG_OTHER },
        create: { name: SLUG_OTHER, slug: SLUG_OTHER },
        update: {},
      })
    ).id
    await db.tenant.update({
      where: { id: otherTenantId },
      data: { appSettings: { operations: { taskRouting: { coordinator: 'cloud' } } } },
    })
    // coordinator routes to the cloud; sales stays on legacy.
    await db.tenant.update({
      where: { id: tenantId },
      data: {
        appSettings: { operations: { taskRouting: { coordinator: 'cloud', warehouse: 'cloud' } } },
      },
    })
    await db.tenantUser.deleteMany({ where: { tenantId } })
    const user = (email: string, roleNames: string[], isServiceAccount = false) =>
      db.tenantUser.create({
        data: { tenantId, email, roleNames, isServiceAccount, status: 'ACTIVE' },
      })
    svcUserId = (await user('svc-3c1@svc.invalid', ['workflow_runtime'], true)).id
    coordinatorUserId = (await user('coord-3c1@example.com', ['coordinator'])).id
    await user('sales-3c1@example.com', ['sales'])
    dispatchUserId = (await user('dispatch-3c1@example.com', ['long_distance_dispatch'])).id
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    _clearAuthzCache()
    await wipe()
  })

  describe('POST /tasks with a definition', () => {
    it("takes the definition's fields, keeps its (key, version), and computes the due date", async () => {
      await putDefinition('confirm-oa')
      const res = await call('POST', '/tasks', { orderId: '500123', definition: 'confirm-oa' })
      expect(res.status).toBe(201)
      expect(data(res.body)).toMatchObject({
        store: 'cloud',
        taskType: 'confirm-oa',
        title: 'Confirm OA services',
        description: 'Call the origin agent.',
        priority: 'high',
        role: 'coordinator',
        dueDate: utcDayPlus(2),
        status: 'open',
        outcome: null,
        definitionKey: 'confirm-oa',
        definitionVersion: 1,
      })
    })

    it('explicit fields override the definition', async () => {
      await putDefinition('confirm-oa')
      const res = await call('POST', '/tasks', {
        orderId: '500123',
        definition: 'confirm-oa',
        title: 'Confirm OA services (rush)',
        priority: 'low',
        dueDate: '2027-01-15',
      })
      expect(data(res.body)).toMatchObject({
        title: 'Confirm OA services (rush)',
        priority: 'low',
        dueDate: '2027-01-15',
        definitionKey: 'confirm-oa',
      })
    })

    it('an open task keeps its version when the definition changes (Q4)', async () => {
      await putDefinition('confirm-oa')
      const first = data(
        (await call('POST', '/tasks', { orderId: '1', definition: 'confirm-oa' })).body,
      )
      await putDefinition('confirm-oa', { title: 'Confirm OA services v2' })
      const second = data(
        (await call('POST', '/tasks', { orderId: '2', definition: 'confirm-oa' })).body,
      )

      expect(second).toMatchObject({ definitionVersion: 2, title: 'Confirm OA services v2' })
      const reread = data((await call('GET', `/tasks/${first['id']}`)).body)
      expect(reread).toMatchObject({ definitionVersion: 1, title: 'Confirm OA services' })
    })

    it('a dedupKey replay still matches after the definition changes', async () => {
      await putDefinition('confirm-oa')
      const body = { orderId: '500123', definition: 'confirm-oa', dedupKey: 'oa:500123' }
      const first = await call('POST', '/tasks', body)
      await putDefinition('confirm-oa', { dueInDays: 9 })
      const replay = await call('POST', '/tasks', body)
      expect(replay.status).toBe(200)
      expect(data(replay.body)).toMatchObject({
        id: data(first.body)['id'],
        alreadyExists: true,
        definitionVersion: 1,
      })
    })

    it('404 TASK_DEFINITION_NOT_FOUND for an unknown or retired definition', async () => {
      expect(
        (await call('POST', '/tasks', { orderId: '1', definition: 'nope' })).body['code'],
      ).toBe('TASK_DEFINITION_NOT_FOUND')
      await putDefinition('confirm-oa')
      await call('POST', '/task-definitions/confirm-oa/retire', undefined, ['tenant_admin'])
      const res = await call('POST', '/tasks', { orderId: '1', definition: 'confirm-oa' })
      expect(res.status).toBe(404)
      expect(res.body['code']).toBe('TASK_DEFINITION_NOT_FOUND')
    })

    it("another tenant's definition is not found", async () => {
      await call(
        'PUT',
        '/task-definitions/confirm-oa',
        { title: 'Theirs', owningRole: 'coordinator' },
        ['tenant_admin'],
        otherTenantId,
      )
      const res = await call('POST', '/tasks', { orderId: '1', definition: 'confirm-oa' })
      expect(res.status).toBe(404)
      expect(res.body['code']).toBe('TASK_DEFINITION_NOT_FOUND')
    })

    it('400 UNSUPPORTED_ON_LEGACY_STORE when the role routes to legacy', async () => {
      await putDefinition('sales-call', { owningRole: 'sales' })
      const res = await call('POST', '/tasks', { orderId: '1', definition: 'sales-call' })
      expect(res.status).toBe(400)
      expect(res.body['code']).toBe('UNSUPPORTED_ON_LEGACY_STORE')
      expect(await db.workItem.count({ where: { tenantId } })).toBe(0)
    })

    it('without a definition, taskType and title are still required', async () => {
      const res = await call('POST', '/tasks', { orderId: '1', role: 'coordinator' })
      expect(res.status).toBe(400)
      expect(String(res.body['error'])).toMatch(/taskType is required.*title is required/)
    })
  })

  describe('block / unblock', () => {
    async function openTask() {
      const res = await call('POST', '/tasks', {
        orderId: '500123',
        role: 'coordinator',
        taskType: 'confirm-dates',
        title: 'Confirm dates',
      })
      expect(res.status).toBe(201)
      return String(data(res.body)['id'])
    }

    it('blocks: still open, carries the reason, and notifies the owning role', async () => {
      const id = await openTask()
      const res = await call('POST', `/tasks/${id}/block`, { reason: 'Customer unreachable' })
      expect(res.status).toBe(200)
      expect(data(res.body)).toMatchObject({
        status: 'open',
        outcome: null,
        blockReason: 'Customer unreachable',
        alreadyBlocked: false,
        notified: 1,
      })
      expect(data(res.body)['blockedAt']).toEqual(expect.any(String))

      const rows = await db.notification.findMany({ where: { tenantId } })
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        recipientUserId: coordinatorUserId,
        type: 'task.blocked',
        entityId: '500123',
      })
      expect(rows[0]?.data).toMatchObject({ type: 'task.blocked', taskId: id })
    })

    it('a failed notify rolls the block back, so the retry still notifies', async () => {
      const id = await openTask()
      vi.mocked(notifyCloudTaskBlocked).mockRejectedValueOnce(new Error('notify down'))
      const failed = await call('POST', `/tasks/${id}/block`, { reason: 'stuck' })
      expect(failed.status).toBe(500)
      expect(data((await call('GET', `/tasks/${id}`)).body)['blockedAt']).toBeNull()

      const retry = await call('POST', `/tasks/${id}/block`, { reason: 'stuck' })
      expect(data(retry.body)).toMatchObject({ alreadyBlocked: false, notified: 1 })
      expect(await db.notification.count({ where: { tenantId } })).toBe(1)
    })

    it('a role nobody holds falls back to the operations roles', async () => {
      const res = await call('POST', '/tasks', {
        orderId: '500123',
        role: 'warehouse',
        taskType: 'count-crates',
        title: 'Count crates',
      })
      const id = String(data(res.body)['id'])
      const blocked = await call('POST', `/tasks/${id}/block`, { reason: 'no forklift' })
      expect(data(blocked.body)['notified']).toBe(1)
      const rows = await db.notification.findMany({ where: { tenantId } })
      expect(rows.map((r) => r.recipientUserId)).toEqual([dispatchUserId])
    })

    it("another tenant's task can't be blocked or unblocked", async () => {
      const id = await openTask()
      for (const path of [`/tasks/${id}/block`, `/tasks/${id}/unblock`]) {
        const res = await call('POST', path, { reason: 'x' }, ['workflow_runtime'], otherTenantId)
        expect(res.status).toBe(404)
        expect(res.body['code']).toBe('TASK_NOT_FOUND')
      }
      expect(data((await call('GET', `/tasks/${id}`)).body)['blockedAt']).toBeNull()
    })

    it('re-blocking keeps blockedAt, takes the new reason, and notifies nobody', async () => {
      const id = await openTask()
      const first = data((await call('POST', `/tasks/${id}/block`, { reason: 'one' })).body)
      const again = data((await call('POST', `/tasks/${id}/block`, { reason: 'two' })).body)
      expect(again).toMatchObject({ blockReason: 'two', alreadyBlocked: true, notified: 0 })
      expect(again['blockedAt']).toBe(first['blockedAt'])
      expect(await db.notification.count({ where: { tenantId } })).toBe(1)
    })

    it('unblocks, and a second unblock reports it was not blocked', async () => {
      const id = await openTask()
      await call('POST', `/tasks/${id}/block`, { reason: 'one' })
      const res = await call('POST', `/tasks/${id}/unblock`)
      expect(data(res.body)).toMatchObject({ blockedAt: null, blockReason: null, wasBlocked: true })
      expect(data((await call('POST', `/tasks/${id}/unblock`)).body)['wasBlocked']).toBe(false)
    })

    it('a blocked task still closes, with outcome done', async () => {
      const id = await openTask()
      await call('POST', `/tasks/${id}/block`, { reason: 'one' })
      const gateway = createCloudTaskGateway({
        db: createTenantDb(db as unknown as PrismaClient, tenantId) as unknown as PrismaClient,
        tenantId,
      })
      await gateway.closeTask(id, 'done anyway')
      expect(data((await call('GET', `/tasks/${id}`)).body)).toMatchObject({
        status: 'closed',
        outcome: 'done',
      })
      const res = await call('POST', `/tasks/${id}/block`, { reason: 'late' })
      expect(res.status).toBe(409)
      expect(res.body['code']).toBe('TASK_CLOSED')
    })

    it.each([
      ['4242', 400, 'UNSUPPORTED_ON_LEGACY_STORE'],
      ['6f1c2a9e-1b2c-4d3e-8f90-0123456789ab', 404, 'TASK_NOT_FOUND'],
      ['task_1_x', 404, 'TASK_NOT_FOUND'],
    ])('the id %s is %i %s', async (id, status, code) => {
      const res = await call('POST', `/tasks/${id}/block`, { reason: 'x' })
      expect(res.status).toBe(status)
      expect(res.body['code']).toBe(code)
    })

    it('400 without a reason, and 403 for a role without BlockTask', async () => {
      const id = await openTask()
      expect((await call('POST', `/tasks/${id}/block`, {})).status).toBe(400)
      expect((await call('POST', `/tasks/${id}/block`, { reason: 'x' }, ['viewer'])).status).toBe(
        403,
      )
    })
  })
})
