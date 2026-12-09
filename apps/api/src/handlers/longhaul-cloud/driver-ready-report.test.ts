// ---------------------------------------------------------------------------
// Unit tests for the driver's own ready date/location (mobile driver app):
// GET / PUT / DELETE /me/driver/ready.
// The request-scoped Prisma client and executeSql are mocked; the SQL routing
// below answers each statement by shape so tests don't depend on call order.
// ---------------------------------------------------------------------------

import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type { AppEnv } from '../../types'
import { registerTestErrorHandler } from '../../test-helpers'
import type * as MssqlClient from '../../lib/mssql-executor-client'

vi.mock('../../lib/mssql-executor-client', async (orig) => ({
  ...(await orig<typeof MssqlClient>()),
  executeSql: vi.fn(),
}))

import {
  deleteDriverReadyHandler,
  getDriverReadyHandler,
  putDriverReadyHandler,
} from './driver-ready-report'
import { executeSql } from '../../lib/mssql-executor-client'
import { ENSURE_CONFIRMED_TABLE_SQL } from './driver-confirmed-availability-schema'

const tenantFindMock = vi.fn()
const tenantUserFindMock = vi.fn()
const executeSqlMock = executeSql as unknown as Mock

const DRIVER_ID = 42
const rs = (rows: unknown[]) => ({ recordset: rows, recordsets: [rows], rowsAffected: [] })

interface Legacy {
  planning: Record<string, unknown>[]
  shipments: Record<string, unknown>[]
  confirmed: Record<string, unknown>[]
}

function planningRow(over: Record<string, unknown> = {}) {
  return {
    driver_id: DRIVER_ID,
    driver_name: 'Hauler, Alice',
    agent_code: 'AG1',
    is_local_drv: 'N',
    is_long_dist_drv: 'Y',
    is_shorthaul_driver: 'N',
    trip_id: 10,
    trip_title: 'Trip Ten',
    planned_last_day: null,
    actual_last_day: null,
    destination_geo_name: null,
    ...over,
  }
}

function shipmentRow(over: Record<string, unknown> = {}) {
  return {
    trip_id: 10,
    order_num: 5000,
    activity_id: 200,
    planned_start: '2026-12-08T00:00:00.000Z',
    planned_end: '2026-12-12T00:00:00.000Z',
    estimated_date: '2026-12-11T00:00:00.000Z',
    actual_date: null,
    is_committed: 0,
    is_confirmed: 0,
    city: 'HOUSTON',
    state: 'TX',
    ...over,
  }
}

function routeSql(legacy: Legacy) {
  executeSqlMock.mockImplementation(async (_cs: string, sql: string) => {
    if (sql.includes('FROM v_longhaul_drivers d')) return rs(legacy.planning)
    if (sql.includes("ActivityType_code = 'RDEL'"))
      return { recordset: [], recordsets: [[], legacy.shipments], rowsAffected: [] }
    if (sql.includes('FROM DriverConfirmedAvailability\n')) return rs(legacy.confirmed)
    return { ...rs([]), rowsAffected: [1] }
  })
}

function buildApp(userId: string | undefined = 'user-1') {
  const app = new Hono<AppEnv>()
  registerTestErrorHandler(app)
  app.use('*', async (c, next) => {
    c.set('tenantId', 'tenant-1')
    c.set('correlationId', 'corr-1')
    if (userId) c.set('userId', userId)
    c.set('db', {
      tenant: { findUnique: tenantFindMock },
      tenantUser: { findUnique: tenantUserFindMock },
    } as unknown as PrismaClient)
    await next()
  })
  app.get('/me/driver/ready', getDriverReadyHandler)
  app.put('/me/driver/ready', putDriverReadyHandler)
  app.delete('/me/driver/ready', deleteDriverReadyHandler)
  return app
}

