import React from 'react'
import { Alert } from 'react-native'
import { fireEvent, render, waitFor } from '@testing-library/react-native'
import { ApiError } from '@pegasus/api-http'
import ItineraryScreen from '../../../app/(drawer)/itinerary'
import type { ItineraryItem } from '../../../src/types/itinerary'

const mockGet = jest.fn()
const mockSetDone = jest.fn()
const mockSetEta = jest.fn()
const mockSetArrived = jest.fn()
jest.mock('../../../src/services/itineraryService', () => ({
  ItineraryService: {
    getMyItinerary: (...args: unknown[]) => mockGet(...args),
    setDone: (...args: unknown[]) => mockSetDone(...args),
    setEta: (...args: unknown[]) => mockSetEta(...args),
    setArrived: (...args: unknown[]) => mockSetArrived(...args),
  },
}))

const mockPush = jest.fn()
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }))

let mockDriverEtaEnabled = true
jest.mock('../../../src/context/TripsContext', () => ({
  useTrips: () => ({ driverEtaEnabled: mockDriverEtaEnabled }),
}))

const HOME = { street: '1 Elm St', unit: null, city: 'Austin', state: 'TX', zip: '78701' }

function item(partial: Partial<ItineraryItem>): ItineraryItem {
  return {
    key: 'k',
    source: { kind: 'longhaul-activity', activityId: 1 },
    orderNum: 100,
    shipperName: 'Smith',
    actCode: 'PACK',
    actName: 'Pack',
    known: true,
    kind: 'act',
    side: 'origin',
    place: HOME,
    placeNote: null,
    day: '2026-10-27',
    plannedStart: '2026-10-27',
    plannedEnd: null,
    estimated: null,
    actual: null,
    arrivalWindow: null,
    committed: false,
    confirmed: false,
    sequence: 1,
    tripId: null,
    tripStatus: null,
    drivers: { longhaul: [], local: [] },
    assertion: null,
    ...partial,
  }
}

function ok(items: ItineraryItem[], failedSources: string[] = []) {
  return { items, meta: { count: items.length, from: 'x', to: 'y', failedSources } }
}

beforeEach(() => {
  mockGet.mockReset()
  mockPush.mockReset()
  mockSetDone.mockReset()
  mockSetEta.mockReset()
  mockSetArrived.mockReset()
  mockDriverEtaEnabled = true
  jest.useFakeTimers({ now: new Date(2026, 9, 27, 9, 0), doNotFake: ['nextTick', 'setImmediate'] })
})
afterEach(() => jest.useRealTimers())

