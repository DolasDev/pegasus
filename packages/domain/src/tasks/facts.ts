// ---------------------------------------------------------------------------
// The task fact catalog (task queue Phase 3c-2): what a task predicate may read.
//
// A fact is addressed by a dotted path and has a type; predicates are checked
// against this catalog when they are written, so a typo or a wrong-typed value
// is a 400, not a task that silently never closes.
//
//   order.<milestone>.plannedSet | actualSet        bool    legacy order read
//   order.<milestone>.daysUntilPlanned | daysSinceActual
//                                                   number  null when the date is missing
//   order.serviceStatus                             string
//   documents.<type>                                bool    an ACTIVE document of that type
//   driver.<actCode>.done                           bool    a DONE itinerary act fact
//   tasks.<definitionKey>.status                    enum    newest sibling cloud task, or `none`
//
// milestone ∈ survey | pack | load | delivery (delivery = DelResidence).
//
// Booleans and the task-status enum are TOTAL wherever their source was read:
// "no BOL yet" is `documents.bol eq false`. A value is unknown (null) only when
// its source is unavailable, or for a number whose date is missing.
//
// Pure: the API reads the rows; this module turns them into values.
// ---------------------------------------------------------------------------

import {
  TASK_PREDICATE_LIMITS,
  TASK_PREDICATE_OPS,
  type TaskFactValue,
  type TaskPredicate,
  type TaskPredicateOp,
} from './predicate'

export const ORDER_MILESTONES = ['survey', 'pack', 'load', 'delivery'] as const
export type OrderMilestone = (typeof ORDER_MILESTONES)[number]

export const SIBLING_TASK_STATUSES = ['none', 'open', 'blocked', 'done', 'cancelled'] as const
export type SiblingTaskStatus = (typeof SIBLING_TASK_STATUSES)[number]

export type TaskFactType = 'bool' | 'number' | 'string' | 'taskStatus'
/** Where a fact comes from: `order` needs a legacy (tunnel) read; `cloud` is the platform's own rows. */
export type TaskFactSource = 'order' | 'cloud'

export interface TaskFactSpec {
  /** The path pattern, as authors see it, e.g. `documents.<type>`. */
  pattern: string
  type: TaskFactType
  source: TaskFactSource
  description: string
  /** The allowed values of an enum fact. */
  values?: readonly string[]
  example: string
}

interface CatalogEntry extends TaskFactSpec {
  re: RegExp
}

const M = ORDER_MILESTONES.join('|')

const CATALOG: readonly CatalogEntry[] = [
  {
    pattern: 'order.<milestone>.plannedSet',
    re: new RegExp(`^order\\.(${M})\\.plannedSet$`),
    type: 'bool',
    source: 'order',
    description:
      'The milestone has a planned date. milestone: survey, pack, load or delivery (delivery to the residence).',
    example: 'order.delivery.plannedSet',
  },
  {
    pattern: 'order.<milestone>.actualSet',
    re: new RegExp(`^order\\.(${M})\\.actualSet$`),
    type: 'bool',
    source: 'order',
    description: 'The milestone has an actual date (it happened).',
    example: 'order.load.actualSet',
  },
  {
    pattern: 'order.<milestone>.daysUntilPlanned',
    re: new RegExp(`^order\\.(${M})\\.daysUntilPlanned$`),
    type: 'number',
    source: 'order',
    description:
      'Whole days from today (UTC) to the planned date; negative once it has passed. Unknown when there is no planned date.',
    example: 'order.delivery.daysUntilPlanned',
  },
  {
    pattern: 'order.<milestone>.daysSinceActual',
    re: new RegExp(`^order\\.(${M})\\.daysSinceActual$`),
    type: 'number',
    source: 'order',
    description:
      'Whole days from the actual date to today (UTC). Unknown when there is no actual date.',
    example: 'order.load.daysSinceActual',
  },
  {
    pattern: 'order.serviceStatus',
    re: /^order\.serviceStatus$/,
    type: 'string',
    source: 'order',
    description: "The order's MoveManager service status, as MoveManager stores it.",
    example: 'order.serviceStatus',
  },
  {
    pattern: 'documents.<type>',
    re: /^documents\.([a-z0-9_]{1,64})$/,
    type: 'bool',
    source: 'cloud',
    description:
      'The order has an active uploaded document of that type (e.g. bol, weight_ticket). False when it has none.',
    example: 'documents.bol',
  },
  {
    pattern: 'driver.<actCode>.done',
    re: /^driver\.([A-Za-z0-9_]{1,16})\.done$/,
    type: 'bool',
    source: 'cloud',
    description: 'A driver marked an itinerary act with that act code done on the order.',
    example: 'driver.DEL.done',
  },
  {
    pattern: 'tasks.<definitionKey>.status',
    re: /^tasks\.([a-z0-9][a-z0-9_-]{0,63})\.status$/,
    type: 'taskStatus',
    source: 'cloud',
    values: SIBLING_TASK_STATUSES,
    description:
      "The newest cloud task on the same order created from that definition: open, blocked, done, cancelled, or none when there isn't one.",
    example: 'tasks.confirm-oa.status',
  },
]

