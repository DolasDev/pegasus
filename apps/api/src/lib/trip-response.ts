// ---------------------------------------------------------------------------
// Driver trip accept / decline — the pieces both sides share
// (plans/*/driver-trip-accept-decline.md).
//
// The driver's side is handlers/longhaul-cloud/driver-trip-response.ts, the
// planner's handlers/longhaul-cloud/trip-responses.ts. The rules are pure, in
// @pegasus/domain (tripResponseBlocker, isTripResponseStale).
// ---------------------------------------------------------------------------

import type { PrismaClient, TripResponse } from '@prisma/client'
import { isTripResponseStale, type TripResponseTrip } from '@pegasus/domain'
import { executeSql } from './mssql-executor-client'
import { realDriverId } from './longhaul-driver-activity'

const TRIP_SQL =
  'SELECT id, driver_id, TripStatus_id, created_by_id, trip_title FROM TripMaster WHERE id = @id'

/** The live trip, as the response rules read it. */
export interface ResponseTrip extends TripResponseTrip {
  id: number
  /** TripMaster.created_by_id: the planner's salesman code (raw). */
  createdById: unknown
  title: string | null
}

/** Read the trip's driver, status and planner; null when there is no such trip. */
export async function readResponseTrip(
  connectionString: string,
  tripId: number,
): Promise<ResponseTrip | null> {
  const { recordset } = await executeSql(connectionString, TRIP_SQL, {
    params: [{ name: 'id', value: tripId }],
  })
  const row = recordset[0] as Record<string, unknown> | undefined
  if (!row) return null
  const status = Number(row['TripStatus_id'])
  const title = typeof row['trip_title'] === 'string' ? row['trip_title'].trim() : ''
  return {
    id: tripId,
    driverId: realDriverId(row['driver_id'] as number | null),
    statusId: Number.isFinite(status) ? status : null,
    createdById: row['created_by_id'],
    title: title === '' ? null : title,
  }
}

/** How a trip is named in notification copy. */
export function tripLabel(trip: { id: number; title: string | null }): string {
  return trip.title ? `trip ${trip.id} (${trip.title})` : `trip ${trip.id}`
}

/**
 * Mark `rows`' pending responses that no longer match the trip as superseded
 * (D5), and return the rows as they now stand. The write is conditional on
 * `pending`, so it can't overwrite a planner's answer that raced it.
 */
export async function supersedeStale<T extends TripResponse>(
  db: PrismaClient,
  trip: TripResponseTrip,
  rows: T[],
): Promise<T[]> {
  const stale = rows.filter((r) => r.status === 'pending' && isTripResponseStale(trip, r.driverId))
  if (stale.length === 0) return rows
  await db.tripResponse.updateMany({
    where: { id: { in: stale.map((r) => r.id) }, status: 'pending' },
    data: { status: 'superseded' },
  })
  const ids = new Set(stale.map((r) => r.id))
  return rows.map((r) => (ids.has(r.id) ? { ...r, status: 'superseded' as const } : r))
}

/** A response on the wire (driver app and tenant web). */
export interface TripResponseWire {
  id: string
  tripId: number
  driverId: number
  kind: TripResponse['kind']
  status: TripResponse['status']
  reason: string | null
  decisionNote: string | null
  decidedAt: string | null
  createdAt: string
}

export function toTripResponseWire(r: TripResponse): TripResponseWire {
  return {
    id: r.id,
    tripId: r.tripId,
    driverId: r.driverId,
    kind: r.kind,
    status: r.status,
    reason: r.reason,
    decisionNote: r.decisionNote,
    decidedAt: r.decidedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  }
}
