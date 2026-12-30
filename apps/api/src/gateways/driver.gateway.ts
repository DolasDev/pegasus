// DriverGateway — a driver's money, read from the tenant's on-prem system
// (pegII `Pegasus.Api`). No cloud/Postgres alternative exists.

export interface DriverFinancials {
  /** `sp_DrvDailyBalance` formula; null when the driver has no YTD row this month. */
  runningBalance: number | null
  /**
   * What `runningBalance` is made of: opening + settlements - advancesAndPayments -
   * otherDeductions. Null when the balance is null or the site's build predates it.
   */
  balanceBreakdown: {
    opening: number
    settlements: number
    advancesAndPayments: number
    otherDeductions: number
  } | null
  /** `sp_DrvRetainerPaid` formula; null when the driver has no `drivers` row. */
  escrowHeld: number | null
  /** Previous calendar month's closing balance; null when no such row. */
  monthEnd: { year: number; month: number; balance: number } | null
  /** Posted settlements not yet paid out. */
  pendingSettlement: { total: number; count: number }
}

/** The rows behind a driver's pending and current balances. Dates are `YYYY-MM-DD`. */
export interface DriverPayDetail {
  asOf: string
  pending: {
    /** Sum of `net`. */
    total: number
    items: Array<{
      settlementNumber: number
      orderNumber: number | null
      shipper: string | null
      originState: string | null
      destinationState: string | null
      loadDate: string | null
      deliveryDate: string | null
      gross: number | null
      escrow: number | null
      net: number
    }>
  }
  /** One calendar month. */
  activity: {
    year: number
    month: number
    settlementsTotal: number
    deductionsTotal: number
    settlements: Array<{
      settlementNumber: number
      date: string
      orderNumber: number | null
      shipper: string | null
      gross: number
    }>
    deductions: Array<{
      id: number
      date: string
      /**
       * The site's label, e.g. `advance_payment`, `escrow`, `other`. Open-ended: sites
       * update on their own, so a client must cope with one it doesn't know.
       */
      type: string
      orderNumber: number | null
      amount: number
    }>
  }
}

export interface DriverGateway {
  getFinancials(driverId: number): Promise<DriverFinancials>
  getPayDetail(driverId: number): Promise<DriverPayDetail>
}
