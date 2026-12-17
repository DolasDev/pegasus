import React from 'react'
import { fireEvent, render } from '@testing-library/react-native'
import TripsScreen from '../../../app/(drawer)/trips'

// useTrips is the only real dependency of the driver-mapping states we assert.
const mockUseTrips = jest.fn()
jest.mock('../../../src/context/TripsContext', () => ({
  useTrips: () => mockUseTrips(),
}))

// A stub card that shows the trip id, so tests assert what the filtered list shows.
jest.mock('../../../src/components/TripCard', () => {
  const { Text } = jest.requireActual('react-native')
  return { TripCard: ({ trip }: { trip: { id: number } }) => <Text>{`trip-${trip.id}`}</Text> }
})

const base = {
  trips: [],
  loading: false,
  mappingResolved: true,
  mappingFailed: false,
  driverId: null as number | null,
  offeredCount: 0,
  error: null as string | null,
  refresh: jest.fn(),
}

describe('TripsScreen driver-mapping states', () => {
  it('shows an error state — not "No driver linked" — when the mapping lookup failed', () => {
    // Regression: a thrown /me/driver request used to be masked as "No driver linked".
    mockUseTrips.mockReturnValue({ ...base, driverId: null, error: 'Network request failed' })
    const { getByText, queryByText } = render(<TripsScreen />)
    expect(getByText('Couldn’t load your driver')).toBeTruthy()
    expect(getByText('Network request failed')).toBeTruthy()
    expect(queryByText('No driver linked')).toBeNull()
  })

  it('shows "No driver linked" only when resolved with no driver and no error', () => {
    mockUseTrips.mockReturnValue({ ...base, driverId: null, error: null })
    const { getByText, queryByText } = render(<TripsScreen />)
    expect(getByText('No driver linked')).toBeTruthy()
    expect(queryByText('Couldn’t load your driver')).toBeNull()
  })

  it('shows the loading state — not an empty state — while a load is in flight', () => {
    // Regression: Retry routed through the pull-to-refresh path, which skipped
    // the spinner, so the in-flight retry rendered whichever empty state matched
    // the stale data — refresh() clears `error` but not `driverId`, so retrying
    // an error flashed the "No driver linked" onboarding copy.
    mockUseTrips.mockReturnValue({ ...base, loading: true, driverId: null, error: null })
    const { getByText, queryByText } = render(<TripsScreen />)
    expect(getByText('Loading your trips…')).toBeTruthy()
    expect(queryByText('No driver linked')).toBeNull()
    expect(queryByText('Couldn’t load your driver')).toBeNull()
  })

  it('pressing Retry shows the spinner, never the "No driver linked" copy', () => {
    // The reported sequence: error → tap Retry → "No driver linked" flashes →
    // trips appear. Retry used to route through the pull-to-refresh handler,
    // which set isRefreshing and so suppressed the spinner for the whole
    // in-flight request.
    const refresh = jest.fn().mockReturnValue(new Promise(() => {})) // stays in flight
    mockUseTrips.mockReturnValue({
      ...base,
      driverId: null,
      error: 'Network request failed',
      refresh,
    })
    const { getByText, queryByText, rerender } = render(<TripsScreen />)

    fireEvent.press(getByText('Retry'))
    expect(refresh).toHaveBeenCalledTimes(1)

    // The load is now in flight: the context re-renders with the error cleared
    // but driverId still null.
    mockUseTrips.mockReturnValue({ ...base, loading: true, driverId: null, error: null, refresh })
    rerender(<TripsScreen />)

    expect(getByText('Loading your trips…')).toBeTruthy()
    expect(queryByText('No driver linked')).toBeNull()
  })
})

describe('TripsScreen default status filter', () => {
  const trip = (id: number, status: string) => ({ id, status_status: status })
  const withTrips = (trips: Array<{ id: number; status_status: string }>) =>
    mockUseTrips.mockReturnValue({ ...base, driverId: 42, trips })

  it('opens on In-Progress when there is one', () => {
    withTrips([trip(1, 'Offered'), trip(2, 'In-Progress'), trip(3, 'Accepted')])
    const { getByText, queryByText } = render(<TripsScreen />)
    expect(getByText('trip-2')).toBeTruthy()
    expect(queryByText('trip-1')).toBeNull()
    expect(queryByText('trip-3')).toBeNull()
  })

  it('falls through to Accepted, then Offered, then Finalized, then All', () => {
    withTrips([trip(1, 'Offered'), trip(3, 'Accepted'), trip(4, 'Finalized')])
    const { getByText, queryByText, rerender } = render(<TripsScreen />)
    expect(getByText('trip-3')).toBeTruthy()
    expect(queryByText('trip-1')).toBeNull()

    withTrips([trip(1, 'Offered'), trip(4, 'Finalized')])
    rerender(<TripsScreen />)
    expect(getByText('trip-1')).toBeTruthy()
    expect(queryByText('trip-4')).toBeNull()

    withTrips([trip(4, 'Finalized'), trip(5, 'Rejected')])
    rerender(<TripsScreen />)
    expect(getByText('trip-4')).toBeTruthy()
    expect(queryByText('trip-5')).toBeNull()

    withTrips([trip(5, 'Rejected'), trip(6, 'Other')])
    rerender(<TripsScreen />)
    expect(getByText('trip-5')).toBeTruthy()
    expect(getByText('trip-6')).toBeTruthy()
  })

  it('a tapped chip sticks, and falls back to the default once its status is gone', () => {
    withTrips([trip(1, 'Offered'), trip(2, 'In-Progress')])
    const { getByText, queryByText, rerender } = render(<TripsScreen />)
    fireEvent.press(getByText('All'))
    expect(getByText('trip-1')).toBeTruthy()
    expect(getByText('trip-2')).toBeTruthy()

    fireEvent.press(getByText('Offered (1)'))
    expect(queryByText('trip-2')).toBeNull()

    withTrips([trip(2, 'In-Progress')])
    rerender(<TripsScreen />)
    expect(getByText('trip-2')).toBeTruthy()
  })
})
