import React from 'react'
import { ScrollView } from 'react-native'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
import { useFocusEffect, useRouter } from 'expo-router'
import AccountScreen from '../../../app/(drawer)/account'
import { getDriverMetrics } from '../../../src/services/driverMetrics'

jest.mock('../../../src/services/driverMetrics')
jest.mock('../../../src/utils/logger')
let mockPayDetailEnabled = false
jest.mock('../../../src/context/TripsContext', () => ({
  useTrips: () => ({ driverPayDetailEnabled: mockPayDetailEnabled }),
}))

const metrics = {
  driverId: 4766,
  asOf: '2026-12-01T12:00:00Z',
  weekStart: '2026-11-30T06:00:00Z',
  trips: null,
  financials: {
    runningBalance: 1234.56,
    escrowHeld: 800,
    monthEnd: { year: 2026, month: 11, balance: 1100 },
    pendingSettlement: { total: 500, count: 2 },
  },
  unavailable: [],
}
// What a site with the update adds: 400 + 1500 - 500.25 - 165.19 = 1234.56.
const detailed = {
  ...metrics,
  financials: {
    ...metrics.financials,
    balanceBreakdown: {
      opening: 400,
      settlements: 1500,
      advancesAndPayments: 500.25,
      otherDeductions: 165.19,
    },
  },
}
const withBreakdown = (over: Partial<typeof detailed.financials.balanceBreakdown>) => ({
  ...detailed,
  financials: {
    ...detailed.financials,
    balanceBreakdown: { ...detailed.financials.balanceBreakdown, ...over },
  },
})
const NOTE = 'Pending settlements may already be included in your current balance.'

const ok = (m: unknown) => ({ status: 'ok', metrics: m })
const mock = getDriverMetrics as jest.Mock

