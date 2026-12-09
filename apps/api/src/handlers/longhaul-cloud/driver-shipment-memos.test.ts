/**
 * Integration tests for the driver order-memo routes, against Postgres through
 * the tenant-scoped client. The legacy SQL, the site's /version probe and the
 * MoveManager memo store are mocked.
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
vi.mock('../../gateways/memo-gateway.factory', () => ({ resolveMemoGateway: vi.fn() }))
vi.mock('../../lib/pegii-request-context', () => ({ buildPegiiCaller: vi.fn() }))

import type { AppEnv } from '../../types'
import { db } from '../../db'
import { createTenantDb } from '../../lib/prisma'
import { registerTestErrorHandler } from '../../test-helpers'
import { executeSql } from '../../lib/mssql-executor-client'
import { getPegiiVersionInfo } from '../../lib/pegii-capabilities'
import { resolvePegiiOverlayTarget } from '../../lib/pegii-overlay-target'
import { resolveMemoGateway } from '../../gateways/memo-gateway.factory'
import { PegiiApiError } from '../../lib/pegii-api-error'
import { __resetDriverMemoCachesForTests, type DriverMemoResponse } from '../../lib/driver-memos'
import {
  getDriverShipmentMemosHandler,
  postDriverShipmentMemoHandler,
} from './driver-shipment-memos'

const hasDb = Boolean(process.env['DATABASE_URL'])
const sqlMock = executeSql as unknown as Mock
const versionMock = getPegiiVersionInfo as unknown as Mock
const targetMock = resolvePegiiOverlayTarget as unknown as Mock
const gatewayMock = resolveMemoGateway as unknown as Mock
const createMemo = vi.fn()
const listMemoTypes = vi.fn()

const SLUG = 'test-driver-memos'
let tenantId = ''
let driverId = ''
let otherDriverId = ''
const ORDER = 6160

const rs = (rows: unknown[]) => ({ recordset: rows, recordsets: [rows], rowsAffected: [] })

const PEOPLE = {
  coordinator_id: 11,
  coordinator: 'Casey Service',
  operations_id: '22',
  operations_name: 'Olive Ops',
  fc_id: 0,
  fc_name: null,
}

/** memo_id → memo_status, as the legacy `memos` table holds them. */
let legacyMemos = new Map<number, string>()

function routeSql(opts: { owned?: boolean; statusReadFails?: boolean } = {}) {
  const { owned = true, statusReadFails = false } = opts
  sqlMock.mockImplementation(
    async (_cs: string, sql: string, o?: { params?: { value: unknown }[] }) => {
      if (sql.includes('FROM v_longhaul_shipments_v2'))
        return rs(owned ? [{ order_num: ORDER }] : [])
      if (sql.includes('FROM sales WHERE order_num')) return rs([PEOPLE])
      if (sql.includes('FROM v_longhaul_drivers')) return rs([{ driver_name: 'Dana Driver' }])
      if (sql.includes('FROM crews WHERE employee_id')) {
        return rs([{ employee_first: 'Lou', employee_last: 'Local' }])
      }
      if (sql.includes('FROM memos WHERE memo_id IN')) {
        if (statusReadFails) throw new Error('tunnel down')
        const ids = (o?.params ?? []).map((p) => p.value as number)
        return rs(
          ids
            .filter((id) => legacyMemos.has(id))
            .map((id) => ({ memo_id: id, memo_status: legacyMemos.get(id) })),
        )
      }
      throw new Error(`unexpected SQL: ${sql}`)
    },
  )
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
  a.get('/d/shipments/:orderNum/memos', getDriverShipmentMemosHandler)
  a.post('/d/shipments/:orderNum/memos', postDriverShipmentMemoHandler)
  return a
}

let keySeq = 0
const newKey = () => `memo-${Date.now()}-${++keySeq}`

type ListJson = {
  code?: string
  data: {
    memos: DriverMemoResponse[]
    recipients: { role: string; label: string; name: string | null; assigned: boolean }[]
    memoTypes: { code: number; label: string }[]
    canSend: boolean
  }
}
type OneJson = { code?: string; error?: string; data: DriverMemoResponse }

