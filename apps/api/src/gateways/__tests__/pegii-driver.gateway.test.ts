import { describe, it, expect, vi } from 'vitest'
import { createPegiiDriverGateway } from '../pegii-driver.gateway'
import { PegiiApiError, type PegiiApiClient } from '../../lib/pegii-api-client'
import { PegiiCapabilities } from '../../lib/pegii-capabilities'
import type { PegiiDriverFinancialsDto, PegiiDriverPayDetailDto } from '../pegii/pegii-driver.dto'

function stubClient(get: PegiiApiClient['get']): PegiiApiClient {
  return { get, getHealth: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn() }
}

const DTO: PegiiDriverFinancialsDto = {
  driverId: 4766,
  asOf: '2026-10-15',
  runningBalance: 1234.56,
  balanceBreakdown: {
    opening: 400,
    settlements: 1500,
    advancesAndPayments: 500,
    otherDeductions: 165.44,
  },
  escrowHeld: 800,
  monthEnd: { year: 2026, month: 9, balance: 1100 },
  pendingSettlement: { total: 2500, count: 2 },
}

describe('createPegiiDriverGateway.getFinancials', () => {
  it('gates on the capability, then GETs the financials path and maps it', async () => {
    const get = vi.fn().mockResolvedValue(DTO)
    const requireCapabilities = vi.fn().mockResolvedValue(undefined)
    const gateway = createPegiiDriverGateway({
      tenantId: 't1',
      baseUrl: 'https://pegii.test:8443',
      client: stubClient(get),
      requireCapabilities,
    })

    const out = await gateway.getFinancials(4766)

    expect(requireCapabilities).toHaveBeenCalledWith(
      'https://pegii.test:8443',
      [PegiiCapabilities.DriversFinancials],
      {},
    )
    expect(PegiiCapabilities.DriversFinancials).toBe('pegii.drivers.financials.v1')
    expect(get).toHaveBeenCalledWith('/api/v1/pegii/drivers/4766/financials')
    expect(out).toEqual({
      runningBalance: 1234.56,
      balanceBreakdown: {
        opening: 400,
        settlements: 1500,
        advancesAndPayments: 500,
        otherDeductions: 165.44,
      },
      escrowHeld: 800,
      monthEnd: { year: 2026, month: 9, balance: 1100 },
      pendingSettlement: { total: 2500, count: 2 },
    })
  })

  it('does not call the endpoint when the capability is missing', async () => {
    const get = vi.fn()
    const gateway = createPegiiDriverGateway({
      tenantId: 't1',
      baseUrl: 'https://pegii.test:8443',
      client: stubClient(get),
      requireCapabilities: vi
        .fn()
        .mockRejectedValue(new PegiiApiError('PEGII_API_CAPABILITY_MISSING', 'old build')),
    })
    await expect(gateway.getFinancials(1)).rejects.toMatchObject({
      code: 'PEGII_API_CAPABILITY_MISSING',
    })
    expect(get).not.toHaveBeenCalled()
  })

  it('maps null balances, a missing month-end and an absent pending block', async () => {
    const get = vi.fn().mockResolvedValue({
      driverId: 9,
      runningBalance: null,
      escrowHeld: null,
      monthEnd: null,
    } satisfies PegiiDriverFinancialsDto)
    const gateway = createPegiiDriverGateway({
      tenantId: 't1',
      baseUrl: 'https://pegii.test:8443',
      client: stubClient(get),
      requireCapabilities: vi.fn().mockResolvedValue(undefined),
    })
    expect(await gateway.getFinancials(9)).toEqual({
      runningBalance: null,
      balanceBreakdown: null,
      escrowHeld: null,
      monthEnd: null,
      pendingSettlement: { total: 0, count: 0 },
    })
  })

  it('propagates upstream errors (e.g. 403 / tunnel) unchanged', async () => {
    const err = new PegiiApiError('PEGII_API_HTTP_ERROR', 'forbidden', 403)
    const gateway = createPegiiDriverGateway({
      tenantId: 't1',
      baseUrl: 'https://pegii.test:8443',
      client: stubClient(vi.fn().mockRejectedValue(err)),
      requireCapabilities: vi.fn().mockResolvedValue(undefined),
    })
    await expect(gateway.getFinancials(1)).rejects.toBe(err)
  })
})

function gatewayFor(get: PegiiApiClient['get'], requireCapabilities = vi.fn()) {
  return createPegiiDriverGateway({
    tenantId: 't1',
    baseUrl: 'https://pegii.test:8443',
    client: stubClient(get),
    requireCapabilities,
  })
}

