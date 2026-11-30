// ---------------------------------------------------------------------------
// Unit tests for /api/v1/driver-ratings.
//
// dualAuthMiddleware is stubbed to inject the AppEnv context; requirePermission
// is NOT mocked — real Cedar RBAC runs, so these also verify the grants. The
// SQL is asserted by shape only: its NULL, per-driver status and locking
// behavior was checked against a real SQL Server (see the plan).
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type { AppEnv } from '../types'
import { registerTestErrorHandler } from '../test-helpers'
import { _clearAuthzCache } from '../lib/authz'
import type * as MssqlClient from '../lib/mssql-executor-client'

vi.mock('../middleware/dual-auth', () => ({
  dualAuthMiddleware: vi.fn(async (_c, next) => {
    await next()
  }),
}))
vi.mock('../lib/mssql-executor-client', async (orig) => ({
  ...(await orig<typeof MssqlClient>()),
  executeSql: vi.fn(),
}))

import { driverRatingsHandler } from './driver-ratings'
import { dualAuthMiddleware } from '../middleware/dual-auth'
import { executeSql, MssqlExecError } from '../lib/mssql-executor-client'

const executeSqlMock = executeSql as unknown as Mock
const findTenant = vi.fn()
const json = (res: Response) => res.json() as Promise<Record<string, unknown>>

function buildApp(roleNames: readonly string[] = ['integrations']) {
  vi.mocked(dualAuthMiddleware).mockImplementation(async (c, next) => {
    c.set('tenantId', 'tenant-1')
    c.set('correlationId', 'corr-1')
    c.set('principal', { sub: 'svc-1', tenantId: 'tenant-1', roleNames: [...roleNames] })
    c.set('idToken', undefined)
    c.set('policyStoreId', undefined)
    c.set('db', { tenant: { findUnique: findTenant } } as unknown as PrismaClient)
    c.set('userId', 'svc-1')
    await next()
  })
  const app = new Hono<AppEnv>()
  registerTestErrorHandler(app)
  app.route('/driver-ratings', driverRatingsHandler)
  return app
}

