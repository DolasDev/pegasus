import React from 'react'
import { FlatList } from 'react-native'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
import { useLocalSearchParams } from 'expo-router'
import { ApiError } from '@pegasus/api-http'
import PayDetailScreen from '../../app/pay-detail'
import { getPayDetail } from '../../src/services/payDetail'

jest.mock('../../src/services/payDetail')

const mock = getPayDetail as jest.Mock

const pendingItem = {
  settlementNumber: 501,
  orderNumber: 7001,
  shipper: 'Alvarez',
  originState: 'TX',
  destinationState: 'OH',
  loadDate: '2026-12-01',
  deliveryDate: '2026-12-04',
  gross: 1000,
  escrow: 100,
  net: 900,
}
const detail = {
  asOf: '2026-12-30T12:00:00Z',
  pending: {
    total: 1350,
    items: [
      pendingItem,
      {
        ...pendingItem,
        settlementNumber: 502,
        orderNumber: 7002,
        shipper: null,
        originState: null,
        destinationState: null,
        loadDate: null,
        deliveryDate: null,
        gross: null,
        escrow: null,
        net: 450,
      },
    ],
  },
  activity: {
    year: 2026,
    month: 12,
    settlementsTotal: 700,
    deductionsTotal: 260,
    settlements: [
      { settlementNumber: 11, date: '2026-12-02', orderNumber: 8001, shipper: 'Baker', gross: 500 },
      { settlementNumber: 12, date: '2026-12-03', orderNumber: 8001, shipper: 'Baker', gross: 200 },
    ],
    deductions: [
      { id: 1, date: '2026-12-05', type: 'advance_payment', orderNumber: null, amount: 200 },
      { id: 2, date: '2026-12-06', type: 'escrow', orderNumber: 8002, amount: 60 },
    ],
  },
}
const onTab = (tab?: string) =>
  (useLocalSearchParams as jest.Mock).mockReturnValue(tab ? { tab } : {})

