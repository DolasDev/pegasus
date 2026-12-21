import React from 'react'
import { Alert } from 'react-native'
import { render, fireEvent, waitFor } from '@testing-library/react-native'
import { ApiError } from '@pegasus/api-http'
import { TripResponseCard, responseStatusText } from '../TripResponseCard'
import {
  TripResponseService,
  type TripResponse,
  type TripResponseState,
} from '../../../services/tripResponseService'

jest.mock('../../../services/tripResponseService', () => {
  const actual = jest.requireActual('../../../services/tripResponseService')
  let n = 0
  return {
    ...actual,
    newTripResponseKey: () => `key-${++n}-abcdef`,
    TripResponseService: { getState: jest.fn(), respond: jest.fn() },
  }
})
jest.mock('../../../utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }))

const getState = TripResponseService.getState as jest.Mock
const respond = TripResponseService.respond as jest.Mock

const resp = (over: Partial<TripResponse> = {}): TripResponse => ({
  id: 'r1',
  tripId: 100,
  driverId: 42,
  kind: 'accept',
  status: 'pending',
  reason: null,
  decisionNote: null,
  decidedAt: null,
  createdAt: '2026-12-21T15:00:00Z',
  ...over,
})
const open: TripResponseState = { latest: null, canRespond: true, blocker: null }

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
    // Press the confirming button.
    buttons?.[1]?.onPress?.()
  })
})

describe('TripResponseCard', () => {
  it('offers Accept and Decline on an open offer; Accept asks first, then sends', async () => {
    getState.mockResolvedValue(open)
    respond.mockResolvedValue({
      latest: resp(),
      canRespond: false,
      blocker: 'RESPONSE_PENDING',
    })
    const { findByTestId, findByText } = render(<TripResponseCard tripId={100} />)
    fireEvent.press(await findByTestId('trip-response-accept'))
    expect(Alert.alert).toHaveBeenCalled()
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(100, { clientKey: 'key-1-abcdef', action: 'accept' }),
    )
    expect(await findByText(/You accepted this trip. Waiting for your planner/)).toBeTruthy()
  })

  it('sends a Decline with the reason', async () => {
    getState.mockResolvedValue(open)
    respond.mockResolvedValue({
      latest: resp({ kind: 'decline', reason: 'family' }),
      canRespond: false,
      blocker: 'RESPONSE_PENDING',
    })
    const { findByTestId, getByTestId, findByText } = render(<TripResponseCard tripId={100} />)
    fireEvent.press(await findByTestId('trip-response-decline'))
    fireEvent.changeText(getByTestId('trip-response-reason'), 'family')
    fireEvent.press(getByTestId('trip-response-send-decline'))
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(
        100,
        expect.objectContaining({ action: 'decline', reason: 'family' }),
      ),
    )
    expect(await findByText(/You declined this trip/)).toBeTruthy()
    expect(await findByText('Your reason: family')).toBeTruthy()
  })

  it("shows the planner's rejection and note, with no buttons", async () => {
    getState.mockResolvedValue({
      latest: resp({ status: 'rejected', decisionNote: 'giving it to Sam' }),
      canRespond: false,
      blocker: 'ACCEPT_REJECTED',
    })
    const { findByText, queryByTestId } = render(<TripResponseCard tripId={100} />)
    expect(await findByText(/did not approve your acceptance/)).toBeTruthy()
    expect(await findByText('Planner’s note: giving it to Sam')).toBeTruthy()
    expect(queryByTestId('trip-response-accept')).toBeNull()
  })

  it('after a rejected Decline, shows the note and offers the buttons again', async () => {
    getState.mockResolvedValue({
      latest: resp({ kind: 'decline', status: 'rejected', decisionNote: '$200 bonus' }),
      canRespond: true,
      blocker: null,
    })
    const { findByText, getByTestId } = render(<TripResponseCard tripId={100} />)
    expect(await findByText(/kept this trip offered to you/)).toBeTruthy()
    expect(await findByText('Planner’s note: $200 bonus')).toBeTruthy()
    expect(getByTestId('trip-response-accept')).toBeTruthy()
  })

  it('tells the driver to contact dispatch when the planner cannot be reached', async () => {
    getState.mockResolvedValue({ latest: null, canRespond: false, blocker: 'PLANNER_NOT_MAPPED' })
    const { findByText, queryByTestId } = render(<TripResponseCard tripId={100} />)
    expect(await findByText('Contact dispatch to respond to this offer.')).toBeTruthy()
    expect(queryByTestId('trip-response-accept')).toBeNull()
  })

  it('renders nothing on a trip that is not offered to the driver', async () => {
    getState.mockRejectedValue(new ApiError('not yours', 'NOT_YOUR_TRIP', 403))
    const { queryByTestId } = render(<TripResponseCard tripId={100} />)
    await waitFor(() => expect(getState).toHaveBeenCalled())
    await waitFor(() => expect(queryByTestId('trip-response-card')).toBeNull())
  })
})

describe('responseStatusText', () => {
  it('says nothing on an Accepted trip the driver never answered', () => {
    expect(
      responseStatusText({ latest: null, canRespond: false, blocker: 'NOT_OFFERED' }),
    ).toBeNull()
  })
  it('confirms an approved Accept', () => {
    expect(
      responseStatusText({
        latest: resp({ status: 'approved' }),
        canRespond: false,
        blocker: 'NOT_OFFERED',
      }),
    ).toBe('Your planner approved your acceptance.')
  })
})
