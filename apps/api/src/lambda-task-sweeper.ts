// ---------------------------------------------------------------------------
// Scheduled Lambda — the task-await sweeper (task queue Phase 3b, D6). Every
// 5 minutes (EventBridge rule in the CDK ApiStack) it moves TaskAwait rows —
// durable Workflows waiting in `await_task` — toward `delivered` or
// `abandoned`. Three lanes, in this order:
//
//   (c) CLEANUP — a `waiting` awaiter whose run has ended is `abandoned`
//       (EXECUTION_ENDED). First, so the lanes below never poll or signal for a
//       dead run.
//   (a) CLOUD REDELIVERY — a backstop. A close signals its waiters inline
//       (lib/task-await-delivery.ts); this lane catches the ones it couldn't
//       reach (Temporal down, a run not yet started) and any that registered
//       while the close ran. Due `waiting` cloud awaiters (`nextPollAt <= now`
//       or null), at most CLOUD_REDELIVERY_BATCH, their WorkItems looked up by
//       (tenant, id): closed → delivered; still open → re-checked in
//       CLOUD_RECHECK_MS (so open waits rotate and never starve the batch);
//       closed under REDELIVERY_GRACE_MS ago → left to the close itself.
//   (b) LEGACY POLL — legacy tasks have no close hook, so the sweeper polls:
//       `waiting` legacy awaiters due (`nextPollAt <= now`), grouped by
//       (tenant, order), at most LEGACY_ORDERS_PER_TICK orders, one
//       `listOrderTasks` per order. Closed → delivered; still open → polled
//       again in LEGACY_POLL_INTERVAL_MS; gone from the order → abandoned
//       (TASK_NOT_FOUND); a failed poll → attempts + 1, retried next interval.
//
//   (d) RE-EVALUATE (task queue 3c-2) — cloud tasks with a predicate
//       (appliesWhen / satisfiedWhen, snapshotted on the WorkItem at create)
//       whose `nextEvalAt` is due, grouped by (tenant, order). Per order: the
//       cloud facts (documents, drivers' DONE acts, sibling tasks), plus the
//       legacy order ONLY when a predicate names `order.*` and the tenant has a
//       MoveManager site, read as the tenant's task-sweeper service account
//       (lib/task-sweeper-account.ts). Per task: satisfiedWhen true → done;
//       else appliesWhen false → cancelled (both through the gateway, so the
//       Workflows awaiting it are signalled); else re-evaluated in
//       EVAL_INTERVAL_MS. Three-valued (@pegasus/domain): an unread or missing
//       fact is unknown, and unknown never acts. Lanes (a)/(b) stop
//       EVAL_RESERVE_MS before the budget so (d) always gets time. (d) reads
//       two due-windows, cloud-only orders first, then orders whose tasks
//       name order.* (WorkItem.needsOrderFacts), so tunnel orders left due by
//       the per-tick read cap can never starve cloud-only ones; and one failed
//       order read defers the rest of that tenant's tunnel orders this tick.
//
// Identity (D7): a legacy poll is a pegII read, and pegII tokens need a
// subject (lib/pegii-token.ts refuses PEGII_PRINCIPAL_UNRESOLVED), so each
// poll acts as an awaiting Workflow's own runtime service account (its runtime
// ApiClient's acts-as TenantUser) — attributed to the Workflow that waits, and
// read-only. The pegII caller is built on a tenant-SCOPED client
// (buildPegiiCaller's default-company lookup has no tenantId of its own).
// Calls go through the tunnel-proxy Lambda, so this Lambda needs no VPC.
//
// Cross-tenant by design, like the reconciler: the root `db`, with tenantId
// named on every per-tenant query. Every row write is conditional on
// `waiting` (repositories/task-await.repository.ts), so a tick racing a close
// can't regress a row; the Workflow dedupes a double signal by task id.
//
// A time budget bounds a tick: no new order or redelivery starts after it.
// No raw SQL (db-access-guard): TaskAwait has no FK to WorkItem (taskId is
// shared with the legacy store), so lane (a) reads due awaiters, then their
// WorkItems, rather than joining.
// ---------------------------------------------------------------------------

