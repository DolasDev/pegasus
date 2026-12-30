import React from 'react'
import { Alert, ScrollView } from 'react-native'
import { render, fireEvent, waitFor, act } from '@testing-library/react-native'
import TripDetailScreen from '../../app/trip/[id]'
import { TripService } from '../../src/services/tripService'
import { ItineraryService } from '../../src/services/itineraryService'
import { localDay } from '../../src/utils/itinerary'
import type { ItineraryItem } from '../../src/types/itinerary'

let mockParams: { id: string; tab?: string } = { id: '100' }
const mockPush = jest.fn()
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ push: mockPush }),
  Stack: { Screen: () => null },
}))
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}))
jest.mock('../../src/services/tripService', () => ({
  TripService: {
    getTrip: jest.fn(),
    getShipment: jest.fn(),
    updateActivityEta: jest.fn(),
    getDriverMapping: jest.fn(),
  },
}))
jest.mock('../../src/services/itineraryService', () => ({
  ItineraryService: { getMyItinerary: jest.fn(), setArrived: jest.fn() },
}))
// The paperwork card does its own I/O (its own tests cover it); here only where it shows.
jest.mock('../../src/components/PaperworkCard', () => ({
  PaperworkCard: ({ title }: { title: string }) => {
    const { Text: RNText } = jest.requireActual('react-native')
    return <RNText>{title}</RNText>
  },
}))
// So is the Accept / Decline card (TripResponseCard.test.tsx).
jest.mock('../../src/components/trip/TripResponseCard', () => ({
  TripResponseCard: ({ tripId }: { tripId: number }) => {
    const { Text: RNText } = jest.requireActual('react-native')
    return <RNText>{`Answer card · ${tripId}`}</RNText>
  },
}))
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }))

const getTripMock = TripService.getTrip as jest.Mock
const getShipmentMock = TripService.getShipment as jest.Mock
const updateMock = TripService.updateActivityEta as jest.Mock
const mappingMock = TripService.getDriverMapping as jest.Mock
const itineraryMock = ItineraryService.getMyItinerary as jest.Mock
const setArrivedMock = ItineraryService.setArrived as jest.Mock

const TODAY = localDay()

const trip = {
  id: 100,
  trip_title: 'West run',
  driver_id: 42,
  driver_name: 'Pat Driver',
  status_status: 'In-Progress',
  origin_geo_code: 'TX',
  destination_geo_code: 'CA',
  total_days: 4,
  shipments: [
    { order_num: 1234, shipper_name: 'Jane Shipper', shipper_city: 'Austin' },
    { order_num: 5678, shipper_name: 'Bob Shipper', shipper_city: 'Dallas' },
  ],
  activities: [
    { id: 1, order_num: 1234, ActivityType_code: 'PACK', planned_start: '2026-11-01' },
    {
      id: 2,
      order_num: 1234,
      ActivityType_code: 'LOAD',
      arrival_window_start: '08:00',
      arrival_window_end: '10:00',
      arrival_window_tz: 'America/Chicago',
    },
    { id: 3, order_num: 1234, ActivityType_code: 'RDEL', activityType_isHasETA: true },
    // Another driver's load on this trip.
    { id: 4, order_num: 5678, ActivityType_code: 'LOAD', assigned_driver_id: 99 },
  ],
}

function itineraryItem(over: Partial<ItineraryItem> = {}): ItineraryItem {
  return {
    key: 'longhaul-activity:1',
    source: { kind: 'longhaul-activity', activityId: 1 },
    orderNum: 1234,
    shipperName: 'Jane Shipper',
    actCode: 'PACK',
    actName: 'Pack',
    known: true,
    kind: 'act',
    side: 'origin',
    place: null,
    placeNote: null,
    day: TODAY,
    plannedStart: null,
    plannedEnd: null,
    estimated: null,
    actual: null,
    arrivalWindow: null,
    committed: false,
    confirmed: false,
    sequence: 1,
    tripId: 100,
    tripStatus: 'In-Progress',
    drivers: { longhaul: [42], local: [] },
    assertion: null,
    ...over,
  } as ItineraryItem
}

function mapping(over: Record<string, unknown> = {}) {
  return {
    longhaulDriverId: 42,
    localDriverEmployeeId: null,
    driverEtaEnabled: true,
    driverWeightEnabled: false,
    driverPaperworkEnabled: false,
    driverMemosEnabled: false,
    driverApprovalsEnabled: false,
    ...over,
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  mockParams = { id: '100' }
  jest.spyOn(Alert, 'alert').mockImplementation(() => {})
  getTripMock.mockResolvedValue(trip)
  mappingMock.mockResolvedValue(mapping())
  itineraryMock.mockResolvedValue({ items: [], meta: {} })
})

