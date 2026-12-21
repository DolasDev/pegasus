// ---------------------------------------------------------------------------
// A longhaul trip's planner, as a Pegasus login (driver trip accept / decline,
// plans/*/driver-trip-accept-decline.md).
//
// The planner is the trip's creator, `TripMaster.created_by_id`: a MoveManager
// salesman `code` (the trip screens show it as "Planner": lib/longhaul-trip-fetch
// joins v_longhaul_salesman on it). The salesman's `win_username` is the
// TenantUser's `legacyWindowsUsername` — the reverse of
// lib/longhaul-cloud-user.ts.
//
// Only the planner answers a driver's response (D2), so there is no fallback:
// when any step fails the driver can't respond, and the app says "Contact
// dispatch to respond" (D9). The failing step is returned for the log.
// ---------------------------------------------------------------------------

import type { PrismaClient } from '@prisma/client'
import { toSalesmanCode } from '@pegasus/domain'
import { executeSql } from './mssql-executor-client'

const PLANNER_SQL =
  'SELECT code, win_username, first_name, last_name, active FROM v_longhaul_salesman WHERE code = @code'

export type TripPlannerUnresolved =
  /** The trip has no created_by_id. */
  | 'NO_PLANNER'
  /** No salesman row, or it is inactive. */
  | 'PLANNER_INACTIVE'
  /** The salesman has no Windows username. */
  | 'PLANNER_NO_LOGIN'
  /** No active TenantUser carries that Windows username. */
  | 'PLANNER_NOT_LINKED'

export type TripPlanner =
  | { ok: true; code: number; userId: string; name: string | null }
  | { ok: false; reason: TripPlannerUnresolved; code: number | null }

const clean = (v: unknown): string | null => {
  const t = typeof v === 'string' ? v.trim() : ''
  return t === '' ? null : t
}

/** Resolve `createdById` (TripMaster.created_by_id) to the planner's login. */
export async function resolveTripPlanner(
  db: PrismaClient,
  tenantId: string,
  connectionString: string,
  createdById: unknown,
): Promise<TripPlanner> {
  const code = toSalesmanCode(createdById)
  if (code === null) return { ok: false, reason: 'NO_PLANNER', code: null }

  const { recordset } = await executeSql(connectionString, PLANNER_SQL, {
    params: [{ name: 'code', value: code }],
  })
  const row = recordset[0] as Record<string, unknown> | undefined
  if (!row || clean(row['active'])?.toLowerCase() !== 'y') {
    return { ok: false, reason: 'PLANNER_INACTIVE', code }
  }
  const winUsername = clean(row['win_username'])
  if (!winUsername) return { ok: false, reason: 'PLANNER_NO_LOGIN', code }

  // Compared in JS, not with Prisma's `mode: 'insensitive'`: that compiles to
  // ILIKE, where the backslash in DOMAIN\user is an escape and never matches.
  const wanted = winUsername.toLowerCase()
  const candidates = await db.tenantUser.findMany({
    where: {
      tenantId,
      legacyWindowsUsername: { not: null },
      status: 'ACTIVE',
      isServiceAccount: false,
    },
    select: { id: true, legacyWindowsUsername: true },
    orderBy: { invitedAt: 'asc' },
  })
  const user = candidates.find((u) => u.legacyWindowsUsername?.trim().toLowerCase() === wanted)
  if (!user) return { ok: false, reason: 'PLANNER_NOT_LINKED', code }

  const name = [clean(row['first_name']), clean(row['last_name'])].filter(Boolean).join(' ')
  return { ok: true, code, userId: user.id, name: name === '' ? null : name }
}
