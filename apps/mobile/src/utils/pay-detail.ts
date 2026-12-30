// ---------------------------------------------------------------------------
// Turns the pay-detail rows into what the Pay detail screen lists: sections, each
// with groups, each with entries. A busy month has 270 deductions, so entries
// stay behind their group. Every subtotal is worked out from the rows under it,
// so what the driver sees always adds up.
//
// Money taken out of the balance is shown negative; a reversal is the opposite.
// ---------------------------------------------------------------------------

import type { PayDeduction, PayDetail, PayPendingItem } from '../types'
import { formatLonghaulDate } from './longhaul-format'
import { formatMoney } from './pay-format'

export interface PayEntry {
  key: string
  title: string
  lines: string[]
  amount: number
}
export interface PayGroup {
  key: string
  title: string
  lines: string[]
  total: number
  items: PayEntry[]
}
export interface PaySection {
  key: string
  title: string
  total: number
  groups: PayGroup[]
}

const ADVANCE = 'advance_payment'
const MISCELLANEOUS = 'Miscellaneous'

// In the order the groups are listed. `other`, and any type a site adds after
// this build, is Miscellaneous.
const DEDUCTION_LABELS = new Map([
  ['escrow', 'Escrow'],
  ['insurance', 'Insurance'],
  ['license_fees', 'License fees'],
  ['rental_leasing', 'Rental & leasing'],
  ['tolls', 'Tolls'],
  ['fuel_mileage_taxes', 'Fuel & mileage taxes'],
  ['packing_materials', 'Packing materials'],
  ['equipment_maintenance', 'Equipment maintenance'],
  ['uniforms', 'Uniforms'],
  ['claims', 'Claims'],
  ['admin_charge', 'Admin charge'],
])

/** Adds in whole cents: 270 floating-point additions can drift by a cent. */
export function sumMoney(amounts: number[]): number {
  return amounts.reduce((cents, a) => cents + Math.round(a * 100), 0) / 100
}

function present(...lines: (string | null | false)[]): string[] {
  return lines.filter((l): l is string => Boolean(l))
}

function groupBy<T>(rows: T[], keyOf: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const key = keyOf(row)
    const group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }
  return groups
}

function group(key: string, title: string, lines: string[], items: PayEntry[]): PayGroup {
  return { key, title, lines, total: sumMoney(items.map((i) => i.amount)), items }
}

/** One group per order; a settlement with no order number stands alone. */
function groupByOrder<
  T extends { settlementNumber: number; orderNumber: number | null; shipper: string | null },
>(
  prefix: string,
  rows: T[],
  extraLines: (rows: T[]) => string[],
  entry: (row: T) => Omit<PayEntry, 'key'>,
) {
  const orders = groupBy(rows, (r) =>
    r.orderNumber === null ? `s${r.settlementNumber}` : `o${r.orderNumber}`,
  )
  return [...orders].map(([key, own]) => {
    const { orderNumber, settlementNumber } = own[0]!
    return group(
      `${prefix}-${key}`,
      orderNumber === null ? `Settlement ${settlementNumber}` : `Order ${orderNumber}`,
      [...present(own.find((r) => r.shipper)?.shipper ?? null), ...extraLines(own)],
      own.map((r) => ({ key: `${prefix}-s${r.settlementNumber}`, ...entry(r) })),
    )
  })
}

export function groupPending(items: PayPendingItem[]): PayGroup[] {
  return groupByOrder(
    'pending',
    items,
    ([r]) => {
      const { originState, destinationState, loadDate, deliveryDate } = r!
      const dates = present(
        loadDate && `Load ${formatLonghaulDate(loadDate)}`,
        deliveryDate && `Delivery ${formatLonghaulDate(deliveryDate)}`,
      )
      return present(
        originState && destinationState
          ? `${originState} > ${destinationState}`
          : (originState && `From ${originState}`) ||
              (destinationState && `To ${destinationState}`),
        dates.join(' · '),
      )
    },
    (r) => ({
      title: `Settlement ${r.settlementNumber}`,
      lines: present(
        present(
          r.gross !== null && `Gross ${formatMoney(r.gross)}`,
          r.escrow !== null && `Escrow ${formatMoney(-r.escrow)}`,
        ).join(' · '),
      ),
      amount: r.net,
    }),
  )
}

function deductionGroup(key: string, title: string, rows: PayDeduction[]): PayGroup {
  return group(
    key,
    title,
    [],
    rows.map((d) => ({
      key: `deduction-${d.id}`,
      title: formatLonghaulDate(d.date),
      lines: present(d.orderNumber !== null && `Order ${d.orderNumber}`),
      amount: -d.amount,
    })),
  )
}

/** The month's sections; one with no rows is left out. */
export function activitySections(activity: PayDetail['activity']): PaySection[] {
  const settlements = groupByOrder(
    'settlement',
    activity.settlements,
    () => [],
    (r) => ({ title: formatLonghaulDate(r.date), lines: [], amount: r.gross }),
  )

  const advances = activity.deductions.filter((d) => d.type === ADVANCE)
  const byLabel = groupBy(
    activity.deductions.filter((d) => d.type !== ADVANCE),
    (d) => DEDUCTION_LABELS.get(d.type) ?? MISCELLANEOUS,
  )
  const others = [...DEDUCTION_LABELS.values(), MISCELLANEOUS].flatMap((label) => {
    const rows = byLabel.get(label)
    return rows ? [deductionGroup(`other-${label}`, label, rows)] : []
  })

  const section = (key: string, title: string, groups: PayGroup[]): PaySection => ({
    key,
    title,
    total: sumMoney(groups.map((g) => g.total)),
    groups,
  })
  return [
    section('settlements', 'Settlements (gross)', settlements),
    section(
      'advances',
      'Advances & payments',
      advances.length > 0 ? [deductionGroup('advances', 'All advances & payments', advances)] : [],
    ),
    section('other', 'Other deductions', others),
  ].filter((s) => s.groups.length > 0)
}

/** The one pending section, or none when nothing is pending. */
export function pendingSections(pending: PayDetail['pending']): PaySection[] {
  const groups = groupPending(pending.items)
  return groups.length > 0
    ? [
        {
          key: 'pending',
          title: 'Net awaiting payout',
          total: sumMoney(groups.map((g) => g.total)),
          groups,
        },
      ]
    : []
}
