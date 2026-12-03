/**
 * Integration tests for the driver "paperwork submitted" routes and its
 * completion (pegii.task.completed), against Postgres through the
 * tenant-scoped client. The legacy SQL, the site's /version probe and the
 * MoveManager task store are mocked.
 *
 * Requires a live PostgreSQL database; skipped when DATABASE_URL is not set.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi, type Mock } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type * as MssqlClient from '../../lib/mssql-executor-client'
import type * as PegiiCapabilities from '../../lib/pegii-capabilities'

vi.mock('../../lib/mssql-executor-client', async (orig) => ({
  ...(await orig<typeof MssqlClient>()),
  executeSql: vi.fn(),
}))
vi.mock('../../lib/pegii-capabilities', async (orig) => ({
  ...(await orig<typeof PegiiCapabilities>()),
  getPegiiVersionInfo: vi.fn(),
}))
vi.mock('../../lib/pegii-overlay-target', () => ({ resolvePegiiOverlayTarget: vi.fn() }))
vi.mock('../../gateways/task-gateway.factory', () => ({ resolveTaskGateway: vi.fn() }))
vi.mock('../../lib/pegii-request-context', () => ({ buildPegiiCaller: vi.fn() }))

import type { AppEnv } from '../../types'
import { db } from '../../db'
import { createTenantDb } from '../../lib/prisma'
import { registerTestErrorHandler } from '../../test-helpers'
import { executeSql } from '../../lib/mssql-executor-client'
import { getPegiiVersionInfo } from '../../lib/pegii-capabilities'
import { resolvePegiiOverlayTarget } from '../../lib/pegii-overlay-target'
import { resolveTaskGateway } from '../../gateways/task-gateway.factory'
import { PegiiApiError } from '../../lib/pegii-api-error'
import { checkEventPayload } from '../../lib/event-catalog'
import { applyPaperworkTaskCompleted } from '../../lib/paperwork-received'
import type { PaperworkStateResponse } from '../../lib/driver-paperwork'
import {
  getDriverShipmentPaperworkHandler,
  postDriverShipmentPaperworkHandler,
} from './driver-shipment-paperwork'

const hasDb = Boolean(process.env['DATABASE_URL'])
const sqlMock = executeSql as unknown as Mock
const versionMock = getPegiiVersionInfo as unknown as Mock
const targetMock = resolvePegiiOverlayTarget as unknown as Mock
const gatewayMock = resolveTaskGateway as unknown as Mock
const createTask = vi.fn()

const SLUG = 'test-driver-paperwork'
let tenantId = ''
let driverId = ''
let otherDriverId = ''
const ORDER = 5150

const today = () => new Date().toISOString().slice(0, 10)
const rs = (rows: unknown[]) => ({ recordset: rows, recordsets: [rows], rowsAffected: [] })

function routeSql(opts: { owned?: boolean; people?: Record<string, unknown> | null } = {}) {
  const { owned = true } = opts
  const people =
    opts.people === undefined
      ? { fc_id: 21, fc_name: 'Fran Coord', operations_id: '30', operations_name: 'Dan Dispatch' }
      : opts.people
  sqlMock.mockImplementation(async (_cs: string, sql: string) => {
    if (sql.includes('FROM v_longhaul_shipments_v2')) return rs(owned ? [{ order_num: ORDER }] : [])
    if (sql.includes('FROM sales WHERE order_num')) return rs(people ? [people] : [])
    throw new Error(`unexpected SQL: ${sql}`)
  })
}

function app(userId: string) {
  const a = new Hono<AppEnv>()
  registerTestErrorHandler(a)
  a.use('*', async (c, next) => {
    c.set('tenantId', tenantId)
    c.set('userId', userId)
    c.set('correlationId', 'corr-test')
    c.set('db', createTenantDb(db as unknown as PrismaClient, tenantId) as unknown as PrismaClient)
    await next()
  })
  a.get('/d/shipments/:orderNum/paperwork', getDriverShipmentPaperworkHandler)
  a.post('/d/shipments/:orderNum/paperwork', postDriverShipmentPaperworkHandler)
  return a
}

let keySeq = 0
const newKey = () => `tap-${Date.now()}-${++keySeq}`

// The JSON envelope; each test reads the fields it asserts on.
type Json = { code?: string; data: PaperworkStateResponse }

async function post(
  body: Record<string, unknown> = {},
  opts: { as?: string; order?: number } = {},
) {
  const res = await app(opts.as ?? driverId).request(
    `/d/shipments/${opts.order ?? ORDER}/paperwork`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientKey: newKey(), method: 'portal', today: today(), ...body }),
    },
  )
  return { status: res.status, body: (await res.json()) as Json }
}

async function get(as = driverId) {
  const res = await app(as).request(`/d/shipments/${ORDER}/paperwork`)
  return { status: res.status, body: (await res.json()) as Json }
}

async function setSettings(operations: Record<string, boolean>) {
  await db.tenant.update({
    where: { id: tenantId },
    data: { appSettings: { operations }, mssqlConnectionString: 'Server=fake' },
  })
}

async function wipe() {
  await db.notification.deleteMany({ where: { tenantId } })
  await db.pushNotificationOutbox.deleteMany({ where: { tenantId } })
  await db.domainEvent.deleteMany({ where: { tenantId } })
  await db.paperworkSubmission.deleteMany({ where: { tenantId } })
  await db.tenantUser.deleteMany({ where: { tenantId } })
}

let taskSeq = 9000
const task = () => ({ id: String(++taskSeq), store: 'legacy' })

afterAll(async () => {
  if (!hasDb) return
  if (tenantId) await wipe().catch(() => undefined)
  await db.$disconnect()
})

describe.skipIf(!hasDb)('driver paperwork submitted (integration)', () => {
  beforeAll(async () => {
    tenantId = (
      await db.tenant.upsert({
        where: { slug: SLUG },
        create: { name: SLUG, slug: SLUG },
        update: {},
      })
    ).id
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    await wipe()
    await setSettings({ driverPaperworkSubmit: true })
    driverId = (
      await db.tenantUser.create({
        data: {
          tenantId,
          email: 'driver@paperwork.test',
          roleNames: ['driver'],
          status: 'ACTIVE',
          longhaulDriverId: 42,
        },
      })
    ).id
    otherDriverId = (
      await db.tenantUser.create({
        data: {
          tenantId,
          email: 'other@paperwork.test',
          roleNames: ['driver'],
          status: 'ACTIVE',
          longhaulDriverId: 43,
        },
      })
    ).id
    routeSql()
    targetMock.mockResolvedValue({ ok: true, target: { base: 'http://site' } })
    versionMock.mockResolvedValue({
      version: '2026.12.3.1',
      capabilities: ['pegii.tasks.v1', 'pegii.tasks.paperwork.v1'],
    })
    createTask.mockImplementation(async () => ({ found: true, task: task(), alreadyExists: false }))
    gatewayMock.mockResolvedValue({ createTask })
  })

  it('creates the FC task due the driver’s today, records it and emits the event', async () => {
    const res = await post({ method: 'email', note: ' sent at 9am ' })
    expect(res.status).toBe(201)
    expect(res.body.data).toMatchObject({
      canSubmit: false,
      submission: {
        orderNum: ORDER,
        status: 'submitted',
        method: 'email',
        note: 'sent at 9am',
        assigneeKind: 'fc',
        assigneeName: 'Fran Coord',
        receivedAt: null,
      },
    })

    expect(createTask).toHaveBeenCalledTimes(1)
    const [orderArg, input] = createTask.mock.calls[0]!
    expect(orderArg).toBe(String(ORDER))
    expect(input).toMatchObject({
      taskType: 'Paperwork Submitted',
      title: `Paperwork submitted, order ${ORDER}`,
      dueDate: today(),
      assigneeCode: 21,
    })
    expect(input.description).toContain('driver@paperwork.test (driver 42)')
    expect(input.description).toContain('through email')
    expect(input.description).toContain("Driver's note: sent at 9am")

    const row = await db.paperworkSubmission.findFirstOrThrow({ where: { tenantId } })
    expect(input.idempotencyKey).toBe(`paperwork:${row.id}`)
    expect(row).toMatchObject({
      legacyTaskId: String(taskSeq),
      assigneeCode: 21,
      status: 'submitted',
    })

    const events = await db.domainEvent.findMany({ where: { tenantId } })
    expect(events).toHaveLength(1)
    expect(events[0]!.eventType).toBe('shipment.paperwork_submitted')
    expect(events[0]!.payload).toEqual({
      orderNum: ORDER,
      submissionId: row.id,
      method: 'email',
      note: 'sent at 9am',
      driverId: 42,
      assigneeKind: 'fc',
      assigneeCode: 21,
      taskId: String(taskSeq),
    })
    expect(checkEventPayload('shipment.paperwork_submitted', events[0]!.payload)).toEqual({
      ok: true,
    })
  })

  it('falls back to the dispatcher when the order has no FC', async () => {
    routeSql({ people: { fc_id: 0, fc_name: null, operations_id: '30', operations_name: 'Dan' } })
    const res = await post()
    expect(res.status).toBe(201)
    expect(res.body.data.submission).toMatchObject({
      assigneeKind: 'dispatcher',
      assigneeName: 'Dan',
    })
    expect(createTask.mock.calls[0]![1].assigneeCode).toBe(30)
  })

  it('falls back to the dispatcher when MoveManager rejects the FC code', async () => {
    createTask
      .mockRejectedValueOnce(
        new PegiiApiError('PEGII_API_HTTP_ERROR', 'nope', 400, 'UNKNOWN_ASSIGNEE'),
      )
      .mockResolvedValueOnce({ found: true, task: task(), alreadyExists: false })
    const res = await post()
    expect(res.status).toBe(201)
    expect(res.body.data.submission!.assigneeKind).toBe('dispatcher')
    expect(createTask.mock.calls.map((c) => c[1].assigneeCode)).toEqual([21, 30])
    // Same key both times: the rejected attempt wrote nothing.
    expect(createTask.mock.calls[0]![1].idempotencyKey).toBe(
      createTask.mock.calls[1]![1].idempotencyKey,
    )
  })

  it('refuses when the order has neither, and keeps no row', async () => {
    routeSql({ people: { fc_id: null, fc_name: null, operations_id: '', operations_name: null } })
    const res = await post()
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('NO_PAPERWORK_ASSIGNEE')
    expect(createTask).not.toHaveBeenCalled()
    expect(await db.paperworkSubmission.count({ where: { tenantId } })).toBe(0)
  })

  it('refuses when every assignee is rejected, and keeps no row', async () => {
    createTask.mockRejectedValue(
      new PegiiApiError('PEGII_API_HTTP_ERROR', 'nope', 400, 'UNKNOWN_ASSIGNEE'),
    )
    const res = await post()
    expect(res.body.code).toBe('NO_PAPERWORK_ASSIGNEE')
    expect(await db.paperworkSubmission.count({ where: { tenantId } })).toBe(0)
  })

  it('is off unless the tenant opted in', async () => {
    await setSettings({ driverPaperworkSubmit: false })
    expect((await post()).body.code).toBe('DRIVER_PAPERWORK_DISABLED')
    expect((await get()).body.code).toBe('DRIVER_PAPERWORK_DISABLED')
    expect(sqlMock).not.toHaveBeenCalled()
  })

  it('refuses a shipment that is not the driver’s', async () => {
    routeSql({ owned: false })
    const res = await post()
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('NOT_YOUR_SHIPMENT')
    expect(createTask).not.toHaveBeenCalled()
  })

  it('refuses when the site has not got the paperwork build', async () => {
    versionMock.mockResolvedValue({ version: 'old', capabilities: ['pegii.tasks.v1'] })
    const res = await post()
    expect(res.status).toBe(503)
    expect(res.body.code).toBe('PAPERWORK_NOT_AVAILABLE')
    expect(createTask).not.toHaveBeenCalled()
  })

  it('validates the body', async () => {
    expect((await post({ method: 'fax' })).status).toBe(400)
    expect((await post({ clientKey: 'x' })).status).toBe(400)
    expect((await post({ today: '2020-01-01' })).status).toBe(400)
    expect((await post({ note: 'n'.repeat(501) })).status).toBe(400)
  })

  it('answers a retried tap with the same submission and no second task', async () => {
    const clientKey = newKey()
    const first = await post({ clientKey })
    const second = await post({ clientKey })
    expect(first.status).toBe(201)
    expect(second.status).toBe(200)
    expect(second.body.data.submission!.id).toBe(first.body.data.submission!.id)
    expect(createTask).toHaveBeenCalledTimes(1)
  })

  it('leaves the row pending when MoveManager is down, and resumes it on retry', async () => {
    const clientKey = newKey()
    createTask.mockRejectedValueOnce(new PegiiApiError('PEGII_API_TUNNEL_ERROR', 'down'))
    const failed = await post({ clientKey })
    expect(failed.status).toBe(502)
    expect(failed.body.code).toBe('PAPERWORK_TASK_FAILED')
    const pending = await db.paperworkSubmission.findFirstOrThrow({ where: { tenantId } })
    expect(pending.status).toBe('pending')
    // The screen shows nothing submitted, and a different tap is held off meanwhile.
    expect((await get()).body.data).toEqual({ submission: null, canSubmit: false })

    const retried = await post({ clientKey })
    expect(retried.status).toBe(201)
    expect(retried.body.data.submission!.id).toBe(pending.id)
    expect(createTask.mock.calls.map((c) => c[1].idempotencyKey)).toEqual([
      `paperwork:${pending.id}`,
      `paperwork:${pending.id}`,
    ])
  })

  it('refuses a second submission while one waits, from any driver on the order', async () => {
    await post()
    const again = await post({}, { as: otherDriverId })
    expect(again.status).toBe(409)
    expect(again.body.code).toBe('PAPERWORK_ALREADY_SUBMITTED')
    expect(again.body.data.submission!.status).toBe('submitted')
    expect(createTask).toHaveBeenCalledTimes(1)
  })

  it('allows a new submission once the waiting one is 24 hours old', async () => {
    await post()
    await db.paperworkSubmission.updateMany({
      where: { tenantId },
      data: { submittedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    })
    expect((await get()).body.data.canSubmit).toBe(true)
    expect((await post()).status).toBe(201)
    expect(createTask).toHaveBeenCalledTimes(2)
  })

  it('refuses a clientKey reused for another order', async () => {
    const clientKey = newKey()
    await post({ clientKey })
    const res = await post({ clientKey }, { order: ORDER + 1 })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('CLIENT_KEY_REUSED')
  })

  it('GET shows nothing before a submission', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ submission: null, canSubmit: true })
  })

  describe('pegii.task.completed', () => {
    it('marks the submission received and notifies the driver', async () => {
      const submitted = await post()
      const row = await db.paperworkSubmission.findFirstOrThrow({ where: { tenantId } })

      const outcome = await db.$transaction((tx) =>
        applyPaperworkTaskCompleted(tx, tenantId, {
          taskId: Number(row.legacyTaskId),
          orderNum: ORDER,
          taskType: 'Paperwork Submitted',
          completedAt: '2026-12-03T15:04:05Z',
          completedByCode: 21,
          completedByName: 'Fran Coord',
          source: 'desktop',
        }),
      )
      expect(outcome).toBe('received')

      const res = await get()
      expect(res.body.data).toEqual({
        canSubmit: true,
        submission: expect.objectContaining({
          id: submitted.body.data.submission!.id,
          status: 'received',
          receivedAt: '2026-12-03T15:04:05.000Z',
          receivedByName: 'Fran Coord',
        }),
      })

      const feed = await db.notification.findMany({ where: { tenantId } })
      expect(feed).toHaveLength(1)
      expect(feed[0]).toMatchObject({
        recipientUserId: driverId,
        type: 'paperwork.received',
        title: 'Paperwork received',
        body: `Fran Coord confirmed the paperwork for order ${ORDER}.`,
        data: { type: 'paperwork.received', orderNum: ORDER },
      })
      // Default channel is push.
      expect(await db.pushNotificationOutbox.count({ where: { tenantId } })).toBe(1)
    })

    it('says "The office" when MoveManager has no name, and ignores a repeat', async () => {
      await post()
      const row = await db.paperworkSubmission.findFirstOrThrow({ where: { tenantId } })
      const payload = { taskId: row.legacyTaskId, completedByCode: 0 }
      expect(
        await db.$transaction((tx) => applyPaperworkTaskCompleted(tx, tenantId, payload)),
      ).toBe('received')
      expect(
        await db.$transaction((tx) => applyPaperworkTaskCompleted(tx, tenantId, payload)),
      ).toBe('no-match')
      const feed = await db.notification.findMany({ where: { tenantId } })
      expect(feed).toHaveLength(1)
      expect(feed[0]!.body).toBe(`The office confirmed the paperwork for order ${ORDER}.`)
      const after = await db.paperworkSubmission.findFirstOrThrow({ where: { tenantId } })
      expect(after.receivedByCode).toBeNull()
    })

    it('ignores another task, and another tenant’s', async () => {
      await post()
      const row = await db.paperworkSubmission.findFirstOrThrow({ where: { tenantId } })
      expect(
        await db.$transaction((tx) => applyPaperworkTaskCompleted(tx, tenantId, { taskId: 1 })),
      ).toBe('no-match')
      expect(
        await db.$transaction((tx) =>
          applyPaperworkTaskCompleted(tx, 'some-other-tenant', { taskId: row.legacyTaskId }),
        ),
      ).toBe('no-match')
      expect(await db.$transaction((tx) => applyPaperworkTaskCompleted(tx, tenantId, {}))).toBe(
        'no-match',
      )
      expect(await db.notification.count({ where: { tenantId } })).toBe(0)
    })
  })
})