describe('ItineraryScreen', () => {
  it('asks for a week from today and lists acts under their stop', async () => {
    mockGet.mockResolvedValue(
      ok([
        item({ key: 'a', actName: 'Pack', tripId: 55, tripStatus: 'Accepted' }),
        item({
          key: 'b',
          actName: 'Load',
          source: { kind: 'local-job-token', jobId: 9, token: 'LOAD' },
        }),
      ]),
    )
    const { findByText, getByText } = render(<ItineraryScreen />)

    expect(await findByText('Pack')).toBeTruthy()
    expect(mockGet).toHaveBeenCalledWith('2026-10-27', '2026-11-02')
    expect(getByText('Tue Oct 27 · Today')).toBeTruthy()
    expect(getByText('1 Elm St')).toBeTruthy()
    expect(getByText('Load')).toBeTruthy()
    expect(getByText('Local')).toBeTruthy()
    expect(getByText('Trip 55')).toBeTruthy()
  })

  it('tags an order-assigned act and opens its shipment', async () => {
    mockGet.mockResolvedValue(
      ok([
        item({
          key: 'order-assigned:300:RDEL',
          actName: 'Del',
          orderNum: 300,
          source: { kind: 'order-assigned', orderNum: 300, actCode: 'RDEL' },
        }),
      ]),
    )
    const { findByText, getByText } = render(<ItineraryScreen />)

    fireEvent.press(await findByText('Del'))
    expect(getByText('Order')).toBeTruthy()
    expect(mockPush).toHaveBeenLastCalledWith('/shipment/300')
  })

  it('opens the shipment for a trip act and a local job alike, and the trip from its chip', async () => {
    mockGet.mockResolvedValue(
      ok([
        item({ key: 'a', actName: 'Pack', orderNum: 100, tripId: 55 }),
        item({
          key: 'b',
          actName: 'Load',
          orderNum: 200,
          source: { kind: 'local-job-token', jobId: 9, token: 'LOAD' },
        }),
      ]),
    )
    const { findByText, getByText } = render(<ItineraryScreen />)

    fireEvent.press(await findByText('Pack'))
    expect(mockPush).toHaveBeenCalledWith('/shipment/100')

    fireEvent.press(getByText('Trip 55'))
    expect(mockPush).toHaveBeenCalledWith('/trip/55')

    fireEvent.press(getByText('Load'))
    expect(mockPush).toHaveBeenLastCalledWith('/shipment/200')
  })

  it('pages to the next week', async () => {
    mockGet.mockResolvedValue(ok([]))
    const { findByText, getByLabelText } = render(<ItineraryScreen />)
    await findByText('Nothing scheduled')

    fireEvent.press(getByLabelText('Next week'))

    await waitFor(() => expect(mockGet).toHaveBeenLastCalledWith('2026-11-03', '2026-11-09'))
  })

  it('never lands a superseded week under the page now shown', async () => {
    let resolveStale: (v: unknown) => void = () => {}
    mockGet.mockResolvedValueOnce(ok([]))
    const { findByText, getByLabelText, queryByText } = render(<ItineraryScreen />)
    await findByText('Nothing scheduled')

    // Retry-style reload of this week hangs; the driver pages on meanwhile.
    mockGet.mockReturnValueOnce(new Promise((r) => (resolveStale = r)))
    fireEvent.press(getByLabelText('Next week'))
    mockGet.mockResolvedValueOnce(ok([item({ key: 'n', actName: 'Next week act' })]))
    fireEvent.press(getByLabelText('Next week'))
    expect(await findByText('Next week act')).toBeTruthy()

    resolveStale(ok([item({ key: 's', actName: 'Stale act' })]))
    await waitFor(() => expect(queryByText('Stale act')).toBeNull())
    expect(queryByText('Next week act')).toBeTruthy()
  })

  it('shows the onboarding state on DRIVER_NOT_MAPPED, not an error', async () => {
    mockGet.mockRejectedValue(new ApiError('not mapped', 'DRIVER_NOT_MAPPED', 403))
    const { findByText, queryByText } = render(<ItineraryScreen />)

    expect(await findByText('No driver linked')).toBeTruthy()
    expect(queryByText('Couldn’t load your itinerary')).toBeNull()
  })

  it('shows an error with Retry on any other failure', async () => {
    mockGet.mockRejectedValueOnce(new ApiError('legacy down', 'LEGACY_UNAVAILABLE', 503))
    mockGet.mockResolvedValueOnce(ok([item({ key: 'a', actName: 'Pack' })]))
    const { findByText, getByText } = render(<ItineraryScreen />)

    expect(await findByText('Couldn’t load your itinerary')).toBeTruthy()
    fireEvent.press(getByText('Retry'))
    expect(await findByText('Pack')).toBeTruthy()
  })

  it('warns when one source failed and the list is partial', async () => {
    mockGet.mockResolvedValue(ok([item({ key: 'a' })], ['local']))
    const { findByText } = render(<ItineraryScreen />)

    expect(await findByText(/Couldn’t load your local jobs/)).toBeTruthy()
  })
})

