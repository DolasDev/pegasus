import { describe, it, expect } from 'vitest'
import {
  canonicalJson,
  evaluateTaskPredicate,
  taskPredicatePaths,
  type TaskFactValue,
  type TaskPredicate,
} from '../predicate'
import {
  TASK_FACT_CATALOG,
  deriveOrderFacts,
  lookupTaskFact,
  needsOrderFacts,
  taskFactResolver,
  validateTaskPredicate,
  type CloudOrderFacts,
} from '../facts'

const facts =
  (values: Record<string, TaskFactValue>) =>
  (path: string): TaskFactValue =>
    path in values ? (values[path] ?? null) : null

const rule = (path: string, op: string, value: unknown) => ({ path, op, value }) as TaskPredicate

describe('evaluateTaskPredicate', () => {
  it.each([
    ['eq', 3, 3, true],
    ['eq', 3, 4, false],
    ['neq', 'A', 'B', true],
    ['gt', 5, 4, true],
    ['gte', 4, 4, true],
    ['lt', 4, 4, false],
    ['lte', 4, 4, true],
    ['in', 'open', ['open', 'blocked'], true],
    ['nin', 'open', ['open', 'blocked'], false],
    ['contains', 'Booked - firm', 'firm', true],
  ] as const)('%s: %j vs %j is %j', (op, actual, value, expected) => {
    expect(evaluateTaskPredicate(rule('x', op, value), facts({ x: actual }))).toBe(expected)
  })

  it('a rule over an unknown value is unknown, for every operator', () => {
    for (const op of ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'nin', 'contains']) {
      const value = op === 'in' || op === 'nin' ? [1] : 1
      expect(evaluateTaskPredicate(rule('x', op, value), facts({ x: null }))).toBe('unknown')
      expect(evaluateTaskPredicate(rule('missing', op, value), facts({}))).toBe('unknown')
    }
  })

  it('a type mismatch that escaped validation is unknown, never definite', () => {
    expect(evaluateTaskPredicate(rule('x', 'gt', 1), facts({ x: 'a' }))).toBe('unknown')
    expect(evaluateTaskPredicate(rule('x', 'contains', 'a'), facts({ x: 3 }))).toBe('unknown')
    expect(evaluateTaskPredicate(rule('x', 'in', 'a'), facts({ x: 'a' }))).toBe('unknown')
  })

  describe('groups are Kleene', () => {
    const T = rule('t', 'eq', true)
    const F = rule('f', 'eq', true)
    const U = rule('u', 'eq', true)
    const resolve = facts({ t: true, f: false })

    it.each([
      [[T, T], true],
      [[T, F], false],
      [[T, U], 'unknown'],
      [[F, U], false],
      [[U, U], 'unknown'],
    ] as const)('all %#', (children, expected) => {
      expect(evaluateTaskPredicate({ all: [...children] }, resolve)).toBe(expected)
    })

    it.each([
      [[F, F], false],
      [[T, F], true],
      [[F, U], 'unknown'],
      [[T, U], true],
      [[U, U], 'unknown'],
    ] as const)('any %#', (children, expected) => {
      expect(evaluateTaskPredicate({ any: [...children] }, resolve)).toBe(expected)
    })

    it('nests', () => {
      expect(evaluateTaskPredicate({ all: [T, { any: [F, U] }] }, resolve)).toBe('unknown')
      expect(evaluateTaskPredicate({ any: [F, { all: [T, T] }] }, resolve)).toBe(true)
    })
  })

  it('anything malformed is unknown', () => {
    const resolve = facts({ x: 1 })
    expect(evaluateTaskPredicate(null as unknown as TaskPredicate, resolve)).toBe('unknown')
    expect(evaluateTaskPredicate({ all: 'x' } as unknown as TaskPredicate, resolve)).toBe('unknown')
    expect(
      evaluateTaskPredicate({ path: 1, op: 'eq', value: 1 } as unknown as TaskPredicate, resolve),
    ).toBe('unknown')
  })
})

describe('taskPredicatePaths / canonicalJson', () => {
  it('collects every path', () => {
    expect(
      taskPredicatePaths({
        all: [rule('a', 'eq', 1), { any: [rule('b', 'eq', 1), rule('c', 'eq', 1)] }],
      }),
    ).toEqual(['a', 'b', 'c'])
    expect(taskPredicatePaths(null)).toEqual([])
  })

  it('canonical JSON ignores key order', () => {
    expect(canonicalJson({ path: 'a', op: 'eq', value: 1 })).toBe(
      canonicalJson({ value: 1, op: 'eq', path: 'a' }),
    )
    expect(canonicalJson({ all: [{ b: 1, a: 2 }] })).toBe('{"all":[{"a":2,"b":1}]}')
  })
})

