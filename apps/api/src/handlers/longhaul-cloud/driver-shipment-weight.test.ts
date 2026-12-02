// ---------------------------------------------------------------------------
// Unit tests for the driver actual-weight write (mobile driver app). The
// request-scoped Prisma client, executeSql and recomputeTripSummaryCloud are mocked.
// ---------------------------------------------------------------------------

import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest'
import { checkEventPayload } from '../../lib/event-catalog'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type { AppEnv } from '../../types'
import { registerTestErrorHandler } from '../../test-helpers'
import type * as MssqlClient from '../../lib/mssql-executor-client'

vi.mock('../../lib/longhaul-cloud-trip-summary', () => ({ recomputeTripSummaryCloud: vi.fn() }))
vi.mock('../../lib/mssql-executor-client', async (orig) => ({
  ...(await orig<typeof MssqlClient>()),
  executeSql: vi.fn(),
}))

import { driverShipmentWeightHandler, MAX_ACTUAL_WEIGHT } from './driver-shipment-weight'
import { executeSql } from '../../lib/mssql-executor-client'
import { recomputeTripSummaryCloud } from '../../lib/longhaul-cloud-trip-summary'

const executeSqlMock = executeSql as unknown as Mock
const recomputeMock = recomputeTripSummaryCloud as unknown as Mock
const tenantFind = vi.fn()
const tenantUserFind = vi.fn()
const eventCreate = vi.fn()

const rs = (rows: unknown[]) => ({ recordset: rows, recordsets: [rows], rowsAffected: [] })

const isOwnership = (sql: string) =>
  sql.includes('SELECT TOP (1) v_longhaul_shipments_v2.order_num')
const isUpdate = (sql: string) => sql.includes('UPDATE sales')

/** Route every executeSql call by statement so tests don't depend on ordering. */
function routeSql(opts: { owned?: boolean; previous?: number | null; rows?: number } = {}) {
  const { owned = true, previous = null, rows = 1 } = opts
  executeSqlMock.mockImplementation(async (_cs: string, sql: string) => {
    if (isOwnership(sql)) return rs(owned ? [{ order_num: 1234 }] : [])
    if (isUpdate(sql)) return rs([{ previous_weight: previous, updated_rows: rows }])
    if (sql.includes('SELECT DISTINCT TripMaster_id'))
      return rs([{ TripMaster_id: 100 }, { TripMaster_id: 101 }])
    throw new Error(`unexpected SQL: ${sql}`)
  })
}

const call = (match: (sql: string) => boolean) =>
  executeSqlMock.mock.calls.find(([, sql]) => match(String(sql)))