describe('Pay detail screen', () => {
  beforeEach(() => {
    mock.mockReset()
    mock.mockResolvedValue(detail)
    onTab('pending')
  })

  it('lists pending settlements with gross, escrow and net', async () => {
    const { getByText, getByTestId } = render(<PayDetailScreen />)

    await waitFor(() => expect(getByText('Order 7001')).toBeTruthy())
    expect(getByTestId('section-pending')).toHaveTextContent(/\$1,350\.00/)
    expect(getByText('Alvarez')).toBeTruthy()
    expect(getByText('TX > OH')).toBeTruthy()
    expect(getByText('Load 12/01/26 · Delivery 12/04/26')).toBeTruthy()
    expect(getByText('Gross $1,000.00 · Escrow -$100.00')).toBeTruthy()
    expect(getByText('$900.00')).toBeTruthy()
  })

  it('leaves out what is not recorded, never showing it as $0 or a dash', async () => {
    mock.mockResolvedValue({
      ...detail,
      pending: { total: 450, items: [detail.pending.items[1]] },
    })
    const { getByText, queryByText } = render(<PayDetailScreen />)

    await waitFor(() => expect(getByText('Order 7002')).toBeTruthy())
    expect(queryByText(/\$0\.00|—|Load|Delivery|Gross|Escrow| > /)).toBeNull()
  })

  it('names a settlement with no order number once, not twice', async () => {
    mock.mockResolvedValue({
      ...detail,
      pending: { total: 900, items: [{ ...pendingItem, orderNumber: null }] },
    })
    const { getAllByText } = render(<PayDetailScreen />)
    await waitFor(() => expect(getAllByText('Settlement 501')).toHaveLength(1))
  })

  it("opens on this month's activity, with a subtotal for each section", async () => {
    onTab('activity')
    const { getByText, getByTestId, queryByText } = render(<PayDetailScreen />)

    await waitFor(() => expect(getByText('Order 8001')).toBeTruthy())
    expect(getByText('Dec 2026')).toBeTruthy()
    expect(getByTestId('section-settlements')).toHaveTextContent(/\$700\.00$/)
    expect(getByTestId('section-advances')).toHaveTextContent(/-\$200\.00$/)
    expect(getByTestId('section-other')).toHaveTextContent(/-\$60\.00$/)
    expect(queryByText('Order 7001')).toBeNull()
  })

  it('expands and collapses a group with several entries', async () => {
    onTab('activity')
    const { getByText, queryByText } = render(<PayDetailScreen />)

    await waitFor(() => expect(getByText('Order 8001')).toBeTruthy())
    expect(queryByText('$500.00')).toBeNull()
    fireEvent.press(getByText('Order 8001'))
    expect(getByText('12/02/26')).toBeTruthy()
    expect(getByText('$500.00')).toBeTruthy()
    fireEvent.press(getByText('Order 8001'))
    expect(queryByText('$500.00')).toBeNull()
  })

  it('switches between the two lists without loading again', async () => {
    const { getByText, getByLabelText } = render(<PayDetailScreen />)
    await waitFor(() => expect(getByText('Order 7001')).toBeTruthy())
    fireEvent.press(getByLabelText('This month'))
    expect(getByText('Order 8001')).toBeTruthy()
    expect(mock).toHaveBeenCalledTimes(1)
  })

  it('copes with the busiest month: 270 deductions, collapsed until asked for', async () => {
    onTab('activity')
    const deductions = Array.from({ length: 270 }, (_, i) => ({
      id: i,
      date: '2026-12-05',
      type: 'tolls',
      orderNumber: null,
      amount: 0.07,
    }))
    mock.mockResolvedValue({
      ...detail,
      activity: { ...detail.activity, settlements: [], deductions },
    })
    const { getByText, getByTestId, UNSAFE_getByType } = render(<PayDetailScreen />)

    await waitFor(() => expect(getByText('270 entries')).toBeTruthy())
    expect(getByTestId('section-other')).toHaveTextContent(/-\$18\.90$/)
    expect(UNSAFE_getByType(FlatList).props.data).toHaveLength(2)
    fireEvent.press(getByText('Tolls'))
    expect(UNSAFE_getByType(FlatList).props.data).toHaveLength(272)
  })

  it('says when a list is empty', async () => {
    mock.mockResolvedValue({
      ...detail,
      pending: { total: 0, items: [] },
      activity: { ...detail.activity, settlements: [], deductions: [] },
    })
    const { getByText, getByLabelText } = render(<PayDetailScreen />)
    await waitFor(() => expect(getByText('No settlements are awaiting payout.')).toBeTruthy())
    fireEvent.press(getByLabelText('This month'))
    expect(getByText('Nothing has been posted in Dec 2026 yet.')).toBeTruthy()
  })

  it("shows the API's reason when the site can't answer, and Retry reloads", async () => {
    mock.mockRejectedValueOnce(
      new ApiError("Your office's MoveManager can't be reached", 'PAY_DETAIL_NOT_AVAILABLE', 503),
    )
    const { getByText } = render(<PayDetailScreen />)

    await waitFor(() =>
      expect(getByText("Your office's MoveManager can't be reached")).toBeTruthy(),
    )
    fireEvent.press(getByText('Retry'))
    await waitFor(() => expect(getByText('Order 7001')).toBeTruthy())
  })

  it('shows a plain message for a network failure, not the raw error', async () => {
    mock.mockRejectedValueOnce(new Error('ECONNRESET'))
    const { getByText, queryByText } = render(<PayDetailScreen />)
    await waitFor(() => expect(getByText("We couldn't load your pay detail.")).toBeTruthy())
    expect(queryByText(/ECONNRESET/)).toBeNull()
  })

  it('offers no Retry when the company has turned it off since', async () => {
    mock.mockRejectedValueOnce(
      new ApiError('Pay detail is turned off for your company.', 'DRIVER_PAY_DETAIL_DISABLED', 403),
    )
    const { getByText, queryByText } = render(<PayDetailScreen />)
    await waitFor(() =>
      expect(getByText('Pay detail is turned off for your company.')).toBeTruthy(),
    )
    expect(queryByText('Retry')).toBeNull()
  })

  it('replaces the list with the error when a refresh fails: no stale figures', async () => {
    const { getByText, queryByText, UNSAFE_getByType } = render(<PayDetailScreen />)
    await waitFor(() => expect(getByText('Order 7001')).toBeTruthy())
    mock.mockRejectedValueOnce(new Error('boom'))
    await act(async () => {
      UNSAFE_getByType(FlatList).props.refreshControl.props.onRefresh()
    })
    expect(getByText("We couldn't load your pay detail.")).toBeTruthy()
    expect(queryByText('Order 7001')).toBeNull()
  })

  it('shows a loading state first', () => {
    mock.mockImplementation(() => new Promise<never>(() => {}))
    const { getByText } = render(<PayDetailScreen />)
    expect(getByText('Loading pay detail…')).toBeTruthy()
  })
})
