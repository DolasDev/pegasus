import React from 'react'
import { render, waitFor } from '@testing-library/react-native'
import ShipmentDetailScreen from '../../app/shipment/[orderNum]'
import { TripService } from '../../src/services/tripService'

// The Documents tab shows the "paperwork submitted" card only when /me/driver
// says the tenant opted in and its MoveManager has the update.

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ orderNum: '1234', tab: 'documents' }),
  Stack: { Screen: () => null },
}))
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}))
jest.mock('../../src/services/tripService', () => ({
  TripService: { getShipment: jest.fn(), getDriverMapping: jest.fn() },
}))
jest.mock('../../src/services/documentService', () => ({
  DocumentService: { listForShipment: jest.fn().mockResolvedValue([]) },
}))
jest.mock('../../src/components/PaperworkCard', () => {
  const { Text } = jest.requireActual('react-native')
  return { PaperworkCard: () => <Text>paperwork card</Text> }
})
jest.mock('../../src/components/AddDocumentModal', () => ({ AddDocumentModal: () => null }))
jest.mock('../../src/components/chat/ChatThreadView', () => ({ ChatThreadView: () => null }))
jest.mock('../../src/components/labor/ActivityLaborTab', () => ({ ActivityLaborTab: () => null }))
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }))

const getShipment = TripService.getShipment as jest.Mock
const getDriverMapping = TripService.getDriverMapping as jest.Mock

const mapping = (driverPaperworkEnabled: boolean) => ({
  longhaulDriverId: 42,
  localDriverEmployeeId: null,
  driverEtaEnabled: false,
  driverWeightEnabled: false,
  driverPaperworkEnabled,
})

beforeEach(() => {
  jest.clearAllMocks()
  getShipment.mockResolvedValue({ order_num: 1234 })
})

describe('Shipment detail — paperwork submitted', () => {
  it('shows the card on the Documents tab when enabled', async () => {
    getDriverMapping.mockResolvedValue(mapping(true))
    const { findByText } = render(<ShipmentDetailScreen />)
    expect(await findByText('paperwork card')).toBeTruthy()
  })

  it.each([
    ['the tenant or its site has it off', () => getDriverMapping.mockResolvedValue(mapping(false))],
    ['the mapping call fails', () => getDriverMapping.mockRejectedValue(new Error('offline'))],
  ])('hides the card when %s', async (_label, arrange) => {
    arrange()
    const { findByText, queryByText } = render(<ShipmentDetailScreen />)
    expect(await findByText('No documents yet')).toBeTruthy()
    await waitFor(() => expect(getDriverMapping).toHaveBeenCalled())
    expect(queryByText('paperwork card')).toBeNull()
  })
})