describe('Account screen', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockPayDetailEnabled = false
    mock.mockResolvedValue(ok(metrics))
  })

  it('shows the current and pending balances and the overlap note', async () => {
    const { getByText } = render(<AccountScreen />)

    await waitFor(() => expect(getByText('Current Balance')).toBeTruthy())
    expect(getByText('$1,234.56')).toBeTruthy()
    expect(getByText('Pending Balance')).toBeTruthy()
    expect(getByText('$500.00')).toBeTruthy()
    expect(getByText('2 awaiting payout')).toBeTruthy()
    expect(getByText(NOTE)).toBeTruthy()
  })

  it('never adds the two balances together, and has no payment-request placeholder', async () => {
    const { getByText, queryByText } = render(<AccountScreen />)

    await waitFor(() => expect(getByText('Current Balance')).toBeTruthy())
    expect(queryByText('$1,734.56')).toBeNull()
    expect(queryByText(/request payment/i)).toBeNull()
    expect(queryByText(/coming soon/i)).toBeNull()
  })

  it('shows zero and negative balances as amounts, not as unavailable', async () => {
    mock.mockResolvedValue(
      ok({
        ...metrics,
        financials: {
          ...metrics.financials,
          runningBalance: -50,
          pendingSettlement: { total: 0, count: 0 },
        },
      }),
    )
    const { getByText, queryByText } = render(<AccountScreen />)

    await waitFor(() => expect(getByText('-$50.00')).toBeTruthy())
    expect(getByText('$0.00')).toBeTruthy()
    expect(getByText('0 awaiting payout')).toBeTruthy()
    expect(queryByText('Unavailable')).toBeNull()
  })

  it('shows dashes and Unavailable, without the note, when financials is null', async () => {
    mock.mockResolvedValue(ok({ ...metrics, financials: null }))
    const { getByText, getAllByText, queryByText } = render(<AccountScreen />)

    await waitFor(() => expect(getByText('Current Balance')).toBeTruthy())
    expect(getAllByText('—')).toHaveLength(2)
    expect(getAllByText('Unavailable')).toHaveLength(2)
    expect(queryByText(NOTE)).toBeNull()
  })

  it('keeps the pending balance when only the running balance is null', async () => {
    mock.mockResolvedValue(
      ok({ ...metrics, financials: { ...metrics.financials, runningBalance: null } }),
    )
    const { getByText, getAllByText } = render(<AccountScreen />)

    await waitFor(() => expect(getByText('$500.00')).toBeTruthy())
    expect(getAllByText('—')).toHaveLength(1)
    expect(getAllByText('Unavailable')).toHaveLength(1)
  })

  it('breaks the current balance down, with deductions shown as minus', async () => {
    mock.mockResolvedValue(ok(detailed))
    const { getByText, getByTestId } = render(<AccountScreen />)

    await waitFor(() => expect(getByText('Opening balance')).toBeTruthy())
    expect(getByTestId('breakdown-opening')).toHaveTextContent('Opening balance$400.00')
    expect(getByTestId('breakdown-settlements')).toHaveTextContent(
      'Settlements this month$1,500.00',
    )
    expect(getByTestId('breakdown-advances')).toHaveTextContent('Advances & payments-$500.25')
    expect(getByTestId('breakdown-other')).toHaveTextContent('Other deductions-$165.19')
  })

  it('keeps the sign of a reversal, and shows a zero line without a minus', async () => {
    mock.mockResolvedValue(
      ok(withBreakdown({ opening: -20, advancesAndPayments: 0, otherDeductions: -30 })),
    )
    const { getByTestId } = render(<AccountScreen />)

    await waitFor(() => expect(getByTestId('breakdown-opening')).toHaveTextContent(/-\$20\.00$/))
    expect(getByTestId('breakdown-advances')).toHaveTextContent('Advances & payments$0.00')
    expect(getByTestId('breakdown-other')).toHaveTextContent('Other deductions$30.00')
  })

  it.each([
    ['an older site, which omits it', metrics],
    [
      'no row for this month',
      { ...metrics, financials: { ...metrics.financials, balanceBreakdown: null } },
    ],
  ])('shows the balances without a breakdown: %s', async (_why, payload) => {
    mock.mockResolvedValue(ok(payload))
    const { getByText, queryByText } = render(<AccountScreen />)

    await waitFor(() => expect(getByText('$1,234.56')).toBeTruthy())
    expect(queryByText('Opening balance')).toBeNull()
    expect(queryByText('Other deductions')).toBeNull()
  })

  it('shows escrow and the last month-end', async () => {
    const { getByText } = render(<AccountScreen />)

    await waitFor(() => expect(getByText('Escrow Held')).toBeTruthy())
    expect(getByText('$800.00')).toBeTruthy()
    expect(
      getByText("This month's escrow is already taken out of your current balance."),
    ).toBeTruthy()
    expect(getByText('Last Month-End (Nov 2026)')).toBeTruthy()
    expect(getByText('$1,100.00')).toBeTruthy()
  })

  it('leaves out escrow and month-end when there are none, never showing $0', async () => {
    mock.mockResolvedValue(
      ok({ ...metrics, financials: { ...metrics.financials, escrowHeld: null, monthEnd: null } }),
    )
    const { getByText, queryByText } = render(<AccountScreen />)

    await waitFor(() => expect(getByText('$1,234.56')).toBeTruthy())
    expect(queryByText('Escrow Held')).toBeNull()
    expect(queryByText(/Month-End/)).toBeNull()
    expect(queryByText('$0.00')).toBeNull()
  })

  it('has no pay detail links while the company has it off', async () => {
    const { getByText, queryByText } = render(<AccountScreen />)
    await waitFor(() => expect(getByText('$1,234.56')).toBeTruthy())
    expect(queryByText(/^See /)).toBeNull()
  })

  it('links each balance to its own list when the company has it on', async () => {
    mockPayDetailEnabled = true
    const push = jest.fn()
    ;(useRouter as jest.Mock).mockReturnValue({ push })
    const { getByText } = render(<AccountScreen />)

    await waitFor(() => expect(getByText("See this month's activity")).toBeTruthy())
    fireEvent.press(getByText("See this month's activity"))
    expect(push).toHaveBeenLastCalledWith({ pathname: '/pay-detail', params: { tab: 'activity' } })
    fireEvent.press(getByText('See pending settlements'))
    expect(push).toHaveBeenLastCalledWith({ pathname: '/pay-detail', params: { tab: 'pending' } })
  })

  it('has no links when the figures are unavailable', async () => {
    mockPayDetailEnabled = true
    mock.mockResolvedValue(ok({ ...metrics, financials: null }))
    const { getByText, queryByText } = render(<AccountScreen />)
    await waitFor(() => expect(getByText('Current Balance')).toBeTruthy())
    expect(queryByText(/^See /)).toBeNull()
  })

  it('shows the not-linked message', async () => {
    mock.mockResolvedValue({ status: 'not_linked' })
    const { getByText } = render(<AccountScreen />)

    await waitFor(() =>
      expect(
        getByText("Your account isn't linked to a driver yet — ask your dispatcher."),
      ).toBeTruthy(),
    )
  })

  it('shows an error with Retry, and retry reloads', async () => {
    mock.mockRejectedValueOnce(new Error('boom'))
    const { getByText } = render(<AccountScreen />)

    await waitFor(() => expect(getByText("We couldn't load your account.")).toBeTruthy())
    fireEvent.press(getByText('Retry'))
    await waitFor(() => expect(getByText('$1,234.56')).toBeTruthy())
    expect(mock).toHaveBeenCalledTimes(2)
  })

  it('replaces the balances with an error when a refresh fails', async () => {
    const { getByText, queryByText, UNSAFE_getByType } = render(<AccountScreen />)
    await waitFor(() => expect(getByText('$1,234.56')).toBeTruthy())

    mock.mockRejectedValueOnce(new Error('boom'))
    await act(async () => {
      UNSAFE_getByType(ScrollView).props.refreshControl.props.onRefresh()
    })
    expect(getByText("We couldn't load your account.")).toBeTruthy()
    expect(queryByText('$1,234.56')).toBeNull()
  })

  it('pull to refresh reloads the balances', async () => {
    const { getByText, UNSAFE_getByType } = render(<AccountScreen />)
    await waitFor(() => expect(getByText('$1,234.56')).toBeTruthy())

    mock.mockResolvedValue(
      ok({ ...metrics, financials: { ...metrics.financials, runningBalance: 99 } }),
    )
    await act(async () => {
      UNSAFE_getByType(ScrollView).props.refreshControl.props.onRefresh()
    })
    expect(getByText('$99.00')).toBeTruthy()
  })

  it('reloads each time the screen gains focus', async () => {
    const { getByText } = render(<AccountScreen />)
    await waitFor(() => expect(getByText('$1,234.56')).toBeTruthy())
    expect(mock).toHaveBeenCalledTimes(1)

    const onFocus = (useFocusEffect as jest.Mock).mock.lastCall?.[0] as () => void
    await act(async () => onFocus())
    expect(mock).toHaveBeenCalledTimes(2)
  })

  it('shows a loading state initially', () => {
    // Never settles: a real timer here would outlive the test (see Dashboard test).
    mock.mockImplementation(() => new Promise<never>(() => {}))
    const { getByText } = render(<AccountScreen />)
    expect(getByText('Loading account…')).toBeTruthy()
  })
})
