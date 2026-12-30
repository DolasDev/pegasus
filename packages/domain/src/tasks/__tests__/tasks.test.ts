import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ETA_LEAD_DAYS,
  DRIVER_ETA_ACTIVITY_CODES,
  DRIVER_WINDOW_ONLY_ACTIVITY_CODES,
  DRIVER_TASK_RULES,
  evaluateDriverTasks,
  isDriverTaskRuleId,
  taskBucket,
  taskKey,
  type DriverTaskFacts,
  type DriverTaskRuleId,
  type TaskAct,
} from '../index'

const TODAY = '2026-11-16'

function act(over: Partial<TaskAct> = {}): TaskAct {
  return {
    itemKey: 'longhaul-activity:1',
    source: 'longhaul-activity',
    orderNum: 100,
    shipperName: 'SMITH',
    actCode: 'PACK',
    actName: 'Pack',
    kind: 'act',
    known: true,
    day: TODAY,
    legacyDone: false,
    assertedDone: null,
    tripId: 1,
    arrivalTimeSet: true,
    weightRecorded: true,
    ...over,
  }
}

function facts(
  acts: TaskAct[],
  over: Partial<DriverTaskFacts> = {},
  rules: DriverTaskRuleId[] = [...DRIVER_TASK_RULES],
): DriverTaskFacts {
  return {
    today: TODAY,
    acts,
    documentTypesByOrder: new Map(),
    enabledRules: new Set(rules),
    etaLeadDays: DEFAULT_ETA_LEAD_DAYS,
    paperworkOrders: null,
    offeredTrips: null,
    ...over,
  }
}

describe('taskBucket', () => {
  it('splits on the driver’s day', () => {
    expect(taskBucket('2026-11-15', TODAY)).toBe('overdue')
    expect(taskBucket(TODAY, TODAY)).toBe('today')
    expect(taskBucket('2026-11-17', TODAY)).toBe('upcoming')
  })
})

describe('isDriverTaskRuleId', () => {
  it('accepts only the built-in rules', () => {
    expect(isDriverTaskRuleId('submit-bol')).toBe(true)
    expect(isDriverTaskRuleId('submit-anything')).toBe(false)
    expect(isDriverTaskRuleId(3)).toBe(false)
  })
})

describe('submit-arrival-times', () => {
  const only: DriverTaskRuleId[] = ['submit-arrival-times']

  it('asks for today’s and past acts that nobody marked done', () => {
    const tasks = evaluateDriverTasks(
      facts(
        [
          act({ itemKey: 'a', day: '2026-11-14', actName: 'Load', actCode: 'LOAD' }),
          act({ itemKey: 'b', day: TODAY }),
          act({ itemKey: 'c', day: '2026-11-17' }),
        ],
        {},
        only,
      ),
    )
    expect(tasks.map((t) => t.key)).toEqual([
      taskKey('submit-arrival-times', 100, 'a'),
      taskKey('submit-arrival-times', 100, 'b'),
    ])
    expect(tasks[0]).toMatchObject({
      title: 'Mark Load done',
      due: '2026-11-14',
      target: { kind: 'mark-done', itemKey: 'a', day: '2026-11-14' },
    })
  })

  it('is satisfied by a legacy actual or the driver’s DONE fact', () => {
    const tasks = evaluateDriverTasks(
      facts(
        [act({ itemKey: 'a', legacyDone: true }), act({ itemKey: 'b', assertedDone: TODAY })],
        {},
        only,
      ),
    )
    expect(tasks).toEqual([])
  })

  it('produces nothing when the driver’s facts could not be read', () => {
    expect(evaluateDriverTasks(facts([act({ assertedDone: 'unknown' })], {}, only))).toEqual([])
  })

  it('skips storage acts, unknown tokens and code-less local days', () => {
    const tasks = evaluateDriverTasks(
      facts(
        [
          act({ itemKey: 'a', kind: 'storage', actCode: 'SITOUT' }),
          act({ itemKey: 'b', known: false, actCode: 'MILE' }),
          act({ itemKey: 'c', actCode: null }),
        ],
        {},
        only,
      ),
    )
    expect(tasks).toEqual([])
  })
})

