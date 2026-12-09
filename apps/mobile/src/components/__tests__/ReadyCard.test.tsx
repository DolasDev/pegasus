import React from 'react'
import { render, fireEvent, waitFor } from '@testing-library/react-native'
import { ReadyCard } from '../ReadyCard'
import { getDriverReady, reportDriverReady, withdrawDriverReady } from '../../services/driverReady'
import { todayDateOnly, shiftDateOnly, formatEtaDate } from '../../utils/driver-eta'
import type { DriverReadyView } from '../../types'

jest.mock('../../services/driverReady')
jest.mock('../../utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }))
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}))

const getMock = getDriverReady as jest.Mock
const reportMock = reportDriverReady as jest.Mock
const withdrawMock = withdrawDriverReady as jest.Mock

const TODAY = todayDateOnly()
const IN_3 = shiftDateOnly(TODAY, 3)

function view(over: Partial<DriverReadyView> = {}): DriverReadyView {
  return {
    kind: 'estimated',
    date: IN_3,
    state: 'TX',
    city: 'Houston',
    driverReport: null,
    canSubmit: true,
    ...over,
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  getMock.mockResolvedValue(view())
})

describe('ReadyCard', () => {
  it("shows the board's ready date, place and where it came from", async () => {
    const { getByText } = render(<ReadyCard refreshKey={0} />)
    await waitFor(() => expect(getByText(formatEtaDate(IN_3))).toBeTruthy())
    expect(getByText('READY FOR NEXT LOAD')).toBeTruthy()
    expect(getByText('Houston, TX')).toBeTruthy()
    expect(getByText("From your trip's last stop")).toBeTruthy()
  })

  it('offers Update only when the company allows it', async () => {
    getMock.mockResolvedValue(view({ canSubmit: false }))
    const { getByText, queryByText } = render(<ReadyCard refreshKey={0} />)
    await waitFor(() => expect(getByText('Houston, TX')).toBeTruthy())
    expect(queryByText('Update')).toBeNull()
  })

  it("says so when dispatch's date is hiding the driver's update", async () => {
    getMock.mockResolvedValue(
      view({
        kind: 'confirmed',
        date: IN_3,
        state: 'GA',
        city: 'Atlanta',
        driverReport: { date: '2026-12-18', state: 'FL', city: 'Miami', reportedAt: null },
      }),
    )
    const { getByText } = render(<ReadyCard refreshKey={0} />)
    await waitFor(() => expect(getByText('Set by dispatch')).toBeTruthy())
    expect(getByText(/Your update \(Fri, Dec 18, 2026 · Miami, FL\) was sent/)).toBeTruthy()
  })

  it('renders nothing when there is nothing to show (old API, unlinked login)', async () => {
    getMock.mockResolvedValue(null)
    const { toJSON } = render(<ReadyCard refreshKey={0} />)
    await waitFor(() => expect(getMock).toHaveBeenCalled())
    expect(toJSON()).toBeNull()
  })

  it('shows a quiet error line when the read fails', async () => {
    getMock.mockRejectedValue(new Error('boom'))
    const { getByText } = render(<ReadyCard refreshKey={0} />)
    await waitFor(() =>
      expect(getByText("Couldn't load your ready date. Pull down to refresh.")).toBeTruthy(),
    )
  })

  it('reloads when the dashboard refreshes', async () => {
    const { rerender } = render(<ReadyCard refreshKey={0} />)
    await waitFor(() => expect(getMock).toHaveBeenCalledTimes(1))
    rerender(<ReadyCard refreshKey={1} />)
    await waitFor(() => expect(getMock).toHaveBeenCalledTimes(2))
  })

  it('sends an update prefilled from what is shown, then shows the new answer', async () => {
    reportMock.mockResolvedValue(
      view({
        kind: 'driver',
        date: shiftDateOnly(IN_3, 1),
        state: 'FL',
        city: 'Miami',
        driverReport: {
          date: shiftDateOnly(IN_3, 1),
          state: 'FL',
          city: 'Miami',
          reportedAt: null,
        },
      }),
    )
    const { getByText, getByLabelText, getByTestId } = render(<ReadyCard refreshKey={0} />)
    await waitFor(() => expect(getByText('Update')).toBeTruthy())
    fireEvent.press(getByText('Update'))

    expect(getByTestId('ready-date').props.children).toBe(formatEtaDate(IN_3))
    fireEvent.press(getByLabelText('Next day'))
    fireEvent.changeText(getByLabelText('City'), 'Miami')
    fireEvent.changeText(getByLabelText('State'), 'fl')
    fireEvent.press(getByText('Send'))

    await waitFor(() =>
      expect(reportMock).toHaveBeenCalledWith({
        date: shiftDateOnly(IN_3, 1),
        city: 'Miami',
        state: 'fl',
      }),
    )
    await waitFor(() => expect(getByText('Miami, FL')).toBeTruthy())
    expect(getByText('Your update')).toBeTruthy()
  })

  it('never offers a day before today', async () => {
    getMock.mockResolvedValue(view({ kind: 'actual', date: shiftDateOnly(TODAY, -3) }))
    const { getByText, getByLabelText, getByTestId } = render(<ReadyCard refreshKey={0} />)
    await waitFor(() => expect(getByText('Update')).toBeTruthy())
    fireEvent.press(getByText('Update'))
    expect(getByTestId('ready-date').props.children).toBe(formatEtaDate(TODAY))
    fireEvent.press(getByLabelText('Previous day'))
    expect(getByTestId('ready-date').props.children).toBe(formatEtaDate(TODAY))
  })

  it('checks the form before sending', async () => {
    const { getByText, getByLabelText } = render(<ReadyCard refreshKey={0} />)
    await waitFor(() => expect(getByText('Update')).toBeTruthy())
    fireEvent.press(getByText('Update'))
    fireEvent.changeText(getByLabelText('State'), 'Texas')
    fireEvent.press(getByText('Send'))
    expect(getByText('Enter the 2-letter state, like TX.')).toBeTruthy()
    expect(reportMock).not.toHaveBeenCalled()
  })

  it('shows the API error and keeps the sheet open when sending fails', async () => {
    reportMock.mockRejectedValue(new Error('Reporting your ready date is turned off'))
    const { getByText } = render(<ReadyCard refreshKey={0} />)
    await waitFor(() => expect(getByText('Update')).toBeTruthy())
    fireEvent.press(getByText('Update'))
    fireEvent.press(getByText('Send'))
    await waitFor(() => expect(getByText('Reporting your ready date is turned off')).toBeTruthy())
    expect(getByText('Send')).toBeTruthy()
  })

  it('can withdraw an update that was sent', async () => {
    getMock.mockResolvedValue(
      view({
        kind: 'driver',
        driverReport: { date: IN_3, state: 'TX', city: 'Houston', reportedAt: null },
      }),
    )
    withdrawMock.mockResolvedValue(view())
    const { getByText } = render(<ReadyCard refreshKey={0} />)
    await waitFor(() => expect(getByText('Update')).toBeTruthy())
    fireEvent.press(getByText('Update'))
    fireEvent.press(getByText('Withdraw my update'))
    await waitFor(() => expect(withdrawMock).toHaveBeenCalled())
    await waitFor(() => expect(getByText("From your trip's last stop")).toBeTruthy())
  })
})