describe('the fact catalog', () => {
  it.each([
    ['order.delivery.actualSet', 'bool', 'order'],
    ['order.pack.daysUntilPlanned', 'number', 'order'],
    ['order.serviceStatus', 'string', 'order'],
    ['documents.bol', 'bool', 'cloud'],
    ['driver.DEL.done', 'bool', 'cloud'],
    ['tasks.confirm-oa.status', 'taskStatus', 'cloud'],
  ] as const)('%s is a %s fact from %s', (path, type, source) => {
    expect(lookupTaskFact(path)).toMatchObject({ type, source })
  })

  it.each(['order.delivery', 'order.eta.actualSet', 'documents.BOL', 'tasks.X.status', 'foo'])(
    'rejects %s',
    (path) => {
      expect(lookupTaskFact(path)).toBeNull()
    },
  )

  it('every catalog example matches its own pattern', () => {
    for (const spec of TASK_FACT_CATALOG)
      expect(lookupTaskFact(spec.example)?.pattern).toBe(spec.pattern)
  })

  it('needsOrderFacts is true only for order.* paths', () => {
    expect(needsOrderFacts(['documents.bol', 'order.load.actualSet'])).toBe(true)
    expect(needsOrderFacts(['documents.bol'])).toBe(false)
  })
})

describe('validateTaskPredicate', () => {
  it.each([
    null,
    undefined,
    rule('documents.bol', 'eq', true),
    rule('order.delivery.daysUntilPlanned', 'lte', 7),
    rule('tasks.confirm-oa.status', 'in', ['done', 'cancelled']),
    rule('order.serviceStatus', 'contains', 'Booked'),
    { all: [rule('documents.bol', 'eq', true), { any: [rule('driver.DEL.done', 'neq', false)] }] },
  ])('accepts %j', (p) => {
    expect(validateTaskPredicate(p)).toEqual({ ok: true })
  })

  it.each([
    ['an unknown fact', rule('documents.BOL', 'eq', true), 'UNKNOWN_TASK_FACT'],
    ['exists (not offered)', rule('documents.bol', 'exists', true), 'VALIDATION_ERROR'],
    ['an ordered op on a bool', rule('documents.bol', 'gt', 1), 'VALIDATION_ERROR'],
    ['contains on a task status', rule('tasks.a.status', 'contains', 'do'), 'VALIDATION_ERROR'],
    ['a string for a bool', rule('documents.bol', 'eq', 'true'), 'VALIDATION_ERROR'],
    ['a status outside the enum', rule('tasks.a.status', 'eq', 'closed'), 'VALIDATION_ERROR'],
    ['an empty in', rule('tasks.a.status', 'in', []), 'VALIDATION_ERROR'],
    ['a non-array in', rule('order.load.daysSinceActual', 'in', 3), 'VALIDATION_ERROR'],
    ['an extra rule key', { ...rule('documents.bol', 'eq', true), x: 1 }, 'VALIDATION_ERROR'],
    ['an empty group', { all: [] }, 'VALIDATION_ERROR'],
    [
      'a group with a sibling key',
      { all: [rule('documents.bol', 'eq', true)], x: 1 },
      'VALIDATION_ERROR',
    ],
    ['a non-object', 'documents.bol', 'VALIDATION_ERROR'],
  ])('rejects %s', (_name, p, code) => {
    const r = validateTaskPredicate(p)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe(code)
  })

  it('caps depth and rule count', () => {
    const leaf = rule('documents.bol', 'eq', true)
    let deep: unknown = leaf
    for (let i = 0; i < 4; i++) deep = { all: [deep] }
    expect(validateTaskPredicate(deep).ok).toBe(false)
    expect(validateTaskPredicate({ all: Array.from({ length: 21 }, () => leaf) }).ok).toBe(false)
    expect(validateTaskPredicate({ all: Array.from({ length: 20 }, () => leaf) }).ok).toBe(true)
  })
})

describe('deriveOrderFacts', () => {
  const today = new Date('2026-12-03T15:00:00Z')

  it('derives booleans and whole-day counts from KeyMoveDates', () => {
    const f = deriveOrderFacts(
      {
        KeyMoveDates: {
          Load: { Planned: '2026-12-01', Actual: '2026-11-30T00:00:00' },
          DelResidence: { Planned: '2026-12-10', Actual: null },
        },
        Survey: { SerivceStatus: 'Booked' },
      },
      today,
    )
    expect(f).toMatchObject({
      'order.load.plannedSet': true,
      'order.load.actualSet': true,
      'order.load.daysUntilPlanned': -2,
      'order.load.daysSinceActual': 3,
      'order.delivery.plannedSet': true,
      'order.delivery.actualSet': false,
      'order.delivery.daysUntilPlanned': 7,
      'order.delivery.daysSinceActual': null,
      'order.serviceStatus': 'Booked',
    })
  })

  it('a missing date is a false boolean and an unknown number', () => {
    const f = deriveOrderFacts({}, today)
    expect(f['order.pack.plannedSet']).toBe(false)
    expect(f['order.pack.daysUntilPlanned']).toBeNull()
    expect(f['order.serviceStatus']).toBeNull()
    expect(deriveOrderFacts(null, today)['order.survey.actualSet']).toBe(false)
  })

  it('no planned delivery date never reads as "not applicable"', () => {
    // The case that would cancel real work if a missing value were false.
    const resolve = taskFactResolver({ order: deriveOrderFacts({}, today), cloud: null })
    expect(evaluateTaskPredicate(rule('order.delivery.daysUntilPlanned', 'lte', 7), resolve)).toBe(
      'unknown',
    )
  })
})