describe("ItineraryScreen — the driver's own ETA and done", () => {
  const LOCAL = {
    key: 'local-job-token:9:LOAD',
    actName: 'Load',
    orderNum: 200,
    source: { kind: 'local-job-token' as const, jobId: 9, token: 'LOAD' },
  }

  it('marks an act done, shows it as theirs, and can undo it', async () => {
    mockGet.mockResolvedValue(ok([item(LOCAL)]))
    mockSetDone.mockResolvedValueOnce(
      item({
        ...LOCAL,
        assertion: { eta: null, done: '2026-10-27', assertedAt: 'x', byUserId: 'u1' },
      }),
    )
    const { findByLabelText, findByText, getByLabelText } = render(<ItineraryScreen />)

    fireEvent.press(await findByLabelText('Mark done: Load, order 200'))
    await waitFor(() =>
      expect(mockSetDone).toHaveBeenCalledWith(
        expect.objectContaining({ key: LOCAL.key, day: '2026-10-27' }),
        '2026-10-27',
      ),
    )
    expect(await findByText('You marked done Tue Oct 27')).toBeTruthy()

    mockSetDone.mockResolvedValueOnce(item(LOCAL))
    fireEvent.press(getByLabelText('Undo done: Load, order 200'))
    await waitFor(() =>
      expect(mockSetDone).toHaveBeenLastCalledWith(
        expect.objectContaining({ key: LOCAL.key }),
        null,
      ),
    )
  })

  it('posts an ETA on a local act through the ETA sheet', async () => {
    mockGet.mockResolvedValue(ok([item(LOCAL)]))
    mockSetEta.mockResolvedValue(
      item({
        ...LOCAL,
        assertion: {
          eta: { day: '2026-10-28', window: null },
          done: null,
          assertedAt: 'x',
          byUserId: 'u1',
        },
      }),
    )
    const { findByLabelText, getByLabelText, getByText, findByText } = render(<ItineraryScreen />)

    fireEvent.press(await findByLabelText('ETA for Load, order 200'))
    fireEvent.press(getByLabelText('Next day'))
    fireEvent.press(getByText('Save'))

    await waitFor(() =>
      expect(mockSetEta).toHaveBeenCalledWith(expect.objectContaining({ key: LOCAL.key }), {
        day: '2026-10-28',
        window: null,
      }),
    )
    expect(await findByText('Your ETA Wed Oct 28')).toBeTruthy()
  })

  it("sends a trip activity's ETA to its trip screen, not the sheet", async () => {
    mockGet.mockResolvedValue(ok([item({ key: 'a', actName: 'Pack', tripId: 55 })]))
    const { findByLabelText, queryByText } = render(<ItineraryScreen />)

    fireEvent.press(await findByLabelText('ETA for Pack, order 100'))
    expect(mockPush).toHaveBeenCalledWith('/trip/55?tab=pickups')
    expect(queryByText('Your ETA')).toBeNull()
    expect(mockSetEta).not.toHaveBeenCalled()
  })

  it('offers no ETA action when the tenant has driver ETAs off — done still works', async () => {
    mockDriverEtaEnabled = false
    mockGet.mockResolvedValue(ok([item(LOCAL), item({ key: 'a', actName: 'Pack', tripId: 55 })]))
    const { findByLabelText, queryByLabelText } = render(<ItineraryScreen />)
    expect(await findByLabelText('Mark done: Load, order 200')).toBeTruthy()
    expect(queryByLabelText('ETA for Load, order 200')).toBeNull()
    expect(queryByLabelText('ETA for Pack, order 100')).toBeNull()
  })

  it('offers no buttons on an act dispatch already marked done in legacy', async () => {
    mockGet.mockResolvedValue(ok([item({ ...LOCAL, actual: '2026-10-27' })]))
    const { findByText, queryByLabelText } = render(<ItineraryScreen />)
    await findByText('✓ Load')
    expect(queryByLabelText('Mark done: Load, order 200')).toBeNull()
    expect(queryByLabelText('ETA for Load, order 200')).toBeNull()
  })

  it('says so when a write fails', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined)
    mockGet.mockResolvedValue(ok([item(LOCAL)]))
    mockSetDone.mockRejectedValue(new Error('That act is not on your itinerary for that day'))
    const { findByLabelText } = render(<ItineraryScreen />)

    fireEvent.press(await findByLabelText('Mark done: Load, order 200'))
    await waitFor(() =>
      expect(alert).toHaveBeenCalledWith(
        'Not saved',
        'That act is not on your itinerary for that day',
      ),
    )
    alert.mockRestore()
  })
})