async function post(body: Record<string, unknown> = {}, opts: { as?: string } = {}) {
  const res = await app(opts.as ?? driverId).request(`/d/shipments/${ORDER}/memos`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      clientKey: newKey(),
      recipient: 'ops',
      memoType: 2,
      text: 'Customer asked to move delivery to Friday',
      ...body,
    }),
  })
  return { status: res.status, body: (await res.json()) as OneJson }
}

async function get(as = driverId) {
  const res = await app(as).request(`/d/shipments/${ORDER}/memos`)
  return { status: res.status, body: (await res.json()) as ListJson }
}

async function setSettings(operations: Record<string, boolean>) {
  await db.tenant.update({
    where: { id: tenantId },
    data: { appSettings: { operations }, mssqlConnectionString: 'Server=fake' },
  })
}

async function wipe() {
  await db.driverMemo.deleteMany({ where: { tenantId } })
  await db.tenantUser.deleteMany({ where: { tenantId } })
}

let memoSeq = 70000
function siteCreates() {
  createMemo.mockImplementation(async () => {
    const id = ++memoSeq
    legacyMemos.set(id, 'N')
    return { found: true, memo: { id }, alreadyExists: false }
  })
}

afterAll(async () => {
  if (!hasDb) return
  if (tenantId) await wipe().catch(() => undefined)
  await db.$disconnect()
})

