// ---------------------------------------------------------------------------
// Driver To Do — the facts the @pegasus/domain task rules read, from the
// driver's itinerary (one legacy read), their act facts and the order
// documents (Postgres).
//
// FAIL CLOSED, the opposite of the itinerary screen: the itinerary shows its
// items even when the act facts can't be read, but here an unread fact must
// not look like a missing one, or every past act would ask to be marked done.
// A failed read is passed to the rules as `unknown` / `null` (they then
// produce nothing that depends on it) and reported in `unavailable`.
// ---------------------------------------------------------------------------

import type { PrismaClient } from '@prisma/client'
import {
  DEFAULT_ETA_LEAD_DAYS,
  latestResponse,
  toSalesmanCode,
  tripResponseBlocker,
  TRIP_STATUS_OFFERED,
  type DriverTaskRuleId,
  type OfferedTrip,
  type TaskAct,
  type DriverTaskFacts,
} from '@pegasus/domain'
import { attachAssertions } from '../itinerary/act-facts'
import type { ItineraryItem } from '../itinerary/types'
import type { OfferedTripRow } from '../itinerary/fetch'
import { loadWindowsLogins, plannerWinUsername } from '../trip-planner-user'
import { logger } from '../logger'

/** Documents attach to a shipment as ('shipment', order_num) — mobile documentService. */
const SHIPMENT_ENTITY = 'shipment'

/** A read the rules depend on, beyond the itinerary's sources, that failed. */
export type TaskFactSource = 'actFacts' | 'documents' | 'paperwork' | 'offeredTrips'

/**
 * `submit-eta`'s "done": an arrival time WINDOW, not just a date (Steve,
 * 2026-12-09). A longhaul activity's window is legacy (the driver's trip-screen
 * editor and dispatch's Gantt write the same columns), so it is always known.
 * Anywhere else only the driver's own ETA fact counts; a dispatcher's local-job
 * window is the promise to the customer, not the driver's arrival.
 */
function arrivalTimeSet(item: ItineraryItem, factsRead: boolean): boolean | 'unknown' {
  // A driver who has already arrived owes no arrival time.
  if (factsRead && item.assertion?.arrived != null) return true
  if (item.source.kind === 'longhaul-activity') return item.arrivalWindow != null
  if (!factsRead) return 'unknown'
  return item.assertion?.eta?.window != null
}

export function taskActFrom(item: ItineraryItem, factsRead: boolean): TaskAct {
  return {
    itemKey: item.key,
    source: item.source.kind,
    orderNum: item.orderNum,
    shipperName: item.shipperName,
    actCode: item.actCode,
    actName: item.actName,
    kind: item.kind,
    known: item.known,
    day: item.day,
    legacyDone: item.actual != null,
    assertedDone: factsRead ? (item.assertion?.done ?? null) : 'unknown',
    tripId: item.tripId,
    arrivalTimeSet: arrivalTimeSet(item, factsRead),
    weightRecorded: item.actualWeight === undefined ? 'unknown' : item.actualWeight !== null,
  }
}

/** ACTIVE (uploaded, not deleted) document types per order. */
export async function documentTypesByOrder(
  db: PrismaClient,
  orderNums: readonly number[],
): Promise<Map<number, Set<string>>> {
  const out = new Map<number, Set<string>>()
  if (orderNums.length === 0) return out
  const rows = await db.document.findMany({
    where: {
      entityType: SHIPMENT_ENTITY,
      entityId: { in: [...new Set(orderNums)].map(String) },
      // upload-url reserves a PENDING_UPLOAD row before any bytes exist.
      status: 'ACTIVE',
      deletedAt: null,
    },
    select: { entityId: true, documentType: true },
  })
  for (const r of rows) {
    const n = Number(r.entityId)
    const set = out.get(n) ?? new Set<string>()
    set.add(r.documentType)
    out.set(n, set)
  }
  return out
}

/** Orders with a finished paperwork submission: the driver's part is done, received or not. */
async function paperworkOrders(
  db: PrismaClient,
  orderNums: readonly number[],
): Promise<Set<number>> {
  if (orderNums.length === 0) return new Set()
  const rows = await db.paperworkSubmission.findMany({
    where: {
      orderNum: { in: [...new Set(orderNums)] },
      // `pending` is a create that never reached MoveManager.
      status: { in: ['submitted', 'received'] },
    },
    select: { orderNum: true },
  })
  return new Set(rows.map((r) => r.orderNum))
}

