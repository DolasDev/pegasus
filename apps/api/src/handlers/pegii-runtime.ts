// ---------------------------------------------------------------------------
// /api/v1/pegii — workflow-runtime reads/writes of legacy pegII operational
// records (orders + their tasks).
//
// The pegII (MoveManager) system is the source of truth for orders and the
// operational tasks hung off them (date confirmation, survey scheduling, …). A
// lifecycle workflow re-fetches authoritative order state and closes tasks here
// via the SDK (PegasusClient.get_order / update_order / search_orders / list_tasks /
// get_task / close_task).
//
//   GET  /orders                 ReadOrder     DEPRECATED — always [] (use /orders/search)
//   GET  /orders/search          ReadOrder     live order search over `sales`
//   GET  /orders/:orderId        ReadOrder     fetch one order
//   PATCH /orders/:orderId       WriteOrder    write allowlisted fields back (native fragment)
//   POST /orders/:orderId/memos  WriteOrderMemo add a desktop order memo (idempotent with dedupKey)
//   GET  /memo-types             ReadOrder     this company's memo-type labels
//   GET  /salesmen               ReadSalesman  list salesmen (?active=…)
//   GET  /salesmen/:salesmanId   ReadSalesman  fetch one salesman
//   GET  /tasks                  ReadTask      an order's tasks (?orderId=) or one type across orders (?taskType=)
//   GET  /tasks/routing          ReadTask      which store each role's tasks use, and what each store supports
//   GET  /tasks/:taskId          ReadTask      fetch one task
//   POST /tasks                  CreateTask    create a task on an order (idempotent with dedupKey)
//   POST /tasks/close            CloseTask     close by taskId or (orderId, taskType) — idempotent
//   POST /tasks/:taskId/await    ReadTask      a durable Workflow waits for the task to close (await_task)
//
// This is a namespaced legacy-bridge surface, exactly like the retired longhaul
// cloud handlers lived under `/api/v1/onprem/longhaul/*`. Single-order reads are
// LIVE: GET /orders/:orderId resolves an OrderGateway (gateways/order-gateway.
// factory.ts) and fetches the serialized order from the pegII team's on-prem API
// at `/api/v1/pegii/serialized/orders/:id` over the WireGuard tunnel; selecting
// orders is the site's live search (GET /orders/search). Tasks live in one of two
// stores, chosen per (tenant, role) (task queue plan Phase 3a): the site's task
// API (pegii.tasks.v1, NW pulse Phase 6) or the platform's own cloud store.
//
// Distinct from the M2M `/api/v1/orders` endpoint (handlers/orders.ts), which is
// a move-backed reporting view for integration clients and is left untouched.
//
// Mounted on dualAuthMiddleware for symmetry with /workflow-secrets-configs and
// /integration-projections: the workflow_runtime `vnd_` key carries ReadOrder /
// ReadTask / CreateTask / CloseTask, so a Cognito session authenticates but is authorized
// away (403) on every route here.
// ---------------------------------------------------------------------------

import { Hono, type Context } from 'hono'
import { resolvePegiiCaller } from '../lib/pegii-request-context'
import { validator } from 'hono/validator'
import { z } from 'zod'
import type { AppEnv } from '../types'
import { Actions } from '../authz/actions'
import { dualAuthMiddleware } from '../middleware/dual-auth'
import { requirePermission } from '../middleware/rbac'
import { meterUsage } from '../middleware/meter-usage'
import type { OrderRecord } from '../services/pegii-orders'
import {
  ORDER_SEARCH_DATE_FIELDS,
  ORDER_SEARCH_MAX_LIMIT,
  ORDER_SEARCH_MAX_SPAN_DAYS,
} from '../gateways/pegii/pegii-order-search.dto'
import type { SalesmanRecord } from '../services/pegii-salesmen'
import {
  resolveTaskGatewayForStore,
  resolveCloudTaskGateway,
  hasLegacyTaskStore,
  type TaskGatewayContext,
} from '../gateways/task-gateway.factory'
import { TaskStoreError, type TaskCreateInput, type TaskRecord } from '../gateways/task.gateway'
import { isPegiiInt } from '../gateways/pegii-task.gateway'
import {
  OPERATIONS_TASK_ROLE,
  TASK_ASSIGNMENT_RULES,
  TASK_ROLES,
  isTaskRole,
  resolveTaskStore,
  taskStoreForId,
} from '../lib/task-routing'
import {
  DispatcherUnavailableError,
  cloudAssigneeFrom,
  listOrderTasksAllStores,
  moveDispatcherFor,
  taskGatewayContext,
  taskRoutingFor,
} from '../lib/task-store-context'
import { TASK_SEARCH_MAX_LIMIT } from '../gateways/pegii/pegii-task.dto'
import { resolveOrderGateway } from '../gateways/order-gateway.factory'
import { resolveMemoGateway } from '../gateways/memo-gateway.factory'
import type { PegiiMemoDto } from '../gateways/pegii/pegii-memo.dto'
import { resolveSalesmanGateway } from '../gateways/salesman-gateway.factory'
import { PegiiApiError, pegiiApiErrorToHttp } from '../lib/pegii-api-client'
import { logger } from '../lib/logger'
import { taskDefinitionsHandler, TASK_DEFINITION_KEY_RE } from './task-definitions'
import { createTaskDefinitionRepository } from '../repositories/task-definition.repository'
import {
  TASK_FACT_CATALOG,
  TASK_FACT_OPS,
  TASK_PREDICATE_LIMITS,
  evaluateTaskPredicate,
  needsOrderFacts,
  taskFactResolver,
  taskPredicatePaths,
  validateTaskPredicate,
  type OrderFacts,
  type TaskPredicate,
  type TaskPredicateResult,
} from '@pegasus/domain'
import { loadCloudOrderFacts, loadOrderFacts } from '../lib/task-facts'
import { blockedCloudTaskRecipients, notifyCloudTaskBlocked } from '../lib/cloud-task-block'
import { createCloudTaskGateway } from '../gateways/cloud-task.gateway'
import { kickPushForwarder } from '../lib/push-forward-invoke'
import { toTaskResponse } from '../lib/task-response'
import type { PrismaClient } from '@prisma/client'
import { createWorkflowRepository } from '../repositories/workflow.repository'
import { createTaskAwaitRepository } from '../repositories/task-await.repository'

const orderNumber = z
  .string({ error: 'orderId is required' })
  .refine(isPegiiInt, 'orderId must be a pegII order number (digits)')
// A task type is free text with spaces ("Pulse Follow-Up"); the site's sidecar column is 64.
const taskType = z
  .string({ error: 'taskType is required' })
  .trim()
  .min(1, 'taskType must not be empty')
  .max(64, 'taskType may be at most 64 characters')
  .refine(
    (v) => [...v].every((ch) => ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) !== 0x7f),
    'taskType must not contain control characters',
  )

/** pegII task types compare case-insensitively (the site's registry does). */
const sameTaskType = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const isoDay = (name: string) =>
  z
    .string({ error: `${name} is required (YYYY-MM-DD)` })
    .regex(ISO_DAY_RE, `${name} must be YYYY-MM-DD`)
    // Round-trip, because Date.parse rolls 2026-02-30 over to March 2.
    .refine((v) => {
      const t = Date.parse(`${v}T00:00:00Z`)
      return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v
    }, `${name} is not a real date`)
const DAY_MS = 24 * 60 * 60 * 1000

/** A task's owning role: `operations` (the move's dispatcher) or a Cedar role group. */
const taskRole = z.string().trim().min(1, 'role must not be empty').max(64)