describe('submit-bol', () => {
  const only: DriverTaskRuleId[] = ['submit-bol']
  const delivered = (over: Partial<TaskAct> = {}) =>
    act({ actCode: 'RDEL', actName: 'Delivery', legacyDone: true, ...over })

  it('asks once per order after a delivery is done, until a BOL exists', () => {
    const tasks = evaluateDriverTasks(
      facts(
        [
          delivered({ itemKey: 'a', day: '2026-11-13' }),
          delivered({ itemKey: 'b', day: '2026-11-15', actCode: 'XDEL' }),
        ],
        {},
        only,
      ),
    )
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({
      key: taskKey('submit-bol', 100, 'order'),
      due: '2026-11-15',
      target: { kind: 'upload-document', orderNum: 100, documentType: 'bol' },
    })

    const withBol = evaluateDriverTasks(
      facts([delivered()], { documentTypesByOrder: new Map([[100, new Set(['bol'])]]) }, only),
    )
    expect(withBol).toEqual([])
  })

  it('counts the driver’s DONE as done, and waits while the delivery is open', () => {
    expect(
      evaluateDriverTasks(facts([delivered({ legacyDone: false, assertedDone: TODAY })], {}, only)),
    ).toHaveLength(1)
    expect(evaluateDriverTasks(facts([delivered({ legacyDone: false })], {}, only))).toEqual([])
  })

  it('ignores other acts, and other document types', () => {
    expect(evaluateDriverTasks(facts([act({ legacyDone: true })], {}, only))).toEqual([])
    const photo = evaluateDriverTasks(
      facts([delivered()], { documentTypesByOrder: new Map([[100, new Set(['photo'])]]) }, only),
    )
    expect(photo).toHaveLength(1)
  })

  it('is due on the latest delivery, whatever order the acts arrive in', () => {
    const tasks = evaluateDriverTasks(
      facts(
        [
          delivered({ itemKey: 'late', day: '2026-11-15' }),
          delivered({ itemKey: 'early', day: '2026-11-13' }),
        ],
        {},
        only,
      ),
    )
    expect(tasks.map((t) => t.due)).toEqual(['2026-11-15'])
  })

  it('produces nothing when the documents could not be read', () => {
    expect(evaluateDriverTasks(facts([delivered()], { documentTypesByOrder: null }, only))).toEqual(
      [],
    )
  })

  it('treats a legacy actual as done even when the driver’s facts are unread', () => {
    expect(
      evaluateDriverTasks(facts([delivered({ assertedDone: 'unknown' })], {}, only)),
    ).toHaveLength(1)
    expect(
      evaluateDriverTasks(
        facts([delivered({ legacyDone: false, assertedDone: 'unknown' })], {}, only),
      ),
    ).toEqual([])
  })
})

describe('submit-weight-ticket', () => {
  const only: DriverTaskRuleId[] = ['submit-weight-ticket']
  const loaded = (over: Partial<TaskAct> = {}) =>
    act({ actCode: 'LOAD', actName: 'Load', legacyDone: true, ...over })

  it('asks after a longhaul load, until a weight ticket exists', () => {
    expect(evaluateDriverTasks(facts([loaded()], {}, only))).toMatchObject([
      {
        key: taskKey('submit-weight-ticket', 100, 'order'),
        target: { documentType: 'weight_ticket' },
      },
    ])
    expect(
      evaluateDriverTasks(facts([loaded({ source: 'order-assigned', actCode: 'R19O' })], {}, only)),
    ).toHaveLength(1)
    const ticketed = evaluateDriverTasks(
      facts(
        [loaded()],
        { documentTypesByOrder: new Map([[100, new Set(['weight_ticket'])]]) },
        only,
      ),
    )
    expect(ticketed).toEqual([])
  })

  it('does not weigh a local job’s load', () => {
    expect(evaluateDriverTasks(facts([loaded({ source: 'local-job-token' })], {}, only))).toEqual(
      [],
    )
  })
})

describe('evaluateDriverTasks', () => {
  it('runs only the enabled rules', () => {
    const acts = [act({ actCode: 'RDEL', day: '2026-11-15' })]
    expect(evaluateDriverTasks(facts(acts, {}, []))).toEqual([])
    expect(evaluateDriverTasks(facts(acts, {}, ['submit-bol']))).toEqual([])
  })

  it('breaks a tie on due and order by key', () => {
    const tasks = evaluateDriverTasks(
      facts([act({ itemKey: 'b' }), act({ itemKey: 'a' })], {}, ['submit-arrival-times']),
    )
    expect(tasks.map((t) => t.target)).toMatchObject([{ itemKey: 'a' }, { itemKey: 'b' }])
  })

  it('sorts oldest due first, then by order', () => {
    const tasks = evaluateDriverTasks(
      facts(
        [
          act({ itemKey: 'x', orderNum: 300, day: TODAY }),
          act({ itemKey: 'y', orderNum: 200, day: TODAY }),
          act({ itemKey: 'z', orderNum: 400, day: '2026-11-10' }),
          act({ itemKey: 'w', orderNum: 200, day: TODAY, actCode: 'RDEL', legacyDone: true }),
        ],
        {},
      ),
    )
    expect(tasks.map((t) => [t.orderNum, t.rule])).toEqual([
      [400, 'submit-arrival-times'],
      [200, 'submit-arrival-times'],
      [200, 'submit-bol'],
      [300, 'submit-arrival-times'],
    ])
  })
})