describe('Trip detail tabs', () => {
  it('opens on Details, and each tab shows its own section', async () => {
    const { findByText, getByText, getByRole, queryByText } = render(<TripDetailScreen />)
    expect(await findByText('Trip 100 · West run')).toBeTruthy()
    expect(getByText('Pat Driver')).toBeTruthy()
    expect(queryByText('#1234')).toBeNull()

    fireEvent.press(getByRole('tab', { name: 'Shipments' }))
    expect(getByText('#1234')).toBeTruthy()
    expect(getByText('#5678')).toBeTruthy()
    expect(queryByText('Pat Driver')).toBeNull()
    fireEvent.press(getByText('#1234'))
    expect(mockPush).toHaveBeenCalledWith('/shipment/1234')

    // Today's itinerary (for "I've arrived") is read only once Pickups is shown.
    expect(itineraryMock).not.toHaveBeenCalled()
    fireEvent.press(getByRole('tab', { name: 'Pickups' }))
    await waitFor(() => expect(itineraryMock).toHaveBeenCalledWith(TODAY, TODAY))
    expect(getByText('#1234 · Jane Shipper')).toBeTruthy()
    expect(getByText('Pack')).toBeTruthy()
    expect(queryByText('Delivery')).toBeNull()

    fireEvent.press(getByRole('tab', { name: 'Deliveries' }))
    expect(getByText('Delivery · #1234')).toBeTruthy()
    expect(getByText('No delivery on this shipment yet.')).toBeTruthy()
    expect(queryByText('Pack')).toBeNull()
  })

  it('lets a tap reach a modal opened from a tab while the keyboard is up', async () => {
    // A modal opened from inside this ScrollView is its React descendant. Without
    // "handled", the first tap on the modal's Cancel only closes the keyboard.
    const { findByText, UNSAFE_getAllByType } = render(<TripDetailScreen />)
    await findByText('Trip 100 · West run')
    expect(UNSAFE_getAllByType(ScrollView)[0]!.props.keyboardShouldPersistTaps).toBe('handled')
  })

  it('honors ?tab=', async () => {
    mockParams = { id: '100', tab: 'pickups' }
    const { findByText } = render(<TripDetailScreen />)
    expect(await findByText('#5678 · Bob Shipper')).toBeTruthy()
  })
})