/** The catalog as authors see it (GET /pegii/tasks/facts). */
export const TASK_FACT_CATALOG: readonly TaskFactSpec[] = CATALOG.map(
  ({ re: _re, ...spec }) => spec,
)

/** The operators each fact type accepts. */
export const TASK_FACT_OPS: Readonly<Record<TaskFactType, readonly TaskPredicateOp[]>> = {
  bool: ['eq', 'neq'],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'nin'],
  string: ['eq', 'neq', 'in', 'nin', 'contains'],
  taskStatus: ['eq', 'neq', 'in', 'nin'],
}

/** The catalog entry a path matches, or null. */
export function lookupTaskFact(path: string): TaskFactSpec | null {
  const entry = CATALOG.find((e) => e.re.test(path))
  if (!entry) return null
  const { re: _re, ...spec } = entry
  return spec
}

/** Does any path need the legacy order read? */
export function needsOrderFacts(paths: readonly string[]): boolean {
  return paths.some((p) => p.startsWith('order.'))
}

// ── validation ─────────────────────────────────────────────────────────────

export type TaskPredicateValidation = { ok: true } | { ok: false; code: string; error: string }

const fail = (code: string, error: string): TaskPredicateValidation => ({ ok: false, code, error })

function valueFits(type: TaskFactType, spec: TaskFactSpec, v: unknown): boolean {
  switch (type) {
    case 'bool':
      return typeof v === 'boolean'
    case 'number':
      return typeof v === 'number' && Number.isFinite(v)
    case 'string':
      return typeof v === 'string' && v.length <= 200
    case 'taskStatus':
      return typeof v === 'string' && (spec.values ?? []).includes(v)
  }
}

/**
 * Check a predicate's shape, size, fact paths, operators and value types.
 * `null` / absent is valid (no predicate).
 */
export function validateTaskPredicate(node: unknown): TaskPredicateValidation {
  if (node === null || node === undefined) return { ok: true }
  let rules = 0
  const walk = (n: unknown, depth: number, at: string): TaskPredicateValidation => {
    if (depth > TASK_PREDICATE_LIMITS.maxDepth) {
      return fail('VALIDATION_ERROR', `${at}: nested deeper than ${TASK_PREDICATE_LIMITS.maxDepth}`)
    }
    if (typeof n !== 'object' || n === null || Array.isArray(n)) {
      return fail('VALIDATION_ERROR', `${at}: must be an object`)
    }
    const obj = n as Record<string, unknown>
    const keys = Object.keys(obj)
    for (const group of ['all', 'any'] as const) {
      if (group in obj) {
        if (keys.length !== 1) {
          return fail('VALIDATION_ERROR', `${at}: a group has exactly one key, "${group}"`)
        }
        const children = obj[group]
        if (!Array.isArray(children) || children.length === 0) {
          return fail('VALIDATION_ERROR', `${at}.${group}: must be a non-empty array`)
        }
        for (let i = 0; i < children.length; i++) {
          const r = walk(children[i], depth + 1, `${at}.${group}[${i}]`)
          if (!r.ok) return r
        }
        return { ok: true }
      }
    }
    rules += 1
    if (rules > TASK_PREDICATE_LIMITS.maxRules) {
      return fail('VALIDATION_ERROR', `more than ${TASK_PREDICATE_LIMITS.maxRules} rules`)
    }
    const extra = keys.filter((k) => !['path', 'op', 'value'].includes(k))
    if (extra.length > 0) {
      return fail('VALIDATION_ERROR', `${at}: unknown key(s) ${extra.join(', ')}`)
    }
    const { path, op, value } = obj
    if (typeof path !== 'string') return fail('VALIDATION_ERROR', `${at}.path: must be a string`)
    const spec = lookupTaskFact(path)
    if (!spec) {
      return fail(
        'UNKNOWN_TASK_FACT',
        `${at}.path: unknown fact "${path}" (see GET /pegii/tasks/facts)`,
      )
    }
    if (typeof op !== 'string' || !(TASK_PREDICATE_OPS as readonly string[]).includes(op)) {
      return fail('VALIDATION_ERROR', `${at}.op: must be one of ${TASK_PREDICATE_OPS.join(', ')}`)
    }
    const allowed = TASK_FACT_OPS[spec.type]
    if (!allowed.includes(op as TaskPredicateOp)) {
      return fail(
        'VALIDATION_ERROR',
        `${at}.op: "${op}" doesn't apply to ${path} (${spec.type}); use ${allowed.join(', ')}`,
      )
    }
    if (op === 'in' || op === 'nin') {
      if (
        !Array.isArray(value) ||
        value.length === 0 ||
        value.length > TASK_PREDICATE_LIMITS.maxInValues ||
        !value.every((v) => valueFits(spec.type, spec, v))
      ) {
        return fail(
          'VALIDATION_ERROR',
          `${at}.value: "${op}" needs a non-empty array (≤ ${TASK_PREDICATE_LIMITS.maxInValues}) of ${describe(spec)}`,
        )
      }
    } else if (!valueFits(spec.type, spec, value)) {
      return fail('VALIDATION_ERROR', `${at}.value: must be ${describe(spec)}`)
    }
    return { ok: true }
  }
  return walk(node, 1, 'predicate')
}