const TaskListQuery = z
  .object({
    orderId: orderNumber.optional(),
    taskType: taskType.optional(),
    /** Chooses the store for the cross-order search, like a create's role. */
    role: taskRole.optional(),
    status: z.enum(['open', 'closed'], { error: "status must be 'open' or 'closed'" }).optional(),
    dueBefore: isoDay('dueBefore').optional(),
    /** Opaque: digits from the legacy store, a token from the cloud store. */
    cursor: z.string().min(1, 'cursor must not be empty').max(200).optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1, `limit must be between 1 and ${TASK_SEARCH_MAX_LIMIT}`)
      .max(TASK_SEARCH_MAX_LIMIT, `limit must be between 1 and ${TASK_SEARCH_MAX_LIMIT}`)
      .optional(),
  })
  .strict()
  .superRefine((q, ctx) => {
    if (q.orderId === undefined && q.taskType === undefined)
      ctx.addIssue({ code: 'custom', message: 'orderId or taskType is required' })
    if (q.orderId !== undefined && (q.cursor !== undefined || q.limit !== undefined))
      ctx.addIssue({
        code: 'custom',
        message: "cursor/limit page the cross-order search; an order's tasks come in one response",
      })
    if (q.orderId !== undefined && q.role !== undefined)
      ctx.addIssue({
        code: 'custom',
        message:
          "role chooses the store for the cross-order search; an order's tasks come from every store",
      })
  })

const CreateTaskBody = z
  .object({
    orderId: orderNumber,
    /** Defaults to the definition's key when `definition` is given. */
    taskType: taskType.optional(),
    /** Defaults to the definition's title when `definition` is given. */
    title: z
      .string()
      .trim()
      .min(1, 'title is required')
      .max(200, 'title may be at most 200 characters')
      .optional(),
    /**
     * A TaskDefinition key (task queue 3c): the task takes its type, title,
     * role, description, priority and due date from the definition's latest
     * live version, and keeps that (key, version). Explicit fields override.
     * Cloud only.
     */
    definition: z
      .string()
      .regex(TASK_DEFINITION_KEY_RE, 'definition must be a task definition key')
      .optional(),
    /**
     * A task predicate (3c-2; GET /pegii/tasks/facts): the platform closes the
     * task as done when it holds. Wins over the definition's. Cloud only.
     */
    satisfiedWhen: z.unknown().optional(),
    description: z
      .string()
      .trim()
      .max(1000, 'description may be at most 1000 characters')
      .optional(),
    priority: z
      .enum(['low', 'normal', 'high'], { error: "priority must be 'low', 'normal' or 'high'" })
      .optional(),
    /** Required on the legacy store; optional on the cloud store. */
    dueDate: isoDay('dueDate').optional(),
    assigneeCode: z
      .number()
      .int()
      .positive('assigneeCode must be a MoveManager employee code')
      .optional(),
    /** The owner, which also chooses the store (lib/task-routing.ts). */
    role: taskRole.optional(),
    dedupKey: z
      .string()
      .trim()
      .min(1, 'dedupKey must not be empty')
      .max(190, 'dedupKey may be at most 190 characters')
      .optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.definition === undefined) {
      if (b.taskType === undefined)
        ctx.addIssue({ code: 'custom', message: 'taskType is required (or a definition)' })
      if (b.title === undefined)
        ctx.addIssue({ code: 'custom', message: 'title is required (or a definition)' })
      // A role-less create is today's legacy contract, unchanged: dueDate is required.
      if (b.role === undefined && b.dueDate === undefined)
        ctx.addIssue({ code: 'custom', message: 'dueDate is required (YYYY-MM-DD)' })
    }
  })

/**
 * Create fields only the cloud store understands; sent to a legacy-routed role
 * they are a loud 400 UNSUPPORTED_ON_LEGACY_STORE (TQ-D4 guardrail 2). 3c-2
 * adds `satisfiedWhen`.
 */
const CLOUD_ONLY_CREATE_FIELDS: readonly (keyof z.infer<typeof CreateTaskBody>)[] = [
  'definition',
  'satisfiedWhen',
]

/**
 * Does `predicate` hold for the order right now (3c-2, create time)? Cloud facts
 * always; the legacy order only when the predicate names `order.*` and the
 * tenant has a MoveManager site, read as the caller. A failed read leaves the
 * order facts unknown: the task is created and the sweeper decides later.
 */
