// ---------------------------------------------------------------------------
// Driver trip response: the pure rules (plans/*/driver-trip-accept-decline.md).
//
// A driver Accepts or Declines a trip that is Offered to them. Both are
// provisional: the trip's planner approves or rejects the response, and only
// an approved Accept moves the trip to Accepted.
//
//   - Planner rejects an Accept  → the trip stays Offered; that driver may not
//     Accept it again (the planner reassigns it).
//   - Planner rejects a Decline  → the trip stays Offered to the driver (the
//     planner may have added an incentive or changed it); they may respond again.
//   - Planner approves a Decline → the decline stands; the planner reassigns the
//     trip through the normal trip save.
//   - Anything else changes the trip (status, driver) while a response waits →
//     the response is `superseded`.
// ---------------------------------------------------------------------------

export const TRIP_RESPONSE_KINDS = ['accept', 'decline'] as const
export type TripResponseKind = (typeof TRIP_RESPONSE_KINDS)[number]

export function isTripResponseKind(v: unknown): v is TripResponseKind {
  return typeof v === 'string' && (TRIP_RESPONSE_KINDS as readonly string[]).includes(v)
}

export const TRIP_RESPONSE_STATUSES = ['pending', 'approved', 'rejected', 'superseded'] as const
export type TripResponseStatus = (typeof TRIP_RESPONSE_STATUSES)[number]

/** `MasterTripStatus.status_id` values this feature reads. */
export const TRIP_STATUS_OFFERED = 2
export const TRIP_STATUS_ACCEPTED = 3

/** The longest driver reason / planner note, in characters. */
export const TRIP_RESPONSE_TEXT_MAX = 500

/** The live trip, as read from `TripMaster`. */
export interface TripResponseTrip {
  statusId: number | null
  /** The trip's driver; null when none is assigned. */
  driverId: number | null
}

/** What the rules need from one earlier response by this driver on this trip. */
export interface TripResponseSummary {
  kind: TripResponseKind
  status: TripResponseStatus
  createdAt: Date
}

export type TripResponseBlocker =
  'NOT_YOUR_TRIP' | 'NOT_OFFERED' | 'RESPONSE_PENDING' | 'ACCEPT_REJECTED' | 'DECLINE_APPROVED'

/**
 * Why `driverId` may not respond to the trip now, or null when they may.
 * `prior` is this driver's earlier responses on this trip, any order; the
 * latest one decides. A superseded one means the trip changed since, so it
 * clears an earlier outcome.
 */
export function tripResponseBlocker(
  trip: TripResponseTrip,
  driverId: number,
  prior: readonly TripResponseSummary[],
): TripResponseBlocker | null {
  if (trip.driverId == null || trip.driverId !== driverId) return 'NOT_YOUR_TRIP'
  if (trip.statusId !== TRIP_STATUS_OFFERED) return 'NOT_OFFERED'
  const latest = latestResponse(prior)
  if (!latest) return null
  if (latest.status === 'pending') return 'RESPONSE_PENDING'
  if (latest.status === 'rejected' && latest.kind === 'accept') return 'ACCEPT_REJECTED'
  if (latest.status === 'approved' && latest.kind === 'decline') return 'DECLINE_APPROVED'
  return null
}

/** The newest response by `createdAt`, or null for none. */
export function latestResponse<T extends { createdAt: Date }>(rows: readonly T[]): T | null {
  let out: T | null = null
  for (const r of rows) if (!out || r.createdAt.getTime() > out.createdAt.getTime()) out = r
  return out
}

/**
 * True when a pending response no longer matches the trip: it has left
 * Offered, or another driver (or none) is on it. Such a response is superseded.
 */
export function isTripResponseStale(trip: TripResponseTrip, responseDriverId: number): boolean {
  return trip.statusId !== TRIP_STATUS_OFFERED || trip.driverId !== responseDriverId
}
