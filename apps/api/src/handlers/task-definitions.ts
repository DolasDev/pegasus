// ---------------------------------------------------------------------------
// /pegii/task-definitions — a tenant's recurring tasks, as data (task queue
// Phase 3c-1). Mounted on the pegii runtime router, so it shares its dual auth
// (a runtime / developer API key, or a session).
//
//   GET  /task-definitions             ReadTaskDefinition     latest live version of every key
//                                                              (?includeRetired=true adds retired keys)
//   GET  /task-definitions/:key        ReadTaskDefinition     the latest version + the version list
//                                                              (?version=N for one version)
//   PUT  /task-definitions/:key        ManageTaskDefinitions  write a new version (201), or answer
//                                                              the latest unchanged (200, created: false)
//   POST /task-definitions/:key/retire ManageTaskDefinitions  retire every version
//
// Versions are immutable; a task keeps the (key, version) it was created from
// (Steve, Q4). Not billable: it changes nothing outside the platform.
// Predicates (3c-2): `appliesWhen` / `satisfiedWhen` are checked against the
// task fact catalog (@pegasus/domain validateTaskPredicate; GET
// GET /api/v1/task-facts lists it) and copied onto each task at create time.
// ---------------------------------------------------------------------------

import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { z } from 'zod'
import type { AppEnv } from '../types'
import { Actions } from '../authz/actions'
import { requirePermission } from '../middleware/rbac'
import { isTaskRole, TASK_ROLES } from '../lib/task-routing'
import {
  createTaskDefinitionRepository,
  type TaskDefinitionRow,
} from '../repositories/task-definition.repository'
import { logger } from '../lib/logger'
import { validateTaskPredicate, type TaskPredicate } from '@pegasus/domain'

/** A definition key: also the task type of the tasks it creates, so ≤ 64 chars. */
export const TASK_DEFINITION_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/

const KEY_RULE =
  'must be 1-64 lowercase letters, digits, "-" or "_", starting with a letter or digit'

export function toTaskDefinitionResponse(row: TaskDefinitionRow) {
  return {
    key: row.key,
    version: row.version,
    title: row.title,
    owningRole: row.owningRole,
    description: row.description,
    priority: row.priority,
    dueInDays: row.dueInDays,
    appliesWhen: row.appliesWhen ?? null,
    satisfiedWhen: row.satisfiedWhen ?? null,
    retired: row.retiredAt !== null,
    retiredAt: row.retiredAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    createdByUserId: row.createdByUserId,
  }
}

const PutBody = z
  .object({
    title: z
      .string({ error: 'title is required' })
      .trim()
      .min(1, 'title is required')
      .max(200, 'title may be at most 200 characters'),
    owningRole: z
      .string({ error: 'owningRole is required' })
      .refine(isTaskRole, { message: `owningRole must be one of: ${TASK_ROLES.join(', ')}` }),
    description: z
      .string()
      .trim()
      .max(1000, 'description may be at most 1000 characters')
      .nullable()
      .optional(),
    priority: z
      .enum(['low', 'normal', 'high'], { error: "priority must be 'low', 'normal' or 'high'" })
      .optional(),
    dueInDays: z
      .number()
      .int('dueInDays must be a whole number of days')
      .min(0, 'dueInDays must be 0-365')
      .max(365, 'dueInDays must be 0-365')
      .nullable()
      .optional(),
    /** A task predicate (validated against the fact catalog below); null = none. */
    appliesWhen: z.unknown().optional(),
    satisfiedWhen: z.unknown().optional(),
  })
  .strict()

const badKey = (key: string) =>
  TASK_DEFINITION_KEY_RE.test(key)
    ? null
    : { error: `Task definition key ${KEY_RULE}`, code: 'VALIDATION_ERROR' }

export const taskDefinitionsHandler = new Hono<AppEnv>()

taskDefinitionsHandler.get('/', requirePermission(Actions.ReadTaskDefinition), async (c) => {
  const repo = createTaskDefinitionRepository(c.get('db'), c.get('tenantId'))
  const includeRetired = c.req.query('includeRetired') === 'true'
  const rows = await repo.listLatest({ includeRetired })
  return c.json({ data: rows.map(toTaskDefinitionResponse) })
})