/** The trips Offered to the driver, as the itinerary batch read them. */
export interface OfferedTripsInput {
  tenantId: string
  longhaulDriverId: number
  /** Null when the read failed. */
  rows: readonly OfferedTripRow[] | null
}

/**
 * The offers the driver can answer in the app now: the trip screen's own rule
 * (driver-trip-response.ts), including a planner with a login. Anything else
 * would be a task the driver can't finish. Read-only: superseding a stale
 * response is left to the trip screen.
 */
async function answerableTrips(db: PrismaClient, input: OfferedTripsInput): Promise<OfferedTrip[]> {
  const rows = input.rows ?? []
  if (rows.length === 0) return []
  const driverId = input.longhaulDriverId
  const [responses, loginFor] = await Promise.all([
    db.tripResponse.findMany({
      where: { tripId: { in: rows.map((r) => r.id) }, driverId },
      select: { tripId: true, kind: true, status: true, createdAt: true },
    }),
    loadWindowsLogins(db, input.tenantId),
  ])
  const out = new Map<number, OfferedTrip>()
  for (const r of rows) {
    const latest = latestResponse(responses.filter((x) => x.tripId === r.id))
    const trip = { statusId: TRIP_STATUS_OFFERED, driverId }
    if (tripResponseBlocker(trip, driverId, latest ? [latest] : []) !== null) continue
    const planner = plannerWinUsername(r.planner_active, r.planner_win_username)
    if (toSalesmanCode(r.created_by_id) === null || !planner.ok) continue
    if (loginFor(planner.winUsername) === null) continue
    const title = typeof r.trip_title === 'string' ? r.trip_title.trim() : ''
    out.set(r.id, { tripId: r.id, title: title === '' ? null : title })
  }
  return [...out.values()]
}

/** `db` is the tenant-scoped client. */
export async function driverTaskFacts(
  db: PrismaClient,
  items: ItineraryItem[],
  today: string,
  enabledRules: ReadonlySet<DriverTaskRuleId>,
  etaLeadDays: number = DEFAULT_ETA_LEAD_DAYS,
  trips: OfferedTripsInput | null = null,
): Promise<{ facts: DriverTaskFacts; unavailable: TaskFactSource[] }> {
  const unavailable: TaskFactSource[] = []

  let withFacts = items
  let factsRead = true
  try {
    withFacts = await attachAssertions(db, items)
  } catch (err) {
    factsRead = false
    unavailable.push('actFacts')
    logger.warn('driver tasks: act facts unavailable', { error: String(err) })
  }

  let docs: Map<number, Set<string>> | null = null
  if (enabledRules.has('submit-bol') || enabledRules.has('submit-weight-ticket')) {
    try {
      docs = await documentTypesByOrder(
        db,
        items.map((i) => i.orderNum),
      )
    } catch (err) {
      unavailable.push('documents')
      logger.warn('driver tasks: documents unavailable', { error: String(err) })
    }
  }

  let paperwork: Set<number> | null = null
  if (enabledRules.has('submit-paperwork')) {
    try {
      paperwork = await paperworkOrders(
        db,
        items.map((i) => i.orderNum),
      )
    } catch (err) {
      unavailable.push('paperwork')
      logger.warn('driver tasks: paperwork submissions unavailable', { error: String(err) })
    }
  }

  let offered: OfferedTrip[] | null = null
  if (trips) {
    try {
      if (trips.rows === null) throw new Error('the legacy read failed')
      offered = await answerableTrips(db, trips)
    } catch (err) {
      unavailable.push('offeredTrips')
      logger.warn('driver tasks: offered trips unavailable', { error: String(err) })
    }
  }

  return {
    facts: {
      today,
      acts: withFacts.map((i) => taskActFrom(i, factsRead)),
      documentTypesByOrder: docs,
      enabledRules,
      etaLeadDays,
      paperworkOrders: paperwork,
      offeredTrips: offered,
    },
    unavailable,
  }
}
