// ---------------------------------------------------------------------------
// pegII driver-financials DTOs — the unwrapped `data` of
// `GET /api/v1/pegii/drivers/{driverId}/financials` (capability
// `pegii.drivers.financials.v1`). This file and pegii-driver.mapper.ts are the
// only places that should change if the contract shifts.
// ---------------------------------------------------------------------------

export interface PegiiDriverFinancialsDto {
  driverId?: number
  asOf?: string
  /** null when driverytdsummary has no (year, month) row for the driver. */
  runningBalance?: number | null
  /** Same nullness as runningBalance; absent on builds before it was added. */
  balanceBreakdown?: {
    opening?: number | null
    settlements?: number | null
    advancesAndPayments?: number | null
    otherDeductions?: number | null
  } | null
  /** null when the driver has no `drivers` row (crew-only / NWSUB). */
  escrowHeld?: number | null
  /** null when there is no previous-month row. */
  monthEnd?: { year?: number; month?: number; balance?: number | null } | null
  pendingSettlement?: { total?: number | null; count?: number | null } | null
}

/**
 * `GET /api/v1/pegii/drivers/{driverId}/financials/details` (capability
 * `pegii.drivers.financials.details.v1`).
 */
export interface PegiiDriverPayDetailDto {
  driverId?: number
  asOf?: string
  pending?: {
    total?: number | null
    items?: Array<{
      settlementNumber?: number
      orderNumber?: number | null
      shipper?: string | null
      originState?: string | null
      destinationState?: string | null
      loadDate?: string | null
      deliveryDate?: string | null
      gross?: number | null
      escrow?: number | null
      net?: number | null
    }>
  } | null
  activity?: {
    year?: number
    month?: number
    settlementsTotal?: number | null
    deductionsTotal?: number | null
    settlements?: Array<{
      settlementNumber?: number
      date?: string
      orderNumber?: number | null
      shipper?: string | null
      gross?: number | null
    }>
    deductions?: Array<{
      id?: number
      date?: string
      type?: string
      orderNumber?: number | null
      amount?: number | null
    }>
  } | null
}
