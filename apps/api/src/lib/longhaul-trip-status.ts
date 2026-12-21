// ---------------------------------------------------------------------------
// Changing a longhaul trip's status: the guards, the one-transaction write and
// the confirm side effects. Shared by the dispatcher's
// PATCH /onprem/longhaul/trips/:id/status (handlers/longhaul-cloud/trips-write.ts)
// and the planner approving a driver's Accept
// (handlers/longhaul-cloud/trip-responses.ts), so an approved Accept clears the
// driver's ready availability, auto-assigns My Crew and emits `trip.accepted`
// exactly as a dispatcher accept does.
//
// Guards (ported from on-prem handlers/longhaul/trips.ts):
//   - 404 if the trip is missing.
//   - 403 if advancing past pending (statusId > current && > 1) without a
//     driver assigned.
//   - 403 if finalizing (statusId >= 5) while any activity lacks an actual_date.
// ---------------------------------------------------------------------------

import type { PrismaClient } from '@prisma/client'
import { isTripConfirmTransition } from '@pegasus/domain'
import { executeSql, MssqlExecError } from './mssql-executor-client'
import { autoAssignOnTripAccepted, type TripAcceptedInput } from './labor-auto-assign'
import { realDriverId } from './longhaul-driver-activity'
import { logger } from './logger'

// RT1: trip header, its activities' actual_date, and the status name — three
// statements in one round trip. recordsets[0]=header, [1]=activities, [2]=status.
const STATUS_READ_SQL = `
SELECT driver_id, TripStatus_id FROM TripMaster WHERE id = @id;
SELECT actual_date FROM LongDistanceDispatchActivity WHERE TripMaster_id = @id;
SELECT status FROM MasterTripStatus WHERE status_id = @statusId;
`

// RT2: atomic status change + activity sync + re-read (trailing SELECT).
// SET NOCOUNT ON suppresses trigger-emitted rowcounts (the activity table
// carries enabled triggers) so executor `rowsAffected` only reflects our SQL.
//
// When @clearReady = 1 (the trip is being confirmed for a driver — see the
// handler), the driver's manually-entered ready availability is now stale, so
// we NULL confirmed_date/confirmed_location in the same transaction. The
// OBJECT_ID guard is required: DriverConfirmedAvailability is lazily created
// (driver-confirmed-availability-schema.ts), and under XACT_ABORT ON a missing
// table would otherwise roll back the whole status change on tenants that have
// never written a confirmed-availability override.
//
// The driver's own report (driver_reported_*, from the mobile app — see
// driver-ready-report.ts) is stale for the same reason and is cleared too. Those
// columns are added lazily, and SQL Server resolves column names when the batch
// compiles, so a direct reference would fail on an older table and roll the
// status change back. They are cleared through sp_executesql behind a
// COL_LENGTH guard instead: compiled only when the columns exist.
const STATUS_WRITE_SQL = `
SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRY
  BEGIN TRAN;
  UPDATE TripMaster SET TripStatus_id = @statusId WHERE id = @id;
  UPDATE LongDistanceDispatchActivity
    SET trip_status_id = @statusId, status = @statusName, modified_by = @code, updated_at = GETDATE()
    WHERE TripMaster_id = @id;
  IF @clearReady = 1 AND @driverId IS NOT NULL
     AND OBJECT_ID('DriverConfirmedAvailability','U') IS NOT NULL
  BEGIN
    UPDATE DriverConfirmedAvailability
      SET confirmed_date = NULL, confirmed_location = NULL, updated_by = @code, updated_at = GETDATE()
      WHERE driver_id = @driverId;
    IF COL_LENGTH('DriverConfirmedAvailability','driver_reported_date') IS NOT NULL
      EXEC sp_executesql
        N'UPDATE DriverConfirmedAvailability SET driver_reported_date = NULL, driver_reported_location = NULL, driver_reported_at = NULL WHERE driver_id = @d',
        N'@d int', @d = @driverId;
  END
  COMMIT TRAN;
  SELECT * FROM TripMaster WHERE id = @id;
END TRY
BEGIN CATCH
  IF @@TRANCOUNT > 0 ROLLBACK TRAN;
  THROW;
END CATCH;
`

export interface ChangeTripStatusArgs {
  /** The tenant's Prisma client (null skips the My Crew auto-assign + trip.accepted). */
  db: PrismaClient | null | undefined
  tenantId: string
  connectionString: string
  tripId: number
  statusId: number
  /** Status name fallback when MasterTripStatus has no row for statusId. */
  status?: string | undefined
  /** The acting salesman code, stamped on the activities' modified_by. */
  code: number | null
}

