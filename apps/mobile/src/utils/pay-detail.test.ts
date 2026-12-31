import type { PayDeduction, PayPendingItem, PaySettlement } from '../types'
import { activitySections, groupPending, sumMoney } from './pay-detail'

const settlement = (over: Partial<PaySettlement>): PaySettlement => ({
  settlementNumber: 1,
  date: '2026-12-05',
  orderNumber: 1001,
  shipper: 'Smith',
  gross: 100,
  ...over,
})
const deduction = (over: Partial<PayDeduction>): PayDeduction => ({
  id: 1,
  date: '2026-12-06',
  type: 'fuel_mileage_taxes',
  orderNumber: null,
  amount: 10,
  ...over,
})
const pending = (over: Partial<PayPendingItem>): PayPendingItem => ({
  settlementNumber: 1,
  orderNumber: 1001,
  shipper: 'Smith',
  originState: 'TX',
  destinationState: 'OH',
  loadDate: '2026-12-01',
  deliveryDate: null,
  gross: 100,
  escrow: 10,
  net: 90,
  ...over,
})
const activity = (settlements: PaySettlement[], deductions: PayDeduction[]) => ({
  year: 2026,
  month: 12,
  settlementsTotal: 0,
  deductionsTotal: 0,
  settlements,
  deductions,
})

describe('sumMoney', () => {
  it('adds in cents, so a long list has no floating-point drift', () => {
    expect(sumMoney([0.1, 0.2])).toBe(0.3)
    expect(sumMoney(Array.from({ length: 270 }, () => 0.07))).toBe(18.9)
    expect(sumMoney([100.55, -100.55])).toBe(0)
    expect(sumMoney([])).toBe(0)
  })
})

describe('groupPending', () => {
  it('groups settlements by order with a net subtotal, in the order they came', () => {
    const groups = groupPending([
      pending({ settlementNumber: 1, orderNumber: 7, net: 50.1 }),
      pending({ settlementNumber: 2, orderNumber: 8, net: 20 }),
      pending({ settlementNumber: 3, orderNumber: 7, net: -10.05 }),
    ])
    expect(groups.map((g) => [g.title, g.total, g.items.length])).toEqual([
      ['Order 7', 40.05, 2],
      ['Order 8', 20, 1],
    ])
  })

  it('does not merge settlements that have no order number', () => {
    const groups = groupPending([
      pending({ settlementNumber: 1, orderNumber: null }),
      pending({ settlementNumber: 2, orderNumber: null }),
    ])
    expect(groups.map((g) => g.title)).toEqual(['Settlement 1', 'Settlement 2'])
    expect(new Set(groups.map((g) => g.key)).size).toBe(2)
  })
})

describe('activitySections', () => {
  it('splits advances & payments from other deductions, each with its own subtotal', () => {
    const [settlements, advances, other] = activitySections(
      activity(
        [settlement({ settlementNumber: 1 }), settlement({ settlementNumber: 2, gross: -25 })],
        [
          deduction({ id: 1, type: 'advance_payment', amount: 200 }),
          deduction({ id: 2, type: 'escrow', amount: 30 }),
          deduction({ id: 3, type: 'escrow', amount: -5 }),
          deduction({ id: 4, type: 'tolls', amount: 12.5 }),
        ],
      ),
    )
    expect(settlements).toMatchObject({ title: 'Settlements (gross)', total: 75 })
    expect(settlements!.groups).toHaveLength(1)
    // Money taken out is negative; a reversed deduction comes back positive.
    expect(advances).toMatchObject({ title: 'Advances & payments', total: -200 })
    expect(other).toMatchObject({ title: 'Other deductions', total: -37.5 })
    expect(other!.groups.map((g) => [g.title, g.total])).toEqual([
      ['Escrow', -25],
      ['Tolls', -12.5],
    ])
  })

  it.each([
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
    ['other', 'Miscellaneous'],
  ])('labels %s as %s', (type, label) => {
    const other = activitySections(activity([], [deduction({ type })]))[0]
    expect(other!.groups[0]!.title).toBe(label)
  })

  it('puts "other" and every type it does not know in one Miscellaneous group, last', () => {
    const other = activitySections(
      activity(
        [],
        [
          deduction({ id: 1, type: 'other', amount: 1 }),
          deduction({ id: 2, type: 'added_by_a_later_site', amount: 2 }),
          deduction({ id: 3, type: 'constructor', amount: 4 }),
          deduction({ id: 4, type: 'tolls', amount: 8 }),
        ],
      ),
    )[0]
    expect(other!.groups.map((g) => [g.title, g.total])).toEqual([
      ['Tolls', -8],
      ['Miscellaneous', -7],
    ])
  })

  it('leaves out a section with no rows', () => {
    expect(activitySections(activity([], []))).toEqual([])
    expect(activitySections(activity([settlement({})], [])).map((s) => s.title)).toEqual([
      'Settlements (gross)',
    ])
  })
})
