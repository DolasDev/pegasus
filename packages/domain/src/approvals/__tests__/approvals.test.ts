import { describe, it, expect } from 'vitest'
import {
  approvalWhere,
  buildOrderApprovals,
  formatCrateSize,
  tidyOfficeText,
  type OrderCrateSource,
  type OrderServiceSource,
  type OrderServicesSource,
  type ThirdPartyOrderSource,
} from '../index'

const service = (over: Partial<OrderServiceSource> = {}): OrderServiceSource => ({
  id: 1,
  description: 'Shuttle',
  detail: null,
  status: 'A',
  statusLabel: 'Authorized',
  location: null,
  originQuantity: null,
  destinationQuantity: null,
  originProvider: null,
  destinationProvider: null,
  thirdPartyOrderId: null,
  crateId: null,
  ...over,
})
const crate = (over: Partial<OrderCrateSource> = {}): OrderCrateSource => ({
  id: 7,
  item: 'GLASS TOP',
  quantity: 1,
  estimated: { length: 40, width: 30, height: 5 },
  actual: { length: 43, width: 33, height: 8 },
  room: 'DINING',
  material: 'Slat',
  built: false,
  isCod: false,
  ...over,
})
const order = (over: Partial<ThirdPartyOrderSource> = {}): ThirdPartyOrderSource => ({
  id: 55,
  vendorName: 'CUSTOM MOVERS',
  isQuote: false,
  isCod: false,
  originDateFrom: '2026-12-28',
  originDateTo: null,
  destinationDateFrom: null,
  destinationDateTo: null,
  ...over,
})
const build = (over: Partial<OrderServicesSource>) =>
  buildOrderApprovals({
    orderNumber: 1234,
    services: [],
    thirdPartyOrders: [],
    crates: [],
    ...over,
  })

describe('buildOrderApprovals', () => {
  it('attaches the crate to its third-party service, under the vendor', () => {
    const r = build({
      services: [
        service({ description: 'Crating', thirdPartyOrderId: 55, crateId: 7, originQuantity: 1 }),
      ],
      thirdPartyOrders: [order()],
      crates: [crate()],
    })
    expect(r).toEqual({
      orderNum: 1234,
      accessorials: [],
      pendingAccessorials: [],
      thirdParty: [
        {
          orderId: 55,
          vendorName: 'Custom Movers',
          isQuote: false,
          originDateFrom: '2026-12-28',
          originDateTo: null,
          destinationDateFrom: null,
          destinationDateTo: null,
          services: [
            {
              id: 1,
              description: 'Crating',
              detail: null,
              status: 'authorized',
              statusLabel: 'Authorized',
              where: 'Qty 1 · Origin',
              crate: {
                id: 7,
                item: 'Glass Top',
                quantity: 1,
                room: 'Dining',
                material: 'Slat',
                itemSize: '40 x 30 x 5 in',
                crateSize: '43 x 33 x 8 in',
              },
            },
          ],
        },
      ],
      otherCrates: [],
    })
  })

  it.each([
    ['A', 'authorized', 'Authorized'],
    ['C', 'cod', 'COD'],
    ['S', 'shipper', 'Shipper will handle'],
    ['N', 'not_authorized', 'Not authorized'],
    ['X', 'canceled', 'Canceled'],
    ['Q', 'unknown', 'From the site'],
  ])('shows status %s as %s', (status, expected, label) => {
    const [line] = build({
      services: [service({ status, statusLabel: 'From the site' })],
    }).accessorials
    expect(line).toMatchObject({ status: expected, statusLabel: label })
  })

  it('keeps pending accessorials apart, and sorts the decided ones by status', () => {
    const r = build({
      services: ['X', 'R', 'N', 'A', 'R'].map((status, i) => service({ id: i + 1, status })),
    })
    expect(r.accessorials.map((l) => l.id)).toEqual([4, 3, 1])
    expect(r.pendingAccessorials.map((l) => l.id)).toEqual([2, 5])
  })

  it('keeps a pending third-party service with its vendor, last', () => {
    const r = build({
      services: [
        service({ id: 1, status: 'R', thirdPartyOrderId: 55 }),
        service({ id: 2, status: 'A', thirdPartyOrderId: 55 }),
      ],
      thirdPartyOrders: [order()],
    })
    expect(r.pendingAccessorials).toEqual([])
    expect(r.thirdParty[0]!.services.map((l) => [l.id, l.statusLabel])).toEqual([
      [2, 'Authorized'],
      [1, 'Pending'],
    ])
  })

  it('treats a service marked "3rd Party Service" at either end as third-party, with no vendor', () => {
    const third = { code: '3', label: '3rd Party Service' }
    const r = build({
      services: [
        service({ id: 1, originProvider: third }),
        service({ id: 2, destinationProvider: third }),
        service({ id: 3, originProvider: { code: 'R', label: 'Driver' } }),
      ],
    })
    expect(r.thirdParty).toHaveLength(1)
    expect(r.thirdParty[0]).toMatchObject({ orderId: null, vendorName: null })
    expect(r.thirdParty[0]!.services.map((l) => l.id)).toEqual([1, 2])
    expect(r.accessorials.map((l) => l.id)).toEqual([3])
  })

  it('lists crates no service names on their own, with no status', () => {
    const r = build({ services: [service({ crateId: 7 })], crates: [crate(), crate({ id: 8 })] })
    expect(r.otherCrates.map((c) => c.id)).toEqual([8])
    expect(r.otherCrates[0]).not.toHaveProperty('status')
  })

  it('still names a service whose description is blank', () => {
    expect(build({ services: [service({ description: ' ' })] }).accessorials[0]!.description).toBe(
      'Service',
    )
  })

  it('survives a crate or order the site did not send', () => {
    const r = build({ services: [service({ crateId: 99, thirdPartyOrderId: 98 })] })
    expect(r.thirdParty[0]).toMatchObject({ orderId: 98, vendorName: null })
    expect(r.thirdParty[0]!.services[0]!.crate).toBeNull()
  })
})

describe('approvalWhere', () => {
  it.each([
    [null, null, null, null],
    ['O', null, null, 'Origin'],
    ['B', null, null, 'Origin and destination'],
    ['Z', null, null, null],
    ['O', 2, null, 'Qty 2 · Origin'],
    ['B', null, 3, 'Qty 3 · Destination'],
    ['B', 1, 1, 'Qty 1 · Origin and destination'],
    ['B', 2, 1, 'Origin 2 · Destination 1'],
  ])('location %s, %s at origin, %s at destination', (location, o, d, expected) => {
    expect(approvalWhere({ location, originQuantity: o, destinationQuantity: d })).toBe(expected)
  })
})

describe('formatCrateSize', () => {
  it('marks a missing side, and is null when nothing was recorded', () => {
    expect(formatCrateSize({ length: 40, width: null, height: 5 })).toBe('40 x ? x 5 in')
    expect(formatCrateSize({ length: null, width: null, height: null })).toBeNull()
    expect(formatCrateSize(null)).toBeNull()
  })
})

describe('tidyOfficeText', () => {
  it.each([
    ['GLASS  TOP', 'Glass Top'],
    ['65" TV STAND', '65" TV Stand'],
    ['Glass top', 'Glass top'],
    ['  ', null],
    [null, null],
  ])('%s → %s', (raw, expected) => expect(tidyOfficeText(raw)).toBe(expected))
})
