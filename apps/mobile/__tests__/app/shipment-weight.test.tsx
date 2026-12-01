import React from 'react'
import { render, fireEvent, waitFor } from '@testing-library/react-native'
import ShipmentDetailScreen from '../../app/shipment/[orderNum]'
import { TripService } from '../../src/services/tripService'

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ orderNum: '1234' }),
  Stack: { Screen: () => null },
}))
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}))
jest.mock('../../src/services/tripService', () => ({
  TripService: { getShipment: jest.fn(), getDriverMapping: jest.fn(), saveActualWeight: jest.fn() },
}))
jest.mock('../../src/components/DocumentsTab', () => ({ DocumentsTab: () => null }))
jest.mock('../../src/components/chat/ChatThreadView', () => ({ ChatThreadView: () => null }))
jest.mock('../../src/components/labor/ActivityLaborTab', () => ({ ActivityLaborTab: () => null }))
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }))

const getShipment = TripService.getShipment as jest.Mock
const getDriverMapping = TripService.getDriverMapping as jest.Mock
const saveActualWeight = TripService.saveActualWeight as jest.Mock

const mapping = (driverWeightEnabled: boolean) => ({
  longhaulDriverId: 42,
  localDriverEmployeeId: null,
  driverEtaEnabled: false,
  driverWeightEnabled,
})

beforeEach(() => {
  jest.clearAllMocks()
  getShipment.mockResolvedValue({ order_num: 1234, total_est_wt: 8000, shadow_weight: null })
  getDriverMapping.mockResolvedValue(mapping(true))
  saveActualWeight.mockResolvedValue({ orderNum: 1234, weight: 8420, previousWeight: null })
})

describe('Shipment detail — actual weight', () => {
  it('enters a weight and shows it without a reload', async () => {
    const { findByText, getByLabelText, getByText, queryByLabelText } = render(
      <ShipmentDetailScreen />,
    )
    fireEvent.press(await findByText('Enter actual weight'))
    fireEvent.changeText(getByLabelText('Actual weight in pounds'), '8,420')
    fireEvent.press(getByLabelText('Save actual weight'))
    await waitFor(() => expect(saveActualWeight).toHaveBeenCalledWith(1234, 8420))
    expect(await findByText('8,420 lbs')).toBeTruthy()
    expect(getByText('Change actual weight')).toBeTruthy()
    expect(queryByLabelText('Actual weight in pounds')).toBeNull()
    expect(getShipment).toHaveBeenCalledTimes(1)
  })

  it('rejects a weight that is not whole pounds without calling the API', async () => {
    const { findByText, getByLabelText, getByText } = render(<ShipmentDetailScreen />)
    fireEvent.press(await findByText('Enter actual weight'))
    fireEvent.changeText(getByLabelText('Actual weight in pounds'), '12.5')
    fireEvent.press(getByLabelText('Save actual weight'))
    expect(getByText(/whole number of pounds/)).toBeTruthy()
    expect(saveActualWeight).not.toHaveBeenCalled()
  })

  it('keeps the entry open with the API message when the save fails', async () => {
    saveActualWeight.mockRejectedValue(new Error('This shipment is not assigned to you'))
    const { findByText, getByLabelText } = render(<ShipmentDetailScreen />)
    fireEvent.press(await findByText('Enter actual weight'))
    fireEvent.changeText(getByLabelText('Actual weight in pounds'), '8420')
    fireEvent.press(getByLabelText('Save actual weight'))
    expect(await findByText('This shipment is not assigned to you')).toBeTruthy()
    expect(getByLabelText('Actual weight in pounds').props.value).toBe('8420')
  })

  it.each([
    ['the tenant has it off', () => getDriverMapping.mockResolvedValue(mapping(false))],
    ['the mapping call fails', () => getDriverMapping.mockRejectedValue(new Error('offline'))],
  ])('shows the recorded weight read-only when %s', async (_label, arrange) => {
    arrange()
    getShipment.mockResolvedValue({ order_num: 1234, shadow_weight: 7900 })
    const { findByText, queryByText } = render(<ShipmentDetailScreen />)
    expect(await findByText('7,900 lbs')).toBeTruthy()
    await waitFor(() => expect(getDriverMapping).toHaveBeenCalled())
    expect(queryByText(/actual weight$/)).toBeNull()
  })
})
