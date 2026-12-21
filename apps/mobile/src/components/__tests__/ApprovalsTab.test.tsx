import React from 'react'
import { fireEvent, render, within } from '@testing-library/react-native'
import type { ApprovalCrate, ApprovalLine, OrderApprovals } from '@pegasus/domain'
import { ApprovalsTab } from '../approvals/ApprovalsTab'
import { ApprovalsService } from '../../services/approvalsService'

jest.mock('../../services/approvalsService', () => ({ ApprovalsService: { get: jest.fn() } }))
jest.mock('../../utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }))

const get = ApprovalsService.get as jest.Mock

const line = (over: Partial<ApprovalLine> = {}): ApprovalLine => ({
  id: 1,
  description: 'Shuttle',
  detail: null,
  status: 'authorized',
  statusLabel: 'Authorized',
  where: null,
  crate: null,
  ...over,
})
const crate = (over: Partial<ApprovalCrate> = {}): ApprovalCrate => ({
  id: 7,
  item: 'Glass Top',
  quantity: 1,
  room: 'Dining',
  material: 'Slat',
  itemSize: '40 x 30 x 5 in',
  crateSize: '43 x 33 x 8 in',
  ...over,
})
const data = (over: Partial<OrderApprovals> = {}): OrderApprovals => ({
  orderNum: 1234,
  accessorials: [],
  pendingAccessorials: [],
  thirdParty: [],
  otherCrates: [],
  ...over,
})
const group = {
  orderId: 55,
  vendorName: 'Custom Movers',
  isQuote: false,
  originDateFrom: '2026-12-28',
  originDateTo: null,
  destinationDateFrom: null,
  destinationDateTo: null,
  services: [line({ id: 9, description: 'Crating', where: 'Qty 1 · Origin', crate: crate() })],
}

beforeEach(() => jest.clearAllMocks())

describe('ApprovalsTab', () => {
  it('shows each accessorial with its status in words, and where', async () => {
    get.mockResolvedValue(
      data({
        accessorials: [
          line({ where: 'Qty 2 · Origin' }),
          line({ id: 2, status: 'canceled', statusLabel: 'Canceled', detail: 'By shipper' }),
        ],
      }),
    )
    const { findByTestId, getByTestId } = render(<ApprovalsTab orderNum={1234} />)
    const first = within(await findByTestId('approval-1'))
    expect(first.getByText('Authorized')).toBeTruthy()
    expect(first.getByText('Qty 2 · Origin')).toBeTruthy()
    const second = within(getByTestId('approval-2'))
    expect(second.getByText('Canceled')).toBeTruthy()
    expect(second.getByText('By shipper')).toBeTruthy()
    expect(get).toHaveBeenCalledWith(1234)
  })

  it('collapses undecided accessorials until tapped', async () => {
    get.mockResolvedValue(
      data({
        pendingAccessorials: [
          line({ id: 3, status: 'pending', statusLabel: 'Pending' }),
          line({ id: 4 }),
        ],
      }),
    )
    const { findByText, getByTestId, queryByTestId } = render(<ApprovalsTab orderNum={1234} />)
    expect(await findByText(/2 not decided yet/)).toBeTruthy()
    expect(queryByTestId('approval-3')).toBeNull()
    fireEvent.press(getByTestId('approvals-pending'))
    expect(within(getByTestId('approval-3')).getByText('Pending')).toBeTruthy()
    fireEvent.press(getByTestId('approvals-pending'))
    expect(queryByTestId('approval-3')).toBeNull()
  })

  it('shows a third-party crate’s item and both sizes under its vendor', async () => {
    get.mockResolvedValue(data({ thirdParty: [group] }))
    const { findByTestId } = render(<ApprovalsTab orderNum={1234} />)
    const v = within(await findByTestId('vendor-55'))
    for (const text of [
      'Custom Movers',
      'Origin 12/28/26',
      'Crating',
      'Glass Top',
      'Dining · Slat',
      'Item 40 x 30 x 5 in',
      'Crate 43 x 33 x 8 in',
    ]) {
      expect(v.getByText(text)).toBeTruthy()
    }
  })

  it('says when a vendor is missing or it is only a quote', async () => {
    get.mockResolvedValue(
      data({ thirdParty: [{ ...group, orderId: null, vendorName: null, isQuote: true }] }),
    )
    const { findByText } = render(<ApprovalsTab orderNum={1234} />)
    expect(await findByText('Vendor not listed (quote only)')).toBeTruthy()
  })

  it('lists other crates with their quantity and no status badge', async () => {
    get.mockResolvedValue(
      data({ otherCrates: [crate({ id: 8, itemSize: null, crateSize: null })] }),
    )
    const { findByTestId } = render(<ApprovalsTab orderNum={1234} />)
    const c = within(await findByTestId('crate-8'))
    expect(c.getByText('Qty 1 · Dining · Slat')).toBeTruthy()
    expect(c.getByText('Size not recorded')).toBeTruthy()
    expect(c.queryByText(/Authorized|Pending/)).toBeNull()
  })

  it('says so when there is nothing', async () => {
    get.mockResolvedValue(data())
    const { findByText } = render(<ApprovalsTab orderNum={1234} />)
    expect(await findByText('No approvals or third-party services on this order.')).toBeTruthy()
  })

  it('shows the error, and Try again loads it', async () => {
    get.mockRejectedValueOnce(new Error('MoveManager can’t be reached'))
    get.mockResolvedValue(data({ accessorials: [line()] }))
    const { findByText } = render(<ApprovalsTab orderNum={1234} />)
    expect(await findByText('MoveManager can’t be reached')).toBeTruthy()
    fireEvent.press(await findByText('Try again'))
    expect(await findByText('Shuttle')).toBeTruthy()
  })
})
