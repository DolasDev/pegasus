// ---------------------------------------------------------------------------
// Task facts (task queue Phase 3c-2): read the rows a task predicate's facts
// come from (@pegasus/domain tasks/facts.ts says what each path means).
//
//   cloud  — one batch per tenant over the orders being evaluated: ACTIVE
//            documents, the drivers' DONE itinerary facts, sibling cloud tasks.
//   order  — the legacy (MoveManager) order, one native read per order, made as
//            whoever the caller names. Only when some predicate names `order.*`.
//
// `db` must be the tenant-SCOPED client (createTenantDb): documentTypesByOrder
// has no tenantId of its own. The other queries name tenantId anyway.
// ---------------------------------------------------------------------------

import type { PrismaClient } from '@prisma/client'
import {
  deriveOrderFacts,
  type CloudOrderFacts,
  type OrderFacts,
  type SiblingTaskStatus,
} from '@pegasus/domain'
import { documentTypesByOrder } from './tasks/driver-task-facts'
import type { OrderGateway } from '../gateways/order.gateway'

/** A cloud task made from a definition, on the order (newest first in `siblings`). */
export interface SiblingTask {
  id: string
  definitionKey: string
  status: Exclude<SiblingTaskStatus, 'none'>
}

/** One order's cloud facts, plus the sibling rows `taskStatusByDefinition` was built from. */
export interface LoadedCloudOrderFacts extends CloudOrderFacts {
  siblings: readonly SiblingTask[]
}

/** The newest task per definition key, skipping `excludeId`. */
function newestByDefinition(
  siblings: readonly SiblingTask[],
  excludeId?: string,
): Map<string, Exclude<SiblingTaskStatus, 'none'>> {
  const map = new Map<string, Exclude<SiblingTaskStatus, 'none'>>()
  for (const t of siblings) {
    if (t.id === excludeId) continue
    if (!map.has(t.definitionKey)) map.set(t.definitionKey, t.status)
  }
  return map
}

/**
 * The cloud facts as one task sees them: a task is never its own sibling, so
 * `tasks.<its own key>.status` reads the newest OTHER task from that definition.
 * Without this, a definition whose appliesWhen says "only when there is no
 * other open one" would cancel every task it creates at its first evaluation.
 */
export function cloudFactsExcluding(facts: LoadedCloudOrderFacts, taskId: string): CloudOrderFacts {
  if (!facts.siblings.some((t) => t.id === taskId)) return facts
  return { ...facts, taskStatusByDefinition: newestByDefinition(facts.siblings, taskId) }
}

/** The cloud facts for each order (every order asked for gets an entry). */
export async function loadCloudOrderFacts(
  db: PrismaClient,
  tenantId: string,
  orderNums: readonly number[],
): Promise<Map<number, LoadedCloudOrderFacts>> {
  const orders = [...new Set(orderNums)]
  const out = new Map<number, LoadedCloudOrderFacts>()
  if (orders.length === 0) return out

  const [docs, acts, siblings] = await Promise.all([
    documentTypesByOrder(db, orders),
    db.itineraryActFact.findMany({
      where: { tenantId, orderNum: { in: orders }, basis: 'DONE' },
      orderBy: { assertedAt: 'desc' },
      select: { orderNum: true, itemKey: true, actCode: true, day: true },
    }),
    db.workItem.findMany({
      where: { tenantId, orderNum: { in: orders }, definitionKey: { not: null } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, orderNum: true, definitionKey: true, status: true },
    }),
  ])

  // A driver's DONE on an item is its newest DONE row; a DONE row with no day
  // clears it (lib/itinerary/act-facts.ts assertionFrom).
  const seenItem = new Set<string>()
  const doneByOrder = new Map<number, Set<string>>()
  for (const a of acts) {
    if (seenItem.has(a.itemKey)) continue
    seenItem.add(a.itemKey)
    if (a.day === null || !a.actCode) continue
    const set = doneByOrder.get(a.orderNum) ?? new Set<string>()
    set.add(a.actCode)
    doneByOrder.set(a.orderNum, set)
  }

  // Sibling tasks per order, newest first.
  const siblingsByOrder = new Map<number, SiblingTask[]>()
  for (const s of siblings) {
    const list = siblingsByOrder.get(s.orderNum) ?? []
    list.push({ id: s.id, definitionKey: s.definitionKey as string, status: s.status })
    siblingsByOrder.set(s.orderNum, list)
  }

  for (const n of orders) {
    const list = siblingsByOrder.get(n) ?? []
    out.set(n, {
      documentTypes: docs.get(n) ?? new Set(),
      doneActCodes: doneByOrder.get(n) ?? new Set(),
      taskStatusByDefinition: newestByDefinition(list),
      siblings: list,
    })
  }
  return out
}

/**
 * The `order.*` facts for one order from its native (serialized) legacy read.
 * Null when the order doesn't exist there. Throws when the read fails, so the
 * caller can treat the order as unavailable (unknown) and retry later.
 */
export async function loadOrderFacts(
  orders: OrderGateway,
  orderNum: number,
  today: Date,
): Promise<OrderFacts | null> {
  const native = await orders.findOrderNativeById(String(orderNum))
  return native === null ? null : deriveOrderFacts(native, today)
}