async function appliesNow(
  ctx: TaskGatewayContext,
  tenantId: string,
  orderNum: number,
  predicate: TaskPredicate,
): Promise<TaskPredicateResult> {
  const cloud = (await loadCloudOrderFacts(ctx.db, tenantId, [orderNum])).get(orderNum) ?? null
  let order: OrderFacts | null = null
  if (
    needsOrderFacts(taskPredicatePaths(predicate)) &&
    (await hasLegacyTaskStore(ctx.db, tenantId))
  ) {
    try {
      const orders = await resolveOrderGateway(ctx.db, tenantId, ctx.callerOf)
      order = await loadOrderFacts(orders, orderNum, new Date())
    } catch (err) {
      logger.warn('appliesWhen: the order could not be read; treating its facts as unknown', {
        tenantId,
        orderNum,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
  return evaluateTaskPredicate(predicate, taskFactResolver({ order, cloud }))
}

/** `today` (UTC) plus `days`, as `YYYY-MM-DD`. */
function utcDayPlus(days: number, now = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

const CloseBody = z
  .object({
    taskId: z.union([z.string(), z.number().int()]).transform(String).optional(),
    orderId: orderNumber.optional(),
    taskType: taskType.optional(),
    reason: z.string().trim().min(1).max(1000).optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    const byId = b.taskId !== undefined
    const byType = b.orderId !== undefined || b.taskType !== undefined
    if (byId === byType)
      ctx.addIssue({ code: 'custom', message: 'give exactly one of taskId, or orderId + taskType' })
    else if (byType && (b.orderId === undefined || b.taskType === undefined))
      ctx.addIssue({ code: 'custom', message: 'orderId and taskType go together' })
  })

// Mirrors movemanager OrderSearchCriteria so a bad call fails here with a
// legible 400 instead of a tunnel round-trip; the site re-validates anyway.
const CreateMemoBody = z
  .object({
    memoType: z
      .number({ error: 'memoType is required (the memo-type code, 1-7; see GET /memo-types)' })
      .int()
      .min(1, 'memoType must be between 1 and 7')
      .max(7, 'memoType must be between 1 and 7'),
    subject: z
      .string({ error: 'subject is required' })
      .trim()
      .min(1, 'subject is required')
      .max(150, 'subject may be at most 150 characters'),
    text: z
      .string({ error: 'text is required' })
      .trim()
      .min(1, 'text is required')
      .max(1000, 'text may be at most 1000 characters'),
    nextAction: z
      .string()
      .trim()
      .min(1, 'nextAction must not be empty')
      .max(100, 'nextAction may be at most 100 characters')
      .optional(),
    nextDate: isoDay('nextDate').optional(),
    personCode: z
      .number()
      .int()
      .positive('personCode must be a MoveManager employee code')
      .optional(),
    dedupKey: z
      .string()
      .trim()
      .min(1, 'dedupKey must not be empty')
      .max(190, 'dedupKey may be at most 190 characters')
      .optional(),
  })
  .strict()

const OrderSearchQuery = z
  .object({
    dateField: z.enum(ORDER_SEARCH_DATE_FIELDS, {
      error: `dateField must be one of: ${ORDER_SEARCH_DATE_FIELDS.join(', ')}`,
    }),
    from: isoDay('from'),
    to: isoDay('to'),
    status: z
      .string()
      .regex(/^([A-Za-z]|\*)$/, "status must be one shipment-status letter, or '*' for all")
      .optional(),
    cursor: z.coerce.number().int().min(0, 'cursor must not be negative').optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1, `limit must be between 1 and ${ORDER_SEARCH_MAX_LIMIT}`)
      .max(ORDER_SEARCH_MAX_LIMIT, `limit must be between 1 and ${ORDER_SEARCH_MAX_LIMIT}`)
      .optional(),
  })
  .strict()
  .superRefine((q, ctx) => {
    const span = (Date.parse(q.to) - Date.parse(q.from)) / DAY_MS
    if (span < 0) ctx.addIssue({ code: 'custom', message: 'to must be on or after from' })
    else if (span > ORDER_SEARCH_MAX_SPAN_DAYS)
      ctx.addIssue({
        code: 'custom',
        message: `the from/to range may span at most ${ORDER_SEARCH_MAX_SPAN_DAYS} days`,
      })
  })

function toOrderResponse(order: OrderRecord) {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    customerName: order.customerName,
    scheduledDate: order.scheduledDate,
    packingActualDate: order.packingActualDate,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  }
}

function toSalesmanResponse(salesman: SalesmanRecord) {
  return {
    id: salesman.id,
    avlCode: salesman.avlCode,
    firstName: salesman.firstName,
    lastName: salesman.lastName,
    name: salesman.name,
    title: salesman.title,
    email: salesman.email,
    extension: salesman.extension,
    branch: salesman.branch,
    agencyCode: salesman.agencyCode,
    roles: salesman.roles,
    employeeType: salesman.employeeType,
    active: salesman.active,
    startDate: salesman.startDate,
    dateTerminated: salesman.dateTerminated,
  }
}

/** A pegII order memo in the SDK's shape. Ids are strings, like every pegII id here. */
function toMemoResponse(memo: PegiiMemoDto) {
  return {
    id: String(memo.id),
    orderId: String(memo.orderNumber),
    memoType: memo.memoType,
    subject: memo.subject,
    text: memo.text,
    nextAction: memo.nextAction,
    nextDate: memo.nextDate,
    callDate: memo.callDate,
    callTime: memo.callTime,
    whoCalled: memo.whoCalled,
    shipper: memo.shipper,
    personCode: memo.personCode,
    acknowledged: memo.acknowledged,
    createdBy: memo.createdBy,
  }
}

/** 400 UNKNOWN_ROLE naming the valid ones, or null when the role is fine. */
function unknownRole(role: string | undefined) {
  if (role === undefined || isTaskRole(role)) return null
  return {
    error: `Unknown role: ${role}. Valid roles: ${TASK_ROLES.join(', ')}`,
    code: 'UNKNOWN_ROLE',
  }
}

export const pegiiRuntimeHandler = new Hono<AppEnv>()

// Router-scoped error boundary. A PegiiApiError (the legacy pegII source is
// unreachable / not configured / answered with a bad envelope) is mapped to a
// legible 502/503/404 that names the dependency, instead of the bare 500
// INTERNAL_ERROR the global app.onError would produce. Anything else is
// re-thrown so the global handler keeps owning it (DomainError → 422, genuine
// bugs → 500). A mounted sub-app's own onError is what Hono invokes for throws
// from its routes, and a re-throw here propagates to the parent onError. See
// sdk-feedback spec 0018.
pegiiRuntimeHandler.onError((err, c) => {
  // A task store's own refusal (cloud store, or legacy's DUE_DATE_REQUIRED).
  if (err instanceof TaskStoreError) {
    const correlationId = c.get('correlationId') ?? 'unknown'
    return c.json({ error: err.message, code: err.code, correlationId }, err.status)
  }
  if (err instanceof DispatcherUnavailableError) {
    const correlationId = c.get('correlationId') ?? 'unknown'
    logger.warn("task create: the move's dispatcher could not be read", { correlationId })
    return c.json({ error: err.message, code: 'DISPATCHER_UNAVAILABLE', correlationId }, 503)
  }
  if (err instanceof PegiiApiError) {
    const { status, code, message } = pegiiApiErrorToHttp(err)
    const correlationId = c.get('correlationId') ?? 'unknown'
    logger.warn('pegII bridge upstream failure', {
      pegiiCode: err.code,
      pegiiStatus: err.status,
      status,
      correlationId,
    })
    return c.json({ error: message, code, correlationId }, status)
  }
  throw err
})

pegiiRuntimeHandler.use('*', dualAuthMiddleware)

// ── Orders ────────────────────────────────────────────────────────────────

// GET /orders — DEPRECATED (D4, NW pulse plan Phase 5). pegII has no snapshot
// collection to list, and the old in-memory stub only ever returned `[]` at
// runtime. Select orders with GET /orders/search instead. Kept so existing
// callers don't break: still probes reachability through the OrderGateway, so a
// down source is the same 502/503 a by-id read gives (sdk-feedback 0018), never
// a misleading `200 []`. Removed in a later SDK minor.
pegiiRuntimeHandler.get('/orders', requirePermission(Actions.ReadOrder), async (c) => {
  const tenantId = c.get('tenantId')

  const gateway = await resolveOrderGateway(c.get('db'), tenantId, () => resolvePegiiCaller(c))
  await gateway.checkReachable()

  c.header('Deprecation', 'true')
  c.header('Link', '</api/v1/pegii/orders/search>; rel="successor-version"')
  return c.json({
    data: [],
    meta: {
      count: 0,
      deprecated: 'GET /api/v1/pegii/orders is deprecated; use GET /api/v1/pegii/orders/search',
    },
  })
})

// GET /orders/search — the site's LIVE order search over `sales` (not the
// serialized snapshot, which DB triggers and direct `UPDATE sales` paths leave
// stale): orders whose `dateField` falls in [from, to], one keyset page per
// call, each item carrying the eligibility fields a scheduled workflow needs —
// including the desktop's own texting verdict (`texting.status`). Items pass
// through unchanged; `meta.nextCursor` is null on the last page. Registered
// BEFORE /orders/:orderId so "search" is never read as an order id. A site whose
// API predates the search → 503 PEGII_CAPABILITY_MISSING; the site's own 400
// passes through with its code.
pegiiRuntimeHandler.get(
  '/orders/search',
  requirePermission(Actions.ReadOrder),
  validator('query', (value, c) => {
    const parsed = OrderSearchQuery.safeParse(value)
    if (!parsed.success) {
      const message = parsed.error.issues.map((i) => i.message).join('; ')
      return c.json({ error: message, code: 'VALIDATION_ERROR' }, 400)
    }
    return parsed.data
  }),
  async (c) => {
    const tenantId = c.get('tenantId')
    const criteria = c.req.valid('query')

    const gateway = await resolveOrderGateway(c.get('db'), tenantId, () => resolvePegiiCaller(c))
    const page = await gateway.searchOrders(criteria)

    logger.info('pegII orders searched', {
      tenantId,
      dateField: criteria.dateField,
      from: criteria.from,
      to: criteria.to,
      count: page.items.length,
      more: page.nextCursor !== null,
    })
    return c.json({
      data: page.items,
      meta: { count: page.items.length, nextCursor: page.nextCursor },
    })
  },
)

// GET /orders/:orderId — fetch one order from the pegII serialized endpoint via
// the OrderGateway. A tenant with no configured pegII target → 503 and an
// unreachable source → 502 (the error boundary maps the thrown PegiiApiError);
// an unknown order id is a 404 (the gateway null-maps the upstream 404).
//
// `?shape=native` returns the RAW serialized pegII payload (`{Id, Survey,
// InvolvedParties, …}`) instead of the projected OrderRecord — the shape a
// partner posts to the ingress, so it can feed a published integration's
// `map_from_external` to dry-run the mapping against a real order id
// (sdk-feedback 0029). Same `ReadOrder` gate. Any other `shape` value is a 400.
pegiiRuntimeHandler.get('/orders/:orderId', requirePermission(Actions.ReadOrder), async (c) => {
  const tenantId = c.get('tenantId')
  const orderId = c.req.param('orderId') ?? ''
  const shape = c.req.query('shape')

  if (shape !== undefined && shape !== 'native') {
    return c.json({ error: "shape must be 'native' when provided", code: 'INVALID_SHAPE' }, 400)
  }

  const gateway = await resolveOrderGateway(c.get('db'), tenantId, () => resolvePegiiCaller(c))

  if (shape === 'native') {
    const native = await gateway.findOrderNativeById(orderId)
    if (native == null) {
      return c.json({ error: 'Order not found', code: 'NOT_FOUND' }, 404)
    }
    logger.info('pegII order fetched (native)', { orderId, tenantId })
    return c.json({ data: native })
  }

  const order = await gateway.findOrderById(orderId)
  if (!order) {
    return c.json({ error: 'Order not found', code: 'NOT_FOUND' }, 404)
  }
  logger.info('pegII order fetched', { orderId, tenantId })
  return c.json({ data: toOrderResponse(order) })
})

// PATCH /orders/:orderId — write allowlisted fields back onto the pegII order
// (sdk-feedback 0044). The body is a native-shape fragment, the same vocabulary
// `?shape=native` reads, e.g. `{"Survey": {"SerivceStatus": "In Progress"}}`.
// The SITE owns the allowlist and the validation: any other path is its 400
// naming the path, passed through by pegiiApiErrorToHttp. `ORDER_NOT_FOUND` and
// `ORDER_SNAPSHOT_MISSING` keep pegII's code on the 404. The response is the
// order exactly as `?shape=native` returns it after the write, plus
// `meta.applied` (false when the values were already there, which is not billed;
// mirrored in the `x-pegasus-applied` header the meter reads). A site whose API
// predates the write → 503 PEGII_CAPABILITY_MISSING.
pegiiRuntimeHandler.patch(
  '/orders/:orderId',
  requirePermission(Actions.WriteOrder),
  meterUsage(Actions.WriteOrder),
  async (c) => {
    const tenantId = c.get('tenantId')
    const orderId = c.req.param('orderId') ?? ''

    let patch: unknown
    try {
      patch = await c.req.json()
    } catch {
      return c.json({ error: 'The body must be JSON', code: 'VALIDATION_ERROR' }, 400)
    }
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
      return c.json(
        {
          error:
            'The body must be a JSON object, e.g. {"Survey": {"SerivceStatus": "In Progress"}}',
          code: 'VALIDATION_ERROR',
        },
        400,
      )
    }

    const gateway = await resolveOrderGateway(c.get('db'), tenantId, () => resolvePegiiCaller(c))
    const result = await gateway.updateOrderNative(orderId, patch as Record<string, unknown>)
    if (!result.found) {
      return c.json({ error: result.message, code: result.code }, 404)
    }

    logger.info('pegII order written', { orderId, tenantId, applied: result.applied })
    c.header('x-pegasus-applied', result.applied ? 'true' : 'false')
    return c.json({ data: result.order, meta: { applied: result.applied } })
  },
)

// ── Memos ───────────────────────────────────────────────────────────────────
//
// Backed by the pegII site's memo API (gateways/pegii-memo.gateway.ts), gated on
// `pegii.memos.v1` (503 PEGII_CAPABILITY_MISSING without it).

// POST /orders/:orderId/memos — add a memo to an order (WriteOrderMemo,
// billable). The site writes a desktop order memo (`memos`, source 'O'):
// `subject` is its "Re:" (stored uppercased), `text` its "Notes:". It lands on
// the "Memos I need to acknowledge" list of `personCode` (default: the order's
// coordinator) from `nextDate` (default: today). `memoType` is the stored digit;
// its label is the company's (GET /memo-types). The site's 400s pass through
// with their codes, among them MEMO_TEXT_TRIGGERS_REJECTION (a `text` the
// desktop's memo trigger would treat as a rejection) and UNKNOWN_PERSON.
// `dedupKey` makes it idempotent: the same key with the same request answers
// 200 `alreadyExists: true` (the original memo; not billed), with a different
// request 409 IDEMPOTENCY_KEY_REUSED. A new memo is 201.
pegiiRuntimeHandler.post(
  '/orders/:orderId/memos',
  requirePermission(Actions.WriteOrderMemo),
  meterUsage(Actions.WriteOrderMemo),
  validator('json', (value, c) => {
    const parsed = CreateMemoBody.safeParse(value)
    if (!parsed.success) {
      const message = parsed.error.issues.map((i) => i.message).join('; ')
      return c.json({ error: message, code: 'VALIDATION_ERROR' }, 400)
    }
    return parsed.data
  }),
  async (c) => {
    const tenantId = c.get('tenantId')
    const orderId = c.req.param('orderId') ?? ''
    if (!isPegiiInt(orderId)) {
      return c.json(
        { error: 'orderId must be a pegII order number (digits)', code: 'VALIDATION_ERROR' },
        400,
      )
    }
    const b = c.req.valid('json')

    const gateway = await resolveMemoGateway(c.get('db'), tenantId, () => resolvePegiiCaller(c))
    const result = await gateway.createMemo(Number(orderId), {
      memoType: b.memoType,
      subject: b.subject,
      text: b.text,
      ...(b.nextAction !== undefined ? { nextAction: b.nextAction } : {}),
      ...(b.nextDate !== undefined ? { nextDate: b.nextDate } : {}),
      ...(b.personCode !== undefined ? { personCode: b.personCode } : {}),
      ...(b.dedupKey !== undefined ? { idempotencyKey: b.dedupKey } : {}),
    })
    if (!result.found) {
      return c.json({ error: `Order ${orderId} not found`, code: result.code }, 404)
    }

    logger.info('pegII order memo added', {
      tenantId,
      orderId,
      memoId: result.memo.id,
      memoType: b.memoType,
      alreadyExists: result.alreadyExists,
    })
    return c.json(
      { data: { ...toMemoResponse(result.memo), alreadyExists: result.alreadyExists } },
      result.alreadyExists ? 200 : 201,
    )
  },
)

// GET /memo-types — the memo-type labels this site's desktop shows. The codes
// are the same everywhere; the labels are the company's (on NW, 4 is "Customer
// Service"; on QMM, "General"). `company` is null when the site can't tell, and
// the labels are then the generic ones.
pegiiRuntimeHandler.get('/memo-types', requirePermission(Actions.ReadOrder), async (c) => {
  const gateway = await resolveMemoGateway(c.get('db'), c.get('tenantId'), () =>
    resolvePegiiCaller(c),
  )
  const types = await gateway.listMemoTypes()
  return c.json({ data: types.items, meta: { company: types.company, count: types.items.length } })
})

// ── Salesmen ────────────────────────────────────────────────────────────────

// GET /salesmen — list salesmen, optionally filtered by active state, from the
// pegII directory (`GET /api/v1/pegii/salesmen`, all pages). A site whose API
// build predates `pegii.salesmen.list.v1` → 503 PEGII_CAPABILITY_MISSING; an
// unreachable source → 502 (the error boundary maps the PegiiApiError). The
// response shape omits `winUsername` — it's for the membership sync, not
// workflows. The `active` query param, when present, is parsed as a boolean
// ("true"/"false"/"1"/"0").
pegiiRuntimeHandler.get('/salesmen', requirePermission(Actions.ReadSalesman), async (c) => {
  const tenantId = c.get('tenantId')
  const activeRaw = c.req.query('active')
  const active = activeRaw === undefined ? undefined : activeRaw === 'true' || activeRaw === '1'

  const gateway = await resolveSalesmanGateway(c.get('db'), tenantId, () => resolvePegiiCaller(c))
  const salesmen = await gateway.listSalesmen(active !== undefined ? { active } : {})
  logger.info('pegII salesmen listed', { count: salesmen.length, active, tenantId })
  return c.json({ data: salesmen.map(toSalesmanResponse), meta: { count: salesmen.length } })
})

// GET /salesmen/:salesmanId — fetch one salesman from the pegII serialized
// endpoint via the SalesmanGateway. A tenant with no configured pegII target →
// 503 and an unreachable source → 502 (the error boundary maps the thrown
// PegiiApiError); an unknown salesman id is a 404 (the gateway null-maps the
// upstream 404).
pegiiRuntimeHandler.get(
  '/salesmen/:salesmanId',
  requirePermission(Actions.ReadSalesman),
  async (c) => {
    const tenantId = c.get('tenantId')
    const salesmanId = c.req.param('salesmanId') ?? ''

    const gateway = await resolveSalesmanGateway(c.get('db'), tenantId, () => resolvePegiiCaller(c))
    const salesman = await gateway.findSalesmanById(salesmanId)
    if (!salesman) {
      return c.json({ error: 'Salesman not found', code: 'NOT_FOUND' }, 404)
    }
    logger.info('pegII salesman fetched', { salesmanId, tenantId })
    return c.json({ data: toSalesmanResponse(salesman) })
  },
)

// ── Tasks ─────────────────────────────────────────────────────────────────
//
// Two stores behind one noun (task queue plan TQ-D4, Phase 3a):
//   - legacy: the pegII site's task API (gateways/pegii-task.gateway.ts), gated
//     on the site's `pegii.tasks.v1` (503 PEGII_CAPABILITY_MISSING without it).
//     Ids are pegII's `Tasks.id` (digits). Reads cover every task on an order,
//     the desktop's own included (a desktop task reports its legacy code as
//     `taskType` and has no priority); create writes a desktop user-defined task.
//   - cloud: the platform's WorkItem rows (gateways/cloud-task.gateway.ts). Ids
//     are UUIDs.
// Every task carries `store`. A create (and a cross-order search) goes where
// its `role` routes (lib/task-routing.ts: no role, or a role with no routing
// entry → legacy); a read or close by id goes where the id's shape says.

// GET /tasks — an order's tasks (`orderId`, from EVERY store), or tasks of one
// type across orders (`taskType`, one store chosen by `role`, keyset-paged by
// `meta.nextCursor`). One of the two is required. An unknown order → 404
// ORDER_NOT_FOUND; an order with no tasks → []. Nothing is created by a read.
pegiiRuntimeHandler.get(
  '/tasks',
  requirePermission(Actions.ReadTask),
  validator('query', (value, c) => {
    const parsed = TaskListQuery.safeParse(value)
    if (!parsed.success) {
      const message = parsed.error.issues.map((i) => i.message).join('; ')
      return c.json({ error: message, code: 'VALIDATION_ERROR' }, 400)
    }
    return parsed.data
  }),
  async (c) => {
    const tenantId = c.get('tenantId')
    const q = c.req.valid('query')
    const ctx = taskGatewayContext(c)

    if (q.orderId !== undefined) {
      const all = await listOrderTasksAllStores(ctx, q.orderId)
      if (all === null) {
        return c.json({ error: `Order ${q.orderId} not found`, code: 'ORDER_NOT_FOUND' }, 404)
      }
      const tasks = all.filter(
        (t) =>
          (q.taskType === undefined || sameTaskType(t.taskType, q.taskType)) &&
          (q.status === undefined || t.status === q.status) &&
          (q.dueBefore === undefined || (t.dueDate !== null && t.dueDate < q.dueBefore)),
      )
      logger.info('tasks listed', { tenantId, orderId: q.orderId, count: tasks.length })
      return c.json({
        data: tasks.map(toTaskResponse),
        meta: { count: tasks.length, nextCursor: null },
      })
    }

    const bad = unknownRole(q.role)
    if (bad) return c.json(bad, 400)
    // A role-less search is legacy without reading routing (the pre-3a path, unchanged).
    const store =
      q.role === undefined
        ? 'legacy'
        : resolveTaskStore(await taskRoutingFor(ctx.db, tenantId), q.role)
    if (store === 'legacy' && q.cursor !== undefined && !/^\d{1,10}$/.test(q.cursor)) {
      return c.json(
        { error: 'cursor is not one this search returned', code: 'INVALID_CURSOR' },
        400,
      )
    }
    const gateway = await resolveTaskGatewayForStore(store, ctx)
    const page = await gateway.searchTasks({
      taskType: q.taskType!,
      ...(q.status !== undefined ? { open: q.status === 'open' } : {}),
      ...(q.dueBefore !== undefined ? { dueBefore: q.dueBefore } : {}),
      ...(q.cursor !== undefined ? { cursor: q.cursor } : {}),
      ...(q.limit !== undefined ? { limit: q.limit } : {}),
    })
    logger.info('tasks searched', {
      tenantId,
      store,
      taskType: q.taskType,
      count: page.items.length,
      more: page.nextCursor !== null,
    })
    return c.json({
      data: page.items.map(toTaskResponse),
      meta: {
        count: page.items.length,
        nextCursor: page.nextCursor,
        store,
      },
    })
  },
)

// GET /tasks/routing — the discoverable store (TQ-D4 guardrail 1): which store
// each role's tasks use here, the rule for roles with no entry, and what each
// store supports. Registered BEFORE /tasks/:taskId, which would otherwise
// swallow it as a task id.
pegiiRuntimeHandler.get('/tasks/routing', requirePermission(Actions.ReadTask), async (c) => {
  const tenantId = c.get('tenantId')
  const db = c.get('db')
  const routing = (await taskRoutingFor(db, tenantId)) ?? {}
  return c.json({
    data: {
      defaultStore: 'legacy',
      rule: 'A task with no role, or a role with no routing entry, uses the legacy store; a role routed to cloud uses the cloud store. Reads and closes by id go to the store the id belongs to.',
      legacyConfigured: await hasLegacyTaskStore(db, tenantId),
      roles: TASK_ROLES.map((role) => ({
        role,
        store: resolveTaskStore(routing, role),
        configured: Object.prototype.hasOwnProperty.call(routing, role),
      })),
      stores: {
        legacy: {
          idFormat: 'digits (a MoveManager task id)',
          dueDateRequired: true,
          acceptsAssigneeCode: true,
          rejects: [...CLOUD_ONLY_CREATE_FIELDS],
          assignment: TASK_ASSIGNMENT_RULES.legacy,
        },
        cloud: {
          idFormat: 'uuid',
          dueDateRequired: false,
          acceptsAssigneeCode: false,
          rejects: ['assigneeCode'],
          assignment: TASK_ASSIGNMENT_RULES.cloud,
        },
      },
    },
  })
})

// GET /tasks/facts — the task fact catalog (3c-2): every fact a task predicate
// (a definition's appliesWhen / satisfiedWhen, or create_task's satisfiedWhen)
// may read, its type, the operators that type accepts, and the semantics.
// Registered before /tasks/:taskId, which would otherwise take "facts" as an id.
pegiiRuntimeHandler.get('/tasks/facts', requirePermission(Actions.ReadTaskDefinition), async (c) =>
  c.json({
    data: {
      facts: TASK_FACT_CATALOG,
      operators: TASK_FACT_OPS,
      limits: TASK_PREDICATE_LIMITS,
      shape: '{path, op, value} | {all: [predicate, ...]} | {any: [predicate, ...]}',
      semantics:
        'Three-valued: a fact whose source is unavailable (no MoveManager site, a failed read) or that has no value (e.g. no planned date) is unknown, and so is any rule over it; all is unknown unless a child is false, any unless a child is true. The platform acts only on a definite answer. Booleans and task statuses are never unknown when their source was read.',
      evaluation:
        'Cloud tasks only. The task-sweeper re-evaluates each task with a predicate about every 15 minutes: satisfiedWhen true closes it as done (reason "auto: satisfied"); otherwise appliesWhen false cancels it (reason "auto: no longer applies"). create_task with a definition whose appliesWhen is false for the order is 409 TASK_NOT_APPLICABLE.',
    },
  }),
)

// GET /tasks/:taskId — one task, from the store its id belongs to. An id of
// neither shape (e.g. the retired stub's `task_<order>_<type>`) is not found.
pegiiRuntimeHandler.get('/tasks/:taskId', requirePermission(Actions.ReadTask), async (c) => {
  const taskId = c.req.param('taskId') ?? ''
  const store = taskStoreForId(taskId)
  if (store === null) {
    return c.json({ error: 'Task not found', code: 'NOT_FOUND' }, 404)
  }

  const gateway = await resolveTaskGatewayForStore(store, taskGatewayContext(c))
  const task = await gateway.getTask(taskId)
  if (!task) {
    return c.json({ error: 'Task not found', code: 'NOT_FOUND' }, 404)
  }
  return c.json({ data: toTaskResponse(task) })
})

// POST /tasks — create a task on an order (CreateTask, billable on both stores).
// `role` chooses the store (no role → legacy, exactly as before). On legacy the
// site writes a MoveManager user-defined (USRDEF) task the coordinator sees and
// completes like their own, and validates the type, title, priority and
// assignee — its 400s pass through with their codes. `operations` resolves to
// the move's dispatcher on either store (D4). `dedupKey` makes it idempotent:
// the same key with the same request answers 200 `alreadyExists: true` (the
// original task; not billed), with a different request 409
// IDEMPOTENCY_KEY_REUSED. A new task is 201.
pegiiRuntimeHandler.post(
  '/tasks',
  requirePermission(Actions.CreateTask),
  meterUsage(Actions.CreateTask),
  validator('json', (value, c) => {
    const parsed = CreateTaskBody.safeParse(value)
    if (!parsed.success) {
      const message = parsed.error.issues.map((i) => i.message).join('; ')
      return c.json({ error: message, code: 'VALIDATION_ERROR' }, 400)
    }
    return parsed.data
  }),
  async (c) => {
    const tenantId = c.get('tenantId')
    const b = c.req.valid('json')
    const bad = unknownRole(b.role)
    if (bad) return c.json(bad, 400)

    const ctx = taskGatewayContext(c)

    // A definition supplies the defaults, and its owning role when none is given.
    const definition =
      b.definition === undefined
        ? null
        : await createTaskDefinitionRepository(ctx.db, tenantId).latestLive(b.definition)
    if (b.definition !== undefined && definition === null) {
      return c.json(
        {
          error: `No live task definition ${b.definition} (unknown, or retired)`,
          code: 'TASK_DEFINITION_NOT_FOUND',
        },
        404,
      )
    }
    const role = b.role ?? definition?.owningRole

    const ownSatisfied = validateTaskPredicate(b.satisfiedWhen)
    if (!ownSatisfied.ok) {
      return c.json({ error: `satisfiedWhen: ${ownSatisfied.error}`, code: ownSatisfied.code }, 400)
    }

    // A role-less create is legacy without reading routing: Pulse's path is exactly as before 3a.
    const store =
      role === undefined ? 'legacy' : resolveTaskStore(await taskRoutingFor(ctx.db, tenantId), role)

    // Guardrail 2: a field the chosen store can't honor is a loud 400, checked
    // before any legacy read.
    if (store === 'legacy') {
      const sent = CLOUD_ONLY_CREATE_FIELDS.filter((f) => b[f] !== undefined)
      if (sent.length > 0) {
        return c.json(
          {
            error: `${sent.join(', ')} ${sent.length === 1 ? 'is' : 'are'} not supported on the legacy (MoveManager) store, which role ${role ?? '(none)'} uses`,
            code: 'UNSUPPORTED_ON_LEGACY_STORE',
          },
          400,
        )
      }
      if (b.dueDate === undefined) {
        return c.json(
          {
            error: `dueDate is required: role ${b.role} uses the legacy (MoveManager) store`,
            code: 'DUE_DATE_REQUIRED',
          },
          400,
        )
      }
    } else if (b.assigneeCode !== undefined) {
      return c.json(
        {
          error: `assigneeCode is a MoveManager employee code; role ${role} uses the cloud store, where the assignee comes from the role`,
          code: 'UNSUPPORTED_ON_CLOUD_STORE',
        },
        400,
      )
    }

    // Explicit fields win over the definition's.
    const dueDate =
      b.dueDate ?? (definition?.dueInDays != null ? utcDayPlus(definition.dueInDays) : undefined)
    const description = b.description ?? definition?.description ?? undefined
    const priority = b.priority ?? definition?.priority
    const input: TaskCreateInput = {
      // The superRefine guarantees taskType and title when there is no definition.
      taskType: b.taskType ?? definition!.key,
      title: b.title ?? definition!.title,
      ...(dueDate !== undefined ? { dueDate } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(priority !== undefined ? { priority } : {}),
      ...(b.assigneeCode !== undefined ? { assigneeCode: b.assigneeCode } : {}),
      ...(role !== undefined ? { role } : {}),
      ...(b.dedupKey !== undefined ? { idempotencyKey: b.dedupKey } : {}),
      ...(definition
        ? {
            definition: { key: definition.key, version: definition.version },
            // A retry must match on the caller's request, not on what the
            // definition resolved to: its due date is relative to today, and a
            // new version may have been written in between.
            requestFingerprint: JSON.stringify(['definition', b.orderId, b]),
          }
        : {}),
    }

    // `operations` goes to the move's dispatcher (an explicit legacy assigneeCode wins).
    if (role === OPERATIONS_TASK_ROLE && b.assigneeCode === undefined) {
      const dispatcher = await moveDispatcherFor(ctx, Number(b.orderId))
      if (store === 'cloud') {
        input.assignee = cloudAssigneeFrom(dispatcher)
      } else if (dispatcher.found) {
        input.assigneeCode = dispatcher.employeeCode
      } else {
        return c.json(
          {
            error: `Order ${b.orderId} has no dispatcher (sales.operations_id) to assign an operations task to, or there is no such order; pass assigneeCode`,
            code: 'ASSIGNEE_UNRESOLVED',
          },
          409,
        )
      }
    }

    // 3c-2: the predicates in force for this task, copied onto it (so a later
    // definition edit never changes it). Its own satisfiedWhen wins.
    const appliesWhen = (definition?.appliesWhen ?? null) as TaskPredicate | null
    const satisfiedWhen = (b.satisfiedWhen ??
      definition?.satisfiedWhen ??
      null) as TaskPredicate | null
    if (store === 'cloud' && (appliesWhen !== null || satisfiedWhen !== null)) {
      input.predicates = { appliesWhen, satisfiedWhen }
    }

    const gateway = await resolveTaskGatewayForStore(store, ctx)

    // A task that definitely doesn't apply to this order isn't created (409).
    // A dedupKey replay is answered first, so a retry after the facts change
    // still returns the original task. Unknown (e.g. no site, a down site, no
    // planned date yet) creates it; the sweeper decides later.
    if (store === 'cloud' && appliesWhen !== null) {
      const replay =
        b.dedupKey !== undefined
          ? await resolveCloudTaskGateway(ctx).findByIdempotencyKey(b.dedupKey)
          : null
      if (replay === null) {
        const verdict = await appliesNow(ctx, tenantId, Number(b.orderId), appliesWhen)
        if (verdict === false) {
          return c.json(
            {
              error: `Task definition ${definition?.key} does not apply to order ${b.orderId} (its appliesWhen is false)`,
              code: 'TASK_NOT_APPLICABLE',
            },
            409,
          )
        }
      }
    }

    const result = await gateway.createTask(b.orderId, input)
    if (!result.found) {
      return c.json({ error: `Order ${b.orderId} not found`, code: result.code }, 404)
    }

    logger.info('task created', {
      tenantId,
      store,
      orderId: b.orderId,
      taskId: result.task.id,
      taskType: input.taskType,
      role: role ?? null,
      definition: definition ? `${definition.key}@${definition.version}` : null,
      alreadyExists: result.alreadyExists,
    })
    return c.json(
      { data: { ...toTaskResponse(result.task), alreadyExists: result.alreadyExists } },
      result.alreadyExists ? 200 : 201,
    )
  },
)

/**
 * The newest of an order's tasks of one type, for "none open": a cloud task
 * when there is one (newest by creation), else the legacy task with the highest
 * id (pegII ids rise with time; desktop tasks have no created time).
 */
function newestTask(matches: TaskRecord[]): TaskRecord | null {
  const cloud = matches.filter((t) => t.store === 'cloud')
  if (cloud.length > 0) {
    return cloud.reduce((best, t) => ((t.createdAt ?? '') > (best.createdAt ?? '') ? t : best))
  }
  return matches.reduce<TaskRecord | null>(
    (best, t) => (best === null || Number(t.id) > Number(best.id) ? t : best),
    null,
  )
}

// POST /tasks/close — close one task (CloseTask, billable), by `taskId` or by
// `(orderId, taskType)`. Exactly one form. Idempotent: closing a closed task is
// 200 `alreadyClosed: true` (not billed). By id, the id's shape picks the store.
// By (order, type), the order's OPEN tasks of that type in EVERY store decide:
// one → closed; two or more → 409 TASK_AMBIGUOUS naming `candidateIds`,
// nothing closed; none open but some closed → the newest as `alreadyClosed`;
// none at all → 404 TASK_NOT_FOUND.
pegiiRuntimeHandler.post(
  '/tasks/close',
  requirePermission(Actions.CloseTask),
  meterUsage(Actions.CloseTask),
  validator('json', (value, c) => {
    const parsed = CloseBody.safeParse(value)
    if (!parsed.success) {
      const message = parsed.error.issues.map((i) => i.message).join('; ')
      return c.json({ error: message, code: 'VALIDATION_ERROR' }, 400)
    }
    return parsed.data
  }),
  async (c) => {
    const tenantId = c.get('tenantId')
    const body = c.req.valid('json')
    const reason = body.reason ?? null
    const ctx = taskGatewayContext(c)

    let target: { id: string; store: 'legacy' | 'cloud' }
    if (body.taskId !== undefined) {
      const store = taskStoreForId(body.taskId)
      if (store === null) {
        return c.json({ error: `Task ${body.taskId} not found`, code: 'TASK_NOT_FOUND' }, 404)
      }
      target = { id: body.taskId, store }
    } else {
      const { orderId, taskType } = body as { orderId: string; taskType: string }
      const all = await listOrderTasksAllStores(ctx, orderId)
      if (all === null) {
        return c.json({ error: `Order ${orderId} not found`, code: 'ORDER_NOT_FOUND' }, 404)
      }
      const matches = all.filter((t) => sameTaskType(t.taskType, taskType))
      const open = matches.filter((t) => t.status === 'open')
      if (open.length > 1) {
        const candidateIds = open.map((t) => t.id)
        return c.json(
          {
            error: `Order ${orderId} has ${open.length} open ${taskType} tasks; close one by taskId`,
            code: 'TASK_AMBIGUOUS',
            candidateIds,
          },
          409,
        )
      }
      if (open.length === 0) {
        const latest = newestTask(matches)
        if (latest === null) {
          return c.json(
            { error: `No ${taskType} task on order ${orderId}`, code: 'TASK_NOT_FOUND' },
            404,
          )
        }
        logger.info('task closed', {
          tenantId,
          store: latest.store,
          taskId: latest.id,
          alreadyClosed: true,
        })
        return c.json({ data: { ...toTaskResponse(latest), alreadyClosed: true } })
      }
      target = { id: open[0]!.id, store: open[0]!.store }
    }

    const gateway = await resolveTaskGatewayForStore(target.store, ctx)
    const result = await gateway.closeTask(target.id, reason)
    if (!result) {
      // A miss is a 404, never a fabricated success; the meter skips non-2xx.
      return c.json({ error: `Task ${target.id} not found`, code: 'TASK_NOT_FOUND' }, 404)
    }
    logger.info('task closed', {
      tenantId,
      store: target.store,
      taskId: target.id,
      alreadyClosed: result.alreadyClosed,
    })
    return c.json({ data: { ...toTaskResponse(result.task), alreadyClosed: result.alreadyClosed } })
  },
)

// POST /tasks/:taskId/await — a durable Workflow registers that it is waiting
// for this task to close (task queue Phase 3b; the SDK's `await_task`, via its
// `pegasus.await_task_register` activity). ReadTask; not billable — it changes
// nothing outside the caller's own run.
//
// The runtime key is per WORKFLOW, not per run, so the body names the run by
// its Temporal workflow id (`activity.info().workflow_id`). The caller must be
// a durable Workflow's runtime token (else 403 AWAIT_CALLER_NOT_WORKFLOW, like
// run_automation's STEP_CALLER_NOT_WORKFLOW), and the run an OPEN execution of
// that same Workflow in the caller's tenant — another tenant's, another
// Workflow's, a closed or an unknown run are one indistinguishable 404
// EXECUTION_NOT_OPEN.
//
// Answers the task's CURRENT state, plus `awaiting`:
//   - closed → `awaiting: false`; the Workflow returns at once (no missed
//     wake-up), and any earlier `waiting` row for this run is marked delivered.
//   - open   → a `waiting` TaskAwait row (re-armed if one exists: idempotent per
//     (run, task)), `awaiting: true`; the platform signals `pegasus.task_closed`
//     when it closes (cloud: on close; legacy: the sweeper's poll).
// A cloud task is re-read after the row is written, so a close that committed
// in between is answered here rather than left to the sweeper.
//
// Response: { data: Task & { awaiting } } (200) | 400 | 403 | 404 TASK_NOT_FOUND
//   | 404 EXECUTION_NOT_OPEN | 409 LEGACY_STORE_NOT_CONFIGURED (a legacy id, but
//   the tenant has no MoveManager site: permanent, so not a 5xx the SDK would
//   retry) | the legacy store's 5xx (transient: retried).
// ---------------------------------------------------------------------------
const AwaitBody = z
  .object({
    temporalWorkflowId: z
      .string({ error: 'temporalWorkflowId is required' })
      .min(1, 'temporalWorkflowId must not be empty')
      .max(512),
  })
  .strict()

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The open run of `callerWorkflowId` behind a Temporal workflow id, or null.
 * A manual run's id (`wf/<tenant>/<name>/<executionId>`) is stamped on its row
 * only AFTER Temporal's start returns (markStarted), so a Workflow whose first
 * step awaits can call before the stamp: that form names its row, so it
 * resolves by id while the stamp is still null. Keyed (`wfl/…`) and trigger
 * ids are written at insert and need no fallback.
 */
async function findAwaitingRun(
  db: PrismaClient,
  tenantId: string,
  caller: { id: string; name: string },
  temporalWorkflowId: string,
): Promise<{ id: string } | null> {
  const prefix = `wf/${tenantId}/${caller.name}/`
  const embeddedId = temporalWorkflowId.startsWith(prefix)
    ? temporalWorkflowId.slice(prefix.length)
    : null
  return db.workflowExecution.findFirst({
    where: {
      tenantId,
      workflowId: caller.id,
      status: { in: ['QUEUED', 'RUNNING'] },
      OR: [
        { temporalWorkflowId },
        ...(embeddedId && UUID_RE.test(embeddedId)
          ? [{ id: embeddedId, temporalWorkflowId: null }]
          : []),
      ],
    },
    select: { id: true },
  })
}

pegiiRuntimeHandler.post(
  '/tasks/:taskId/await',
  requirePermission(Actions.ReadTask),
  validator('json', (value, c) => {
    const parsed = AwaitBody.safeParse(value)
    if (!parsed.success) {
      const message = parsed.error.issues.map((i) => i.message).join('; ')
      return c.json({ error: message, code: 'VALIDATION_ERROR' }, 400)
    }
    return parsed.data
  }),
  async (c) => {
    const tenantId = c.get('tenantId')
    const db = c.get('db')
    const taskId = c.req.param('taskId') ?? ''
    const { temporalWorkflowId } = c.req.valid('json')

    const apiClientId = c.get('apiClient')?.id
    const caller = apiClientId
      ? await createWorkflowRepository(db).findByRuntimeApiClientId(apiClientId, tenantId)
      : null
    if (!caller || caller.kind !== 'WORKFLOW') {
      return c.json(
        {
          error: 'Only a durable Workflow can await a task (await_task).',
          code: 'AWAIT_CALLER_NOT_WORKFLOW',
        },
        403,
      )
    }

    const run = await findAwaitingRun(db, tenantId, caller, temporalWorkflowId)
    if (!run) {
      return c.json(
        {
          error: `No open execution of Workflow "${caller.name}" has Temporal id ${temporalWorkflowId}`,
          code: 'EXECUTION_NOT_OPEN',
        },
        404,
      )
    }

    const store = taskStoreForId(taskId)
    if (store === null) {
      return c.json({ error: `Task ${taskId} not found`, code: 'TASK_NOT_FOUND' }, 404)
    }
    // A legacy id on a tenant with no MoveManager site at all won't resolve
    // while the Workflow waits. Without this the gateway's PEGII_API_NOT_CONFIGURED
    // reaches the wire as 503 PEGII_SOURCE_UNAVAILABLE — the same answer as a
    // site that is briefly down — and the SDK retries it for the run's life.
    if (store === 'legacy' && !(await hasLegacyTaskStore(db, tenantId))) {
      return c.json(
        {
          error: `Task ${taskId} is a legacy (MoveManager) task id, but this tenant has no MoveManager site`,
          code: 'LEGACY_STORE_NOT_CONFIGURED',
        },
        409,
      )
    }
    const gateway = await resolveTaskGatewayForStore(store, taskGatewayContext(c))
    const awaits = createTaskAwaitRepository(db, tenantId)
    const waitKey = { executionId: run.id, store, taskId }

    const answer = (task: TaskRecord, awaiting: boolean) => {
      logger.info('task awaited', {
        tenantId,
        executionId: run.id,
        store,
        taskId,
        awaiting,
      })
      return c.json({ data: { ...toTaskResponse(task), awaiting } })
    }

    let task = await gateway.getTask(taskId)
    if (!task) {
      return c.json({ error: `Task ${taskId} not found`, code: 'TASK_NOT_FOUND' }, 404)
    }
    if (task.status === 'closed') {
      await awaits.markDelivered(waitKey)
      return answer(task, false)
    }

    await awaits.registerWaiting({ ...waitKey, orderNum: Number(task.orderId) })

    if (store === 'cloud') {
      const reread = await gateway.getTask(taskId)
      if (reread && reread.status === 'closed') {
        await awaits.markDelivered(waitKey)
        return answer(reread, false)
      }
      if (reread) task = reread
    }
    return answer(task, true)
  },
)

// POST /tasks/:taskId/block   {reason}   BlockTask — andon on a cloud task
// POST /tasks/:taskId/unblock            BlockTask — clear it
//
// Task queue 3c-1. A blocked task stays `status: "open"` (it is still work to
// do) and carries `blockedAt` / `blockReason`; blocking does not wake a
// Workflow awaiting it (Steve, Q3). The first block notifies the task's
// assignee, else its owning role (lib/cloud-task-block.ts); re-blocking keeps
// `blockedAt`, takes the new reason and notifies nobody. Legacy tasks have no
// blocked state: 400 UNSUPPORTED_ON_LEGACY_STORE. A closed task: 409
// TASK_CLOSED. Not billable.
// ---------------------------------------------------------------------------
const BlockBody = z
  .object({
    reason: z
      .string({ error: 'reason is required' })
      .trim()
      .min(1, 'reason is required')
      .max(500, 'reason may be at most 500 characters'),
  })
  .strict()

/** The cloud gateway for a block route, or the response refusing the id. */
function blockTarget(c: Context<AppEnv>, taskId: string) {
  const store = taskStoreForId(taskId)
  if (store === null) {
    return { response: c.json({ error: `Task ${taskId} not found`, code: 'TASK_NOT_FOUND' }, 404) }
  }
  if (store === 'legacy') {
    return {
      response: c.json(
        {
          error:
            'A legacy (MoveManager) task has no blocked state; only cloud tasks can be blocked',
          code: 'UNSUPPORTED_ON_LEGACY_STORE',
        },
        400,
      ),
    }
  }
  return { gateway: resolveCloudTaskGateway(taskGatewayContext(c)) }
}

const taskClosed = (c: Context<AppEnv>, taskId: string) =>
  c.json({ error: `Task ${taskId} is closed`, code: 'TASK_CLOSED' }, 409)

pegiiRuntimeHandler.post(
  '/tasks/:taskId/block',
  requirePermission(Actions.BlockTask),
  validator('json', (value, c) => {
    const parsed = BlockBody.safeParse(value)
    if (!parsed.success) {
      const message = parsed.error.issues.map((i) => i.message).join('; ')
      return c.json({ error: message, code: 'VALIDATION_ERROR' }, 400)
    }
    return parsed.data
  }),
  async (c) => {
    const tenantId = c.get('tenantId')
    const taskId = c.req.param('taskId') ?? ''
    const { reason } = c.req.valid('json')
    const target = blockTarget(c, taskId)
    if ('response' in target) return target.response

    // The block and its notifications commit together: if notifying fails, the
    // block rolls back too, so the caller's retry finds the task still open and
    // notifies then. Otherwise the retry would see `alreadyBlocked` and the
    // andon would reach nobody.
    const actor = taskGatewayContext(c).actorUserId ?? null
    const { result, notified, via } = await c.get('db').$transaction(async (tx) => {
      const txDb = tx as unknown as PrismaClient
      const result = await createCloudTaskGateway({ db: txDb, tenantId }).blockTask(taskId, reason)
      if (result === null || result.closed || !result.changed) {
        return { result, notified: { notified: 0, pushed: 0 }, via: null }
      }
      const recipients = await blockedCloudTaskRecipients(txDb, tenantId, result.task, actor)
      const notified = await notifyCloudTaskBlocked(
        tx,
        tenantId,
        result.task,
        reason,
        recipients.userIds,
        actor,
      )
      return { result, notified, via: recipients.via }
    })
    if (result === null) {
      return c.json({ error: `Task ${taskId} not found`, code: 'TASK_NOT_FOUND' }, 404)
    }
    if (result.closed) return taskClosed(c, taskId)
    if (notified.pushed > 0) await kickPushForwarder()
    if (result.changed) {
      logger.info('task blocked', {
        tenantId,
        taskId,
        orderId: result.task.orderId,
        via,
        notified: notified.notified,
      })
    }
    return c.json({
      data: {
        ...toTaskResponse(result.task),
        alreadyBlocked: !result.changed,
        notified: notified.notified,
      },
    })
  },
)

pegiiRuntimeHandler.post(
  '/tasks/:taskId/unblock',
  requirePermission(Actions.BlockTask),
  async (c) => {
    const taskId = c.req.param('taskId') ?? ''
    const target = blockTarget(c, taskId)
    if ('response' in target) return target.response

    const result = await target.gateway.unblockTask(taskId)
    if (result === null) {
      return c.json({ error: `Task ${taskId} not found`, code: 'TASK_NOT_FOUND' }, 404)
    }
    if (result.closed) return taskClosed(c, taskId)
    if (result.changed) logger.info('task unblocked', { tenantId: c.get('tenantId'), taskId })
    return c.json({ data: { ...toTaskResponse(result.task), wasBlocked: result.changed } })
  },
)

// ── Task definitions (task queue 3c) ──────────────────────────────────────
// Registered after the dual-auth `use('*')` above and before the catch-all below.
pegiiRuntimeHandler.route('/task-definitions', taskDefinitionsHandler)

// ── Unmatched routes ──────────────────────────────────────────────────────

// Terminal catch-all: MUST stay the last registration on this router. A caller
// who passed dual-auth above but matched no route here would otherwise fall
// through to app.ts's `v1` router (same `/api/v1` prefix), whose tenant
// middleware only accepts Cognito sessions and answers `401 "Invalid or
// unverifiable token"` to a valid `vnd_` key. That made "no such route"
// indistinguishable from "bad credentials" (sdk-feedback 0044 Part C).
//
// Safe because no `v1` route lives under `/api/v1/pegii/*`; session pegII
// routes are deliberately mounted at sibling prefixes (`/pegii-reports`,
// `/settings/pegii`) for the reason route-prefix-middleware-bleed.test.ts pins.
// An unauthenticated caller never reaches this: dual-auth answers 401 first.
pegiiRuntimeHandler.all('*', (c) =>
  c.json({ error: `No such route: ${c.req.method} ${c.req.path}`, code: 'NOT_FOUND' }, 404),
)
