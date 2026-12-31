import { getApiClient } from '../api/client'
import { logger } from '../utils/logger'
import type {
  ActualWeightResult,
  DriverEtaUpdate,
  DriverMapping,
  LonghaulActivity,
  LonghaulTrip,
  LonghaulTripDetail,
  LonghaulShipment,
} from '../types/longhaul'

// ---------------------------------------------------------------------------
// Trip service — sources the driver "My Trips" experience entirely from the
// existing cloud operations (longhaul) endpoints, plus the small /me/driver
// mapping endpoint for identity. Mirrors the data the tenant-web operations
// module shows. The writes are the driver-scoped ETA and actual-weight saves.
// ---------------------------------------------------------------------------

const PENDING_STATUS = 'pending'
const CANCELED_INTERNAL = 'canceled'

/** Status name (case-insensitive) that flags a trip queued for the driver. */
export const OFFERED_STATUS = 'offered'

export class TripService {
  /**
   * Resolve the driver ids mapped to the logged-in user (set by a tenant
   * admin): the longhaul driver id, which My Trips needs (null ⇒ the onboarding
   * empty state, never a tenant-wide trip list), and the local crew id, which
   * alone still makes the login a driver (My Itinerary).
   */
  static async getDriverMapping(): Promise<{
    longhaulDriverId: number | null
    localDriverEmployeeId: number | null
    /** May this driver submit ETAs? An older API omits it (and doesn't enforce) ⇒ true. */
    driverEtaEnabled: boolean
    /** May this driver enter actual weights? An older API has no such route ⇒ false. */
    driverWeightEnabled: boolean
    /** May this driver report submitted paperwork? An older API has no such route ⇒ false. */
    driverPaperworkEnabled: boolean
    /** May this driver write order memos? An older API has no such route ⇒ false. */
    driverMemosEnabled: boolean
    /** Does this driver see approvals? An older API has no such route ⇒ false. */
    driverApprovalsEnabled: boolean
    /** May this driver open the lists behind their balances? An older API has no such route ⇒ false. */
    driverPayDetailEnabled: boolean
    /** Does this driver see shipment documents? Opt-out; an older API omits it ⇒ true. */
    driverDocumentsEnabled: boolean
    /** May this driver Accept / Decline offered trips? An older API has no such route ⇒ false. */
    driverTripAcceptEnabled: boolean
    /** The screens this user gets. Absent from an older API, or when it couldn't tell. */
    features?: string[]
  }> {
    const client = getApiClient()
    const res = await client.fetch<DriverMapping>('/api/v1/me/driver')
    return {
      longhaulDriverId: res?.longhaulDriverId ?? null,
      localDriverEmployeeId: res?.localDriverEmployeeId ?? null,
      driverEtaEnabled: res?.driverEtaEnabled ?? true,
      driverWeightEnabled: res?.driverWeightEnabled ?? false,
      driverPaperworkEnabled: res?.driverPaperworkEnabled ?? false,
      driverMemosEnabled: res?.driverMemosEnabled ?? false,
      driverApprovalsEnabled: res?.driverApprovalsEnabled ?? false,
      driverPayDetailEnabled: res?.driverPayDetailEnabled ?? false,
      driverDocumentsEnabled: res?.driverDocumentsEnabled ?? true,
      driverTripAcceptEnabled: res?.driverTripAcceptEnabled ?? false,
      ...(res?.features && { features: res.features }),
    }
  }

  /**
   * Fetch the trips assigned to a driver, filtered server-side by driver_id
   * and sorted by planned start date. Pending and canceled trips are excluded
   * client-side so the result is exactly "any status other than pending or
   * canceled" regardless of how the legacy internal_status is encoded.
   */
  static async getMyTrips(driverId: number): Promise<LonghaulTrip[]> {
    const client = getApiClient()
    const query = {
      filters: { driver_id: { value: driverId } },
      sortBy: { value: 'planned_first_day', order: 'desc' },
    }
    const path = `/api/v1/onprem/longhaul/trips?filters=${encodeURIComponent(JSON.stringify(query))}`
    const trips = await client.fetch<LonghaulTrip[]>(path)
    return (trips ?? []).filter(isVisibleTrip)
  }

  /** Fetch a single trip with its embedded shipments. */
  static async getTrip(tripId: string | number): Promise<LonghaulTripDetail | null> {
    const client = getApiClient()
    return client.fetch<LonghaulTripDetail>(`/api/v1/onprem/longhaul/trips/${tripId}`)
  }

  /**
   * Fetch the full enriched detail for one shipment — the exact source the
   * tenant-web ShipmentDetail panel uses (searchTerm == order number).
   */
  static async getShipment(orderNum: string | number): Promise<LonghaulShipment | null> {
    const client = getApiClient()
    const path = `/api/v1/onprem/longhaul/shipments?searchTerm=${encodeURIComponent(String(orderNum))}`
    try {
      const rows = await client.fetch<LonghaulShipment[]>(path)
      if (!rows?.length) return null
      const exact = rows.find((s) => String(s.order_num) === String(orderNum))
      return exact ?? rows[0]
    } catch (error) {
      logger.warn('Failed to fetch shipment detail', error)
      throw error
    }
  }

  /**
   * Save the ETA (date and/or arrival window) on one of the driver's own
   * Delivery / SIT-IN activities, and whether it is Confirmed — i.e. the driver
   * and the shipper have both committed to it. Returns the updated activity.
   */
  static async updateActivityEta(
    activityId: number,
    body: DriverEtaUpdate,
  ): Promise<LonghaulActivity> {
    const client = getApiClient()
    return client.fetch<LonghaulActivity>(
      `/api/v1/onprem/longhaul/driver/activities/${activityId}/eta`,
      { method: 'PATCH', body: JSON.stringify(body) },
    )
  }

  /** Save the actual weight (whole pounds) of one of the driver's own shipments. */
  static async saveActualWeight(
    orderNum: string | number,
    weight: number,
  ): Promise<ActualWeightResult> {
    const client = getApiClient()
    return client.fetch<ActualWeightResult>(
      `/api/v1/onprem/longhaul/driver/shipments/${encodeURIComponent(String(orderNum))}/weight`,
      { method: 'PATCH', body: JSON.stringify({ weight }) },
    )
  }
}

/** True when a trip should appear in the driver's list (not pending, not canceled). */
export function isVisibleTrip(trip: LonghaulTrip): boolean {
  const status = (trip.status_status ?? '').trim().toLowerCase()
  const internal = (trip.internal_status ?? '').trim().toLowerCase()
  return status !== PENDING_STATUS && internal !== CANCELED_INTERNAL
}

/** True when a trip is in the "Offered" status awaiting the driver's attention. */
export function isOfferedTrip(trip: LonghaulTrip): boolean {
  return (trip.status_status ?? '').trim().toLowerCase() === OFFERED_STATUS
}
