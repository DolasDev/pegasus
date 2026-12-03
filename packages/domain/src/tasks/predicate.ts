// ---------------------------------------------------------------------------
// Task predicates (task queue Phase 3c-2): when a task applies, and when it is
// done, as data a tenant can write.
//
// The shape is the Workflow event-trigger filter's (apps/api lib/event-filter.ts)
// so tenants learn one language: a rule `{path, op, value}` or a group
// `{all: [...]}` / `{any: [...]}`. The semantics are stricter:
//
// - THREE-VALUED. A fact is a value or `null` = UNKNOWN: its source could not be
//   read (the order read failed, the tenant has no MoveManager site) OR it simply
//   has no value (no planned delivery date yet). Any rule over an unknown value
//   is unknown, for every operator; `all` is unknown unless some child is false,
//   `any` is unknown unless some child is true (Kleene). The sweeper acts only
//   on a definite answer, so a missing date or a down site can never cancel or
//   complete a task by accident.
// - TYPED. Operators must fit the fact's type (facts.ts). `exists` is not
//   offered: every fact is a value or unknown, so it would have no false case.
//
// Pure: no I/O. `resolve(path)` supplies the facts.
// ---------------------------------------------------------------------------

export const TASK_PREDICATE_OPS = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'nin',
  'contains',
] as const
export type TaskPredicateOp = (typeof TASK_PREDICATE_OPS)[number]

export type TaskPredicateRule = { path: string; op: TaskPredicateOp; value: unknown }
export type TaskPredicate = TaskPredicateRule | { all: TaskPredicate[] } | { any: TaskPredicate[] }

/** A fact's value; `null` = unknown. */
export type TaskFactValue = string | number | boolean | null

/** The answer: definitely true, definitely false, or not knowable from the facts. */
export type TaskPredicateResult = true | false | 'unknown'

/** Stored predicates stay small and cheap to evaluate. */
export const TASK_PREDICATE_LIMITS = { maxDepth: 4, maxRules: 20, maxInValues: 50 } as const

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function applyRule(rule: TaskPredicateRule, actual: TaskFactValue): TaskPredicateResult {
  if (actual === null) return 'unknown'
  const { op, value } = rule
  switch (op) {
    case 'eq':
      return actual === value
    case 'neq':
      return actual !== value
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof actual !== 'number' || typeof value !== 'number') return 'unknown'
      if (op === 'gt') return actual > value
      if (op === 'gte') return actual >= value
      if (op === 'lt') return actual < value
      return actual <= value
    }
    case 'in':
    case 'nin': {
      if (!Array.isArray(value)) return 'unknown'
      const hit = value.includes(actual)
      return op === 'in' ? hit : !hit
    }
    case 'contains':
      if (typeof actual !== 'string' || typeof value !== 'string') return 'unknown'
      return actual.includes(value)
    default:
      return 'unknown'
  }
}

/**
 * Evaluate `node` over the facts `resolve` supplies. Never throws: anything
 * malformed that escaped validation is unknown, never a definite answer.
 */
export function evaluateTaskPredicate(
  node: TaskPredicate,
  resolve: (path: string) => TaskFactValue,
): TaskPredicateResult {
  if (!isObject(node)) return 'unknown'
  if ('all' in node) {
    if (!Array.isArray(node.all)) return 'unknown'
    let unknown = false
    for (const child of node.all) {
      const r = evaluateTaskPredicate(child, resolve)
      if (r === false) return false
      if (r === 'unknown') unknown = true
    }
    return unknown ? 'unknown' : true
  }
  if ('any' in node) {
    if (!Array.isArray(node.any)) return 'unknown'
    let unknown = false
    for (const child of node.any) {
      const r = evaluateTaskPredicate(child, resolve)
      if (r === true) return true
      if (r === 'unknown') unknown = true
    }
    return unknown ? 'unknown' : false
  }
  const rule = node as TaskPredicateRule
  if (typeof rule.path !== 'string') return 'unknown'
  return applyRule(rule, resolve(rule.path))
}

/** Every fact path a predicate reads. */
export function taskPredicatePaths(node: TaskPredicate | null | undefined): string[] {
  if (!isObject(node)) return []
  if ('all' in node && Array.isArray(node.all)) return node.all.flatMap(taskPredicatePaths)
  if ('any' in node && Array.isArray(node.any)) return node.any.flatMap(taskPredicatePaths)
  const path = (node as TaskPredicateRule).path
  return typeof path === 'string' ? [path] : []
}

/** JSON with object keys sorted, so two predicates that differ only in key order compare equal. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isObject(value)) {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}