describe('Trip detail — Pickups', () => {
  beforeEach(() => {
    mockParams = { id: '100', tab: 'pickups' }
  })

  it('sets a Pack window with no date and no Confirmed — the save sends no committed', async () => {
    updateMock.mockResolvedValue({
      ...trip.activities[0],
      arrival_window_start: '08:00',
      arrival_window_end: '10:00',
      arrival_window_tz: 'America/New_York',
    })
    const { findByLabelText, getByLabelText, getByText, queryByLabelText } = render(
      <TripDetailScreen />,
    )
    fireEvent.press(await findByLabelText('Set arrival window for Pack #1234'))
    expect(queryByLabelText('Mark as Confirmed')).toBeNull()
    expect(getByText('Time zone of the pickup address')).toBeTruthy()
    fireEvent.press(getByLabelText('Eastern time'))
    await act(async () => fireEvent.press(getByText('Save')))

    expect(Alert.alert).not.toHaveBeenCalled()
    expect(updateMock).toHaveBeenCalledWith(1, {
      arrival_window_start: '08:00',
      arrival_window_end: '10:00',
      arrival_window_tz: 'America/New_York',
    })
    await waitFor(() =>
      expect(
        getByText(/Arrival window: Sun, Nov 1, 2026, 8:00 AM – 10:00 AM Eastern/),
      ).toBeTruthy(),
    )
  })

  it("another driver's activity has no window or arrival action", async () => {
    itineraryMock.mockResolvedValue({
      items: [itineraryItem({ key: 'longhaul-activity:4', actCode: 'LOAD', actName: 'Load' })],
      meta: {},
    })
    const { findByTestId, queryByLabelText } = render(<TripDetailScreen />)
    await findByTestId('pickup-activity-4')
    await waitFor(() => expect(itineraryMock).toHaveBeenCalledWith(TODAY, TODAY))
    expect(queryByLabelText('Set arrival window for Load #5678')).toBeNull()
    expect(queryByLabelText("I've arrived: Load #5678")).toBeNull()
  })

  it('windows are read-only when the tenant has driver ETAs off', async () => {
    mappingMock.mockResolvedValue(mapping({ driverEtaEnabled: false }))
    const { findByText, queryByLabelText } = render(<TripDetailScreen />)
    await findByText('#1234 · Jane Shipper')
    await waitFor(() => expect(mappingMock).toHaveBeenCalled())
    expect(queryByLabelText('Set arrival window for Pack #1234')).toBeNull()
  })

  it("offers I've arrived only for an act on today's itinerary, confirms, then shows it", async () => {
    itineraryMock.mockResolvedValue({ items: [itineraryItem()], meta: {} })
    setArrivedMock.mockResolvedValue(
      itineraryItem({
        assertion: {
          eta: null,
          done: null,
          arrived: { day: TODAY, at: '2026-12-17T15:05:00.000Z' },
          assertedAt: '2026-12-17T15:05:00.000Z',
          byUserId: 'u',
        },
      }),
    )
    const { findByLabelText, getByText, queryByLabelText } = render(<TripDetailScreen />)
    const button = await findByLabelText("I've arrived: Pack #1234")
    // Load (id 2) is not on today's itinerary.
    expect(queryByLabelText("I've arrived: Load #1234")).toBeNull()

    fireEvent.press(button)
    const buttons = (Alert.alert as jest.Mock).mock.calls[0][2] as Array<{
      text: string
      onPress?: () => void
    }>
    await act(async () => buttons.find((b) => b.text === "I've arrived")!.onPress!())

    expect(setArrivedMock).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'longhaul-activity:1', day: TODAY }),
      TODAY,
    )
    expect(getByText(/^Arrived /)).toBeTruthy()
    expect(await findByLabelText('Undo arrived: Pack #1234')).toBeTruthy()
  })

  it('no arrival button for an act on another day, or one dispatch already finished', async () => {
    itineraryMock.mockResolvedValue({
      items: [
        itineraryItem({ day: '2000-01-01' }),
        itineraryItem({
          key: 'longhaul-activity:2',
          actCode: 'LOAD',
          actName: 'Load',
          actual: TODAY,
        }),
      ],
      meta: {},
    })
    const { findByText, queryByLabelText } = render(<TripDetailScreen />)
    await findByText('#1234 · Jane Shipper')
    await waitFor(() => expect(itineraryMock).toHaveBeenCalled())
    expect(queryByLabelText("I've arrived: Pack #1234")).toBeNull()
    expect(queryByLabelText("I've arrived: Load #1234")).toBeNull()
  })

  it('loads and enters actual weight per shipment when the tenant allows it', async () => {
    mappingMock.mockResolvedValue(mapping({ driverWeightEnabled: true }))
    getShipmentMock.mockImplementation(async (orderNum: string) =>
      orderNum === '1234' ? { order_num: 1234, shadow_weight: 8420 } : { order_num: 5678 },
    )
    const { findByText, getByText, getByLabelText } = render(<TripDetailScreen />)
    expect(await findByText('8,420 lbs')).toBeTruthy()
    expect(getByText('Not entered')).toBeTruthy()
    expect(getShipmentMock).toHaveBeenCalledTimes(2)
    expect(getByLabelText('Enter actual weight for #5678')).toBeTruthy()
    expect(getByLabelText('Change actual weight for #1234')).toBeTruthy()
  })

  it('shows no weight card when the tenant has driver weights off', async () => {
    const { findByText, queryByText } = render(<TripDetailScreen />)
    await findByText('#1234 · Jane Shipper')
    await waitFor(() => expect(mappingMock).toHaveBeenCalled())
    expect(queryByText('Actual weight')).toBeNull()
    expect(getShipmentMock).not.toHaveBeenCalled()
  })
})

describe('Trip detail — Deliveries', () => {
  beforeEach(() => {
    mockParams = { id: '100', tab: 'deliveries' }
  })

  it('shows the paperwork card per shipment when the tenant allows it', async () => {
    mappingMock.mockResolvedValue(mapping({ driverPaperworkEnabled: true }))
    const { findByText, getByText } = render(<TripDetailScreen />)
    expect(await findByText('Paperwork · #1234')).toBeTruthy()
    expect(getByText('Paperwork · #5678')).toBeTruthy()
  })

  it('hides the paperwork card when the tenant has it off', async () => {
    const { findByText, queryByText } = render(<TripDetailScreen />)
    await findByText('Delivery · #1234')
    await waitFor(() => expect(mappingMock).toHaveBeenCalled())
    expect(queryByText(/^Paperwork/)).toBeNull()
  })
})

describe('Trip detail — Accept / Decline', () => {
  it('shows the answer card on Details when the tenant allows it', async () => {
    mappingMock.mockResolvedValue(mapping({ driverTripAcceptEnabled: true }))
    const { findByText } = render(<TripDetailScreen />)
    expect(await findByText('Answer card · 100')).toBeTruthy()
  })

  it('hides it when the tenant has it off', async () => {
    const { findByText, queryByText } = render(<TripDetailScreen />)
    await findByText('Pat Driver')
    await waitFor(() => expect(mappingMock).toHaveBeenCalled())
    expect(queryByText(/^Answer card/)).toBeNull()
  })
})
