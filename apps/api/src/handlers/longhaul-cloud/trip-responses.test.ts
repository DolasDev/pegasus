/**
 * Integration tests for driver trip accept / decline: the driver's routes
 * (driver-trip-response.ts) and the planner's (trip-responses.ts), against
 * Postgres through the tenant-scoped client. The legacy SQL is an in-memory
 * TripMaster row; the planner's legacy identity and the My Crew auto-assign are
 * mocked.
 *
 * Requires a live PostgreSQL database; skipped when DATABASE_URL is not set.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi, type Mock } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type * as MssqlClient from '../../lib/mssql-executor-client'

vi.mock('../../lib/mssql-executor-client', async (orig) => ({
  ...(await orig<typeof MssqlClient>()),
  executeSql: vi.fn(),
}))
vi.mock('../../lib/longhaul-cloud-user', () => ({ resolveLonghaulUser: vi.fn() }))
vi.mock('../../lib/labor-auto-assign', () => ({ autoAssignOnTripAccepted: vi.fn() }))

import type { AppEnv } from '../../types'
import type { Principal } from '../../lib/authz.types'
import { db } from '../../db'
import { createTenantDb } from '../../lib/prisma'
import { registerTestErrorHandler } from '../../test-helpers'
import { executeSql } from '../../lib/mssql-executor-client'
import { resolveLonghaulUser } from '../../lib/longhaul-cloud-user'
import { autoAssignOnTripAccepted } from '../../lib/labor-auto-assign'
import { getDriverTripResponseHandler, postDriverTripResponseHandler } from './driver-trip-response'
import {
  approveTripResponseHandler,
  listTripResponsesHandler,
  rejectTripResponseHandler,
} from './trip-responses'

const hasDb = Boolean(process.env['DATABASE_URL'])
const sqlMock = executeSql as unknown as Mock
const resolveMock = resolveLonghaulUser as unknown as Mock
const autoAssignMock = autoAssignOnTripAccepted as unknown as Mock

const SLUG = 'test-driver-trip-response'
const TRIP = 7001
const DRIVER = 42
const PLANNER_CODE = 501
let tenantId = ''
let driverUser = ''
let otherDriverUser = ''
let plannerUser = ''
let opsUser = ''

/** The live TripMaster row and the planner's salesman row. */
let trip: { driver_id: number | null; TripStatus_id: number; created_by_id: unknown }
let salesman: Record<string, unknown> | null

const rs = (rows: unknown[], more: unknown[][] = []) => ({
  recordset: rows,
  recordsets: [rows, ...more],
  rowsAffected: [],
})

function routeSql() {
  sqlMock.mockImplementation(async (_cs: string, sql: string, opts?: { params?: unknown[] }) => {
    if (sql.includes('trip_title FROM TripMaster')) {
      return rs([{ id: TRIP, trip_title: 'Dallas run', ...trip }])
    }
    if (sql.includes('FROM v_longhaul_salesman WHERE code')) return rs(salesman ? [salesman] : [])
    if (sql.includes('SELECT driver_id, TripStatus_id FROM TripMaster')) {
      return rs(
        [{ driver_id: trip.driver_id, TripStatus_id: trip.TripStatus_id }],
        [[], [{ status: 'Accepted' }]],
      )
    }
    if (sql.includes('UPDATE TripMaster SET TripStatus_id')) {
      const p = (opts?.params ?? []) as Array<{ name: string; value: unknown }>
      trip.TripStatus_id = Number(p.find((x) => x.name === 'statusId')?.value)
      return rs([{ id: TRIP, TripStatus_id: trip.TripStatus_id }])
    }
    throw new Error(`unexpected SQL: ${sql}`)
  })
}

function app(userId: string, roleNames: string[] = ['driver']) {
  const a = new Hono<AppEnv>()
  registerTestErrorHandler(a)
  a.use('*', async (c, next) => {
    c.set('tenantId', tenantId)
    c.set('userId', userId)
    c.set('correlationId', 'corr-test')
    c.set('principal', { sub: userId, tenantId, roleNames } as unknown as Principal)
    c.set('db', createTenantDb(db as unknown as PrismaClient, tenantId) as unknown as PrismaClient)
    await next()
  })
  a.get('/d/trips/:id/response', getDriverTripResponseHandler)
  a.post('/d/trips/:id/response', postDriverTripResponseHandler)
  a.get('/trip-responses', listTripResponsesHandler)
  a.post('/trip-responses/:id/approve', approveTripResponseHandler)
  a.post('/trip-responses/:id/reject', rejectTripResponseHandler)
  return a
}