describe('ItineraryScreen — "I\'ve arrived"', () => {
  const LOCAL = {
    key: 'local-job-token:9:LOAD',
    actName: 'Load',
    orderNum: 200,
    source: { kind: 'local-job-token' as const, jobId: 9, token: 'LOAD' },
  }
  const AT = new Date(2026, 9, 27, 14, 14).toISOString()
  const arrivedItem = item({
    ...LOCAL,
    assertion: {
      eta: null,
      done: null,
      arrived: { day: '2026-10-27', at: AT },
      assertedAt: AT,
      byUserId: 'u1',
    },
  })

  it('confirms, posts today as the arrival day, shows the time, and can undo', async () => {
    const alert = jest.spyOn(Alert, 'alert')
    mockGet.mockResolvedValue(ok([item(LOCAL)]))
    mockSetArrived.mockResolvedValueOnce(arrivedItem)
    const { findByLabelText, findByText, getByLabelText, queryByLabelText } = render(
      <ItineraryScreen />,
    )

    fireEvent.press(await findByLabelText("I've arrived: Load, order 200"))
    expect(mockSetArrived).not.toHaveBeenCalled()
    const [title, message, buttons] = alert.mock.calls[0]!
    expect(title).toBe("I've arrived")
    expect(message).toContain('1 Elm St')
    const confirm = (buttons as Array<{ text: string; onPress?: () => void }>).find(
      (b) => b.text === "I've arrived",
    )
    confirm!.onPress!()

    await waitFor(() =>
      expect(mockSetArrived).toHaveBeenCalledWith(
        expect.objectContaining({ key: LOCAL.key, day: '2026-10-27' }),
        '2026-10-27',
      ),
    )
    expect(await findByText(/^Arrived 2:14/)).toBeTruthy()
    // Once arrived, an ETA is moot.
    expect(queryByLabelText('ETA for Load, order 200')).toBeNull()

    mockSetArrived.mockResolvedValueOnce(item(LOCAL))
    fireEvent.press(getByLabelText('Undo arrived: Load, order 200'))
    await waitFor(() =>
      expect(mockSetArrived).toHaveBeenLastCalledWith(
        expect.objectContaining({ key: LOCAL.key }),
        null,
      ),
    )
    expect(alert).toHaveBeenCalledTimes(1)
    alert.mockRestore()
  })

  it('records nothing when the driver cancels', async () => {
    const alert = jest.spyOn(Alert, 'alert')
    mockGet.mockResolvedValue(ok([item(LOCAL)]))
    const { findByLabelText } = render(<ItineraryScreen />)
    fireEvent.press(await findByLabelText("I've arrived: Load, order 200"))
    const buttons = alert.mock.calls[0]![2] as Array<{ text: string; onPress?: () => void }>
    buttons.find((b) => b.text === 'Cancel')?.onPress?.()
    expect(mockSetArrived).not.toHaveBeenCalled()
    alert.mockRestore()
  })

  it('is offered on today only — not a past or future day, nor once the act is done', async () => {
    mockGet.mockResolvedValue(
      ok([
        item({ ...LOCAL, day: '2026-10-28', plannedStart: '2026-10-28' }),
        item({
          key: 'past',
          actName: 'Weigh',
          orderNum: 400,
          day: '2026-10-26',
          plannedStart: '2026-10-26',
        }),
        item({ key: 'done', actName: 'Pack', actual: '2026-10-27' }),
        item({
          key: 'mine',
          actName: 'Unload',
          orderNum: 300,
          assertion: { eta: null, done: '2026-10-27', assertedAt: 'x', byUserId: 'u1' },
        }),
      ]),
    )
    const { findByLabelText, queryByLabelText } = render(<ItineraryScreen />)
    expect(await findByLabelText('Mark done: Load, order 200')).toBeTruthy()
    expect(queryByLabelText("I've arrived: Load, order 200")).toBeNull()
    expect(queryByLabelText("I've arrived: Pack, order 100")).toBeNull()
    expect(queryByLabelText("I've arrived: Unload, order 300")).toBeNull()
    expect(await findByLabelText('Mark done: Weigh, order 400')).toBeTruthy()
    expect(queryByLabelText("I've arrived: Weigh, order 400")).toBeNull()
  })

  it('is offered on a trip activity too, whatever the ETA setting', async () => {
    mockDriverEtaEnabled = false
    mockGet.mockResolvedValue(ok([item({ key: 'a', actName: 'Pack', tripId: 55 })]))
    const { findByLabelText } = render(<ItineraryScreen />)
    expect(await findByLabelText("I've arrived: Pack, order 100")).toBeTruthy()
  })
})
