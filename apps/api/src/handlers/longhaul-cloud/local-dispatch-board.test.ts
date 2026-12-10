// Operations → Local Dispatch: who may read the board, how the query is
// validated, and how the legacy batch's outcomes become statuses. The SQL and
// the row mapping are tested in lib/local-dispatch/.

import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type { AppEnv } from '../../types'
import { registerTestErrorHandler } from '../../test-helpers'

vi.mock('../../lib/chat-access', () => ({ legacyConnectionString: vi.fn() }))
vi.mock('../../lib/mssql-executor-client', () => ({ executeSql: vi.fn() }))

import { localDispatchBoardHandler, localDispatchUnsavedHandler } from './local-dispatch-board'
import { legacyConnectionString } from '../../lib/chat-access'
import { executeSql } from '../../lib/mssql-executor-client'
import { JOB_ROW_CAP } from '../../lib/local-dispatch/board-sql'

const connectionStringMock = legacyConnectionString as unknown as Mock
const executeMock = executeSql as unknown as Mock
const factFind = vi.fn()

function buildApp(roleNames: string[]) {
  const app = new Hono<AppEnv>()
  registerTestErrorHandler(app)
  app.use('*', async (c, next) => {
    c.set('tenantId', 'tenant-1')
    c.set('correlationId', 'corr-1')
    c.set('principal', {
      sub: 's',
      tenantId: 'tenant-1',
      roleNames,
    } as AppEnv['Variables']['principal'])
    c.set('db', { itineraryActFact: { findMany: factFind } } as unknown as PrismaClient)
    await next()
  })
  app.get('/onprem/longhaul/local-dispatch/board', localDispatchBoardHandler)
  app.get('/onprem/longhaul/local-dispatch/unsaved', localDispatchUnsavedHandler)
  return app
}

async function get(path: string, roles = ['operations_admin']) {
  const res = await buildApp(roles).request(`/onprem/longhaul/local-dispatch/${path}`)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- arbitrary response JSON, walked by key
  return { status: res.status, body: (await res.json()) as Record<string, any> }
}

const job = (id: number) => ({
  id,
  order_num: 1000 + id,
  services: 'PACK',
  active: 'Y',
  is_confirmed: 'N',
  is_final: 'N',
  driver_id1: 0,
  trucks_req: 0,
  helpers_req: 2,
})

beforeEach(() => {
  vi.clearAllMocks()
  factFind.mockResolvedValue([])
  connectionStringMock.mockResolvedValue('Server=a,1433')
  executeMock.mockResolvedValue({
    recordset: [],
    recordsets: [
      [job(1)],
      [{ employee_id: 4001, employee_first: 'Sam', employee_last: 'Ortiz' }],
      [{ id: 7, rvs_num: '24859', vehicle_class: '1' }],
    ],
    rowsAffected: [],
  })
})

describe('GET /onprem/longhaul/local-dispatch/board', () => {
  it.each([
    'long_distance_dispatch',
    'operations_admin',
    'central_planning_dispatch',
    'tenant_admin',
  ])('returns the day for %s', async (role) => {
    const { status, body } = await get('board?date=2026-12-07', [role])
    expect(status).toBe(200)
    expect(body['data']['date']).toBe('2026-12-07')
    expect(body['data']['branchId']).toBeNull()
    expect(body['data']['jobs']).toHaveLength(1)
    expect(body['data']['jobs'][0]['needs']).toEqual({
      trucks: null,
      trailers: null,
      drivers: null,
      helpers: 2,
    })
    expect(body['data']['crew'][0]['name']).toBe('Sam Ortiz')
    expect(body['data']['vehicles'][0]['kind']).toBe('truck')
    expect(body['data']['meta']).toEqual({ truncated: false })
  })

  it("attaches the drivers' arrivals per service token, oldest first", async () => {
    executeMock.mockResolvedValue({
      recordset: [],
      recordsets: [
        [
          { ...job(1), services: 'PACK LOAD' },
          { ...job(2), services: '' },
        ],
        [],
        [],
      ],
      rowsAffected: [],
    })
    factFind.mockResolvedValue([
      {
        itemKey: 'local-job-token:1:LOAD',
        day: new Date('2026-12-07T00:00:00Z'),
        assertedAt: new Date('2026-12-07T15:00:00Z'),
      },
      {
        itemKey: 'local-job-token:1:PACK',
        day: new Date('2026-12-07T00:00:00Z'),
        assertedAt: new Date('2026-12-07T13:02:00Z'),
      },
      {
        itemKey: 'local-job-token:2:-',
        day: new Date('2026-12-07T00:00:00Z'),
        assertedAt: new Date('2026-12-07T14:00:00Z'),
      },
    ])
    const { body } = await get('board?date=2026-12-07')
    expect(body['data']['jobs'][0]['arrivals']).toEqual([
      { token: 'PACK', at: '2026-12-07T13:02:00.000Z' },
      { token: 'LOAD', at: '2026-12-07T15:00:00.000Z' },
    ])
    expect(body['data']['jobs'][1]['arrivals']).toEqual([
      { token: null, at: '2026-12-07T14:00:00.000Z' },
    ])
  })

  it('keeps the board when the arrival read fails', async () => {
    factFind.mockRejectedValue(new Error('pg down'))
    const { status, body } = await get('board?date=2026-12-07')
    expect(status).toBe(200)
    expect(body['data']['jobs'][0]['arrivals']).toEqual([])
  })

  it('binds the date and the trimmed office', async () => {
    await get('board?date=2026-12-07&branchId=%2003%20')
    expect(executeMock).toHaveBeenCalledTimes(1)
    expect(executeMock.mock.calls[0]![2]).toEqual({
      params: [
        { name: 'date', value: '2026-12-07' },
        { name: 'branchId', value: '03' },
      ],
    })
  })

  it('serves a local_dispatch login, which is not an Operations role', async () => {
    executeMock.mockResolvedValue({ recordset: [], recordsets: [[], [], []], rowsAffected: [] })
    const { status, body } = await get('board?date=2026-12-07', ['local_dispatch'])
    expect(status).toBe(200)
    expect(body['data']['jobs']).toEqual([])
  })

  it('refuses any other login without touching the legacy database', async () => {
    for (const roles of [['driver'], ['sales'], ['viewer'], []]) {
      const { status, body } = await get('board?date=2026-12-07', roles)
      expect(status).toBe(403)
      expect(body['code']).toBe('FORBIDDEN')
    }
    expect(connectionStringMock).not.toHaveBeenCalled()
    expect(executeMock).not.toHaveBeenCalled()
  })

  it.each(['', 'date=2026-02-30', 'date=12/07/2026', 'date=2026-12-07&branchId=1;DROP'])(
    'answers 400 for the query %j',
    async (query) => {
      const { status, body } = await get(`board?${query}`)
      expect(status).toBe(400)
      expect(body['code']).toBe('VALIDATION_ERROR')
      expect(executeMock).not.toHaveBeenCalled()
    },
  )

  it('answers 422 when the tenant has no legacy database', async () => {
    connectionStringMock.mockResolvedValue(null)
    const { status, body } = await get('board?date=2026-12-07')
    expect(status).toBe(422)
    expect(body['code']).toBe('MSSQL_NOT_CONFIGURED')
  })

  it('answers 503 when the legacy read fails', async () => {
    executeMock.mockRejectedValue(new Error('Timeout: Request failed to complete in 15000ms'))
    const { status, body } = await get('board?date=2026-12-07')
    expect(status).toBe(503)
    expect(body['code']).toBe('LEGACY_UNAVAILABLE')
  })

  it('caps the jobs and says so', async () => {
    executeMock.mockResolvedValue({
      recordset: [],
      recordsets: [Array.from({ length: JOB_ROW_CAP + 1 }, (_, i) => job(i + 1)), [], []],
      rowsAffected: [],
    })
    const { body } = await get('board?date=2026-12-07')
    expect(body['data']['jobs']).toHaveLength(JOB_ROW_CAP)
    expect(body['data']['meta']).toEqual({ truncated: true })
  })
})

