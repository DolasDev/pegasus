import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import type { TripResponseRow } from '@/features/driver-planning/utils/api'
import { TripResponseBanner } from '../TripResponseBanner'

const api = vi.hoisted(() => ({
  fetchTripResponses: vi.fn(),
  approveTripResponse: vi.fn(),
  rejectTripResponse: vi.fn(),
}))
vi.mock('@/features/driver-planning/utils/api', () => ({ API: api }))

function row(over: Partial<TripResponseRow> = {}): TripResponseRow {
  return {
    id: 'r1',
    tripId: 7,
    driverId: 42,
    kind: 'accept',
    status: 'pending',
    reason: null,
    decisionNote: null,
    decidedAt: null,
    createdAt: '2026-12-21T15:00:00Z',
    canDecide: true,
    ...over,
  }
}

const onDecided = vi.fn()
const renderBanner = (driverId: number | null = 42, statusId = 2) =>
  render(
    <TripResponseBanner
      tripId={7}
      driverId={driverId}
      driverName="Sam Driver"
      statusId={statusId}
      onDecided={onDecided}
    />,
  )

beforeEach(() => {
  vi.clearAllMocks()
  api.approveTripResponse.mockResolvedValue(row({ status: 'approved' }))
  api.rejectTripResponse.mockResolvedValue(row({ status: 'rejected' }))
})

describe('TripResponseBanner', () => {
  it('shows nothing when no driver has responded', async () => {
    api.fetchTripResponses.mockResolvedValue([])
    const { container } = renderBanner()
    await waitFor(() => expect(api.fetchTripResponses).toHaveBeenCalledWith(7))
    expect(container).toBeEmptyDOMElement()
  })

  it('shows nothing for a response from a driver no longer on the trip', async () => {
    api.fetchTripResponses.mockResolvedValue([row({ driverId: 99 })])
    const { container } = renderBanner()
    await waitFor(() => expect(api.fetchTripResponses).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })

  it('hides a pending response once the trip is no longer Offered', async () => {
    api.fetchTripResponses.mockResolvedValue([row()])
    const { container } = renderBanner(42, 3)
    await waitFor(() => expect(api.fetchTripResponses).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })

  it('lets the planner approve a pending Accept with a note, then reloads the trip', async () => {
    api.fetchTripResponses.mockResolvedValue([row({ reason: 'ready Monday' })])
    renderBanner()
    expect(await screen.findByText(/Sam Driver accepted this trip/)).toBeInTheDocument()
    expect(screen.getByText(/ready Monday/)).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText(/Note to the driver/), {
      target: { value: ' thanks ' },
    })
    api.fetchTripResponses.mockResolvedValue([row({ status: 'approved' })])
    fireEvent.click(screen.getByText('Approve acceptance'))
    await waitFor(() => expect(api.approveTripResponse).toHaveBeenCalledWith('r1', 'thanks'))
    await waitFor(() => expect(onDecided).toHaveBeenCalled())
  })

  it('lets the planner reject a Decline to keep the trip offered', async () => {
    api.fetchTripResponses.mockResolvedValue([row({ kind: 'decline' })])
    renderBanner()
    fireEvent.click(await screen.findByText('Reject decline (keep offered)'))
    await waitFor(() => expect(api.rejectTripResponse).toHaveBeenCalledWith('r1', undefined))
  })

  it('is read-only for anyone but the planner', async () => {
    api.fetchTripResponses.mockResolvedValue([row({ canDecide: false })])
    renderBanner()
    expect(await screen.findByText(/Waiting for the trip/)).toBeInTheDocument()
    expect(screen.queryByText('Approve acceptance')).not.toBeInTheDocument()
  })

  it('shows the API error when the answer is refused', async () => {
    api.fetchTripResponses.mockResolvedValue([row()])
    api.approveTripResponse.mockRejectedValue(
      new Error('The trip changed since the driver answered'),
    )
    renderBanner()
    fireEvent.click(await screen.findByText('Approve acceptance'))
    expect(await screen.findByText(/The trip changed/)).toBeInTheDocument()
    expect(onDecided).not.toHaveBeenCalled()
  })

  it('after an approved Decline, cues the planner to reassign', async () => {
    api.fetchTripResponses.mockResolvedValue([row({ kind: 'decline', status: 'approved' })])
    renderBanner()
    expect(await screen.findByText(/Reassign the trip/)).toBeInTheDocument()
  })
})