import { CloudWatchClient, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch'
import type { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { db as rootDb } from './db'
import { createLogger } from './lib/logger'
import { createTenantDb } from './lib/prisma'
import { buildPegiiCaller, type PegiiCaller } from './lib/pegii-request-context'
import { deliverTaskClosed, type TaskAwaitDeliveryOutcome } from './lib/task-await-delivery'
import { resolveTaskGateway } from './gateways/task-gateway.factory'
import { workItemToRecord } from './gateways/cloud-task.gateway'
import type { TaskGateway } from './gateways/task.gateway'
import type { OrderGateway } from './gateways/order.gateway'
import { hasLegacyTaskStore, resolveCloudTaskGateway } from './gateways/task-gateway.factory'
import { resolveOrderGateway } from './gateways/order-gateway.factory'
import {
  evaluateTaskPredicate,
  needsOrderFacts,
  taskFactResolver,
  taskPredicatePaths,
  type OrderFacts,
  type TaskPredicate,
} from '@pegasus/domain'
import { cloudFactsExcluding, loadCloudOrderFacts, loadOrderFacts } from './lib/task-facts'
import { ensureTaskSweeperAccount } from './lib/task-sweeper-account'
import { createTaskAwaitRepository } from './repositories/task-await.repository'
import { TERMINAL_STATUSES } from './repositories/workflow-execution.repository'
import { ensureRuntimeSecrets } from './lib/runtime-secrets'

const logger = createLogger('pegasus-task-sweeper')
const cloudwatch = new CloudWatchClient({})

// Duplicated literally in packages/infra/lib/metrics.ts (apps/api can't import
// @pegasus/infra). Keep both sides in sync.
const METRIC_NAMESPACE = 'Pegasus/Workflows'
export const TASK_AWAIT_METRICS = {
  delivered: 'TaskAwaitDelivered',
  abandoned: 'TaskAwaitAbandoned',
  failed: 'TaskAwaitDeliveryFailed',
  pollFailed: 'TaskAwaitLegacyPollFailed',
  autoDone: 'TaskAutoDone',
  autoCancelled: 'TaskAutoCancelled',
  evalOrderReadFailed: 'TaskEvalOrderReadFailed',
} as const

/** Cloud awaiters redelivered per tick. */
export const CLOUD_REDELIVERY_BATCH = 100
/** How soon an open cloud task's awaiter is re-checked by the backstop. */
export const CLOUD_RECHECK_MS = 15 * 60 * 1000
/** Leave a just-closed task to its own close-time delivery. */
export const REDELIVERY_GRACE_MS = 60 * 1000
/** Distinct (tenant, order) legacy polls per tick. */
export const LEGACY_ORDERS_PER_TICK = 50
/** How soon an open legacy task (or a failed poll) is polled again. */
export const LEGACY_POLL_INTERVAL_MS = 15 * 60 * 1000
/** Past this many failed attempts a waiter is logged as stuck every tick (never abandoned:
 * once Temporal / the tunnel recover, the next attempt succeeds). */
export const STUCK_ATTEMPTS = 12
/** Stop starting new work this long into a tick (the Lambda timeout is longer). */
export const DEFAULT_BUDGET_MS = 4 * 60 * 1000
/** Lane (d) re-evaluates a task with a predicate no sooner than this. */
export const EVAL_INTERVAL_MS = 15 * 60 * 1000
/** Lanes (a)/(b) stop this long before the budget, so lane (d) always runs. */
export const EVAL_RESERVE_MS = 60 * 1000
/** Lane (d): orders evaluated per tick from cloud facts only (cheap). */
export const EVAL_CLOUD_ORDERS_PER_TICK = 200
/** Lane (d): orders per tick that need a legacy (tunnel) read. */
export const EVAL_TUNNEL_ORDERS_PER_TICK = 20
/**
 * Lane (d): the tunnel-class window (orders whose tasks name `order.*`). Wider
 * than the read cap so a tenant with no MoveManager site, whose orders cost no
 * read (unknown, deferred), can't use up the reads' slots.
 */
export const EVAL_TUNNEL_WINDOW = 100

export interface SweepCounts {
  abandonedEnded: number
  cloud: Record<TaskAwaitDeliveryOutcome, number>
  /** Cloud awaiters whose task is still open, pushed back one re-check interval. */
  cloudDeferred: number
  legacy: Record<TaskAwaitDeliveryOutcome | 'deferred', number>
  legacyOrdersPolled: number
  legacyPollFailures: number
  /** Lane (d), task predicates (3c-2). */
  evaluation: {
    ordersEvaluated: number
    done: number
    cancelled: number
    deferred: number
    orderReads: number
    orderReadFailures: number
    /** Tunnel orders left due because the per-tick tunnel cap was reached. */
    tunnelCapped: number
  }
  budgetExhausted: boolean
}

export interface SweepOptions {
  db?: PrismaClient
  now?: () => Date
  budgetMs?: number
  /**
   * Sweep only these tenants (every lane). Default: all. Tests use it so a
   * cross-tenant sweep can't touch other suites' rows in a shared database;
   * also an operator's one-tenant sweep.
   */
  onlyTenantIds?: string[]
  /** The legacy gateway for a tenant (test seam). Default: resolveTaskGateway. */
  legacyGateway?: (
    tenantDb: PrismaClient,
    tenantId: string,
    callerOf: () => Promise<PegiiCaller>,
  ) => Promise<TaskGateway>
  /** The order gateway for a tenant (test seam). Default: resolveOrderGateway. */
  orderGateway?: (
    tenantDb: PrismaClient,
    tenantId: string,
    callerOf: () => Promise<PegiiCaller>,
  ) => Promise<OrderGateway>
  /** Does the tenant have a MoveManager site (test seam)? Default: hasLegacyTaskStore. */
  legacyConfigured?: (tenantDb: PrismaClient, tenantId: string) => Promise<boolean>
}

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** One sweep. Never throws for a single row or order; returns the tally. */
export async function sweepTaskAwaits(opts: SweepOptions = {}): Promise<SweepCounts> {
  const db = opts.db ?? (rootDb as unknown as PrismaClient)
  const now = opts.now ?? (() => new Date())
  const startedAt = Date.now()
  const budgetMs = opts.budgetMs ?? DEFAULT_BUDGET_MS
  const overBudget = () => Date.now() - startedAt > budgetMs
  // Lanes (a)/(b) leave EVAL_RESERVE_MS for lane (d).
  const awaitBudgetMs = Math.max(0, budgetMs - EVAL_RESERVE_MS)
  const overAwaitBudget = () => Date.now() - startedAt > awaitBudgetMs
  const scope = opts.onlyTenantIds ? { tenantId: { in: opts.onlyTenantIds } } : {}
  const legacyGateway =
    opts.legacyGateway ??
    ((tenantDb, tenantId, callerOf) => resolveTaskGateway(tenantDb, tenantId, callerOf))

  const counts: SweepCounts = {
    abandonedEnded: 0,
    cloud: { delivered: 0, abandoned: 0, failed: 0 },
    cloudDeferred: 0,
    legacy: { delivered: 0, abandoned: 0, failed: 0, deferred: 0 },
    legacyOrdersPolled: 0,
    legacyPollFailures: 0,
    evaluation: {
      ordersEvaluated: 0,
      done: 0,
      cancelled: 0,
      deferred: 0,
      orderReads: 0,
      orderReadFailures: 0,
      tunnelCapped: 0,
    },
    budgetExhausted: false,
  }

  // (c) CLEANUP. Each row is judged by its own run (the FK), so one
  // cross-tenant statement is safe.
  const ended = await db.taskAwait.updateMany({
    where: {
      ...scope,
      status: 'waiting',
      execution: { status: { in: [...TERMINAL_STATUSES] } },
    },
    data: { status: 'abandoned', lastError: 'EXECUTION_ENDED', nextPollAt: null },
  })
  counts.abandonedEnded = ended.count

  // (a) CLOUD REDELIVERY.
  const tickNow = now()
  const graceCutoff = new Date(tickNow.getTime() - REDELIVERY_GRACE_MS)
  const dueCloud = await db.taskAwait.findMany({
    where: {
      ...scope,
      store: 'cloud',
      status: 'waiting',
      OR: [{ nextPollAt: null }, { nextPollAt: { lte: tickNow } }],
    },
    orderBy: { nextPollAt: { sort: 'asc', nulls: 'first' } },
    take: CLOUD_REDELIVERY_BATCH,
  })
  const byTenant = new Map<string, typeof dueCloud>()
  for (const awaiter of dueCloud) {
    byTenant.set(awaiter.tenantId, [...(byTenant.get(awaiter.tenantId) ?? []), awaiter])
  }
  for (const [tenantId, awaiters] of byTenant) {
    if (counts.budgetExhausted) break
    const items = await db.workItem.findMany({
      where: { tenantId, id: { in: [...new Set(awaiters.map((a) => a.taskId))] } },
    })
    const itemById = new Map(items.map((i) => [i.id, i]))
    const stillOpen: string[] = []
    for (const awaiter of awaiters) {
      if (overAwaitBudget()) {
        counts.budgetExhausted = true
        break
      }
      const item = itemById.get(awaiter.taskId)
      if (!item) {
        // WorkItems are never deleted on their own (only with their tenant,
        // which cascades the awaiter too): defensive.
        await createTaskAwaitRepository(db, tenantId).markAbandoned(awaiter.id, 'TASK_NOT_FOUND')
        counts.cloud.abandoned += 1
        continue
      }
      const record = workItemToRecord(item)
      if (record.status !== 'closed') {
        stillOpen.push(awaiter.id)
        continue
      }
      if (item.updatedAt >= graceCutoff) continue // the close is still delivering it
      warnIfStuck(awaiter)
      counts.cloud[await deliverTaskClosed(db, tenantId, awaiter, record)] += 1
    }
    counts.cloudDeferred += await createTaskAwaitRepository(db, tenantId).deferPoll(
      stillOpen,
      new Date(tickNow.getTime() + CLOUD_RECHECK_MS),
    )
  }

  // (b) LEGACY POLL. Due (tenant, order) pairs, least recently polled first.
  const nowDate = tickNow
  const orders = await db.taskAwait.groupBy({
    by: ['tenantId', 'orderNum'],
    where: {
      ...scope,
      store: 'legacy',
      status: 'waiting',
      OR: [{ nextPollAt: null }, { nextPollAt: { lte: nowDate } }],
    },
    _min: { nextPollAt: true },
    orderBy: { _min: { nextPollAt: 'asc' } },
    take: LEGACY_ORDERS_PER_TICK,
  })
  for (const { tenantId, orderNum } of orders) {
    if (overAwaitBudget()) {
      counts.budgetExhausted = true
      break
    }
    await pollLegacyOrder({ db, tenantId, orderNum, now: nowDate, legacyGateway, counts })
  }

  // (d) RE-EVALUATE task predicates. Runs on the full budget (the reserve).
  await reevaluateTaskPredicates({
    db,
    scope,
    now: tickNow,
    overBudget,
    counts,
    orderGateway:
      opts.orderGateway ??
      ((tenantDb, tenantId, callerOf) => resolveOrderGateway(tenantDb, tenantId, callerOf)),
    legacyConfigured: opts.legacyConfigured ?? hasLegacyTaskStore,
  })

  logger.info('Task await sweep finished', {
    ...counts,
    cloudRedeliveryScanned: dueCloud.length,
    legacyOrdersDue: orders.length,
    elapsedMs: Date.now() - startedAt,
  })
  if (counts.budgetExhausted) {
    logger.warn('Task await sweep hit its time budget; the next tick continues', { budgetMs })
  }
  return counts
}

function warnIfStuck(awaiter: {
  id: string
  tenantId: string
  attempts: number
  lastError: string | null
}) {
  if (awaiter.attempts >= STUCK_ATTEMPTS) {
    logger.error('Task await stuck: delivery keeps failing', {
      awaitId: awaiter.id,
      tenantId: awaiter.tenantId,
      attempts: awaiter.attempts,
      lastError: awaiter.lastError,
    })
  }
}

/**
 * The TenantUser a legacy poll acts as: the runtime ApiClient's acts-as
 * service account of the first waiter's Workflow, in THIS tenant. Null when it
 * can't be resolved (never a guessed identity).
 */
async function actingUserFor(
  db: PrismaClient,
  tenantId: string,
  executionIds: string[],
): Promise<string | null> {
  const executions = await db.workflowExecution.findMany({
    where: { id: { in: executionIds }, tenantId },
    select: { workflow: { select: { runtimeApiClientId: true } } },
  })
  for (const execution of executions) {
    const clientId = execution.workflow.runtimeApiClientId
    if (!clientId) continue
    const client = await db.apiClient.findFirst({
      where: { id: clientId, tenantId, revokedAt: null },
      select: { actsAsUserId: true },
    })
    if (client?.actsAsUserId) return client.actsAsUserId
  }
  return null
}

async function pollLegacyOrder(args: {
  db: PrismaClient
  tenantId: string
  orderNum: number
  now: Date
  legacyGateway: NonNullable<SweepOptions['legacyGateway']>
  counts: SweepCounts
}): Promise<void> {
  const { db, tenantId, orderNum, now, counts } = args
  const awaits = createTaskAwaitRepository(db, tenantId)
  const awaiters = await awaits.listDueLegacyForOrder(orderNum, now)
  if (awaiters.length === 0) return
  const nextPoll = new Date(now.getTime() + LEGACY_POLL_INTERVAL_MS)
  const context = { tenantId, orderNum, awaiters: awaiters.length }

  const failAll = async (error: string) => {
    counts.legacyPollFailures += 1
    for (const awaiter of awaiters) {
      warnIfStuck(awaiter)
      await awaits.recordFailure(awaiter.id, error, nextPoll)
    }
    logger.warn('Legacy task poll failed; retried next interval', { ...context, error })
  }

  let tasks: Awaited<ReturnType<TaskGateway['listOrderTasks']>>
  try {
    const tenantUserId = await actingUserFor(
      db,
      tenantId,
      awaiters.map((a) => a.executionId),
    )
    if (!tenantUserId) return await failAll('RUNTIME_ACCOUNT_UNRESOLVED')
    const tenantDb = createTenantDb(db, tenantId) as unknown as PrismaClient
    const correlationId = `task-sweeper-${randomUUID()}`
    const gateway = await args.legacyGateway(tenantDb, tenantId, () =>
      buildPegiiCaller(tenantDb, { tenantId, tenantUserId, correlationId }),
    )
    counts.legacyOrdersPolled += 1
    tasks = await gateway.listOrderTasks(String(orderNum))
  } catch (err) {
    return await failAll(`POLL_FAILED: ${errorMessage(err)}`)
  }

  const stillOpen: string[] = []
  for (const awaiter of awaiters) {
    const task = tasks?.find((t) => t.store === 'legacy' && t.id === awaiter.taskId) ?? null
    if (task === null) {
      // The order or the task is gone (deleted in MoveManager): nothing will
      // ever close it, so stop polling. The Workflow's await_task timeout (or
      // its lifetime cap) ends its wait.
      await awaits.markAbandoned(awaiter.id, tasks === null ? 'ORDER_NOT_FOUND' : 'TASK_NOT_FOUND')
      counts.legacy.abandoned += 1
      logger.warn('Legacy task awaited but no longer on its order; abandoned', {
        tenantId,
        orderNum,
        awaitId: awaiter.id,
        taskId: awaiter.taskId,
      })
      continue
    }
    if (task.status === 'closed') {
      counts.legacy[await deliverTaskClosed(db, tenantId, awaiter, task)] += 1
    } else {
      stillOpen.push(awaiter.id)
    }
  }
  counts.legacy.deferred += await awaits.deferPoll(stillOpen, nextPoll)
}

const AUTO_DONE_REASON = 'auto: satisfied'
const AUTO_CANCEL_REASON = 'auto: no longer applies'

/** Lane (d): re-evaluate due cloud tasks' predicates, order by order. */
async function reevaluateTaskPredicates(args: {
  db: PrismaClient
  scope: { tenantId?: { in: string[] } }
  now: Date
  overBudget: () => boolean
  counts: SweepCounts
  orderGateway: NonNullable<SweepOptions['orderGateway']>
  legacyConfigured: NonNullable<SweepOptions['legacyConfigured']>
}): Promise<void> {
  const { db, scope, now, overBudget, counts } = args
  const ev = counts.evaluation
  const nextEval = new Date(now.getTime() + EVAL_INTERVAL_MS)

  // Shared across both windows: order reads are capped per tick, whichever
  // window asks (a row the flag misclassifies still reads, and still counts).
  let cloudOrders = 0
  let tunnelOrders = 0

  // Two due-windows, cloud-only first (cheap, and no slow site can hold it up).
  // Each class is oldest-first on its own, so tunnel orders left due by the
  // read cap can never fill the window cloud-only orders wait in.
  for (const needsOrderClass of [false, true]) {
    if (overBudget()) {
      counts.budgetExhausted = true
      return
    }
    const due = await db.workItem.groupBy({
      by: ['tenantId', 'orderNum'],
      where: {
        ...scope,
        status: { in: ['open', 'blocked'] },
        needsOrderFacts: needsOrderClass,
        nextEvalAt: { lte: now },
      },
      _min: { nextEvalAt: true },
      orderBy: { _min: { nextEvalAt: 'asc' } },
      take: needsOrderClass ? EVAL_TUNNEL_WINDOW : EVAL_CLOUD_ORDERS_PER_TICK,
    })
    const ordersByTenant = new Map<string, number[]>()
    for (const { tenantId, orderNum } of due) {
      ordersByTenant.set(tenantId, [...(ordersByTenant.get(tenantId) ?? []), orderNum])
    }

    for (const [tenantId, orderNums] of ordersByTenant) {
      if (overBudget()) {
        counts.budgetExhausted = true
        return
      }
      const tenantDb = createTenantDb(db, tenantId) as unknown as PrismaClient
      const items = await db.workItem.findMany({
        where: {
          tenantId,
          orderNum: { in: orderNums },
          status: { in: ['open', 'blocked'] },
          needsOrderFacts: needsOrderClass,
          nextEvalAt: { lte: now },
        },
      })
      const cloudFacts = await loadCloudOrderFacts(tenantDb, tenantId, orderNums)
      const gateway = resolveCloudTaskGateway({ db: tenantDb, tenantId, actorUserId: null })
      let legacy: boolean | null = null // resolved on first need
      let tenantReadFailed = false

      for (const orderNum of orderNums) {
        if (overBudget()) {
          counts.budgetExhausted = true
          return
        }
        const orderItems = items.filter((i) => i.orderNum === orderNum)
        if (orderItems.length === 0) continue
        const predicateOf = (v: unknown) => (v === null ? null : (v as TaskPredicate))
        const needsOrder = orderItems.some((i) =>
          needsOrderFacts([
            ...taskPredicatePaths(predicateOf(i.appliesWhen)),
            ...taskPredicatePaths(predicateOf(i.satisfiedWhen)),
          ]),
        )

        let order: OrderFacts | null = null
        if (needsOrder) {
          if (legacy === null) legacy = await args.legacyConfigured(tenantDb, tenantId)
          if (legacy && !tenantReadFailed) {
            if (tunnelOrders >= EVAL_TUNNEL_ORDERS_PER_TICK) {
              ev.tunnelCapped += 1
              continue // left due: first in line next tick
            }
            tunnelOrders += 1
            try {
              const tenantUserId = await ensureTaskSweeperAccount(db, tenantId)
              const correlationId = `task-sweeper-eval-${randomUUID()}`
              const orders = await args.orderGateway(tenantDb, tenantId, () =>
                buildPegiiCaller(tenantDb, { tenantId, tenantUserId, correlationId }),
              )
              ev.orderReads += 1
              order = await loadOrderFacts(orders, orderNum, now)
            } catch (err) {
              // A down site: this order's order facts are unknown, and the rest
              // of the tenant's tunnel orders wait for the next tick.
              tenantReadFailed = true
              ev.orderReadFailures += 1
              logger.warn('Task predicate order read failed; its facts are unknown this tick', {
                tenantId,
                orderNum,
                error: errorMessage(err),
              })
            }
          }
        } else {
          if (cloudOrders >= EVAL_CLOUD_ORDERS_PER_TICK) continue
          cloudOrders += 1
        }

        ev.ordersEvaluated += 1
        const orderCloud = cloudFacts.get(orderNum) ?? null
        const defer: string[] = []
        for (const item of orderItems) {
          // A task is never its own sibling (tasks.<its key>.status).
          const resolve = taskFactResolver({
            order,
            cloud: orderCloud === null ? null : cloudFactsExcluding(orderCloud, item.id),
          })
          const satisfied = item.satisfiedWhen
            ? evaluateTaskPredicate(predicateOf(item.satisfiedWhen) as TaskPredicate, resolve)
            : null
          const applies = item.appliesWhen
            ? evaluateTaskPredicate(predicateOf(item.appliesWhen) as TaskPredicate, resolve)
            : null
          try {
            if (satisfied === true) {
              await gateway.closeTask(item.id, AUTO_DONE_REASON)
              ev.done += 1
            } else if (applies === false) {
              await gateway.cancelTask(item.id, AUTO_CANCEL_REASON)
              ev.cancelled += 1
            } else {
              defer.push(item.id)
            }
          } catch (err) {
            defer.push(item.id)
            logger.warn('Task auto-transition failed; re-evaluated next interval', {
              tenantId,
              taskId: item.id,
              error: errorMessage(err),
            })
          }
        }
        if (defer.length > 0) {
          const { count } = await db.workItem.updateMany({
            where: { tenantId, id: { in: defer }, status: { in: ['open', 'blocked'] } },
            data: { nextEvalAt: nextEval },
          })
          ev.deferred += count
        }
      }
    }
  }
}

async function emitMetrics(counts: SweepCounts): Promise<void> {
  const values: Array<[string, number]> = [
    [TASK_AWAIT_METRICS.delivered, counts.cloud.delivered + counts.legacy.delivered],
    [
      TASK_AWAIT_METRICS.abandoned,
      counts.abandonedEnded + counts.cloud.abandoned + counts.legacy.abandoned,
    ],
    [TASK_AWAIT_METRICS.failed, counts.cloud.failed + counts.legacy.failed],
    [TASK_AWAIT_METRICS.pollFailed, counts.legacyPollFailures],
    [TASK_AWAIT_METRICS.autoDone, counts.evaluation.done],
    [TASK_AWAIT_METRICS.autoCancelled, counts.evaluation.cancelled],
    [TASK_AWAIT_METRICS.evalOrderReadFailed, counts.evaluation.orderReadFailures],
  ]
  const timestamp = new Date()
  await cloudwatch.send(
    new PutMetricDataCommand({
      Namespace: METRIC_NAMESPACE,
      MetricData: values.map(([MetricName, Value]) => ({
        MetricName,
        Value,
        Unit: 'Count',
        Timestamp: timestamp,
      })),
    }),
  )
}

export async function handler(): Promise<SweepCounts> {
  // DATABASE_URL is read from Secrets Manager, not the env (lib/runtime-secrets.ts).
  await ensureRuntimeSecrets()
  const counts = await sweepTaskAwaits()
  try {
    await emitMetrics(counts)
  } catch (err) {
    logger.warn('Task sweeper metrics not emitted', { error: errorMessage(err) })
  }
  return counts
}
