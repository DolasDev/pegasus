import { describe, it, expect, beforeEach, vi } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type * as MssqlClient from '../../lib/mssql-executor-client'

vi.mock('../../lib/mssql-executor-client', async (orig) => ({
  ...(await orig<typeof MssqlClient>()),
  executeSql: vi.fn(),
}))
vi.mock('../../gateways/order-services-gateway.factory', () => ({
  resolveOrderServicesGateway: vi.fn(),
}))
vi.mock('../../lib/pegii-request-context', () => ({ buildPegiiCaller: vi.fn() }))
vi.mock('../../lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import type { AppEnv } from '../../types'
import { executeSql } from '../../lib/mssql-executor-client'
import { resolveOrderServicesGateway } from '../../gateways/order-services-gateway.factory'
import { buildPegiiCaller } from '../../lib/pegii-request-context'
import { PegiiApiError } from '../../lib/pegii-api-error'
import { getDriverShipmentApprovalsHandler } from './driver-shipment-approvals'

const sql = vi.mocked(executeSql)
const resolveGateway = vi.mocked(resolveOrderServicesGateway)
const getOrderServices = vi.fn()

let user: Record<string, unknown> | null
let tenant: Record<string, unknown>

const owned = (rows: unknown[]) =>
  sql.mockResolvedValue({ recordset: rows, recordsets: [rows], rowsAffected: [] } as never)

async function get(orderNum = '6160') {
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('tenantId', 't1')
    c.set('userId', 'u1')
    c.set('correlationId', 'corr')
    c.set('db', {
      tenantUser: { findUnique: async () => user },
      tenant: { findUnique: async () => tenant, findUniqueOrThrow: async () => tenant },
    } as unknown as PrismaClient)
    await next()
  })
  app.get('/s/:orderNum/approvals', getDriverShipmentApprovalsHandler)
  const res = await app.request(`/s/${orderNum}/approvals`)
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

beforeEach(() => {
  vi.clearAllMocks()
  user = { email: 'd@x.test', longhaulDriverId: 42, localDriverEmployeeId: null }
  tenant = {
    appSettings: { operations: { driverApprovals: true } },
    mssqlConnectionString: 'Server=fake',
  }
  owned([{ order_num: 6160 }])
  getOrderServices.mockResolvedValue({
    orderNumber: 6160,
    services: [],
    thirdPartyOrders: [],
    crates: [
      {
        id: 7,
        item: 'MIRROR',
        quantity: 1,
        estimated: null,
        actual: null,
        room: null,
        material: null,
        built: false,
        isCod: false,
      },
    ],
  })
  resolveGateway.mockImplementation(async (_db, _tenant, callerOf) => {
    await callerOf()
    return { getOrderServices }
  })
})

describe('GET driver/shipments/:orderNum/approvals', () => {
  it('answers the grouped approvals, asking the site as the driver', async () => {
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(body['data']).toMatchObject({
      orderNum: 6160,
      accessorials: [],
      thirdParty: [],
      otherCrates: [{ id: 7, item: 'Mirror', itemSize: null }],
    })
    expect(getOrderServices).toHaveBeenCalledWith(6160)
    expect(buildPegiiCaller).toHaveBeenCalledWith(expect.anything(), {
      tenantId: 't1',
      tenantUserId: 'u1',
      correlationId: 'corr',
    })
  })

  it.each([
    ['a bad order number', () => undefined, 'abc', 400, 'VALIDATION_ERROR'],
    [
      'a login with no driver',
      () => (user = { ...user, longhaulDriverId: null }),
      '6160',
      403,
      'DRIVER_NOT_MAPPED',
    ],
    [
      'a tenant that did not opt in',
      () => (tenant = { ...tenant, appSettings: {} }),
      '6160',
      403,
      'DRIVER_APPROVALS_DISABLED',
    ],
    ['someone else’s shipment', () => owned([]), '6160', 403, 'NOT_YOUR_SHIPMENT'],
  ])('refuses %s without asking the site', async (_l, arrange, orderNum, status, code) => {
    arrange()
    const res = await get(orderNum)
    expect(res.status).toBe(status)
    expect(res.body['code']).toBe(code)
    expect(resolveGateway).not.toHaveBeenCalled()
  })

  it('is 404 when MoveManager has no such order', async () => {
    getOrderServices.mockResolvedValue(null)
    expect(await get()).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } })
  })

  it.each(['PEGII_API_CAPABILITY_MISSING', 'PEGII_API_TUNNEL_ERROR'] as const)(
    'is 503, with no site detail, on %s',
    async (code) => {
      getOrderServices.mockRejectedValue(new PegiiApiError(code, 'secret host 10.0.0.1'))
      const res = await get()
      expect(res).toMatchObject({ status: 503, body: { code: 'APPROVALS_NOT_AVAILABLE' } })
      expect(JSON.stringify(res.body)).not.toContain('10.0.0.1')
    },
  )

  it('is 500 on anything unexpected', async () => {
    sql.mockRejectedValue(new Error('boom'))
    expect(await get()).toMatchObject({ status: 500, body: { code: 'INTERNAL_ERROR' } })
  })
})
