// ---------------------------------------------------------------------------
// Tasks — the driver To Do, computed from state (task queue plan, TQ-D1).
//
// A rule reads the current facts and produces the tasks that are still open.
// Nothing is stored: a task is gone the moment the data that satisfies it
// arrives (the act is marked done, the document is uploaded, the offered trip
// answered), so a driver never
// ticks a box for data entry. Snooze and dismiss are the only stored state, and
// they live in the API keyed by `TaskSpec.key`.
//
// Pure. Facts that could not be read are passed as `null` / `unknown`, and a
// rule that depends on them produces NOTHING rather than treating "unread" as
// "missing" — a failed read must never flood the list.
//
// Plan: plans/todo/task-queue-and-activity-feed.md §3 Phase 1.
// ---------------------------------------------------------------------------

/** The built-in driver rules. A tenant enables each one; all are off by default. */
export const DRIVER_TASK_RULES = [
  'submit-arrival-times',
  'submit-bol',
  'submit-weight-ticket',
  'submit-eta',
  'respond-to-trip',
  'submit-weight',
  'submit-paperwork',
] as const
export type DriverTaskRuleId = (typeof DRIVER_TASK_RULES)[number]

export function isDriverTaskRuleId(v: unknown): v is DriverTaskRuleId {
  return typeof v === 'string' && (DRIVER_TASK_RULES as readonly string[]).includes(v)
}

/** Human names for the rules, for settings screens. */
export const DRIVER_TASK_RULE_LABELS: Record<DriverTaskRuleId, string> = {
  'submit-arrival-times': 'Mark past and today’s acts done',
  'submit-bol': 'Upload the Bill of Lading after delivery',
  'submit-weight-ticket': 'Upload the weight ticket after a longhaul load',
  'submit-eta': 'Enter arrival times before upcoming acts',
  'respond-to-trip': 'Accept or decline offered trips',
  'submit-weight': 'Enter the actual weight after a longhaul load',
  'submit-paperwork': 'Submit the paperwork after a longhaul delivery',
}

/**
 * The longhaul activity codes a driver may set an ETA on: Delivery and Delivery
 * to Storage (SIT-IN). The driver ETA route (`PATCH .../driver/activities/:id/eta`)
 * refuses every other code, so `submit-eta` asks only for these on a trip.
 */
export const DRIVER_ETA_ACTIVITY_CODES: ReadonlySet<string> = new Set(['RDEL', 'SITIN'])

/**
 * The longhaul activity codes a driver may set an arrival WINDOW on, but not an
 * ETA date or a commitment: Pack and Load. The driver app's trip screen
 * (Pickups) writes them through the same driver ETA route. Kept apart from
 * DRIVER_ETA_ACTIVITY_CODES so `submit-eta` never starts asking for them.
 */
export const DRIVER_WINDOW_ONLY_ACTIVITY_CODES: ReadonlySet<string> = new Set(['PACK', 'LOAD'])

/** `submit-eta`: how many days before an act the driver is asked, unless the tenant says. */
export const DEFAULT_ETA_LEAD_DAYS = 2
export const ETA_LEAD_DAYS_MIN = 1
export const ETA_LEAD_DAYS_MAX = 14

/**
 * The act codes each document rule applies to (F2: a rule that fires on every
 * order is noise). Delivery = RDEL / XDEL (extra delivery); load = LOAD / R19O
 * (dock pickup out of storage) — the codes trip save generates and local jobs
 * reuse.
 */
export const BOL_ACT_CODES: ReadonlySet<string> = new Set(['RDEL', 'XDEL'])
export const WEIGHT_TICKET_ACT_CODES: ReadonlySet<string> = new Set(['LOAD', 'R19O'])

/** The document types (mobile `documentTypes.ts` values) that satisfy the rules. */
export const BOL_DOCUMENT_TYPE = 'bol'
export const WEIGHT_TICKET_DOCUMENT_TYPE = 'weight_ticket'

/** Where an act was read from — mirrors the itinerary's `source.kind`. */
export type TaskActSource = 'longhaul-activity' | 'local-job-token' | 'order-assigned'