function patch(body: unknown, opts: { orderNum?: string; userId?: string | null } = {}) {
  const { orderNum = '1234', userId = 'user-1' } = opts
  const app = new Hono<AppEnv>()
  registerTestErrorHandler(app)
  app.use('*', async (c, next) => {
    c.set('tenantId', 'tenant-1')
    c.set('correlationId', 'corr-1')
    if (userId) c.set('userId', userId)
    c.set('db', {
      tenant: { findUnique: tenantFind },
      tenantUser: { findUnique: tenantUserFind },
      domainEvent: { create: eventCreate },
    } as unknown as PrismaClient)
    await next()
  })
  app.patch('/onprem/longhaul/driver/shipments/:orderNum/weight', driverShipmentWeightHandler)
  return app.request(`/onprem/longhaul/driver/shipments/${orderNum}/weight`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function expectError(res: Response, status: number, code: string) {
  expect(res.status).toBe(status)
  expect(await res.json()).toMatchObject({ code })
}

beforeEach(() => {
  vi.resetAllMocks()
  tenantFind.mockResolvedValue({
    mssqlConnectionString: 'Server=a,1433',
    appSettings: { operations: { driverWeightEntry: true } },
  })
  tenantUserFind.mockResolvedValue({ longhaulDriverId: 42, localDriverEmployeeId: null })
  eventCreate.mockResolvedValue({})
  recomputeMock.mockResolvedValue(1)
  routeSql()
})

describe('PATCH /driver/shipments/:orderNum/weight', () => {
  it('updates sales.weight alone, emits the event and recomputes the order trips', async () => {
    routeSql({ previous: 8000 })
    const res = await patch({ weight: 8420 })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      data: { orderNum: 1234, weight: 8420, previousWeight: 8000 },
    })

    const [, sql, opts] = call(isUpdate)!
    expect(sql).toContain('SET @previous = weight, weight = @weight WHERE order_num = @orderNum')
    // `sales` has enabled triggers (no OUTPUT), and a driver never creates an order.
    expect(sql).not.toMatch(/\bOUTPUT\b/)
    expect(sql).not.toContain('INSERT')
    expect(opts.params).toEqual([
      { name: 'weight', value: 8420 },
      { name: 'orderNum', value: 1234 },
    ])

    expect(eventCreate).toHaveBeenCalledTimes(1)
    expect(eventCreate).toHaveBeenCalledWith({
      data: {
        tenantId: 'tenant-1',
        eventType: 'shipment.actual_weight_entered',
        payload: {
          orderNum: 1234,
          weight: 8420,
          previousWeight: 8000,
          driverId: 42,
          localDriverEmployeeId: null,
        },
      },
    })
    expect(
      checkEventPayload(
        'shipment.actual_weight_entered',
        eventCreate.mock.calls[0]![0].data.payload,
      ),
    ).toEqual({ ok: true })
    expect(recomputeMock.mock.calls).toEqual([
      ['Server=a,1433', 100],
      ['Server=a,1433', 101],
    ])
  })

  it('still emits when the weight is unchanged, so a retry cannot lose the event', async () => {
    routeSql({ previous: 8420 })
    expect((await patch({ weight: 8420 })).status).toBe(200)
    expect(eventCreate).toHaveBeenCalledTimes(1)
  })

  it.each([0, null])('reports a legacy %s as no previous weight', async (previous) => {
    routeSql({ previous })
    const res = await patch({ weight: 8420 })
    expect(await res.json()).toMatchObject({ data: { previousWeight: null } })
    expect(eventCreate.mock.calls[0]![0].data.payload.previousWeight).toBeNull()
  })

  it('answers 500 when the emit fails, so the driver retries', async () => {
    eventCreate.mockRejectedValue(new Error('pg down'))
    await expectError(await patch({ weight: 8420 }), 500, 'INTERNAL_ERROR')
    expect(recomputeMock).not.toHaveBeenCalled()
  })

  it('a failed trip recompute does not fail the save', async () => {
    recomputeMock.mockRejectedValue(new Error('timeout'))
    expect((await patch({ weight: 8420 })).status).toBe(200)
    expect(eventCreate).toHaveBeenCalledTimes(1)
  })

  it('emits nothing when the weight write fails', async () => {
    executeSqlMock.mockImplementation(async (_cs: string, sql: string) => {
      if (isOwnership(sql)) return rs([{ order_num: 1234 }])
      throw new Error('legacy down')
    })
    await expectError(await patch({ weight: 8420 }), 500, 'INTERNAL_ERROR')
    expect(eventCreate).not.toHaveBeenCalled()
  })

  it('404s and emits nothing when there is no sales row', async () => {
    routeSql({ rows: 0 })
    await expectError(await patch({ weight: 8420 }), 404, 'NOT_FOUND')
    expect(eventCreate).not.toHaveBeenCalled()
  })

  it("403s on an order that is not the driver's, writing nothing", async () => {
    routeSql({ owned: false })
    await expectError(await patch({ weight: 8420 }), 403, 'NOT_YOUR_SHIPMENT')
    expect(call(isUpdate)).toBeUndefined()
    expect(eventCreate).not.toHaveBeenCalled()
  })

  it('checks a longhaul driver on activities and order assignment, never local jobs', async () => {
    await patch({ weight: 8420 })
    const [, sql, opts] = call(isOwnership)!
    expect(sql).toContain('t.driver_id = @scopeDriverId')
    expect(sql).toContain('v_longhaul_shipments_v2.driver_id = @scopeDriverId')
    expect(sql).not.toContain('@scopeLocalDriverId')
    expect(opts.params).toEqual([
      { name: 'orderNum', value: 1234 },
      { name: 'scopeDriverId', value: 42 },
    ])
  })

  it('lets a local-only driver enter a weight on their job, keyed by the crew id alone', async () => {
    tenantUserFind.mockResolvedValue({ longhaulDriverId: 0, localDriverEmployeeId: 3097 })
    expect((await patch({ weight: 8420 })).status).toBe(200)
    const [, sql, opts] = call(isOwnership)!
    expect(sql).toContain('j.driver_id1 = @scopeLocalDriverId')
    expect(sql).not.toContain('@scopeDriverId')
    expect(opts.params).toContainEqual({ name: 'scopeLocalDriverId', value: 3097 })
    expect(eventCreate.mock.calls[0]![0].data.payload).toMatchObject({
      driverId: null,
      localDriverEmployeeId: 3097,
    })
  })

  it.each([
    ['unmapped', { longhaulDriverId: null, localDriverEmployeeId: null }],
    ['the placeholder driver 0', { longhaulDriverId: 0, localDriverEmployeeId: 0 }],
    ['missing', null],
  ])('403s a login that is %s', async (_label, user) => {
    tenantUserFind.mockResolvedValue(user)
    await expectError(await patch({ weight: 8420 }), 403, 'DRIVER_NOT_MAPPED')
    expect(executeSqlMock).not.toHaveBeenCalled()
  })

  it('403s a caller with no user id', async () => {
    await expectError(await patch({ weight: 8420 }, { userId: null }), 403, 'DRIVER_NOT_MAPPED')
  })

  it.each([
    ['unset', {}],
    ['false', { operations: { driverWeightEntry: false } }],
    ['only ETAs on', { operations: { driverEtaSubmission: true } }],
  ])('403s before any legacy SQL when the opt-in is %s', async (_label, appSettings) => {
    tenantFind.mockResolvedValue({ mssqlConnectionString: 'Server=a,1433', appSettings })
    await expectError(await patch({ weight: 8420 }), 403, 'DRIVER_WEIGHT_DISABLED')
    expect(executeSqlMock).not.toHaveBeenCalled()
  })

  it('422s when the tenant has no legacy database', async () => {
    tenantFind.mockResolvedValue({
      mssqlConnectionString: null,
      appSettings: { operations: { driverWeightEntry: true } },
    })
    await expectError(await patch({ weight: 8420 }), 422, 'MSSQL_NOT_CONFIGURED')
  })

  it.each([
    { weight: 0 },
    { weight: -5 },
    { weight: 12.5 },
    { weight: '8420' },
    { weight: null },
    { weight: MAX_ACTUAL_WEIGHT + 1 },
    { weight: 8420, lng_dis_comments: 'x' },
    {},
  ])('400s on body %j', async (body) => {
    await expectError(await patch(body), 400, 'VALIDATION_ERROR')
    expect(executeSqlMock).not.toHaveBeenCalled()
  })

  it.each(['abc', '0', '12x', '99999999999'])('400s on order number %s', async (orderNum) => {
    await expectError(await patch({ weight: 8420 }, { orderNum }), 400, 'VALIDATION_ERROR')
    expect(executeSqlMock).not.toHaveBeenCalled()
  })
})