describe.skipIf(!hasDb)('driver order memos (integration)', () => {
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
    __resetDriverMemoCachesForTests()
    legacyMemos = new Map()
    await wipe()
    await setSettings({ driverMemos: true })
    driverId = (
      await db.tenantUser.create({
        data: {
          tenantId,
          email: 'driver@memos.test',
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
          email: 'other@memos.test',
          roleNames: ['driver'],
          status: 'ACTIVE',
          longhaulDriverId: 43,
        },
      })
    ).id
    routeSql()
    targetMock.mockResolvedValue({ ok: true, target: { base: 'http://site' } })
    versionMock.mockResolvedValue({ version: '2026.12.9.1', capabilities: ['pegii.memos.v1'] })
    listMemoTypes.mockResolvedValue({
      company: 'NW',
      items: [
        { code: 1, label: 'Billing' },
        { code: 2, label: 'Dispatch' },
        { code: 4, label: 'Customer Service' },
      ],
    })
    siteCreates()
    gatewayMock.mockResolvedValue({ createMemo, listMemoTypes })
  })

  it('sends the memo to the role’s coordinator, signed with the driver’s name', async () => {
    const res = await post({ text: '  Customer asked to move delivery to Friday  ' })
    expect(res.status).toBe(201)
    expect(res.body.data).toMatchObject({
      orderNum: ORDER,
      recipientRole: 'ops',
      personName: 'Olive Ops',
      memoType: 2,
      memoTypeLabel: 'Dispatch',
      subject: 'DRIVER MEMO - Dana Driver',
      text: 'Customer asked to move delivery to Friday',
      status: 'unknown',
    })

    expect(createMemo).toHaveBeenCalledTimes(1)
    const [orderArg, input] = createMemo.mock.calls[0]!
    expect(orderArg).toBe(ORDER)
    const row = await db.driverMemo.findFirstOrThrow({ where: { tenantId } })
    expect(input).toEqual({
      memoType: 2,
      subject: 'DRIVER MEMO - Dana Driver',
      text: 'Customer asked to move delivery to Friday',
      personCode: 22,
      idempotencyKey: `drvmemo:${row.id}`,
    })
    expect(row).toMatchObject({ status: 'sent', personCode: 22, legacyMemoId: memoSeq })
  })

  it('names a local driver from crews (their id is crews.employee_id, not a salesman code)', async () => {
    const localId = (
      await db.tenantUser.create({
        data: {
          tenantId,
          email: 'local@memos.test',
          roleNames: ['driver'],
          status: 'ACTIVE',
          localDriverEmployeeId: 512,
        },
      })
    ).id
    const res = await post({}, { as: localId })
    expect(res.status).toBe(201)
    expect(res.body.data.subject).toBe('DRIVER MEMO - Lou Local')
    const crewsCall = sqlMock.mock.calls.find(([, sql]) => String(sql).includes('FROM crews'))
    expect(crewsCall?.[2]).toEqual({ params: [{ name: 'id', value: 512 }] })
  })

  it('resolves cs to sales.coordinator_id', async () => {
    await post({ recipient: 'cs', memoType: 4 })
    expect(createMemo.mock.calls[0]![1]).toMatchObject({ personCode: 11 })
  })

  it('refuses a recipient the order has nobody in (finance here), without calling the site', async () => {
    const res = await post({ recipient: 'finance' })
    expect(res.status).toBe(422)
    expect(res.body.code).toBe('RECIPIENT_NOT_ASSIGNED')
    expect(createMemo).not.toHaveBeenCalled()
    expect(await db.driverMemo.count({ where: { tenantId } })).toBe(0)
  })

  it('refuses a memo type the site does not list', async () => {
    const res = await post({ memoType: 7 })
    expect(res.status).toBe(422)
    expect(res.body.code).toBe('INVALID_MEMO_TYPE')
    expect(createMemo).not.toHaveBeenCalled()
  })

  it("refuses 'rejected' before the site sees it", async () => {
    const res = await post({ text: 'Estimate was REJECTED by the shipper' })
    expect(res.status).toBe(422)
    expect(res.body.code).toBe('MEMO_TEXT_TRIGGERS_REJECTION')
    expect(createMemo).not.toHaveBeenCalled()
  })

  it('refuses empty text', async () => {
    const res = await post({ text: '   ' })
    expect(res.body.code).toBe('MEMO_TEXT_EMPTY')
  })

  it('a client never picks the person: personCode in the body is refused', async () => {
    const res = await post({ personCode: 999 })
    expect(res.status).toBe(400)
    expect(createMemo).not.toHaveBeenCalled()
  })

  it('a retried send returns the same memo; MoveManager is asked once', async () => {
    const clientKey = newKey()
    const first = await post({ clientKey })
    const again = await post({ clientKey })
    expect(first.status).toBe(201)
    expect(again.status).toBe(200)
    expect(again.body.data.id).toBe(first.body.data.id)
    expect(createMemo).toHaveBeenCalledTimes(1)
  })

  it('a send that could not reach the site stays pending and resumes with the same idempotency key', async () => {
    const clientKey = newKey()
    createMemo.mockRejectedValueOnce(new PegiiApiError('PEGII_API_TUNNEL_ERROR', 'tunnel down'))
    const first = await post({ clientKey })
    expect(first.status).toBe(502)
    expect(first.body.code).toBe('MEMO_SEND_FAILED')
    const pending = await db.driverMemo.findFirstOrThrow({ where: { tenantId } })
    expect(pending.status).toBe('pending')

    const retry = await post({ clientKey })
    expect(retry.status).toBe(201)
    expect(createMemo).toHaveBeenCalledTimes(2)
    expect(createMemo.mock.calls[1]![1].idempotencyKey).toBe(`drvmemo:${pending.id}`)
    expect(await db.driverMemo.count({ where: { tenantId } })).toBe(1)
  })

  it('a site refusal is final for that key and readable', async () => {
    const clientKey = newKey()
    createMemo.mockRejectedValueOnce(
      new PegiiApiError('PEGII_API_HTTP_ERROR', 'bad person', 400, 'UNKNOWN_PERSON'),
    )
    const first = await post({ clientKey })
    expect(first.status).toBe(422)
    expect(first.body.code).toBe('RECIPIENT_NOT_IN_MOVEMANAGER')
    const again = await post({ clientKey })
    expect(again.body.code).toBe('RECIPIENT_NOT_IN_MOVEMANAGER')
    expect(createMemo).toHaveBeenCalledTimes(1)
    expect((await db.driverMemo.findFirstOrThrow({ where: { tenantId } })).status).toBe('failed')
  })

  it('a reused key with a different memo is a conflict', async () => {
    const clientKey = newKey()
    await post({ clientKey })
    const res = await post({ clientKey, text: 'something else' })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('CLIENT_KEY_REUSED')
  })

  it('lists drivers’ memos newest first with MoveManager’s acknowledged state', async () => {
    const a = await post({ text: 'first' })
    const b = await post({ text: 'second', recipient: 'cs', memoType: 4 }, { as: otherDriverId })
    const c = await post({ text: 'third' })
    legacyMemos.set(memoSeq - 2, 'Y') // a acknowledged
    legacyMemos.delete(memoSeq - 1) // b deleted in MoveManager

    const res = await get()
    expect(res.status).toBe(200)
    expect(res.body.data.memos.map((m) => [m.id, m.status])).toEqual([
      [c.body.data.id, 'sent'],
      [b.body.data.id, 'deleted'],
      [a.body.data.id, 'acknowledged'],
    ])
    expect(res.body.data.recipients).toEqual([
      { role: 'ops', label: 'Ops coordinator', name: 'Olive Ops', assigned: true },
      { role: 'cs', label: 'Customer service coordinator', name: 'Casey Service', assigned: true },
      { role: 'finance', label: 'Finance coordinator', name: null, assigned: false },
    ])
    expect(res.body.data.memoTypes.map((t) => t.code)).toEqual([1, 2, 4])
    expect(res.body.data.canSend).toBe(true)
  })

  it('hides failed memos, and other drivers’ unfinished ones', async () => {
    createMemo.mockRejectedValueOnce(new PegiiApiError('PEGII_API_HTTP_ERROR', 'no', 400, 'X'))
    await post({ text: 'refused' })
    createMemo.mockRejectedValueOnce(new PegiiApiError('PEGII_API_TUNNEL_ERROR', 'down'))
    await post({ text: 'pending, other driver' }, { as: otherDriverId })
    createMemo.mockRejectedValueOnce(new PegiiApiError('PEGII_API_TUNNEL_ERROR', 'down'))
    await post({ text: 'pending, mine' })

    const res = await get()
    expect(res.body.data.memos.map((m) => [m.text, m.status])).toEqual([
      ['pending, mine', 'sending'],
    ])
  })

  it('stops listing an abandoned pending send after 10 minutes', async () => {
    createMemo.mockRejectedValueOnce(new PegiiApiError('PEGII_API_TUNNEL_ERROR', 'down'))
    await post({ text: 'abandoned' })
    expect((await get()).body.data.memos).toHaveLength(1)
    await db.driverMemo.updateMany({
      where: { tenantId },
      data: { createdAt: new Date(Date.now() - 11 * 60 * 1000) },
    })
    expect((await get()).body.data.memos).toHaveLength(0)
  })

  it('still lists memos when MoveManager status can’t be read', async () => {
    await post()
    routeSql({ statusReadFails: true })
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.body.data.memos[0]!.status).toBe('unknown')
  })

  it('reads but cannot send when the site lacks pegii.memos.v1', async () => {
    versionMock.mockResolvedValue({ version: 'old', capabilities: [] })
    const list = await get()
    expect(list.body.data.canSend).toBe(false)
    expect(list.body.data.memoTypes).toEqual([])
    const res = await post()
    expect(res.status).toBe(503)
    expect(res.body.code).toBe('MEMOS_NOT_AVAILABLE')
  })

  it('is off unless the tenant opted in', async () => {
    await setSettings({ driverMemos: false })
    expect((await get()).body.code).toBe('DRIVER_MEMOS_DISABLED')
    expect((await post()).status).toBe(403)
  })

  it('refuses a shipment that isn’t the driver’s', async () => {
    routeSql({ owned: false })
    const res = await get()
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('NOT_YOUR_SHIPMENT')
    expect((await post()).body.code).toBe('NOT_YOUR_SHIPMENT')
  })
})