describe('submit-eta', () => {
  const only: DriverTaskRuleId[] = ['submit-eta']
  // TODAY = 2026-11-16; lead 2 days ⇒ acts on 11-16 .. 11-18 ask.
  const pending = (over: Partial<TaskAct> = {}) => act({ arrivalTimeSet: false, ...over })
  const local = (over: Partial<TaskAct> = {}) =>
    pending({ source: 'local-job-token', itemKey: 'local-job-token:7:PACK', tripId: null, ...over })

  it('knows the longhaul codes a driver can set an ETA on', () => {
    expect([...DRIVER_ETA_ACTIVITY_CODES].sort()).toEqual(['RDEL', 'SITIN'])
  })

  it('keeps the window-only codes (Pack, Load) out of the ETA codes submit-eta asks for', () => {
    expect([...DRIVER_WINDOW_ONLY_ACTIVITY_CODES].sort()).toEqual(['LOAD', 'PACK'])
    for (const code of DRIVER_WINDOW_ONLY_ACTIVITY_CODES) {
      expect(DRIVER_ETA_ACTIVITY_CODES.has(code)).toBe(false)
    }
  })

  it('asks for acts from today to today + lead days that have no arrival time', () => {
    const tasks = evaluateDriverTasks(
      facts(
        [
          local({ itemKey: 'past', day: '2026-11-15' }),
          local({ itemKey: 'today', day: TODAY }),
          local({ itemKey: 'edge', day: '2026-11-18' }),
          local({ itemKey: 'beyond', day: '2026-11-19' }),
        ],
        {},
        only,
      ),
    )
    expect(tasks.map((t) => t.target)).toEqual([
      { kind: 'enter-eta', itemKey: 'today', day: TODAY, tripId: null },
      { kind: 'enter-eta', itemKey: 'edge', day: '2026-11-18', tripId: null },
    ])
  })

  it('is due lead days before the act, and titled for the act', () => {
    const [t] = evaluateDriverTasks(
      facts([local({ day: '2026-11-18', actName: 'Pack' })], {}, only),
    )
    expect(t).toMatchObject({
      key: taskKey('submit-eta', 100, 'local-job-token:7:PACK'),
      rule: 'submit-eta',
      due: TODAY,
      title: 'Enter your arrival time for Pack',
    })
    // An act assigned late is already overdue on its first appearance.
    const [late] = evaluateDriverTasks(facts([local({ day: '2026-11-17' })], {}, only))
    expect(late?.due).toBe('2026-11-15')
  })

  it('honors the tenant’s lead days', () => {
    const acts = [local({ itemKey: 'a', day: '2026-11-20' })]
    expect(evaluateDriverTasks(facts(acts, { etaLeadDays: 3 }, only))).toEqual([])
    const [t] = evaluateDriverTasks(facts(acts, { etaLeadDays: 4 }, only))
    expect(t?.due).toBe(TODAY)
  })

  it('drops off once the arrival time is set, and stays quiet when unknown', () => {
    expect(evaluateDriverTasks(facts([local({ arrivalTimeSet: true })], {}, only))).toEqual([])
    expect(evaluateDriverTasks(facts([local({ arrivalTimeSet: 'unknown' })], {}, only))).toEqual([])
  })

  it('skips acts already done', () => {
    expect(evaluateDriverTasks(facts([local({ legacyDone: true })], {}, only))).toEqual([])
    expect(evaluateDriverTasks(facts([local({ assertedDone: TODAY })], {}, only))).toEqual([])
    expect(evaluateDriverTasks(facts([local({ assertedDone: 'unknown' })], {}, only))).toEqual([])
  })

  it('on a longhaul trip asks only for Delivery and SIT-in, the ETAs a driver can set', () => {
    const tasks = evaluateDriverTasks(
      facts(
        [
          pending({ itemKey: 'pack', actCode: 'PACK' }),
          pending({ itemKey: 'rdel', actCode: 'RDEL', tripId: 9 }),
          // SIT-in is a storage act everywhere else; here it still counts.
          pending({ itemKey: 'sitin', actCode: 'SITIN', kind: 'storage', tripId: 9 }),
          pending({ itemKey: 'off-trip', actCode: 'RDEL', tripId: null }),
          pending({ itemKey: 'unknown-type', actCode: 'RDEL', known: false }),
        ],
        {},
        only,
      ),
    )
    expect(tasks.map((t) => t.target)).toEqual([
      { kind: 'enter-eta', itemKey: 'rdel', day: TODAY, tripId: 9 },
      { kind: 'enter-eta', itemKey: 'sitin', day: TODAY, tripId: 9 },
    ])
  })

  it('never asks for storage or unknown acts off a trip', () => {
    const acts = [
      local({ itemKey: 's', kind: 'storage', actCode: 'WHSE' }),
      local({ itemKey: 'u', known: false }),
      local({ itemKey: 'n', actCode: null }),
    ]
    expect(evaluateDriverTasks(facts(acts, {}, only))).toEqual([])
  })

  it('covers order-assigned acts like local ones', () => {
    const tasks = evaluateDriverTasks(
      facts(
        // A trip id here would send the driver to a trip screen with no editor for this act.
        [pending({ source: 'order-assigned', itemKey: 'o', actCode: 'LOAD', tripId: 12 })],
        {},
        only,
      ),
    )
    expect(tasks.map((t) => t.target)).toEqual([
      { kind: 'enter-eta', itemKey: 'o', day: TODAY, tripId: null },
    ])
  })
})