/** One itinerary act, reduced to what the rules read. */
export interface TaskAct {
  /** The itinerary item key — stable across reads. */
  itemKey: string
  source: TaskActSource
  orderNum: number
  shipperName: string | null
  actCode: string | null
  actName: string
  /** `storage` = a SIT stay / warehouse act, never a driver task. */
  kind: 'act' | 'storage'
  /** False for a hand-typed local token the tenant's catalog doesn't know. */
  known: boolean
  /** The act's legacy day, `YYYY-MM-DD`. */
  day: string
  /** Dispatch recorded an actual in legacy. Always known (same read as the act). */
  legacyDone: boolean
  /**
   * The driver's own DONE fact: its day, `null` when there is none, or
   * `'unknown'` when the facts could not be read.
   */
  assertedDone: string | null | 'unknown'
  /** The longhaul trip the act is on; null off a trip (a local job, an order-assigned act). */
  tripId: number | null
  /**
   * An arrival time WINDOW is known for the act (a date alone is not enough):
   * on a longhaul activity the legacy arrival window; elsewhere the driver's own
   * ETA fact with a window. `'unknown'` when the act facts could not be read.
   */
  arrivalTimeSet: boolean | 'unknown'
  /** The act's ORDER has an actual weight. `'unknown'` when it wasn't read. */
  weightRecorded: boolean | 'unknown'
}

/** A trip Offered to the driver that they can answer in the app now. */
export interface OfferedTrip {
  tripId: number
  title: string | null
}

export interface DriverTaskFacts {
  /** The driver's local day, `YYYY-MM-DD`. */
  today: string
  acts: readonly TaskAct[]
  /**
   * The ACTIVE document types on each order, or null when the documents could
   * not be read. An order with none is absent (or an empty set).
   */
  documentTypesByOrder: ReadonlyMap<number, ReadonlySet<string>> | null
  enabledRules: ReadonlySet<DriverTaskRuleId>
  /** `submit-eta`: ask this many days before the act (the tenant's setting, or the default). */
  etaLeadDays: number
  /** Orders whose paperwork the driver has submitted; null when not read. */
  paperworkOrders: ReadonlySet<number> | null
  /** Offered trips waiting for this driver's answer; null when not read. */
  offeredTrips: readonly OfferedTrip[] | null
}

/** What tapping the task opens. */
export type TaskTarget =
  | { kind: 'mark-done'; itemKey: string; day: string }
  | { kind: 'upload-document'; orderNum: number; documentType: string }
  /** A longhaul act's ETA is edited on its trip screen (`tripId`); any other in the itinerary editor. */
  | { kind: 'enter-eta'; itemKey: string; day: string; tripId: number | null }
  | { kind: 'respond-trip'; tripId: number }
  | { kind: 'enter-weight'; orderNum: number }
  | { kind: 'submit-paperwork'; orderNum: number }

export interface TaskSpec {
  /**
   * `task:<rule>:<orderNum>:<itemKey | 'order'>`, or `task:<rule>:<tripId>:trip`
   * for a trip — stable across reads; snooze keys on it.
   */
  key: string
  rule: DriverTaskRuleId
  /** Null for a task about a trip, not an order. */
  orderNum: number | null
  shipperName: string | null
  title: string
  /** `YYYY-MM-DD`. */
  due: string
  target: TaskTarget
}

export type TaskBucket = 'overdue' | 'today' | 'upcoming'

/** `id` is the order number, or the trip id for a trip task (`item` = `trip`). */
export function taskKey(rule: DriverTaskRuleId, id: number, item: string): string {
  return `task:${rule}:${id}:${item}`
}

/** A task's section on the To Do screen, from its due day and the driver's day. */
export function taskBucket(due: string, today: string): TaskBucket {
  if (due < today) return 'overdue'
  return due === today ? 'today' : 'upcoming'
}

/** Only acts a driver does at a customer, with a code the tenant knows. */
function isDriverAct(a: TaskAct): boolean {
  return a.kind === 'act' && a.known && a.actCode !== null
}