function describe(spec: TaskFactSpec): string {
  if (spec.type === 'taskStatus') return `one of ${(spec.values ?? []).join(', ')}`
  if (spec.type === 'bool') return 'true or false'
  return `a ${spec.type}`
}

// ── fact derivation ────────────────────────────────────────────────────────

/** The order facts, by path. Built from a native (serialized) legacy order. */
export type OrderFacts = Readonly<Record<string, TaskFactValue>>

const NATIVE_MILESTONE: Record<OrderMilestone, string> = {
  survey: 'Survey',
  pack: 'Pack',
  load: 'Load',
  delivery: 'DelResidence',
}

const DAY_MS = 24 * 60 * 60 * 1000

/** `YYYY-MM-DD…` → UTC midnight ms; anything else → null. */
function dayMs(v: unknown): number | null {
  if (typeof v !== 'string') return null
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v)
  if (!m) return null
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(ms) ? null : ms
}

const utcMidnight = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())

/**
 * Every `order.*` fact for one native order (the legacy Sale's `KeyMoveDates`
 * and `Survey.SerivceStatus`). Booleans are total; day counts are null when
 * their date is missing.
 */
export function deriveOrderFacts(native: unknown, today: Date): OrderFacts {
  const root =
    typeof native === 'object' && native !== null ? (native as Record<string, unknown>) : {}
  const dates = (root['KeyMoveDates'] ?? {}) as Record<string, unknown> | null
  const todayMs = utcMidnight(today)
  const facts: Record<string, TaskFactValue> = {}
  for (const m of ORDER_MILESTONES) {
    const block = ((dates ?? {})[NATIVE_MILESTONE[m]] ?? {}) as Record<string, unknown> | null
    const planned = dayMs(block?.['Planned'])
    const actual = dayMs(block?.['Actual'])
    facts[`order.${m}.plannedSet`] = planned !== null
    facts[`order.${m}.actualSet`] = actual !== null
    facts[`order.${m}.daysUntilPlanned`] =
      planned === null ? null : Math.round((planned - todayMs) / DAY_MS)
    facts[`order.${m}.daysSinceActual`] =
      actual === null ? null : Math.round((todayMs - actual) / DAY_MS)
  }
  const survey = (root['Survey'] ?? null) as Record<string, unknown> | null
  const status = survey?.['SerivceStatus'] // pegII's misspelling, verbatim
  facts['order.serviceStatus'] = typeof status === 'string' ? status : null
  return facts
}

/** The platform's own facts about one order. */
export interface CloudOrderFacts {
  /** Document types with an ACTIVE document on the order. */
  documentTypes: ReadonlySet<string>
  /** Act codes a driver marked DONE on the order. */
  doneActCodes: ReadonlySet<string>
  /** The newest cloud task per definition key on the order. */
  taskStatusByDefinition: ReadonlyMap<string, Exclude<SiblingTaskStatus, 'none'>>
}

export interface TaskFactSources {
  /** null = the order could not be read (or the tenant has no MoveManager site). */
  order: OrderFacts | null
  /** null = the cloud facts could not be read. */
  cloud: CloudOrderFacts | null
}

/** A resolver for evaluateTaskPredicate over one order's facts. Unknown → null. */
export function taskFactResolver(sources: TaskFactSources): (path: string) => TaskFactValue {
  return (path) => {
    if (path.startsWith('order.')) {
      if (!sources.order) return null
      return path in sources.order ? (sources.order[path] ?? null) : null
    }
    const cloud = sources.cloud
    if (!cloud) return null
    let m = /^documents\.([a-z0-9_]{1,64})$/.exec(path)
    if (m) return cloud.documentTypes.has(m[1] as string)
    m = /^driver\.([A-Za-z0-9_]{1,16})\.done$/.exec(path)
    if (m) return cloud.doneActCodes.has(m[1] as string)
    m = /^tasks\.([a-z0-9][a-z0-9_-]{0,63})\.status$/.exec(path)
    if (m) return cloud.taskStatusByDefinition.get(m[1] as string) ?? 'none'
    return null
  }
}

export type { TaskPredicate }
