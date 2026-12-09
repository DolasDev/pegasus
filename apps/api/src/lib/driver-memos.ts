// ---------------------------------------------------------------------------
// Driver order memos — legacy reads, the site check and the response shape
// (plans/*-driver-order-memos.md).
//
// A driver writes a MoveManager order memo (pegII `memos`, source 'O') to the
// order's ops, customer service or finance coordinator from the app's shipment
// screen (handlers/longhaul-cloud/driver-shipment-memos.ts). The app lists only
// memos drivers sent (DriverMemo rows), never the order's other memos; each
// row's acknowledged state is read back from `memos.memo_status`.
// ---------------------------------------------------------------------------

import type { DriverMemo } from '@prisma/client'
import { isMemoAcknowledged, type DriverMemoOrderPeople } from '@pegasus/domain'
import { executeSql } from './mssql-executor-client'
import { getPegiiVersionInfo, PegiiCapabilities } from './pegii-capabilities'
import { resolvePegiiOverlayTarget, type PegiiOverlayDb } from './pegii-overlay-target'
import type { PegiiMemoTypesDto } from '../gateways/pegii/pegii-memo.dto'
import { logger } from './logger'

const textOrNull = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : null

const ORDER_COORDINATORS_SQL =
  'SELECT TOP (1) coordinator_id, coordinator, operations_id, operations_name, fc_id, fc_name' +
  ' FROM sales WHERE order_num = @orderNum'

/** The order's three coordinators; null when there is no `sales` row. */
export async function readOrderCoordinators(
  connectionString: string,
  orderNum: number,
): Promise<DriverMemoOrderPeople | null> {
  const { recordset } = await executeSql(connectionString, ORDER_COORDINATORS_SQL, {
    params: [{ name: 'orderNum', value: orderNum }],
  })
  const row = recordset[0] as Record<string, unknown> | undefined
  if (!row) return null
  return {
    coordinatorId: row['coordinator_id'],
    coordinatorName: textOrNull(row['coordinator']),
    operationsId: row['operations_id'],
    operationsName: textOrNull(row['operations_name']),
    fcId: row['fc_id'],
    fcName: textOrNull(row['fc_name']),
  }
}

/**
 * A `pending` row this old was abandoned (the driver closed the sheet after a
 * failed send): it is no longer listed. It isn't marked failed, because the
 * memo may exist in MoveManager; a retry with its key still resumes it.
 */
export const DRIVER_MEMO_PENDING_STALE_MS = 10 * 60 * 1000

/** Most memo ids one status read asks for (the list shows at most this many). */
export const DRIVER_MEMO_LIST_LIMIT = 50

export interface LegacyMemoStatus {
  acknowledged: boolean
}

/**
 * `memos.memo_status` for the given ids. An id missing from the map was
 * deleted in MoveManager. Values are bound as numbered parameters, never
 * interpolated.
 */
export async function readMemoStatuses(
  connectionString: string,
  memoIds: readonly number[],
): Promise<Map<number, LegacyMemoStatus>> {
  const ids = [...new Set(memoIds)].slice(0, DRIVER_MEMO_LIST_LIMIT)
  const out = new Map<number, LegacyMemoStatus>()
  if (ids.length === 0) return out
  const names = ids.map((_, i) => `@id${i}`)
  const { recordset } = await executeSql(
    connectionString,
    `SELECT memo_id, memo_status FROM memos WHERE memo_id IN (${names.join(', ')})`,
    { params: ids.map((value, i) => ({ name: `id${i}`, value })) },
  )
  for (const raw of recordset as Record<string, unknown>[]) {
    const id = Number(raw['memo_id'])
    if (Number.isInteger(id)) out.set(id, { acknowledged: isMemoAcknowledged(raw['memo_status']) })
  }
  return out
}

/**
 * The driver's name as the office knows it: the longhaul driver's
 * `v_longhaul_drivers` name, else the local driver's `crews` name (the local id
 * is `crews.employee_id`, the value in LocalDispatchJobs.driver_id1/2 — NOT a
 * salesman code). Null when neither resolves (the caller falls back to the
 * login email).
 */
export async function readDriverName(
  connectionString: string,
  ids: { longhaulDriverId: number | null; localDriverEmployeeId: number | null },
): Promise<string | null> {
  if (ids.longhaulDriverId !== null) {
    const { recordset } = await executeSql(
      connectionString,
      'SELECT TOP (1) DRIVER_NAME AS driver_name FROM v_longhaul_drivers WHERE DRIVER_ID = @id',
      { params: [{ name: 'id', value: ids.longhaulDriverId }] },
    )
    const name = textOrNull((recordset[0] as Record<string, unknown> | undefined)?.['driver_name'])
    if (name) return name
  }
  if (ids.localDriverEmployeeId !== null) {
    const { recordset } = await executeSql(
      connectionString,
      'SELECT TOP (1) employee_first, employee_last FROM crews WHERE employee_id = @id',
      { params: [{ name: 'id', value: ids.localDriverEmployeeId }] },
    )
    const row = recordset[0] as Record<string, unknown> | undefined
    const name = [textOrNull(row?.['employee_first']), textOrNull(row?.['employee_last'])]
      .filter((p): p is string => p !== null)
      .join(' ')
    if (name) return name
  }
  return null
}