describe('GET /onprem/longhaul/local-dispatch/unsaved', () => {
  const unsavedRow = {
    order_num: 500230,
    shipper_name: 'DOE, JANE',
    pack_date: '2026-12-07T00:00:00.000Z',
    load_date: '2026-12-08T00:00:00.000Z',
    est_men: 0,
    trucks: 0,
  }

  it("returns the office's orders with local work and no saved job", async () => {
    executeMock.mockResolvedValue({
      recordset: [],
      recordsets: [[{ agency_code: '1523', proc_present: true }], [unsavedRow]],
      rowsAffected: [],
    })
    const { status, body } = await get('unsaved?date=2026-12-07&branchId=03')
    expect(status).toBe(200)
    expect(body['data']).toEqual({
      date: '2026-12-07',
      branchId: '03',
      data: [
        {
          orderNum: 500230,
          shipperName: 'DOE, JANE',
          services: ['PACK'],
          origin: null,
          destination: null,
          estimatedMen: null,
          estimatedTrucks: null,
        },
      ],
      unavailable: false,
      meta: { truncated: false },
    })
    expect(executeMock.mock.calls[0]![2]).toEqual({
      params: [
        { name: 'date', value: '2026-12-07' },
        { name: 'branchId', value: '03' },
      ],
    })
  })

  it('requires an office', async () => {
    const { status, body } = await get('unsaved?date=2026-12-07')
    expect(status).toBe(400)
    expect(body['code']).toBe('VALIDATION_ERROR')
    expect(executeMock).not.toHaveBeenCalled()
  })

  it('answers 400 for an office the tenant does not have', async () => {
    executeMock.mockResolvedValue({
      recordset: [],
      recordsets: [[{ agency_code: null, proc_present: true }]],
      rowsAffected: [],
    })
    const { status, body } = await get('unsaved?date=2026-12-07&branchId=99')
    expect(status).toBe(400)
    expect(body['code']).toBe('VALIDATION_ERROR')
  })

  it('reports unavailable, not an error, when the tenant database has no proc', async () => {
    executeMock.mockResolvedValue({
      recordset: [],
      recordsets: [[{ agency_code: '1523', proc_present: false }]],
      rowsAffected: [],
    })
    const { status, body } = await get('unsaved?date=2026-12-07&branchId=03')
    expect(status).toBe(200)
    expect(body['data']['data']).toBeNull()
    expect(body['data']['unavailable']).toBe(true)
  })

  it('serves a local_dispatch login', async () => {
    executeMock.mockResolvedValue({
      recordset: [],
      recordsets: [[{ agency_code: '1523', proc_present: true }], []],
      rowsAffected: [],
    })
    const { status } = await get('unsaved?date=2026-12-07&branchId=03', ['local_dispatch'])
    expect(status).toBe(200)
  })

  it('refuses a login without a Local Dispatch role', async () => {
    const { status } = await get('unsaved?date=2026-12-07&branchId=03', ['driver'])
    expect(status).toBe(403)
    expect(executeMock).not.toHaveBeenCalled()
  })

  it('answers 503 when the legacy read fails', async () => {
    executeMock.mockRejectedValue(new Error('Timeout'))
    const { status, body } = await get('unsaved?date=2026-12-07&branchId=03')
    expect(status).toBe(503)
    expect(body['code']).toBe('LEGACY_UNAVAILABLE')
  })
})
