// ---------------------------------------------------------------------------
// Driver order memos — the pure rules (plans/*-driver-order-memos.md).
//
// A driver writes a MoveManager order memo from the app to one of the order's
// three coordinators. The app names a ROLE; the server resolves it to the
// salesman code on `sales` at write time, so a client never picks a person.
//
//   ops     → sales.operations_id / operations_name
//   cs      → sales.coordinator_id / coordinator
//   finance → sales.fc_id / fc_name
//
// The limits and the 'rejected' rule are the site's (movemanager ApiMemoRules);
// checking them here gives the driver a readable answer before a round trip.
// ---------------------------------------------------------------------------

import { toSalesmanCode } from '../paperwork/index'

export const DRIVER_MEMO_RECIPIENTS = ['ops', 'cs', 'finance'] as const
export type DriverMemoRecipientRole = (typeof DRIVER_MEMO_RECIPIENTS)[number]

export function isDriverMemoRecipient(v: unknown): v is DriverMemoRecipientRole {
  return typeof v === 'string' && (DRIVER_MEMO_RECIPIENTS as readonly string[]).includes(v)
}

export const DRIVER_MEMO_RECIPIENT_LABELS: Record<DriverMemoRecipientRole, string> = {
  ops: 'Ops coordinator',
  cs: 'Customer service coordinator',
  finance: 'Finance coordinator',
}

export const DRIVER_MEMO_STATUSES = ['pending', 'sent', 'failed'] as const
export type DriverMemoStatus = (typeof DRIVER_MEMO_STATUSES)[number]

/** movemanager ApiMemoRules.SubjectMaxLength / TextMaxLength. */
export const DRIVER_MEMO_SUBJECT_MAX = 150
export const DRIVER_MEMO_TEXT_MAX = 1000

/** The order's three coordinators, as read from `sales`. */
export interface DriverMemoOrderPeople {
  coordinatorId?: unknown
  coordinatorName?: string | null
  operationsId?: unknown
  operationsName?: string | null
  fcId?: unknown
  fcName?: string | null
}

export interface DriverMemoRecipient {
  role: DriverMemoRecipientRole
  label: string
  code: number | null
  name: string | null
  assigned: boolean
}

const cleanName = (name: string | null | undefined): string | null => {
  const t = (name ?? '').trim()
  return t === '' ? null : t
}

function party(
  role: DriverMemoRecipientRole,
  rawCode: unknown,
  rawName: string | null | undefined,
) {
  const code = toSalesmanCode(rawCode)
  return {
    role,
    label: DRIVER_MEMO_RECIPIENT_LABELS[role],
    code,
    name: code === null ? null : cleanName(rawName),
    assigned: code !== null,
  }
}

/** All three parties, assigned or not; null people (no `sales` row) = none assigned. */
export function memoRecipientsFromOrder(
  people: DriverMemoOrderPeople | null,
): DriverMemoRecipient[] {
  const p = people ?? {}
  return [
    party('ops', p.operationsId, p.operationsName),
    party('cs', p.coordinatorId, p.coordinatorName),
    party('finance', p.fcId, p.fcName),
  ]
}

/** The assigned party for a role, or null when the order has nobody in it. */
export function resolveMemoRecipient(
  people: DriverMemoOrderPeople | null,
  role: DriverMemoRecipientRole,
): (DriverMemoRecipient & { code: number }) | null {
  const r = memoRecipientsFromOrder(people).find((x) => x.role === role)
  return r && r.code !== null ? (r as DriverMemoRecipient & { code: number }) : null
}

/**
 * The memo's subject ("Re:"). A driver has no MoveManager employee code, so the
 * site signs the memo PEGASUS; the subject is where the office sees who wrote it.
 */
export function driverMemoSubject(driverName: string | null | undefined): string {
  const name = cleanName(driverName)
  const subject = name ? `DRIVER MEMO - ${name}` : 'DRIVER MEMO'
  return subject.slice(0, DRIVER_MEMO_SUBJECT_MAX)
}

/** The site's trigger rule: `action LIKE '%REJECTED%'` under a case-insensitive collation. */
const REJECTION_MARKER = 'rejected'

export type DriverMemoTextBlocker = 'EMPTY' | 'TOO_LONG' | 'CONTAINS_REJECTED'

/** Why the (trimmed) text can't be sent, or null when it can. */
export function driverMemoTextBlocker(text: string): DriverMemoTextBlocker | null {
  const t = text.trim()
  if (t === '') return 'EMPTY'
  if (t.length > DRIVER_MEMO_TEXT_MAX) return 'TOO_LONG'
  if (t.toLowerCase().includes(REJECTION_MARKER)) return 'CONTAINS_REJECTED'
  return null
}

/** `memos.memo_status`: 'Y' once acknowledged (movemanager ApiMemoRepository). */
export function isMemoAcknowledged(memoStatus: unknown): boolean {
  return typeof memoStatus === 'string' && memoStatus.trim().toUpperCase() === 'Y'
}
