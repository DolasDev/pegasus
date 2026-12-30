// pegII driver-financials → DriverFinancials (anti-corruption). Tolerant of
// absent fields: money that is not a finite number becomes null, a pending
// settlement block that is missing means "nothing pending".

import type { DriverFinancials, DriverPayDetail } from '../driver.gateway'
import type { PegiiDriverFinancialsDto, PegiiDriverPayDetailDto } from './pegii-driver.dto'
import { PegiiApiError } from '../../lib/pegii-api-error'

function money(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/** All four parts or nothing: a partial breakdown would not add up to the balance. */
function breakdown(b: PegiiDriverFinancialsDto['balanceBreakdown']) {
  const opening = money(b?.opening)
  const settlements = money(b?.settlements)
  const advancesAndPayments = money(b?.advancesAndPayments)
  const otherDeductions = money(b?.otherDeductions)
  return opening === null ||
    settlements === null ||
    advancesAndPayments === null ||
    otherDeductions === null
    ? null
    : { opening, settlements, advancesAndPayments, otherDeductions }
}

export function mapPegiiDriverFinancials(dto: PegiiDriverFinancialsDto): DriverFinancials {
  const me = dto.monthEnd
  const monthEnd =
    me && typeof me.year === 'number' && typeof me.month === 'number' && money(me.balance) !== null
      ? { year: me.year, month: me.month, balance: me.balance as number }
      : null
  return {
    runningBalance: money(dto.runningBalance),
    balanceBreakdown: breakdown(dto.balanceBreakdown),
    escrowHeld: money(dto.escrowHeld),
    monthEnd,
    pendingSettlement: {
      total: money(dto.pendingSettlement?.total) ?? 0,
      count: typeof dto.pendingSettlement?.count === 'number' ? dto.pendingSettlement.count : 0,
    },
  }
}

// Unlike the summary above, the lists are strict: a dropped row or a guessed 0
// would show a driver a list that doesn't add up to its total.
function malformed(field: string): never {
  throw new PegiiApiError(
    'PEGII_API_BAD_ENVELOPE',
    `pegII driver pay detail: missing or invalid ${field}`,
  )
}

function num(v: unknown, field: string): number {
  return money(v) ?? malformed(field)
}

function str(v: unknown, field: string): string {
  return typeof v === 'string' && v.length > 0 ? v : malformed(field)
}

function rows<T>(v: T[] | undefined, field: string): T[] {
  return Array.isArray(v) ? v : malformed(field)
}

function text(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

/** Copies known fields only, so nothing a site adds later reaches a driver unreviewed. */
export function mapPegiiDriverPayDetail(dto: PegiiDriverPayDetailDto): DriverPayDetail {
  const pending = dto.pending ?? malformed('pending')
  const activity = dto.activity ?? malformed('activity')
  return {
    asOf: str(dto.asOf, 'asOf'),
    pending: {
      total: num(pending.total, 'pending.total'),
      items: rows(pending.items, 'pending.items').map((r) => ({
        settlementNumber: num(r.settlementNumber, 'pending.settlementNumber'),
        orderNumber: money(r.orderNumber),
        shipper: text(r.shipper),
        originState: text(r.originState),
        destinationState: text(r.destinationState),
        loadDate: text(r.loadDate),
        deliveryDate: text(r.deliveryDate),
        gross: money(r.gross),
        escrow: money(r.escrow),
        net: num(r.net, 'pending.net'),
      })),
    },
    activity: {
      year: num(activity.year, 'activity.year'),
      month: num(activity.month, 'activity.month'),
      settlementsTotal: num(activity.settlementsTotal, 'activity.settlementsTotal'),
      deductionsTotal: num(activity.deductionsTotal, 'activity.deductionsTotal'),
      settlements: rows(activity.settlements, 'activity.settlements').map((r) => ({
        settlementNumber: num(r.settlementNumber, 'settlement.settlementNumber'),
        date: str(r.date, 'settlement.date'),
        orderNumber: money(r.orderNumber),
        shipper: text(r.shipper),
        gross: num(r.gross, 'settlement.gross'),
      })),
      deductions: rows(activity.deductions, 'activity.deductions').map((r) => ({
        id: num(r.id, 'deduction.id'),
        date: str(r.date, 'deduction.date'),
        type: str(r.type, 'deduction.type'),
        orderNumber: money(r.orderNumber),
        amount: num(r.amount, 'deduction.amount'),
      })),
    },
  }
}