taskDefinitionsHandler.get('/:key', requirePermission(Actions.ReadTaskDefinition), async (c) => {
  const key = c.req.param('key') ?? ''
  const bad = badKey(key)
  if (bad) return c.json(bad, 400)
  const repo = createTaskDefinitionRepository(c.get('db'), c.get('tenantId'))

  const versionParam = c.req.query('version')
  if (versionParam !== undefined) {
    const version = Number(versionParam)
    if (!Number.isInteger(version) || version < 1) {
      return c.json({ error: 'version must be a positive integer', code: 'VALIDATION_ERROR' }, 400)
    }
    const row = await repo.getVersion(key, version)
    if (!row) {
      return c.json(
        { error: `Task definition ${key} has no version ${version}`, code: 'NOT_FOUND' },
        404,
      )
    }
    return c.json({ data: toTaskDefinitionResponse(row) })
  }

  const versions = await repo.versions(key)
  const [latest] = versions
  if (!latest) {
    return c.json({ error: `Task definition ${key} not found`, code: 'NOT_FOUND' }, 404)
  }
  return c.json({
    data: {
      ...toTaskDefinitionResponse(latest),
      versions: versions.map((v) => ({
        version: v.version,
        createdAt: v.createdAt.toISOString(),
        createdByUserId: v.createdByUserId,
      })),
    },
  })
})

taskDefinitionsHandler.put(
  '/:key',
  requirePermission(Actions.ManageTaskDefinitions),
  validator('json', (value, c) => {
    const parsed = PutBody.safeParse(value)
    if (!parsed.success) {
      const message = parsed.error.issues.map((i) => i.message).join('; ')
      return c.json({ error: message, code: 'VALIDATION_ERROR' }, 400)
    }
    return parsed.data
  }),
  async (c) => {
    const key = c.req.param('key') ?? ''
    const bad = badKey(key)
    if (bad) return c.json(bad, 400)
    const tenantId = c.get('tenantId')
    const b = c.req.valid('json')
    const actor = c.get('apiClient')?.actsAsUserId ?? c.get('userId') ?? null

    for (const field of ['appliesWhen', 'satisfiedWhen'] as const) {
      const check = validateTaskPredicate(b[field])
      if (!check.ok) return c.json({ error: `${field}: ${check.error}`, code: check.code }, 400)
    }

    const repo = createTaskDefinitionRepository(c.get('db'), tenantId)
    const { definition, created } = await repo.put(
      key,
      {
        title: b.title,
        owningRole: b.owningRole,
        description: b.description ?? null,
        priority: b.priority ?? 'normal',
        dueInDays: b.dueInDays ?? null,
        appliesWhen: (b.appliesWhen ?? null) as TaskPredicate | null,
        satisfiedWhen: (b.satisfiedWhen ?? null) as TaskPredicate | null,
      },
      actor,
    )
    logger.info('task definition put', { tenantId, key, version: definition.version, created })
    return c.json(
      { data: { ...toTaskDefinitionResponse(definition), created } },
      created ? 201 : 200,
    )
  },
)

taskDefinitionsHandler.post(
  '/:key/retire',
  requirePermission(Actions.ManageTaskDefinitions),
  async (c) => {
    const key = c.req.param('key') ?? ''
    const bad = badKey(key)
    if (bad) return c.json(bad, 400)
    const tenantId = c.get('tenantId')
    const repo = createTaskDefinitionRepository(c.get('db'), tenantId)
    const latest = await repo.latest(key)
    if (!latest) {
      return c.json({ error: `Task definition ${key} not found`, code: 'NOT_FOUND' }, 404)
    }
    const retiredVersions = await repo.retire(key)
    logger.info('task definition retired', { tenantId, key, retiredVersions })
    return c.json({ data: { key, retired: true, alreadyRetired: retiredVersions === 0 } })
  },
)
