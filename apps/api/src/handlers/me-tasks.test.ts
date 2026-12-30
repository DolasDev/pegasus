// Prisma and the itinerary fetch are mocked, as in longhaul-cloud/itinerary.test.ts:
// these pin the gate, the "no rules ⇒ no legacy read" contract, fail-closed
// fact reads, and snooze/dismiss. The rules themselves are pinned in
// packages/domain/src/tasks.

import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type { AppEnv } from '../types'
import { registerTestErrorHandler } from '../test-helpers'

vi.mock('../lib/chat-access', () => ({ legacyConnectionString: vi.fn() }))
vi.mock('../lib/itinerary/fetch', () => ({ fetchItinerary: vi.fn() }))
vi.mock('../lib/driver-paperwork', () => ({ sitePaperworkReady: vi.fn() }))

import { meTasksHandler, TASK_LOOKBACK_DAYS } from './me-tasks'
import { legacyConnectionString } from '../lib/chat-access'
import { fetchItinerary } from '../lib/itinerary/fetch'
import { sitePaperworkReady } from '../lib/driver-paperwork'

const connectionStringMock = legacyConnectionString as unknown as Mock
const fetchMock = fetchItinerary as unknown as Mock
const siteReady = sitePaperworkReady as unknown as Mock
const tenantUserFind = vi.fn()
const tenantUserList = vi.fn()
const responseFind = vi.fn()
const paperworkFind = vi.fn()
const tenantFind = vi.fn()
const factFind = vi.fn()
const docFind = vi.fn()
const stateFind = vi.fn()
const stateUpsert = vi.fn()
const stateFindFirst = vi.fn()

const TODAY = '2026-11-16'

function buildApp() {
  const app = new Hono<AppEnv>()
  registerTestErrorHandler(app)
  app.use('*', async (c, next) => {
    c.set('tenantId', 'tenant-1')
    c.set('correlationId', 'corr-1')
    c.set('userId', 'user-1')
    const db: Record<string, unknown> = {
      tenant: { findUniqueOrThrow: tenantFind },
      tenantUser: { findUnique: tenantUserFind, findMany: tenantUserList },
      tripResponse: { findMany: responseFind },
      paperworkSubmission: { findMany: paperworkFind },
      itineraryActFact: { findMany: factFind },
      document: { findMany: docFind },
      taskState: { findMany: stateFind, upsert: stateUpsert, findFirst: stateFindFirst },
    }
    db['$transaction'] = async (fn: (tx: unknown) => Promise<unknown>) => fn(db)
    c.set('db', db as unknown as PrismaClient)
    await next()
  })
  app.route('/me/tasks', meTasksHandler)
  return app
}

/** An itinerary item, as lib/itinerary/fetch returns it. */
function item(over: Record<string, unknown> = {}) {
  return {
    key: 'longhaul-activity:1',
    source: { kind: 'longhaul-activity', activityId: 1 },
    orderNum: 500,
    shipperName: 'SMITH',
    actCode: 'PACK',
    actName: 'Pack',
    known: true,
    kind: 'act',
    day: '2026-11-15',
    actual: null,
    assertion: null,
    tripId: null,
    arrivalWindow: null,
    ...over,
  }
}

