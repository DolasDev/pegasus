// ---------------------------------------------------------------------------
// Task fact catalog — GET /api/v1/task-facts. PUBLIC (no auth). Task queue 3c-2.
//
// Every fact a task predicate may read (a definition's appliesWhen /
// satisfiedWhen, or create_task's satisfiedWhen), its type, the operators that
// type accepts, the size limits, and the evaluation semantics. The catalog
// itself lives in @pegasus/domain (tasks/facts.ts); the write paths validate
// against the same constant, so this list can't drift from what is accepted.
//
// Public like GET /event-catalog and GET /integrations/floors: it describes the
// platform, not tenant data, and the SDK's MCP server reads it without
// credentials. Mounted on m2mV1 ahead of the root handlers whose
// `use('*', dualAuthMiddleware)` would otherwise demand a token. Not under
// /pegii/tasks, whose GET /:taskId would read "facts" as a task id.
// ---------------------------------------------------------------------------

import { Hono } from 'hono'
import { TASK_FACT_CATALOG, TASK_FACT_OPS, TASK_PREDICATE_LIMITS } from '@pegasus/domain'
import type { AppEnv } from '../types'

export const TASK_FACTS_RESPONSE = {
  facts: TASK_FACT_CATALOG,
  operators: TASK_FACT_OPS,
  limits: TASK_PREDICATE_LIMITS,
  shape: '{path, op, value} | {all: [predicate, ...]} | {any: [predicate, ...]}',
  semantics:
    'Three-valued: a fact whose source is unavailable (no MoveManager site, a failed read) or that has no value (e.g. no planned date) is unknown, and so is any rule over it; all is unknown unless a child is false, any unless a child is true. The platform acts only on a definite answer. Booleans and task statuses are never unknown when their source was read.',
  evaluation:
    'Cloud tasks only. The task-sweeper re-evaluates each task with a predicate about every 15 minutes: satisfiedWhen true closes it as done (reason "auto: satisfied"); otherwise appliesWhen false cancels it (reason "auto: no longer applies"). A Workflow waiting on the task in await_task wakes with that outcome. create_task with a definition whose appliesWhen is false for the order is 409 TASK_NOT_APPLICABLE.',
} as const

export const taskFactsHandler = new Hono<AppEnv>()

taskFactsHandler.get('/', (c) => {
  c.header('Cache-Control', 'public, max-age=3600')
  return c.json({ data: TASK_FACTS_RESPONSE })
})