describe('taskFactResolver', () => {
  const cloud: CloudOrderFacts = {
    documentTypes: new Set(['bol']),
    doneActCodes: new Set(['DEL']),
    taskStatusByDefinition: new Map([['confirm-oa', 'done']]),
  }

  it('resolves cloud facts, totally', () => {
    const r = taskFactResolver({ order: null, cloud })
    expect(r('documents.bol')).toBe(true)
    expect(r('documents.weight_ticket')).toBe(false)
    expect(r('driver.DEL.done')).toBe(true)
    expect(r('driver.PACK.done')).toBe(false)
    expect(r('tasks.confirm-oa.status')).toBe('done')
    expect(r('tasks.other.status')).toBe('none')
  })

  it('an unavailable source is unknown', () => {
    const r = taskFactResolver({ order: null, cloud: null })
    expect(r('order.load.actualSet')).toBeNull()
    expect(r('documents.bol')).toBeNull()
    expect(r('not.a.fact')).toBeNull()
  })

  it('a down site leaves a satisfiedWhen on order facts unknown (no auto-close)', () => {
    const r = taskFactResolver({ order: null, cloud })
    expect(
      evaluateTaskPredicate(
        { all: [rule('documents.bol', 'eq', true), rule('order.delivery.actualSet', 'eq', true)] },
        r,
      ),
    ).toBe('unknown')
  })
})

describe('edges a stored predicate can still reach', () => {
  it('a malformed rule that escaped validation is unknown, never a definite answer', () => {
    const r = facts({ 'documents.bol': true })
    expect(evaluateTaskPredicate(rule('documents.bol', 'bogus', true), r)).toBe('unknown')
    expect(evaluateTaskPredicate({ op: 'eq', value: true } as unknown as TaskPredicate, r)).toBe(
      'unknown',
    )
  })

  it('taskPredicatePaths skips a rule with no string path', () => {
    expect(taskPredicatePaths({ op: 'eq', value: 1 } as unknown as TaskPredicate)).toEqual([])
  })

  it('canonicalJson writes undefined as null', () => {
    expect(canonicalJson(undefined)).toBe('null')
    expect(canonicalJson([undefined, 1])).toBe('[null,1]')
  })

  it('validation refuses a rule whose path is not a string', () => {
    expect(validateTaskPredicate({ path: 7, op: 'eq', value: true })).toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
    })
  })

  it('an unknown fact names the public catalog route', () => {
    const v = validateTaskPredicate({ path: 'nope', op: 'eq', value: true })
    expect(v).toMatchObject({ ok: false, code: 'UNKNOWN_TASK_FACT' })
    expect(v.ok ? '' : v.error).toContain('GET /api/v1/task-facts')
  })

  it('a taskStatus value outside the vocabulary names the vocabulary', () => {
    const v = validateTaskPredicate({ path: 'tasks.k.status', op: 'eq', value: 'finished' })
    expect(v.ok ? '' : v.error).toContain('one of none, open, blocked, done, cancelled')
  })

  it('a null KeyMoveDates or an unparseable date leaves the milestones unset', () => {
    const today = new Date('2026-12-03T12:00:00Z')
    const none = deriveOrderFacts({ KeyMoveDates: null }, today)
    expect(none['order.load.plannedSet']).toBe(false)
    expect(none['order.load.daysUntilPlanned']).toBeNull()
    const junk = deriveOrderFacts({ KeyMoveDates: { Load: { Planned: 'TBD' } } }, today)
    expect(junk['order.load.plannedSet']).toBe(false)
  })

  it('the resolver answers unknown for a path no source has', () => {
    const r = taskFactResolver({
      order: {},
      cloud: {
        documentTypes: new Set(),
        doneActCodes: new Set(),
        taskStatusByDefinition: new Map(),
      },
    })
    expect(r('order.bogus')).toBeNull()
    expect(r('weather.today')).toBeNull()
  })
})
