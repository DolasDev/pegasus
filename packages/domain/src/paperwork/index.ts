// ---------------------------------------------------------------------------
// Driver "paperwork submitted" — the pure rules (plans/*-driver-paperwork-submitted.md).
//
// A driver says a shipment's paperwork went to the van line (portal, email or
// another way). That creates a MoveManager task for the move's financial
// coordinator (`sales.fc_id`), else its dispatcher (`sales.operations_id`).
// Completing the task in MoveManager marks the submission received.
//
// There is no polling: a lost completion event leaves a submission waiting, so
// the driver may submit again once one has waited PAPERWORK_RESUBMIT_AFTER_MS.
// ---------------------------------------------------------------------------

export const PAPERWORK_METHODS = ['portal', 'email', 'other'] as const
export type PaperworkMethod = (typeof PAPERWORK_METHODS)[number]

export function isPaperworkMethod(v: unknown): v is PaperworkMethod {
  return typeof v === 'string' && (PAPERWORK_METHODS as readonly string[]).includes(v)
}

export const PAPERWORK_STATUSES = ['pending', 'submitted', 'received'] as const
export type PaperworkStatus = (typeof PAPERWORK_STATUSES)[number]

/** A waiting submission may be repeated after this long (covers a lost event). */
export const PAPERWORK_RESUBMIT_AFTER_MS = 24 * 60 * 60 * 1000

/** A `pending` row this old is a create that never finished; it no longer blocks. */
export const PAPERWORK_PENDING_STALE_MS = 10 * 60 * 1000

/**
 * A MoveManager salesman code from a legacy column. `operations_id` is varchar on
 * some sites and int on others; anything but a positive whole number is "none".
 */
export function toSalesmanCode(raw: unknown): number | null {
  const s = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : ''
  if (!/^\d{1,9}$/.test(s)) return null
  const n = Number(s)
  return n > 0 ? n : null
}

export type PaperworkAssigneeKind = 'fc' | 'dispatcher'

export interface PaperworkAssignee {
  kind: PaperworkAssigneeKind
  code: number
  name: string | null
}

/** The order's people, as read from `sales`. */
export interface PaperworkOrderPeople {
  fcId?: unknown
  fcName?: string | null
  operationsId?: unknown
  operationsName?: string | null
}

const cleanName = (name: string | null | undefined): string | null => {
  const t = (name ?? '').trim()
  return t === '' ? null : t
}

/**
 * Who to assign the task to, in order of preference: the financial coordinator,
 * then the dispatcher. The caller tries the next one when MoveManager rejects a
 * code (UNKNOWN_ASSIGNEE). Empty: the order has neither.
 */
export function choosePaperworkAssignees(people: PaperworkOrderPeople): PaperworkAssignee[] {
  const out: PaperworkAssignee[] = []
  const fc = toSalesmanCode(people.fcId)
  if (fc !== null) out.push({ kind: 'fc', code: fc, name: cleanName(people.fcName) })
  const ops = toSalesmanCode(people.operationsId)
  if (ops !== null && ops !== fc) {
    out.push({ kind: 'dispatcher', code: ops, name: cleanName(people.operationsName) })
  }
  return out
}

/** What the rule needs from the order's latest submission. */
export interface PaperworkSubmissionSummary {
  status: PaperworkStatus
  createdAt: Date
  submittedAt: Date | null
}

/**
 * Why a new submission can't be made now, or null when it can:
 *   IN_PROGRESS — the latest one is still being created;
 *   WAITING     — the latest one waits for the coordinator, for under 24 hours.
 */
export function paperworkSubmitBlocker(
  latest: PaperworkSubmissionSummary | null,
  now: Date,
): 'IN_PROGRESS' | 'WAITING' | null {
  if (!latest) return null
  const age = (from: Date) => now.getTime() - from.getTime()
  if (latest.status === 'pending') {
    return age(latest.createdAt) < PAPERWORK_PENDING_STALE_MS ? 'IN_PROGRESS' : null
  }
  if (latest.status === 'submitted') {
    const since = latest.submittedAt ?? latest.createdAt
    return age(since) < PAPERWORK_RESUBMIT_AFTER_MS ? 'WAITING' : null
  }
  return null
}