const get = (userId?: string) => buildApp(userId).request('/me/driver/ready')
const put = (body: unknown, userId?: string) =>
  buildApp(userId).request('/me/driver/ready', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
const del = () => buildApp().request('/me/driver/ready', { method: 'DELETE' })

function writeCalls() {
  return executeSqlMock.mock.calls.filter(([, sql]) => String(sql).includes('driver_reported_at ='))
}

/** A date `days` from today, YYYY-MM-DD (UTC). */
function isoDay(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
}

beforeEach(() => {
  vi.clearAllMocks()
  executeSqlMock.mockReset()
  tenantFindMock.mockResolvedValue({
    mssqlConnectionString: 'Server=a,1433',
    appSettings: { operations: { driverReadySubmission: true } },
  })
  tenantUserFindMock.mockResolvedValue({ longhaulDriverId: DRIVER_ID })
  routeSql({ planning: [planningRow()], shipments: [shipmentRow()], confirmed: [] })
})

describe('GET /me/driver/ready', () => {
  it('returns the board’s answer for the caller’s own driver, scoped by bound param', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Record<string, unknown> }
    expect(body.data).toEqual({
      kind: 'estimated',
      date: '2026-12-11',
      state: 'TX',
      city: 'Houston',
      driverReport: null,
      canSubmit: true,
    })
    const planningCall = executeSqlMock.mock.calls.find(([, sql]) =>
      String(sql).includes('FROM v_longhaul_drivers d'),
    )!
    expect(planningCall[1]).toContain('@scopeDriverId')
    expect(planningCall[2]).toEqual({ params: [{ name: 'scopeDriverId', value: DRIVER_ID }] })
  })

  it('shows the ops entry over the driver report, and still returns the report', async () => {
    routeSql({
      planning: [planningRow()],
      shipments: [shipmentRow()],
      confirmed: [
        {
          driver_id: DRIVER_ID,
          confirmed_date: '2026-12-20',
          confirmed_location: 'GA, Atlanta',
          driver_reported_date: '2026-12-18',
          driver_reported_location: 'FL, Miami',
          driver_reported_at: new Date('2026-12-09T15:00:00Z'),
        },
      ],
    })
    const body = (await (await get()).json()) as { data: Record<string, unknown> }
    expect(body.data).toMatchObject({
      kind: 'confirmed',
      date: '2026-12-20',
      state: 'GA',
      city: 'Atlanta',
      driverReport: {
        date: '2026-12-18',
        state: 'FL',
        city: 'Miami',
        reportedAt: '2026-12-09T15:00:00.000Z',
      },
    })
  })

  // confirmed_date is varchar(50). The board parses whatever is stored with
  // new Date(); the app needs YYYY-MM-DD, so a non-ISO value must normalize
  // rather than reach the app as an unreadable string.
  it('normalizes a non-ISO stored date to YYYY-MM-DD, and nulls an unparseable one', async () => {
    routeSql({
      planning: [planningRow()],
      shipments: [],
      confirmed: [{ driver_id: DRIVER_ID, confirmed_date: '7/4/2026', confirmed_location: null }],
    })
    let body = (await (await get()).json()) as { data: Record<string, unknown> }
    expect(body.data).toMatchObject({ kind: 'confirmed', date: '2026-07-04' })

    routeSql({
      planning: [planningRow()],
      shipments: [],
      confirmed: [{ driver_id: DRIVER_ID, confirmed_date: 'soon', confirmed_location: null }],
    })
    body = (await (await get()).json()) as { data: Record<string, unknown> }
    expect(body.data).toMatchObject({ kind: 'confirmed', date: null })
  })

  it('reports canSubmit false when the tenant has not opted in (the read still works)', async () => {
    tenantFindMock.mockResolvedValue({ mssqlConnectionString: 'Server=a,1433', appSettings: {} })
    const res = await get()
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Record<string, unknown> }
    expect(body.data.canSubmit).toBe(false)
  })

  it('returns kind "none" when the driver has no row on the board', async () => {
    routeSql({ planning: [], shipments: [], confirmed: [] })
    const body = (await (await get()).json()) as { data: Record<string, unknown> }
    expect(body.data).toMatchObject({ kind: 'none', date: null, state: null, city: null })
  })

  it.each([null, 0])('403 DRIVER_NOT_MAPPED when the login maps to %s', async (id) => {
    tenantUserFindMock.mockResolvedValue({ longhaulDriverId: id })
    const res = await get()
    expect(res.status).toBe(403)
    expect(((await res.json()) as { code: string }).code).toBe('DRIVER_NOT_MAPPED')
    expect(executeSqlMock).not.toHaveBeenCalled()
  })

  it('422 MSSQL_NOT_CONFIGURED without a legacy connection', async () => {
    tenantFindMock.mockResolvedValue({ mssqlConnectionString: null, appSettings: {} })
    const res = await get()
    expect(res.status).toBe(422)
  })

  it('500 when the planning read fails', async () => {
    executeSqlMock.mockRejectedValue(new Error('executor down'))
    const res = await get()
    expect(res.status).toBe(500)
  })
})