/** Done by legacy or by the driver; `'unknown'` when only the driver's word is missing. */
function doneState(a: TaskAct): boolean | 'unknown' {
  if (a.legacyDone) return true
  if (a.assertedDone === 'unknown') return 'unknown'
  return a.assertedDone !== null
}

function submitArrivalTimes(f: DriverTaskFacts): TaskSpec[] {
  const out: TaskSpec[] = []
  for (const a of f.acts) {
    if (!isDriverAct(a) || a.day > f.today) continue
    // Unknown ⇒ no task: unread facts are not "not done".
    if (doneState(a) !== false) continue
    out.push({
      key: taskKey('submit-arrival-times', a.orderNum, a.itemKey),
      rule: 'submit-arrival-times',
      orderNum: a.orderNum,
      shipperName: a.shipperName,
      title: `Mark ${a.actName} done`,
      due: a.day,
      target: { kind: 'mark-done', itemKey: a.itemKey, day: a.day },
    })
  }
  return out
}

const DAY_MS = 86_400_000

function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)
}

/** Acts whose arrival time the driver can enter — the two ETA editors' own limits. */
function etaApplies(a: TaskAct): boolean {
  if (!a.known || a.actCode === null) return false
  if (a.source === 'longhaul-activity') {
    // SIT-IN is a storage act, but its arrival is still the driver's to give.
    return a.tripId !== null && DRIVER_ETA_ACTIVITY_CODES.has(a.actCode)
  }
  return a.kind === 'act'
}

/**
 * Upcoming acts (today .. today + lead days) with no arrival time yet. Due
 * lead days before the act, so the ask lands under Today and turns Overdue
 * until the time is entered.
 */
function submitEta(f: DriverTaskFacts): TaskSpec[] {
  const last = addDays(f.today, f.etaLeadDays)
  const out: TaskSpec[] = []
  for (const a of f.acts) {
    if (a.day < f.today || a.day > last || !etaApplies(a)) continue
    // Unknown ⇒ no task, as everywhere: an unread fact is not a missing one.
    if (a.arrivalTimeSet !== false || doneState(a) !== false) continue
    out.push({
      key: taskKey('submit-eta', a.orderNum, a.itemKey),
      rule: 'submit-eta',
      orderNum: a.orderNum,
      shipperName: a.shipperName,
      title: `Enter your arrival time for ${a.actName}`,
      due: addDays(a.day, -f.etaLeadDays),
      target: {
        kind: 'enter-eta',
        itemKey: a.itemKey,
        day: a.day,
        // Only a trip activity's ETA lives on the trip screen; anything else is
        // edited in the itinerary editor, whatever trip it may sit near.
        tripId: a.source === 'longhaul-activity' ? a.tripId : null,
      },
    })
  }
  return out
}

interface OrderRule {
  rule: DriverTaskRuleId
  /** The acts whose completion makes the task owed. */
  codes: ReadonlySet<string>
  /** Null = every source. */
  sources: ReadonlySet<TaskActSource> | null
  title: string
  /** Still owed, given the latest qualifying act? */
  owed: (a: TaskAct) => boolean
  target: (orderNum: number) => TaskTarget
}

/**
 * One task per ORDER (not per act): two delivery acts on one order still need
 * one BOL, and an order-level key survives a dispatcher retyping a local job's
 * services. Due on the latest qualifying act's day.
 */
function orderRule(f: DriverTaskFacts, r: OrderRule): TaskSpec[] {
  const byOrder = new Map<number, TaskAct>()
  for (const a of f.acts) {
    if (!isDriverAct(a) || !r.codes.has(a.actCode as string)) continue
    if (r.sources !== null && !r.sources.has(a.source)) continue
    if (doneState(a) !== true) continue
    const prev = byOrder.get(a.orderNum)
    if (!prev || a.day > prev.day) byOrder.set(a.orderNum, a)
  }
  const out: TaskSpec[] = []
  for (const [orderNum, a] of byOrder) {
    if (!r.owed(a)) continue
    out.push({
      key: taskKey(r.rule, orderNum, 'order'),
      rule: r.rule,
      orderNum,
      shipperName: a.shipperName,
      title: r.title,
      due: a.day,
      target: r.target(orderNum),
    })
  }
  return out
}

