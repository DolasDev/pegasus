/**
 * Shared mobile app types.
 *
 * Driver-facing order/trip data now comes from the longhaul endpoints — see
 * `src/types/longhaul.ts` (LonghaulTrip / LonghaulShipment). The legacy
 * cloud-`Move` "TruckingOrder" aliases were removed when the Paperwork screen
 * was retired.
 */

/** Mirrors the `data` of `GET /api/v1/me/driver/metrics`. */
export interface DriverMetrics {
  driverId: number
  asOf: string
  weekStart: string
  /** null when the trip read failed / is not configured. */
  trips: { activeShipments: number; completedThisWeek: number } | null
  /** null when the on-prem financials source is unavailable. */
  financials: DriverFinancials | null
  unavailable: { section: string; reason: string }[]
}

/**
 * Where the shown ready date came from, strongest first: dispatch's own entry,
 * the driver's update from this app, then the final stop of the driver's
 * latest accepted trip (actual / estimated / planned dates).
 */
export type DriverReadyKind = 'confirmed' | 'driver' | 'actual' | 'estimated' | 'spread' | 'none'

/** The driver's own submitted ready date and place. */
export interface DriverReadyReport {
  /** YYYY-MM-DD */
  date: string
  state: string | null
  city: string | null
  /** When it was sent (ISO, UTC), or null. */
  reportedAt: string | null
}

/** Mirrors the `data` of `GET /api/v1/me/driver/ready`: what dispatch's
 *  Availability board shows as this driver's Ready Date / State / City. */
export interface DriverReadyView {
  kind: DriverReadyKind
  /** YYYY-MM-DD, or null. */
  date: string | null
  state: string | null
  city: string | null
  /** The driver's own update, even when dispatch's entry is the one shown. */
  driverReport: DriverReadyReport | null
  /** Whether the company lets drivers send an update. */
  canSubmit: boolean
}

export interface DriverReadyInput {
  date: string
  city: string
  state: string
}

export interface DriverFinancials {
  runningBalance: number | null
  escrowHeld: number | null
  monthEnd: { year: number; month: number; balance: number } | null
  pendingSettlement: { total: number; count: number }
}