describe('balanceBreakdown', () => {
  it.each([
    ['an older site that does not send it', undefined],
    ['a part that is missing', { opening: 1, settlements: 2, advancesAndPayments: 3 }],
    [
      'a part that is not a number',
      { opening: 1, settlements: 2, advancesAndPayments: 3, otherDeductions: null },
    ],
  ])('is null for %s: a partial breakdown would not add up', async (_name, balanceBreakdown) => {
    const out = await gatewayFor(
      vi.fn().mockResolvedValue({ ...DTO, balanceBreakdown }),
    ).getFinancials(1)
    expect(out.balanceBreakdown).toBeNull()
    expect(out.runningBalance).toBe(1234.56)
  })
})

const DETAIL = {
  driverId: 4766,
  asOf: '2026-10-15',
  pending: {
    total: 900,
    items: [
      {
        settlementNumber: 110000,
        orderNumber: 251978,
        shipper: 'DOE',
        originState: 'TX',
        destinationState: 'IL',
        loadDate: '2026-09-20',
        deliveryDate: null,
        gross: 1000,
        escrow: 100,
        net: 900,
      },
    ],
  },
  activity: {
    year: 2026,
    month: 10,
    settlementsTotal: -250,
    deductionsTotal: 60,
    settlements: [
      {
        settlementNumber: 110002,
        date: '2026-10-10',
        orderNumber: null,
        shipper: null,
        gross: -250,
      },
    ],
    deductions: [
      { id: 2, date: '2026-10-05', type: 'advance_payment', orderNumber: null, amount: 60 },
    ],
  },
} satisfies PegiiDriverPayDetailDto

describe('createPegiiDriverGateway.getPayDetail', () => {
  it('gates on its own capability, then GETs the details path and maps it', async () => {
    const get = vi.fn().mockResolvedValue(DETAIL)
    const requireCapabilities = vi.fn().mockResolvedValue(undefined)

    const out = await gatewayFor(get, requireCapabilities).getPayDetail(4766)

    expect(requireCapabilities).toHaveBeenCalledWith(
      'https://pegii.test:8443',
      ['pegii.drivers.financials.details.v1'],
      {},
    )
    expect(get).toHaveBeenCalledWith('/api/v1/pegii/drivers/4766/financials/details')
    expect(out).toEqual({
      asOf: DETAIL.asOf,
      pending: DETAIL.pending,
      activity: DETAIL.activity,
    })
  })

  it('does not call the endpoint when the capability is missing', async () => {
    const get = vi.fn()
    const missing = new PegiiApiError('PEGII_API_CAPABILITY_MISSING', 'old build')
    await expect(gatewayFor(get, vi.fn().mockRejectedValue(missing)).getPayDetail(1)).rejects.toBe(
      missing,
    )
    expect(get).not.toHaveBeenCalled()
  })

  it('drops every field it does not know, at every level', async () => {
    const extra = { loanBalance: 5000, driverPercent: 0.6, glCode: '2046', comments: 'staff note' }
    const out = await gatewayFor(
      vi.fn().mockResolvedValue({
        ...DETAIL,
        ...extra,
        pending: { ...DETAIL.pending, ...extra, items: [{ ...DETAIL.pending.items[0], ...extra }] },
        activity: {
          ...DETAIL.activity,
          ...extra,
          settlements: [{ ...DETAIL.activity.settlements[0], ...extra }],
          deductions: [{ ...DETAIL.activity.deductions[0], ...extra }],
        },
      }),
    ).getPayDetail(1)
    expect(out).toEqual({
      asOf: DETAIL.asOf,
      pending: DETAIL.pending,
      activity: DETAIL.activity,
    })
  })

  it('keeps a deduction type this build has never heard of', async () => {
    const [row] = DETAIL.activity.deductions
    const out = await gatewayFor(
      vi.fn().mockResolvedValue({
        ...DETAIL,
        activity: { ...DETAIL.activity, deductions: [{ ...row, type: 'parking' }] },
      }),
    ).getPayDetail(1)
    expect(out.activity.deductions[0]?.type).toBe('parking')
  })

  it.each([
    ['no pending block', { ...DETAIL, pending: undefined }],
    ['no activity block', { ...DETAIL, activity: null }],
    ['a total that is not a number', { ...DETAIL, pending: { ...DETAIL.pending, total: null } }],
    [
      'a row without its amount',
      {
        ...DETAIL,
        activity: {
          ...DETAIL.activity,
          deductions: [{ ...DETAIL.activity.deductions[0], amount: undefined }],
        },
      },
    ],
    [
      'a list that is not a list',
      { ...DETAIL, activity: { ...DETAIL.activity, settlements: undefined } },
    ],
  ])('refuses %s rather than show a list that does not add up', async (_name, body) => {
    await expect(gatewayFor(vi.fn().mockResolvedValue(body)).getPayDetail(1)).rejects.toMatchObject(
      { code: 'PEGII_API_BAD_ENVELOPE' },
    )
  })
})