type Json = { code?: string; data: Record<string, unknown> & { latest?: Record<string, unknown> } }

let keySeq = 0
const newKey = () => `tap-${Date.now()}-${++keySeq}`

async function respond(
  action: 'accept' | 'decline',
  opts: { as?: string; reason?: string; key?: string } = {},
) {
  const res = await app(opts.as ?? driverUser).request(`/d/trips/${TRIP}/response`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      clientKey: opts.key ?? newKey(),
      action,
      ...(opts.reason !== undefined ? { reason: opts.reason } : {}),
    }),
  })
  return { status: res.status, body: (await res.json()) as Json }
}

async function state(as = driverUser) {
  const res = await app(as).request(`/d/trips/${TRIP}/response`)
  return { status: res.status, body: (await res.json()) as Json }
}

async function decide(
  id: string,
  verb: 'approve' | 'reject',
  opts: { as?: string; note?: string } = {},
) {
  const res = await app(opts.as ?? plannerUser, ['long_distance_dispatch']).request(
    `/trip-responses/${id}/${verb}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(opts.note !== undefined ? { note: opts.note } : {}),
    },
  )
  return { status: res.status, body: (await res.json()) as Json }
}

const latestId = (b: Json) => String(b.data.latest?.['id'])

async function wipe() {
  await db.notification.deleteMany({ where: { tenantId } })
  await db.pushNotificationOutbox.deleteMany({ where: { tenantId } })
  await db.tripResponse.deleteMany({ where: { tenantId } })
  await db.tenantUser.deleteMany({ where: { tenantId } })
}

async function user(email: string, data: Record<string, unknown>) {
  return (
    await db.tenantUser.create({ data: { tenantId, email, status: 'ACTIVE', ...data } as never })
  ).id
}

afterAll(async () => {
  if (!hasDb) return
  if (tenantId) await wipe().catch(() => undefined)
  await db.$disconnect()
})

describe.skipIf(!hasDb)('driver trip accept / decline (integration)', () => {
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
    await db.tenant.update({
      where: { id: tenantId },
      data: {
        appSettings: { operations: { driverTripAccept: true } },
        mssqlConnectionString: 'Server=fake',
      },
    })
    driverUser = await user('driver@trip.test', { roleNames: ['driver'], longhaulDriverId: DRIVER })
    otherDriverUser = await user('other@trip.test', { roleNames: ['driver'], longhaulDriverId: 43 })
    plannerUser = await user('planner@trip.test', {
      roleNames: ['long_distance_dispatch'],
      legacyWindowsUsername: 'CORP\\pplanner',
    })
    opsUser = await user('ops@trip.test', {
      roleNames: ['long_distance_dispatch'],
      legacyWindowsUsername: 'CORP\\oops',
    })
    trip = { driver_id: DRIVER, TripStatus_id: 2, created_by_id: PLANNER_CODE }
    salesman = {
      code: PLANNER_CODE,
      win_username: 'corp\\PPLANNER',
      first_name: 'Pat',
      last_name: 'Planner',
      active: 'Y',
    }
    routeSql()
    resolveMock.mockResolvedValue({
      ok: true,
      connectionString: 'Server=fake',
      code: PLANNER_CODE,
      user: {},
    })
    autoAssignMock.mockResolvedValue([])
  })

  it('lets the trip driver respond to an Offered trip', async () => {
    const res = await state()
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ latest: null, canRespond: true, blocker: null })
  })

  it('records a provisional Accept and notifies the planner; the trip stays Offered', async () => {
    const res = await respond('accept', { reason: '  ok  ' })
    expect(res.status).toBe(201)
    expect(res.body.data).toMatchObject({
      canRespond: false,
      blocker: 'RESPONSE_PENDING',
      latest: { kind: 'accept', status: 'pending', reason: 'ok', tripId: TRIP, driverId: DRIVER },
    })
    expect(trip.TripStatus_id).toBe(2)
    const feed = await db.notification.findMany({
      where: { tenantId, recipientUserId: plannerUser },
    })
    expect(feed).toHaveLength(1)
    expect(feed[0]).toMatchObject({ type: 'trip.response_pending', entityType: 'trip' })
    expect(feed[0]?.data).toMatchObject({ type: 'trip.response_pending', tripId: TRIP })
    const row = await db.tripResponse.findFirstOrThrow({ where: { tenantId } })
    expect(row).toMatchObject({ plannerCode: PLANNER_CODE, plannerUserId: plannerUser })
  })

  it('returns the same row for a retried tap', async () => {
    const key = newKey()
    const a = await respond('accept', { key })
    const b = await respond('accept', { key })
    expect(b.status).toBe(200)
    expect(latestId(b.body)).toBe(latestId(a.body))
    expect(await db.tripResponse.count({ where: { tenantId } })).toBe(1)
  })

  it('refuses a second response while one waits', async () => {
    await respond('accept')
    const res = await respond('decline')
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('RESPONSE_PENDING')
  })

  it('refuses another driver, a non-Offered trip, and when the tenant has it off', async () => {
    expect((await respond('accept', { as: otherDriverUser })).body.code).toBe('NOT_YOUR_TRIP')
    trip.TripStatus_id = 3
    expect((await respond('accept')).body.code).toBe('NOT_OFFERED')
    trip.TripStatus_id = 2
    await db.tenant.update({ where: { id: tenantId }, data: { appSettings: { operations: {} } } })
    const off = await respond('accept')
    expect(off.status).toBe(403)
    expect(off.body.code).toBe('DRIVER_TRIP_ACCEPT_DISABLED')
  })

  it.each([
    ['no planner on the trip', () => (trip.created_by_id = null)],
    ['an inactive planner', () => (salesman = { ...salesman, active: 'N' })],
    ['a planner with no Windows login', () => (salesman = { ...salesman, win_username: '' })],
    [
      'a planner with no Pegasus login',
      () => (salesman = { ...salesman, win_username: 'x\\nobody' }),
    ],
  ])('blocks the response with PLANNER_NOT_MAPPED for %s', async (_name, arrange) => {
    arrange()
    const read = await state()
    expect(read.body.data).toMatchObject({ canRespond: false, blocker: 'PLANNER_NOT_MAPPED' })
    const res = await respond('accept')
    expect(res.status).toBe(422)
    expect(res.body.code).toBe('PLANNER_NOT_MAPPED')
  })

  it('approving an Accept moves the trip to Accepted, fires trip.accepted and tells the driver', async () => {
    const id = latestId((await respond('accept')).body)
    const res = await decide(id, 'approve', { note: 'thanks' })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ status: 'approved', decisionNote: 'thanks' })
    expect(trip.TripStatus_id).toBe(3)
    expect(autoAssignMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tripId: TRIP, driverId: DRIVER, fromStatusId: 2, toStatusId: 3 }),
    )
    const feed = await db.notification.findMany({
      where: { tenantId, recipientUserId: driverUser },
    })
    expect(feed).toHaveLength(1)
    expect(feed[0]).toMatchObject({ type: 'trip.response_decided', title: 'Trip accepted' })
    expect(feed[0]?.data).toMatchObject({ kind: 'accept', status: 'approved', tripId: TRIP })
  })

  it('rejecting an Accept leaves the trip Offered and the driver may not Accept it again', async () => {
    const id = latestId((await respond('accept')).body)
    const res = await decide(id, 'reject', { note: 'giving it to Sam' })
    expect(res.status).toBe(200)
    expect(trip.TripStatus_id).toBe(2)
    expect(autoAssignMock).not.toHaveBeenCalled()
    const read = await state()
    expect(read.body.data).toMatchObject({
      canRespond: false,
      blocker: 'ACCEPT_REJECTED',
      latest: { status: 'rejected', decisionNote: 'giving it to Sam' },
    })
    expect((await respond('accept')).body.code).toBe('ACCEPT_REJECTED')
  })

  it('approving a Decline writes nothing to the trip and the decline stands', async () => {
    const id = latestId((await respond('decline', { reason: 'family' })).body)
    const res = await decide(id, 'approve')
    expect(res.status).toBe(200)
    expect(trip.TripStatus_id).toBe(2)
    expect(sqlMock.mock.calls.some(([, sql]) => String(sql).includes('UPDATE TripMaster'))).toBe(
      false,
    )
    expect((await state()).body.data).toMatchObject({
      canRespond: false,
      blocker: 'DECLINE_APPROVED',
    })
  })

  it('rejecting a Decline keeps the trip offered and lets the driver respond again', async () => {
    const id = latestId((await respond('decline')).body)
    await decide(id, 'reject', { note: '$200 bonus added' })
    const feed = await db.notification.findFirstOrThrow({
      where: { tenantId, recipientUserId: driverUser },
    })
    expect(feed.title).toBe('Trip still offered to you')
    expect(feed.body).toContain('$200 bonus added')
    expect((await state()).body.data).toMatchObject({ canRespond: true, blocker: null })
    expect((await respond('accept')).status).toBe(201)
  })

  it('only the trip planner may answer', async () => {
    const id = latestId((await respond('accept')).body)
    const res = await decide(id, 'approve', { as: opsUser })
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('NOT_TRIP_PLANNER')
    expect(trip.TripStatus_id).toBe(2)
  })

  it('a double answer acts once', async () => {
    const id = latestId((await respond('accept')).body)
    expect((await decide(id, 'approve')).status).toBe(200)
    const again = await decide(id, 'approve')
    expect(again.status).toBe(409)
    expect(again.body.code).toBe('ALREADY_DECIDED')
    expect(autoAssignMock).toHaveBeenCalledTimes(1)
  })

  it('supersedes the response when the dispatcher changed the trip first', async () => {
    const id = latestId((await respond('accept')).body)
    trip.driver_id = 43
    const res = await decide(id, 'approve')
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('RESPONSE_SUPERSEDED')
    expect(await db.tripResponse.findFirstOrThrow({ where: { id } })).toMatchObject({
      status: 'superseded',
    })
    expect(trip.TripStatus_id).toBe(2)
  })

  it("a reassigned trip clears the previous driver's pending response for the new driver", async () => {
    await respond('accept')
    trip.driver_id = 43
    const read = await state(otherDriverUser)
    expect(read.body.data).toMatchObject({ canRespond: true, blocker: null })
    const res = await respond('accept', { as: otherDriverUser })
    expect(res.status).toBe(201)
    const old = await db.tripResponse.findFirstOrThrow({ where: { tenantId, driverId: DRIVER } })
    expect(old.status).toBe('superseded')
  })

  it('a dispatcher accept supersedes the pending response on the driver read', async () => {
    await respond('accept')
    trip.TripStatus_id = 3
    const read = await state()
    expect(read.body.data).toMatchObject({
      blocker: 'NOT_OFFERED',
      latest: { status: 'superseded' },
    })
  })

  it('puts the claim back when the status change is refused', async () => {
    const id = latestId((await respond('accept')).body)
    sqlMock.mockImplementation(async (_cs: string, sql: string) => {
      if (sql.includes('trip_title FROM TripMaster')) {
        return rs([{ id: TRIP, trip_title: null, ...trip }])
      }
      throw new Error('executor down')
    })
    const res = await decide(id, 'approve')
    expect(res.status).toBe(500)
    expect(await db.tripResponse.findFirstOrThrow({ where: { id } })).toMatchObject({
      status: 'pending',
      decidedAt: null,
    })
  })

  it('lists the planner’s pending responses, and a trip’s responses for Operations', async () => {
    await respond('accept')
    const mine = await app(plannerUser, ['long_distance_dispatch']).request('/trip-responses')
    expect(((await mine.json()) as { data: unknown[] }).data).toHaveLength(1)
    const others = await app(opsUser, ['long_distance_dispatch']).request('/trip-responses')
    expect(((await others.json()) as { data: unknown[] }).data).toHaveLength(0)
    const byTrip = await app(opsUser, ['long_distance_dispatch']).request(
      `/trip-responses?tripId=${TRIP}`,
    )
    const rows = ((await byTrip.json()) as { data: Array<Record<string, unknown>> }).data
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ kind: 'accept', canDecide: false })
    // A driver (not Operations, not the planner) sees no trip's responses.
    const driverRead = await app(driverUser).request(`/trip-responses?tripId=${TRIP}`)
    expect(((await driverRead.json()) as { data: unknown[] }).data).toHaveLength(0)
  })
})