const put = (body: unknown, roles?: readonly string[]) =>
  buildApp(roles).request('/driver-ratings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

/** Call 0 is the schema-ensure; call 1 is the read or write. */
function sqlAnswers(rows: unknown[]) {
  executeSqlMock
    .mockResolvedValueOnce({ recordset: [], recordsets: [], rowsAffected: [] })
    .mockResolvedValueOnce({ recordset: rows, recordsets: [rows], rowsAffected: [] })
}

beforeEach(() => {
  vi.clearAllMocks()
  executeSqlMock.mockReset()
  _clearAuthzCache()
  findTenant.mockResolvedValue({ mssqlConnectionString: 'Server=a,1433' })
})

describe('PUT /driver-ratings', () => {
  it('returns a status per driver in request order, with counts', async () => {
    sqlAnswers([
      { driver_id: 81, status: 'unknown_driver' },
      { driver_id: 75, status: 'updated' },
      { driver_id: 76, status: 'unchanged' },
    ])
    const res = await put({
      ratings: [
        { driverId: 75, rating: 4.75 },
        { driverId: 81, rating: 3 },
        { driverId: 76, rating: null },
      ],
    })
    expect(res.status).toBe(200)
    expect(await json(res)).toEqual({
      data: {
        updated: 1,
        unchanged: 1,
        unknownDriver: 1,
        results: [
          { driverId: 75, status: 'updated' },
          { driverId: 81, status: 'unknown_driver' },
          { driverId: 76, status: 'unchanged' },
        ],
      },
    })
  })

  it('ensures the schema in its own batch, then binds every value as a parameter', async () => {
    sqlAnswers([{ driver_id: 75, status: 'updated' }])
    await put({ ratings: [{ driverId: 75, rating: 4.75 }] })
    expect(executeSqlMock).toHaveBeenCalledTimes(2)
    expect(executeSqlMock.mock.calls[0]![1]).toContain('CREATE TABLE DriverConfirmedAvailability')
    const [conn, sql, opts] = executeSqlMock.mock.calls[1]!
    expect(conn).toBe('Server=a,1433')
    expect(opts.params).toEqual([
      { name: 'd0', value: 75 },
      { name: 'r0', value: 4.75 },
    ])
    expect(sql).not.toContain('4.75')
  })

  it('writes no planner-owned column', async () => {
    sqlAnswers([{ driver_id: 75, status: 'updated' }])
    await put({ ratings: [{ driverId: 75, rating: 4 }] })
    const sql = executeSqlMock.mock.calls[1]![1] as string
    for (const column of [
      'confirmed_date',
      'confirmed_location',
      'notes',
      'canada',
      'california',
      'equipment',
      'home_city',
      'home_state',
      'wgs',
    ]) {
      expect(sql).not.toContain(column)
    }
  })

  it('accepts the maximum batch of 200', async () => {
    const ratings = Array.from({ length: 200 }, (_, i) => ({ driverId: i + 1, rating: 5 }))
    sqlAnswers(ratings.map((r) => ({ driver_id: r.driverId, status: 'unchanged' })))
    const res = await put({ ratings })
    expect(res.status).toBe(200)
    expect(executeSqlMock.mock.calls[1]![2].params).toHaveLength(400)
  })

  it.each([
    ['an empty batch', { ratings: [] }],
    ['no ratings', {}],
    [
      'more than 200',
      { ratings: Array.from({ length: 201 }, (_, i) => ({ driverId: i + 1, rating: 5 })) },
    ],
    ['a duplicate driver', { ratings: [1, 1].map((driverId) => ({ driverId, rating: 5 })) }],
    ['driver 0 (the placeholder)', { ratings: [{ driverId: 0, rating: 5 }] }],
    ['a negative driver', { ratings: [{ driverId: -1, rating: 5 }] }],
    ['a driver id past int32', { ratings: [{ driverId: 2147483648, rating: 5 }] }],
    ['a string driver id', { ratings: [{ driverId: '75', rating: 5 }] }],
    ['a missing rating', { ratings: [{ driverId: 75 }] }],
    ['a rating above 5', { ratings: [{ driverId: 75, rating: 5.01 }] }],
    ['a rating below 0', { ratings: [{ driverId: 75, rating: -0.01 }] }],
    ['three decimals', { ratings: [{ driverId: 75, rating: 4.567 }] }],
    ['an unknown item field', { ratings: [{ driverId: 75, rating: 4, notes: 'x' }] }],
    ['an unknown body field', { ratings: [{ driverId: 75, rating: 4 }], source: 'x' }],
  ])('400s %s and writes nothing', async (_name, body) => {
    const res = await put(body)
    expect(res.status).toBe(400)
    expect((await json(res))['code']).toBe('VALIDATION_ERROR')
    expect(executeSqlMock).not.toHaveBeenCalled()
  })

  it('422s when the tenant has no legacy database', async () => {
    findTenant.mockResolvedValue({ mssqlConnectionString: null })
    const res = await put({ ratings: [{ driverId: 75, rating: 4 }] })
    expect(res.status).toBe(422)
    expect((await json(res))['code']).toBe('MSSQL_NOT_CONFIGURED')
  })

  it('503s without leaking the database error', async () => {
    executeSqlMock.mockRejectedValue(
      new MssqlExecError('EXECUTOR_QUERY_ERROR', 'Login failed for user sa'),
    )
    const res = await put({ ratings: [{ driverId: 75, rating: 4 }] })
    expect(res.status).toBe(503)
    const body = await json(res)
    expect(body['code']).toBe('MSSQL_UNAVAILABLE')
    expect(JSON.stringify(body)).not.toContain('Login failed')
  })

  it('fails loudly when the database does not answer for a driver', async () => {
    sqlAnswers([])
    const res = await put({ ratings: [{ driverId: 75, rating: 4 }] })
    expect(res.status).toBe(500)
  })

  it.each(['integrations', 'workflow_runtime', 'tenant_admin'])('allows %s', async (role) => {
    sqlAnswers([{ driver_id: 75, status: 'updated' }])
    expect((await put({ ratings: [{ driverId: 75, rating: 4 }] }, [role])).status).toBe(200)
  })

  it.each(['driver', 'viewer', 'workflow_developer', 'long_distance_dispatch'])(
    'refuses %s',
    async (role) => {
      expect((await put({ ratings: [{ driverId: 75, rating: 4 }] }, [role])).status).toBe(403)
      expect(executeSqlMock).not.toHaveBeenCalled()
    },
  )
})

describe('GET /driver-ratings', () => {
  it('lists drivers with their rating', async () => {
    sqlAnswers([
      { driver_id: 75, driver_name: 'DOE, JANE', agent_code: '3201', rating: 4.7 },
      { driver_id: 76, driver_name: 'ROE, RON', agent_code: null, rating: null },
    ])
    const res = await buildApp().request('/driver-ratings')
    expect(res.status).toBe(200)
    expect(await json(res)).toEqual({
      data: [
        { driverId: 75, driverName: 'DOE, JANE', agentCode: '3201', rating: 4.7 },
        { driverId: 76, driverName: 'ROE, RON', agentCode: null, rating: null },
      ],
      meta: { count: 2 },
    })
  })

  it('503s on a database failure rather than reporting every driver unrated', async () => {
    executeSqlMock.mockRejectedValue(new MssqlExecError('EXECUTOR_INVOKE_TIMEOUT', 'slow'))
    expect((await buildApp().request('/driver-ratings')).status).toBe(503)
  })

  it.each(['driver', 'viewer'])('refuses %s', async (role) => {
    expect((await buildApp([role]).request('/driver-ratings')).status).toBe(403)
  })
})