export type ChangeTripStatusResult =
  | { ok: true; trip: Record<string, unknown> | null; confirmed: boolean }
  | { ok: false; status: 403 | 404; error: string; code: string }

/**
 * Validate and apply a trip status change. Throws only on an executor error;
 * a refused change comes back as `{ ok: false }`.
 */
export async function changeTripStatus(
  args: ChangeTripStatusArgs,
): Promise<ChangeTripStatusResult> {
  const { connectionString, tripId, statusId, status } = args
  const { recordsets } = await executeSql(connectionString, STATUS_READ_SQL, {
    params: [
      { name: 'id', value: tripId },
      { name: 'statusId', value: statusId },
    ],
  })
  const header = recordsets[0]?.[0] as
    { driver_id: number | null; TripStatus_id: number | null } | undefined
  if (!header) {
    return { ok: false, status: 404, error: 'Trip not found', code: 'NOT_FOUND' }
  }
  const activities = (recordsets[1] ?? []) as Array<{ actual_date: string | null }>
  const driverAssigned = header.driver_id != null

  if (!driverAssigned && statusId > (header.TripStatus_id ?? 0) && statusId > 1) {
    return {
      ok: false,
      status: 403,
      error: 'Advancing trip past pending status without an assigned driver is not allowed',
      code: 'VALIDATION_ERROR',
    }
  }
  if (statusId >= 5 && activities.some((a) => a.actual_date == null)) {
    return {
      ok: false,
      status: 403,
      error: 'Advancing trip to finalized is not allowed until all activities have actual dates',
      code: 'VALIDATION_ERROR',
    }
  }

  const statusName = (recordsets[2]?.[0] as { status?: string } | undefined)?.status ?? status ?? ''

  // Confirming a driver onto a trip (Pending/Offered -> Accepted/In-Progress)
  // invalidates their manually-entered ready availability. Clear it in the
  // same write transaction. driverAssigned is guaranteed here for statusId > 1
  // by the guard above, but @driverId is also re-guarded in SQL.
  const oldStatus = header.TripStatus_id ?? 0
  const confirms = isTripConfirmTransition(oldStatus, statusId)
  const clearReady = header.driver_id != null && confirms

  const { recordset } = await executeSql(connectionString, STATUS_WRITE_SQL, {
    params: [
      { name: 'id', value: tripId },
      { name: 'statusId', value: statusId },
      { name: 'statusName', value: statusName },
      { name: 'code', value: args.code },
      { name: 'clearReady', value: clearReady ? 1 : 0 },
      { name: 'driverId', value: header.driver_id ?? null },
    ],
  })
  if (confirms) {
    await assignMyCrews(args.db, {
      tenantId: args.tenantId,
      connectionString,
      tripId,
      driverId: realDriverId(header.driver_id),
      fromStatusId: oldStatus,
      toStatusId: statusId,
    })
  }
  return {
    ok: true,
    trip: (recordset[0] as Record<string, unknown> | undefined) ?? null,
    confirmed: confirms,
  }
}

/**
 * Puts the drivers' "Every job" My Crew members on the accepted trip's labor
 * activities and emits `trip.accepted` (lib/labor-auto-assign.ts).
 *
 * Best-effort, like the trip-save assignment push: the status is already
 * committed on-prem, so a Postgres or legacy-read failure is logged and never
 * turns the status change into a 500.
 */
async function assignMyCrews(
  db: PrismaClient | null | undefined,
  input: TripAcceptedInput,
): Promise<void> {
  try {
    if (!db) {
      logger.warn('no tenant db — trip.accepted and the My Crew auto-assign skipped', {
        tripId: input.tripId,
      })
      return
    }
    const assigned = await autoAssignOnTripAccepted(db, input)
    logger.info('trip accepted — My Crew auto-assign', {
      tripId: input.tripId,
      activities: assigned.length,
      members: assigned.reduce((n, a) => n + a.memberIds.length, 0),
    })
  } catch (err) {
    // Only when even the bare trip.accepted emit failed (see autoAssignOnTripAccepted).
    logger.error('trip.accepted emit failed', {
      error: err instanceof MssqlExecError ? err.message : String(err),
      tripId: input.tripId,
    })
  }
}