describe('PUT /me/driver/ready', () => {
  const body = () => ({ date: isoDay(3), city: ' Miami ', state: 'fl' })

  it('ensures the schema in its OWN call, then writes only the driver_reported_* columns', async () => {
    const res = await put(body())
    expect(res.status).toBe(200)

    const calls = executeSqlMock.mock.calls.map(([, sql]) => String(sql))
    const ensureIdx = calls.indexOf(ENSURE_CONFIRMED_TABLE_SQL)
    const writeIdx = calls.findIndex((sql) => sql.includes('driver_reported_at ='))
    expect(ensureIdx).toBeGreaterThanOrEqual(0)
    expect(writeIdx).toBeGreaterThan(ensureIdx)

    const [, sql, opts] = writeCalls()[0]!
    // Never the planner's columns.
    for (const col of ['confirmed_date', 'confirmed_location', 'notes', 'rating', 'updated_by']) {
      expect(String(sql)).not.toContain(col)
    }
    expect(String(sql)).toContain('UPDLOCK, HOLDLOCK')
    expect(String(sql)).toContain('GETUTCDATE()')
    expect(opts).toEqual({
      params: [
        { name: 'driver_id', value: DRIVER_ID },
        { name: 'date', value: body().date },
        { name: 'location', value: 'FL, Miami' },
      ],
    })
  })

  it('answers with the refreshed display', async () => {
    const res = await put(body())
    const json = (await res.json()) as { data: Record<string, unknown> }
    expect(json.data).toHaveProperty('kind')
    expect(json.data).toHaveProperty('canSubmit', true)
  })

  it('403 DRIVER_READY_DISABLED when the tenant has not opted in — before any SQL', async () => {
    tenantFindMock.mockResolvedValue({ mssqlConnectionString: 'Server=a,1433', appSettings: {} })
    const res = await put(body())
    expect(res.status).toBe(403)
    expect(((await res.json()) as { code: string }).code).toBe('DRIVER_READY_DISABLED')
    expect(executeSqlMock).not.toHaveBeenCalled()
  })

  it('403 DRIVER_NOT_MAPPED for an unmapped login', async () => {
    tenantUserFindMock.mockResolvedValue(null)
    const res = await put(body())
    expect(res.status).toBe(403)
    expect(writeCalls()).toHaveLength(0)
  })

  it.each([
    ['an extra key (e.g. a driver id)', { driverId: 7 }],
    ['a non-ISO date', { date: '12/18/2026' }],
    ['an impossible date', { date: '2026-02-30' }],
    ['a date more than a year out', { date: isoDay(400) }],
    ['a date well in the past', { date: isoDay(-30) }],
    ['a 3-letter state', { state: 'FLA' }],
    ['an empty city', { city: '   ' }],
    ['a city with a comma (breaks the "ST, City" format)', { city: 'Miami, Beach' }],
  ])('400 on %s', async (_label, over) => {
    const res = await put({ ...body(), ...over })
    expect(res.status).toBe(400)
    expect(writeCalls()).toHaveLength(0)
  })

  it('500 when the write fails', async () => {
    executeSqlMock.mockRejectedValue(new Error('executor down'))
    const res = await put(body())
    expect(res.status).toBe(500)
  })
})

describe('DELETE /me/driver/ready', () => {
  it('clears only the caller’s own report columns', async () => {
    const res = await del()
    expect(res.status).toBe(200)
    const clear = executeSqlMock.mock.calls.find(([, sql]) =>
      String(sql).includes('driver_reported_date = NULL'),
    )!
    expect(String(clear[1])).not.toContain('confirmed_date')
    expect(clear[2]).toEqual({ params: [{ name: 'driver_id', value: DRIVER_ID }] })
  })

  it('is gated by the same opt-in', async () => {
    tenantFindMock.mockResolvedValue({ mssqlConnectionString: 'Server=a,1433', appSettings: {} })
    expect((await del()).status).toBe(403)
  })
})