function enable(rules: string[]) {
  tenantFind.mockResolvedValue({ appSettings: { operations: { driverTaskRules: rules } } })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${TODAY}T15:00:00Z`))
  connectionStringMock.mockResolvedValue('Server=a,1433')
  fetchMock.mockResolvedValue({ items: [item()], failed: [], overCap: [] })
  tenantUserFind.mockResolvedValue({ longhaulDriverId: 1203, localDriverEmployeeId: null })
  enable(['submit-arrival-times', 'submit-bol', 'submit-weight-ticket'])
  factFind.mockResolvedValue([])
  docFind.mockResolvedValue([])
  stateFind.mockResolvedValue([])
  stateFindFirst.mockResolvedValue(null)
  stateUpsert.mockImplementation(async (args: { create: Record<string, unknown> }) => ({
    id: 'state-1',
    taskKey: args.create['taskKey'],
    snoozedUntil: args.create['snoozedUntil'] ?? null,
    dismissedAt: args.create['dismissedAt'] ?? null,
    blockedAt: args.create['blockedAt'] ?? null,
    blockReason: args.create['blockReason'] ?? null,
  }))
})

afterEach(() => vi.useRealTimers())

interface ListBody {
  code?: string
  data: Array<{ key: string; rule: string } & Record<string, unknown>>
  meta: Record<string, unknown>
}

async function get(qs = `today=${TODAY}`) {
  const res = await buildApp().request(`/me/tasks?${qs}`)
  return { status: res.status, body: (await res.json()) as ListBody }
}

describe('GET /me/tasks', () => {
  it("evaluates the caller's itinerary over the lookback window", async () => {
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(fetchMock).toHaveBeenCalledWith('Server=a,1433', {
      from: '2026-11-02',
      to: TODAY,
      longhaulDriverId: 1203,
      localDriverEmployeeId: null,
    })
    expect(TASK_LOOKBACK_DAYS).toBe(14)
    expect(body['data']).toEqual([
      {
        key: 'task:submit-arrival-times:500:longhaul-activity:1',
        rule: 'submit-arrival-times',
        orderNum: 500,
        shipperName: 'SMITH',
        title: 'Mark Pack done',
        due: '2026-11-15',
        bucket: 'overdue',
        target: { kind: 'mark-done', itemKey: 'longhaul-activity:1', day: '2026-11-15' },
        blocked: null,
      },
    ])
    expect(body['meta']).toMatchObject({ failedSources: [], unavailable: [], hidden: 0 })
  })

  it('makes no legacy read when the tenant enabled no rule', async () => {
    tenantFind.mockResolvedValue({ appSettings: {} })
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(body['data']).toEqual([])
    expect(body.meta['enabledRules']).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('asks for no upload while Driver Documents is off, and reads nothing for those rules', async () => {
    const off = (rules: string[]) =>
      tenantFind.mockResolvedValue({
        appSettings: { operations: { driverTaskRules: rules, driverDocuments: false } },
      })
    off(['submit-arrival-times', 'submit-bol', 'submit-weight-ticket'])
    fetchMock.mockResolvedValue({
      items: [
        item({ key: 'd', actCode: 'RDEL', actual: '2026-11-14' }),
        item({ key: 'l', actCode: 'LOAD', actual: '2026-11-13' }),
      ],
      failed: [],
      overCap: [],
    })
    const { body } = await get()
    expect(body.data).toEqual([])
    expect(body.meta['enabledRules']).toEqual(['submit-arrival-times'])
    expect(docFind).not.toHaveBeenCalled()

    fetchMock.mockClear()
    off(['submit-bol', 'submit-weight-ticket'])
    expect((await get()).body.meta['enabledRules']).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('answers 403 DRIVER_NOT_MAPPED for a login linked to no driver', async () => {
    tenantUserFind.mockResolvedValue({ longhaulDriverId: null, localDriverEmployeeId: null })
    const { status, body } = await get()
    expect(status).toBe(403)
    expect(body['code']).toBe('DRIVER_NOT_MAPPED')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['missing', ''],
    ['not a day', 'today=monday'],
    ['two days off the server', 'today=2026-11-18'],
  ])('rejects a bad `today` (%s) with 400', async (_, qs) => {
    const { status, body } = await get(qs)
    expect(status).toBe(400)
    expect(body['code']).toBe('VALIDATION_ERROR')
  })

  it("accepts a driver's day one either side of the server's", async () => {
    expect((await get('today=2026-11-15')).status).toBe(200)
    expect((await get('today=2026-11-17')).status).toBe(200)
  })

  it('answers 503 when every itinerary source failed', async () => {
    fetchMock.mockResolvedValue({ items: [], failed: ['longhaul', 'order'], overCap: [] })
    const { status, body } = await get()
    expect(status).toBe(503)
    expect(body['code']).toBe('LEGACY_UNAVAILABLE')
  })

  it('reports partial sources, including an over-cap one', async () => {
    fetchMock.mockResolvedValue({ items: [item()], failed: ['order'], overCap: ['longhaul'] })
    const { body } = await get()
    expect(body.meta['failedSources']).toEqual(['order', 'longhaul'])
  })

  it('asks for nothing that depends on act facts it could not read', async () => {
    factFind.mockRejectedValue(new Error('pg down'))
    fetchMock.mockResolvedValue({
      items: [
        item(),
        item({ key: 'k2', actCode: 'RDEL', actName: 'Delivery', actual: '2026-11-14' }),
      ],
      failed: [],
      overCap: [],
    })
    const { status, body } = await get()
    expect(status).toBe(200)
    // The PACK can't be judged; the legacy-delivered RDEL still needs its BOL.
    expect(body.data.map((t) => t.rule)).toEqual(['submit-bol'])
    expect(body.meta['unavailable']).toEqual(['actFacts'])
  })

  it('asks for no document when documents could not be read', async () => {
    docFind.mockRejectedValue(new Error('pg down'))
    fetchMock.mockResolvedValue({
      items: [item({ actCode: 'RDEL', actual: '2026-11-14' })],
      failed: [],
      overCap: [],
    })
    const { body } = await get()
    expect(body['data']).toEqual([])
    expect(body.meta['unavailable']).toEqual(['documents'])
  })

  it('counts only ACTIVE, undeleted shipment documents', async () => {
    fetchMock.mockResolvedValue({
      items: [item({ actCode: 'RDEL', actual: '2026-11-14' })],
      failed: [],
      overCap: [],
    })
    docFind.mockResolvedValue([{ entityId: '500', documentType: 'bol' }])
    const { body } = await get()
    expect(body['data']).toEqual([])
    expect(docFind).toHaveBeenCalledWith({
      where: {
        entityType: 'shipment',
        entityId: { in: ['500'] },
        status: 'ACTIVE',
        deletedAt: null,
      },
      select: { entityId: true, documentType: true },
    })
  })

  it('treats the driver’s DONE fact as done', async () => {
    factFind.mockResolvedValue([
      {
        itemKey: 'longhaul-activity:1',
        basis: 'DONE',
        day: new Date('2026-11-15T00:00:00Z'),
        windowStart: null,
        windowEnd: null,
        assertedById: 'user-1',
        assertedAt: new Date('2026-11-15T20:00:00Z'),
      },
    ])
    expect((await get()).body['data']).toEqual([])
  })

  it('hides dismissed tasks and tasks snoozed into the future, and counts them', async () => {
    fetchMock.mockResolvedValue({
      items: [item({ key: 'a' }), item({ key: 'b' }), item({ key: 'c' })],
      failed: [],
      overCap: [],
    })
    stateFind.mockResolvedValue([
      { taskKey: 'task:submit-arrival-times:500:a', snoozedUntil: null, dismissedAt: new Date() },
      {
        taskKey: 'task:submit-arrival-times:500:b',
        snoozedUntil: new Date(`${TODAY}T18:00:00Z`),
        dismissedAt: null,
      },
      {
        taskKey: 'task:submit-arrival-times:500:c',
        snoozedUntil: new Date(`${TODAY}T09:00:00Z`),
        dismissedAt: null,
      },
    ])
    const { body } = await get()
    expect(body.data.map((t) => t.key)).toEqual(['task:submit-arrival-times:500:c'])
    expect(body.meta['hidden']).toBe(2)
    expect(stateFind.mock.calls[0]?.[0]?.where?.userId).toBe('user-1')
  })
})

describe('GET /me/tasks — submit-eta', () => {
  const ETA_QS = `today=${TODAY}&supports=enter-eta`
  const rdel = (over: Record<string, unknown> = {}) =>
    item({
      key: 'longhaul-activity:9',
      source: { kind: 'longhaul-activity', activityId: 9 },
      actCode: 'RDEL',
      actName: 'Delivery',
      day: '2026-11-18',
      tripId: 77,
      ...over,
    })
  const localPack = (over: Record<string, unknown> = {}) =>
    item({
      key: 'local-job-token:5:PACK',
      source: { kind: 'local-job-token', jobId: 5, token: 'PACK' },
      day: '2026-11-17',
      ...over,
    })
  const etaFact = (window: boolean) => ({
    itemKey: 'local-job-token:5:PACK',
    basis: 'ETA',
    day: new Date('2026-11-17T00:00:00Z'),
    windowStart: window ? '08:00' : null,
    windowEnd: window ? '10:00' : null,
    assertedById: 'user-1',
    assertedAt: new Date('2026-11-15T20:00:00Z'),
  })

  function settings(operations: Record<string, unknown>) {
    tenantFind.mockResolvedValue({
      appSettings: {
        operations: { driverTaskRules: ['submit-eta'], driverEtaSubmission: true, ...operations },
      },
    })
  }
  function items(...list: unknown[]) {
    fetchMock.mockResolvedValue({ items: list, failed: [], overCap: [] })
  }

  beforeEach(() => settings({}))

  it('reads ahead by the lead days and asks for a longhaul delivery with no window', async () => {
    items(rdel())
    const { status, body } = await get(ETA_QS)
    expect(status).toBe(200)
    expect(fetchMock).toHaveBeenCalledWith('Server=a,1433', {
      from: '2026-11-02',
      to: '2026-11-18',
      longhaulDriverId: 1203,
      localDriverEmployeeId: null,
    })
    expect(body.meta).toMatchObject({ to: '2026-11-18', enabledRules: ['submit-eta'] })
    expect(body.data).toEqual([
      {
        key: 'task:submit-eta:500:longhaul-activity:9',
        rule: 'submit-eta',
        orderNum: 500,
        shipperName: 'SMITH',
        title: 'Enter your arrival time for Delivery',
        due: TODAY,
        bucket: 'today',
        target: {
          kind: 'enter-eta',
          itemKey: 'longhaul-activity:9',
          day: '2026-11-18',
          tripId: 77,
        },
        blocked: null,
      },
    ])
  })

  it('uses the tenant’s lead days', async () => {
    settings({ driverEtaReminderDays: 5 })
    items(rdel({ day: '2026-11-21' }))
    const { body } = await get(ETA_QS)
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ to: '2026-11-21' })
    expect(body.data.map((t) => t['due'])).toEqual([TODAY])
  })

  it('a longhaul estimated date alone does not clear it; an arrival window does', async () => {
    items(rdel({ estimated: '2026-11-18' }))
    expect((await get(ETA_QS)).body.data).toHaveLength(1)
    items(rdel({ arrivalWindow: { start: '08:00', end: '10:00', tz: 'America/Chicago' } }))
    expect((await get(ETA_QS)).body.data).toEqual([])
  })

  it('asks only for Delivery / SIT-in on a trip', async () => {
    items(
      rdel({ key: 'longhaul-activity:1', actCode: 'LOAD' }),
      rdel({ key: 'longhaul-activity:2', tripId: null }),
      rdel({ key: 'longhaul-activity:3', actCode: 'SITIN', kind: 'storage' }),
    )
    const { body } = await get(ETA_QS)
    expect(body.data.map((t) => t.key)).toEqual(['task:submit-eta:500:longhaul-activity:3'])
  })

  it('a local act clears only with the driver’s ETA fact that has a window', async () => {
    items(localPack({ arrivalWindow: { start: '08:00', end: '10:00', tz: null } }))
    expect((await get(ETA_QS)).body.data).toHaveLength(1) // dispatcher's window doesn't count
    factFind.mockResolvedValue([etaFact(false)])
    expect((await get(ETA_QS)).body.data).toHaveLength(1) // a date alone doesn't
    factFind.mockResolvedValue([etaFact(true)])
    expect((await get(ETA_QS)).body.data).toEqual([])
  })

  it('the driver’s arrival clears it, on a trip activity or a local act', async () => {
    const arrived = (itemKey: string) => ({
      itemKey,
      basis: 'ARRIVED',
      day: new Date('2026-11-17T00:00:00Z'),
      windowStart: null,
      windowEnd: null,
      assertedById: 'user-1',
      assertedAt: new Date('2026-11-17T14:00:00Z'),
    })
    items(rdel(), localPack())
    expect((await get(ETA_QS)).body.data).toHaveLength(2)
    factFind.mockResolvedValue([arrived('longhaul-activity:9'), arrived('local-job-token:5:PACK')])
    expect((await get(ETA_QS)).body.data).toEqual([])
  })

  it('asks nothing for a local act when act facts could not be read', async () => {
    factFind.mockRejectedValue(new Error('pg down'))
    items(localPack())
    const { body } = await get(ETA_QS)
    expect(body.data).toEqual([])
    expect(body.meta['unavailable']).toEqual(['actFacts'])
  })

  it('is off for a client that does not say it can open the ETA editor', async () => {
    items(rdel())
    const { body } = await get()
    expect(body.data).toEqual([])
    expect(body.meta).toMatchObject({ to: TODAY, enabledRules: [] })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('is off while driver ETA submission is off', async () => {
    settings({ driverEtaSubmission: false })
    items(rdel())
    const { body } = await get(ETA_QS)
    expect(body.data).toEqual([])
    expect(body.meta['enabledRules']).toEqual([])
  })

  it('leaves the other rules reading only to today', async () => {
    settings({ driverTaskRules: ['submit-arrival-times', 'submit-eta'] })
    await get()
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ to: TODAY })
  })
})

describe('PUT /me/tasks/state', () => {
  async function put(body: unknown) {
    const res = await buildApp().request('/me/tasks/state', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }

  it("snoozes one of the caller's tasks", async () => {
    const key = 'task:submit-bol:500:order'
    const { status, body } = await put({ key, snoozedUntil: '2026-11-17T08:00:00.000Z' })
    expect(status).toBe(200)
    expect(stateUpsert).toHaveBeenCalledWith({
      where: { tenantId_userId_taskKey: { tenantId: 'tenant-1', userId: 'user-1', taskKey: key } },
      create: {
        tenantId: 'tenant-1',
        userId: 'user-1',
        taskKey: key,
        snoozedUntil: new Date('2026-11-17T08:00:00.000Z'),
      },
      update: { snoozedUntil: new Date('2026-11-17T08:00:00.000Z') },
      select: {
        id: true,
        taskKey: true,
        snoozedUntil: true,
        dismissedAt: true,
        blockedAt: true,
        blockReason: true,
      },
    })
    expect(body['data']).toEqual({
      key,
      snoozedUntil: '2026-11-17T08:00:00.000Z',
      dismissedAt: null,
      blocked: null,
      notified: 0,
      notifiedVia: null,
    })
  })

  it('dismisses, and un-dismisses', async () => {
    await put({ key: 'task:submit-bol:500:order', dismissed: true })
    expect(stateUpsert.mock.calls[0]?.[0]?.update).toEqual({
      dismissedAt: new Date(`${TODAY}T15:00:00Z`),
    })
    await put({ key: 'task:submit-bol:500:order', dismissed: false })
    expect(stateUpsert.mock.calls[1]?.[0]?.update).toEqual({ dismissedAt: null })
  })

  it.each([
    ['no change named', { key: 'task:submit-bol:500:order' }],
    ['not a task key', { key: 'longhaul-activity:1', dismissed: true }],
    ['not an instant', { key: 'task:submit-bol:500:order', snoozedUntil: 'tomorrow' }],
  ])('rejects %s with 400', async (_, body) => {
    const res = await put(body)
    expect(res.status).toBe(400)
    expect(stateUpsert).not.toHaveBeenCalled()
  })
})

describe('GET /me/tasks: trip response, weight and paperwork', () => {
  const ALL = 'enter-eta,respond-trip,enter-weight,submit-paperwork'
  const qs = (supports = ALL) => `today=${TODAY}&supports=${supports}`
  const RULES = ['respond-to-trip', 'submit-weight', 'submit-paperwork']
  const ON = { driverTripAccept: true, driverWeightEntry: true, driverPaperworkSubmit: true }
  const settings = (operations: Record<string, unknown>) =>
    tenantFind.mockResolvedValue({
      appSettings: { operations: { driverTaskRules: RULES, ...ON, ...operations } },
    })
  const TRIP = {
    id: 77,
    trip_title: 'TX to MI',
    created_by_id: 5,
    planner_win_username: 'NW\\Pat',
    planner_active: 'Y',
  }
  const items = [
    item({
      key: 'l',
      actCode: 'LOAD',
      day: '2026-11-13',
      actual: '2026-11-13',
      actualWeight: null,
    }),
    item({
      key: 'd',
      actCode: 'RDEL',
      day: '2026-11-14',
      actual: '2026-11-14',
      actualWeight: null,
    }),
  ]
  const read = (over: Record<string, unknown> = {}) =>
    fetchMock.mockResolvedValue({ items, failed: [], overCap: [], offeredTrips: [TRIP], ...over })

  beforeEach(() => {
    settings({})
    read()
    siteReady.mockResolvedValue(true)
    tenantUserList.mockResolvedValue([{ id: 'planner', legacyWindowsUsername: 'nw\\pat' }])
    responseFind.mockResolvedValue([])
    paperworkFind.mockResolvedValue([])
  })

  const rules = async (q = qs()) => (await get(q)).body.data.map((t) => t.rule)

  it('asks for all three', async () => {
    const { body } = await get(qs())
    expect(body.data.map((t) => [t.rule, t['target']])).toEqual([
      ['submit-weight', { kind: 'enter-weight', orderNum: 500 }],
      ['submit-paperwork', { kind: 'submit-paperwork', orderNum: 500 }],
      ['respond-to-trip', { kind: 'respond-trip', tripId: 77 }],
    ])
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ offeredTrips: true })
  })

  it('sends none to a build that cannot open them, and reads nothing for them', async () => {
    const { body } = await get(qs('enter-eta'))
    expect(body.meta['enabledRules']).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(siteReady).not.toHaveBeenCalled()
  })

  it.each([
    ['driverTripAccept', 'respond-to-trip'],
    ['driverWeightEntry', 'submit-weight'],
    ['driverPaperworkSubmit', 'submit-paperwork'],
  ])('drops only its own rule while %s is off', async (setting, rule) => {
    settings({ [setting]: false })
    expect(new Set(await rules())).toEqual(new Set(RULES.filter((r) => r !== rule)))
  })

  it("asks for no paperwork the office's MoveManager can't take", async () => {
    siteReady.mockResolvedValue(false)
    expect(await rules()).toEqual(['submit-weight', 'respond-to-trip'])
    expect(paperworkFind).not.toHaveBeenCalled()
  })

  it('clears once the weight, the paperwork and the answer are in', async () => {
    read({ items: items.map((i) => ({ ...i, actualWeight: 8420 })) })
    paperworkFind.mockResolvedValue([{ orderNum: 500 }])
    responseFind.mockResolvedValue([
      { tripId: 77, kind: 'accept', status: 'pending', createdAt: new Date() },
    ])
    expect(await rules()).toEqual([])
    // An unfinished create is not a submission.
    expect(paperworkFind.mock.calls[0]?.[0]?.where).toEqual({
      orderNum: { in: [500] },
      status: { in: ['submitted', 'received'] },
    })
  })

  it('asks again when the planner rejected a decline', async () => {
    responseFind.mockResolvedValue([
      { tripId: 77, kind: 'decline', status: 'rejected', createdAt: new Date() },
    ])
    expect(await rules()).toContain('respond-to-trip')
  })

  it.each([
    ['has no Windows username', { planner_win_username: null }],
    ['is inactive', { planner_active: 'N' }],
    ['has no Pegasus login', { planner_win_username: 'NW\\sam' }],
    ['is missing', { created_by_id: 0 }],
  ])('asks for no answer when the planner %s', async (_, over) => {
    read({ offeredTrips: [{ ...TRIP, ...over }] })
    expect(await rules()).not.toContain('respond-to-trip')
  })

  it('asks for nothing it could not check, and says so', async () => {
    paperworkFind.mockRejectedValue(new Error('pg down'))
    responseFind.mockRejectedValue(new Error('pg down'))
    const { status, body } = await get(qs())
    expect(status).toBe(200)
    expect(body.data.map((t) => t.rule)).toEqual(['submit-weight'])
    expect(body.meta['unavailable']).toEqual(['paperwork', 'offeredTrips'])
  })

  it('reports offered trips MoveManager could not read', async () => {
    read({ offeredTrips: null })
    expect((await get(qs())).body.meta['unavailable']).toEqual(['offeredTrips'])
  })

  it('refuses to block a trip task: the answer is Decline', async () => {
    const res = await buildApp().request('/me/tasks/state', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        key: 'task:respond-to-trip:77:trip',
        blocked: { reason: 'No' },
        today: TODAY,
      }),
    })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'TASK_NOT_BLOCKABLE' })
    expect(stateUpsert).not.toHaveBeenCalled()
  })
})
