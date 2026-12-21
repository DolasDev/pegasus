import * as Crypto from 'expo-crypto'
import { getApiClient } from '../api/client'

// ---------------------------------------------------------------------------
// Driver trip accept / decline. The driver Accepts or Declines a trip Offered
// to them; both are provisional until the trip's planner approves or rejects
// them (a `trip.response_decided` push). Only an approved Accept moves the trip
// to Accepted. API: handlers/longhaul-cloud/driver-trip-response.ts.
// ---------------------------------------------------------------------------

export type TripResponseKind = 'accept' | 'decline'
export type TripResponseStatus = 'pending' | 'approved' | 'rejected' | 'superseded'

/** Why the driver can't respond right now; null when they can. */
export type TripResponseBlocker =
  | 'NOT_YOUR_TRIP'
  | 'NOT_OFFERED'
  | 'RESPONSE_PENDING'
  | 'ACCEPT_REJECTED'
  | 'DECLINE_APPROVED'
  | 'PLANNER_NOT_MAPPED'

export interface TripResponse {
  id: string
  tripId: number
  driverId: number
  kind: TripResponseKind
  status: TripResponseStatus
  /** The driver's own reason. */
  reason: string | null
  /** The planner's note to the driver. */
  decisionNote: string | null
  decidedAt: string | null
  createdAt: string
}

export interface TripResponseState {
  /** The driver's latest response on this trip, or null for none. */
  latest: TripResponse | null
  canRespond: boolean
  blocker: TripResponseBlocker | null
}

/** A key the API accepts (8–64 of `[A-Za-z0-9_-]`). Hermes has no global crypto.randomUUID. */
export function newTripResponseKey(): string {
  return Crypto.randomUUID()
}

const path = (tripId: string | number) =>
  `/api/v1/onprem/longhaul/driver/trips/${encodeURIComponent(String(tripId))}/response`

export const TripResponseService = {
  async getState(tripId: string | number): Promise<TripResponseState> {
    return getApiClient().fetch<TripResponseState>(path(tripId))
  },

  /** `clientKey` is one per tap: a retry of the same tap never makes a second response. */
  async respond(
    tripId: string | number,
    input: { clientKey: string; action: TripResponseKind; reason?: string },
  ): Promise<TripResponseState> {
    const reason = input.reason?.trim()
    return getApiClient().fetch<TripResponseState>(path(tripId), {
      method: 'POST',
      body: JSON.stringify({
        clientKey: input.clientKey,
        action: input.action,
        ...(reason ? { reason } : {}),
      }),
    })
  },
}