describe('submit-weight', () => {
  const only: DriverTaskRuleId[] = ['submit-weight']
  const loaded = (over: Partial<TaskAct> = {}) =>
    act({ actCode: 'LOAD', actName: 'Load', legacyDone: true, weightRecorded: false, ...over })

  it('asks once per order after a load is done with no weight recorded', () => {
    const tasks = evaluateDriverTasks(
      facts(
        [
          loaded({ itemKey: 'a', day: '2026-11-13' }),
          loaded({ itemKey: 'b', day: '2026-11-15', actCode: 'R19O' }),
        ],
        {},
        only,
      ),
    )
    expect(tasks).toEqual([
      {
        key: taskKey('submit-weight', 100, 'order'),
        rule: 'submit-weight',
        orderNum: 100,
        shipperName: 'SMITH',
        title: 'Enter the actual weight',
        due: '2026-11-15',
        target: { kind: 'enter-weight', orderNum: 100 },
      },
    ])
  })

  it.each([
    ['a weight is recorded', { weightRecorded: true }],
    ['the weight could not be read', { weightRecorded: 'unknown' }],
    ['the load is not done', { legacyDone: false }],
    ['it is unknown whether the load is done', { legacyDone: false, assertedDone: 'unknown' }],
    ['it is a local job', { source: 'local-job-token' }],
    ['the act is not a load', { actCode: 'PACK' }],
  ] as Array<[string, Partial<TaskAct>]>)('asks for nothing when %s', (_, over) => {
    expect(evaluateDriverTasks(facts([loaded(over)], {}, only))).toEqual([])
  })
})

describe('submit-paperwork', () => {
  const only: DriverTaskRuleId[] = ['submit-paperwork']
  const delivered = (over: Partial<TaskAct> = {}) =>
    act({ actCode: 'RDEL', actName: 'Delivery', legacyDone: true, day: '2026-11-15', ...over })
  const none = { paperworkOrders: new Set<number>() }

  it('asks once per order after a longhaul delivery, until paperwork is submitted', () => {
    const acts = [delivered({ itemKey: 'a' }), delivered({ itemKey: 'b', actCode: 'XDEL' })]
    expect(evaluateDriverTasks(facts(acts, none, only))).toEqual([
      {
        key: taskKey('submit-paperwork', 100, 'order'),
        rule: 'submit-paperwork',
        orderNum: 100,
        shipperName: 'SMITH',
        title: 'Submit the paperwork',
        due: '2026-11-15',
        target: { kind: 'submit-paperwork', orderNum: 100 },
      },
    ])
    expect(evaluateDriverTasks(facts(acts, { paperworkOrders: new Set([100]) }, only))).toEqual([])
  })

  it('asks for nothing when submissions could not be read, or on a local job', () => {
    expect(evaluateDriverTasks(facts([delivered()], { paperworkOrders: null }, only))).toEqual([])
    expect(
      evaluateDriverTasks(facts([delivered({ source: 'local-job-token' })], none, only)),
    ).toEqual([])
  })
})

describe('respond-to-trip', () => {
  const only: DriverTaskRuleId[] = ['respond-to-trip']

  it('asks today for each offered trip, with no order', () => {
    const offeredTrips = [
      { tripId: 78, title: null },
      { tripId: 77, title: 'TX to MI' },
    ]
    expect(evaluateDriverTasks(facts([], { offeredTrips }, only))).toEqual([
      {
        key: 'task:respond-to-trip:77:trip',
        rule: 'respond-to-trip',
        orderNum: null,
        shipperName: null,
        title: 'Accept or decline trip 77 (TX to MI)',
        due: TODAY,
        target: { kind: 'respond-trip', tripId: 77 },
      },
      expect.objectContaining({
        key: 'task:respond-to-trip:78:trip',
        title: 'Accept or decline trip 78',
      }),
    ])
  })

  it('asks for nothing when the offered trips could not be read', () => {
    expect(evaluateDriverTasks(facts([], { offeredTrips: null }, only))).toEqual([])
  })
})
