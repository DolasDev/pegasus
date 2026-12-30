// GET /driver/pay-detail — whose pay it is, every refusal, and what is sent.
// The pegII gateway is faked at the module seam.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type { AppEnv } from '../types'
import { PegiiApiError } from '../lib/pegii-api-error'

const { resolveDriverGateway, getPayDetail, resolvePegiiCaller, logError } = vi.hoisted(() => ({
  resolveDriverGateway: vi.fn(),
  getPayDetail: vi.fn(),
  resolvePegiiCaller: vi.fn(),
  logError: vi.fn(),
}))

vi.mock('../gateways/driver-gateway.factory', () => ({ resolveDriverGateway }))
vi.mock('../lib/pegii-request-context', () => ({ resolvePegiiCaller }))
vi.mock('../lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: logError },
}))

import { meHandler } from './me'

const DETAIL = {
  asOf: '2026-10-15',
  pending: { total: 0, items: [] },
  activity: {
    year: 2026,
    month: 10,
    settlementsTotal: 0,
    deductionsTotal: 60,
    settlements: [],
    deductions: [{ id: 2, date: '2026-10-05', type: 'tolls', orderNumber: null, amount: 60 }],
  },
}

const tenantUserFind = vi.fn()
const tenantFind = vi.fn()

function request(path = '/driver/pay-detail', userId: string | null = 'user-1') {
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('tenantId', 'tenant-1')
    c.set('correlationId', 'corr-1')
    if (userId) c.set('userId', userId)
    c.set('db', {
      tenantUser: { findUnique: tenantUserFind },
      tenant: { findUniqueOrThrow: tenantFind },
    } as unknown as PrismaClient)
    await next()
  })
  app.route('/', meHandler)
  return app.request(path)
}

beforeEach(() => {
  vi.clearAllMocks()
  tenantUserFind.mockResolvedValue({ longhaulDriverId: 4766 })
  tenantFind.mockResolvedValue({ appSettings: { operations: { driverPayDetail: true } } })
  getPayDetail.mockResolvedValue(DETAIL)
  resolveDriverGateway.mockResolvedValue({ getPayDetail })
})

describe('GET /driver/pay-detail', () => {
  it("returns the caller's own pay detail; the query string cannot name a driver", async () => {
    const res = await request('/driver/pay-detail?driverId=999')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: DETAIL })
    expect(tenantUserFind).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      select: { longhaulDriverId: true },
    })
    expect(getPayDetail).toHaveBeenCalledWith(4766)
  })

  it("asks the site as the request's own pegII caller", async () => {
    const caller = { tenantId: 'tenant-1', correlationId: 'corr-1' }
    resolvePegiiCaller.mockResolvedValue(caller)
    let resolved: unknown
    resolveDriverGateway.mockImplementation(
      async (_db: unknown, _tenant: string, callerOf: () => Promise<unknown>) => {
        resolved = await callerOf()
        return { getPayDetail }
      },
    )
    await request()
    expect(resolved).toBe(caller)
  })

  it.each([
    ['a login with no driver', 'user-1', { longhaulDriverId: null }],
    ['a deleted login', 'user-1', null],
    ['a service principal', null, undefined],
  ])('404 DRIVER_NOT_LINKED for %s', async (_name, userId, user) => {
    tenantUserFind.mockResolvedValue(user)
    const res = await request(undefined, userId)
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ code: 'DRIVER_NOT_LINKED', correlationId: 'corr-1' })
    expect(resolveDriverGateway).not.toHaveBeenCalled()
  })

  it.each([[{}], [{ operations: { driverPayDetail: false } }]])(
    '403 DRIVER_PAY_DETAIL_DISABLED unless the tenant opted in (%j), without asking the site',
    async (appSettings) => {
      tenantFind.mockResolvedValue({ appSettings })
      const res = await request()
      expect(res.status).toBe(403)
      expect(await res.json()).toMatchObject({ code: 'DRIVER_PAY_DETAIL_DISABLED' })
      expect(resolveDriverGateway).not.toHaveBeenCalled()
    },
  )

  it.each([
    'PEGII_API_CAPABILITY_MISSING',
    'PEGII_API_TUNNEL_ERROR',
    'PEGII_API_BAD_ENVELOPE',
  ] as const)('503 when the site fails with %s, without its message', async (code) => {
    getPayDetail.mockRejectedValue(new PegiiApiError(code, 'https://10.200.7.1:8443 said no'))
    const res = await request()
    expect(res.status).toBe(503)
    const text = await res.text()
    expect(JSON.parse(text)).toMatchObject({ code: 'PAY_DETAIL_NOT_AVAILABLE' })
    expect(text).not.toContain('10.200.7.1')
    expect(logError).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ code, correlationId: 'corr-1' }),
    )
  })

  it('503 when the tenant has no site at all', async () => {
    resolveDriverGateway.mockRejectedValue(new PegiiApiError('PEGII_API_NOT_CONFIGURED', 'none'))
    expect((await request()).status).toBe(503)
  })

  it('500, without the reason, when the settings cannot be read', async () => {
    tenantFind.mockRejectedValue(new Error('db password leaked'))
    const res = await request()
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('leaked')
    expect(resolveDriverGateway).not.toHaveBeenCalled()
  })
})