function documentRule(
  f: DriverTaskFacts,
  r: Omit<OrderRule, 'owed' | 'target'>,
  documentType: string,
): TaskSpec[] {
  const docs = f.documentTypesByOrder
  if (docs === null) return []
  return orderRule(f, {
    ...r,
    owed: (a) => !docs.get(a.orderNum)?.has(documentType),
    target: (orderNum) => ({ kind: 'upload-document', orderNum, documentType }),
  })
}

function submitPaperwork(f: DriverTaskFacts): TaskSpec[] {
  const submitted = f.paperworkOrders
  if (submitted === null) return []
  return orderRule(f, {
    rule: 'submit-paperwork',
    codes: BOL_ACT_CODES,
    // It goes to the van line; a local job has none.
    sources: LONGHAUL_SOURCES,
    title: 'Submit the paperwork',
    owed: (a) => !submitted.has(a.orderNum),
    target: (orderNum) => ({ kind: 'submit-paperwork', orderNum }),
  })
}

/** Due today, always: the planner is waiting, and no date makes an offer late. */
function respondToTrip(f: DriverTaskFacts): TaskSpec[] {
  return (f.offeredTrips ?? []).map((t) => ({
    key: taskKey('respond-to-trip', t.tripId, 'trip'),
    rule: 'respond-to-trip',
    orderNum: null,
    shipperName: null,
    title: `Accept or decline trip ${t.tripId}${t.title ? ` (${t.title})` : ''}`,
    due: f.today,
    target: { kind: 'respond-trip', tripId: t.tripId },
  }))
}

/** Weight tickets are a longhaul document; a local job's LOAD is not weighed. */
const LONGHAUL_SOURCES: ReadonlySet<TaskActSource> = new Set([
  'longhaul-activity',
  'order-assigned',
])

/**
 * The open driver tasks for these facts, oldest due first (then order, then
 * key, so the list is deterministic).
 */
export function evaluateDriverTasks(f: DriverTaskFacts): TaskSpec[] {
  const out: TaskSpec[] = []
  if (f.enabledRules.has('submit-arrival-times')) out.push(...submitArrivalTimes(f))
  if (f.enabledRules.has('submit-bol')) {
    out.push(
      ...documentRule(
        f,
        {
          rule: 'submit-bol',
          codes: BOL_ACT_CODES,
          sources: null,
          title: 'Upload the Bill of Lading',
        },
        BOL_DOCUMENT_TYPE,
      ),
    )
  }
  if (f.enabledRules.has('submit-weight-ticket')) {
    out.push(
      ...documentRule(
        f,
        {
          rule: 'submit-weight-ticket',
          codes: WEIGHT_TICKET_ACT_CODES,
          sources: LONGHAUL_SOURCES,
          title: 'Upload the weight ticket',
        },
        WEIGHT_TICKET_DOCUMENT_TYPE,
      ),
    )
  }
  if (f.enabledRules.has('submit-weight')) {
    out.push(
      ...orderRule(f, {
        rule: 'submit-weight',
        codes: WEIGHT_TICKET_ACT_CODES,
        sources: LONGHAUL_SOURCES,
        title: 'Enter the actual weight',
        owed: (a) => a.weightRecorded === false,
        target: (orderNum) => ({ kind: 'enter-weight', orderNum }),
      }),
    )
  }
  if (f.enabledRules.has('submit-paperwork')) out.push(...submitPaperwork(f))
  if (f.enabledRules.has('respond-to-trip')) out.push(...respondToTrip(f))
  if (f.enabledRules.has('submit-eta')) out.push(...submitEta(f))
  // ISO days and keys compare correctly as strings.
  return out.sort(
    (a, b) =>
      a.due.localeCompare(b.due) ||
      (a.orderNum ?? 0) - (b.orderNum ?? 0) ||
      a.key.localeCompare(b.key),
  )
}