// ---------------------------------------------------------------- site probe

/** How long a failed probe answers "not ready" without asking the site again. */
const FAILED_PROBE_TTL_MS = 60 * 1000
const failedProbes = new Map<string, number>()

/** How long a site's memo-type list is reused (it changes only with a site release). */
const MEMO_TYPES_TTL_MS = 10 * 60 * 1000
const memoTypesCache = new Map<string, { at: number; value: PegiiMemoTypesDto }>()

/** Test seam. */
export function __resetDriverMemoCachesForTests(): void {
  failedProbes.clear()
  memoTypesCache.clear()
}

/**
 * Whether the tenant's MoveManager site takes order memos (`pegii.memos.v1`).
 * False on any failure, remembered for a minute so an unreachable site doesn't
 * make every /me/driver wait out the probe's timeout.
 */
export async function siteMemosReady(
  db: PegiiOverlayDb,
  tenantId: string,
  correlationId?: string,
  now: () => number = Date.now,
): Promise<boolean> {
  const failedAt = failedProbes.get(tenantId)
  if (failedAt !== undefined && now() - failedAt < FAILED_PROBE_TTL_MS) return false
  try {
    const target = await resolvePegiiOverlayTarget(db, tenantId)
    if (!target.ok) return false
    const info = await getPegiiVersionInfo(target.target.base, {
      timeoutMs: 3000,
      ...(correlationId ? { correlationId } : {}),
    })
    return info.capabilities.includes(PegiiCapabilities.Memos)
  } catch (err) {
    failedProbes.set(tenantId, now())
    logger.warn('driver memos: site capability check failed; reporting it unavailable', {
      tenantId,
      error: err instanceof Error ? err.message : String(err),
    })
    return false
  }
}

/** The site's memo types, cached per tenant. */
export async function cachedMemoTypes(
  tenantId: string,
  load: () => Promise<PegiiMemoTypesDto>,
  now: () => number = Date.now,
): Promise<PegiiMemoTypesDto> {
  const hit = memoTypesCache.get(tenantId)
  if (hit && now() - hit.at < MEMO_TYPES_TTL_MS) return hit.value
  const value = await load()
  memoTypesCache.set(tenantId, { at: now(), value })
  return value
}

// ---------------------------------------------------------------- response

/**
 * sending      — the create hasn't finished (a retry with the same key resumes it);
 * sent         — in MoveManager, not yet acknowledged;
 * acknowledged — the coordinator acknowledged it in MoveManager;
 * deleted      — it was deleted in MoveManager;
 * failed       — MoveManager refused it (errorCode says why);
 * unknown      — sent, but MoveManager couldn't be asked just now.
 */
export type DriverMemoDisplayStatus =
  'sending' | 'sent' | 'acknowledged' | 'deleted' | 'failed' | 'unknown'

export interface DriverMemoResponse {
  id: string
  orderNum: number
  driverName: string | null
  recipientRole: string
  personName: string | null
  memoType: number
  memoTypeLabel: string | null
  subject: string
  text: string
  status: DriverMemoDisplayStatus
  errorCode: string | null
  createdAt: string
  sentAt: string | null
}

type MemoRow = Pick<
  DriverMemo,
  | 'id'
  | 'orderNum'
  | 'driverName'
  | 'recipientRole'
  | 'personName'
  | 'memoType'
  | 'memoTypeLabel'
  | 'subject'
  | 'text'
  | 'status'
  | 'legacyMemoId'
  | 'errorCode'
  | 'createdAt'
  | 'sentAt'
>

/** `statuses` null = the legacy read failed, so a sent memo's state is unknown. */
export function toDriverMemoResponse(
  row: MemoRow,
  statuses: Map<number, LegacyMemoStatus> | null,
): DriverMemoResponse {
  let status: DriverMemoDisplayStatus
  if (row.status === 'pending') status = 'sending'
  else if (row.status === 'failed') status = 'failed'
  else if (row.legacyMemoId === null || statuses === null) status = 'unknown'
  else {
    const legacy = statuses.get(row.legacyMemoId)
    status = !legacy ? 'deleted' : legacy.acknowledged ? 'acknowledged' : 'sent'
  }
  return {
    id: row.id,
    orderNum: row.orderNum,
    driverName: row.driverName,
    recipientRole: row.recipientRole,
    personName: row.personName,
    memoType: row.memoType,
    memoTypeLabel: row.memoTypeLabel,
    subject: row.subject,
    text: row.text,
    status,
    errorCode: row.errorCode,
    createdAt: row.createdAt.toISOString(),
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
  }
}
