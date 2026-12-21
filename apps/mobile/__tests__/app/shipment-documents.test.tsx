import React from 'react'
import { fireEvent, render, waitFor } from '@testing-library/react-native'
import ShipmentDetailScreen from '../../app/shipment/[orderNum]'
import { TripService } from '../../src/services/tripService'

// The Documents tab is opt-OUT: it shows the shipment's documents unless
// /me/driver explicitly says the tenant turned them off. Off, the tab stays
// selectable and shows "disabled by your organization" without loading any.

let mockTab: string | undefined
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ orderNum: '1234', tab: mockTab }),
  Stack: { Screen: () => null },
}))
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}))
jest.mock('../../src/services/tripService', () => ({
  TripService: { getShipment: jest.fn(), getDriverMapping: jest.fn() },
}))
const mockDocumentsTab = jest.fn()
jest.mock('../../src/components/DocumentsTab', () => {
  const { Text } = jest.requireActual('react-native')
  return {
    DocumentsTab: (props: unknown) => {
      mockDocumentsTab(props)
      return <Text>documents tab</Text>
    },
  }
})
jest.mock('../../src/components/memos/MemosTab', () => ({ MemosTab: () => null }))
jest.mock('../../src/components/chat/ChatThreadView', () => ({ ChatThreadView: () => null }))
jest.mock('../../src/components/labor/ActivityLaborTab', () => ({ ActivityLaborTab: () => null }))
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }))

const getShipment = TripService.getShipment as jest.Mock
const getDriverMapping = TripService.getDriverMapping as jest.Mock

const DISABLED = 'Paperwork has been disabled by your organization.'

const mapping = (driverDocumentsEnabled: boolean) => ({
  longhaulDriverId: 42,
  localDriverEmployeeId: null,
  driverEtaEnabled: false,
  driverWeightEnabled: false,
  driverPaperworkEnabled: false,
  driverMemosEnabled: false,
  driverApprovalsEnabled: false,
  driverDocumentsEnabled,
})

beforeEach(() => {
  jest.clearAllMocks()
  mockTab = undefined
  getShipment.mockResolvedValue({ order_num: 1234 })
})

describe('Shipment detail — documents', () => {
  it('shows the documents when enabled', async () => {
    getDriverMapping.mockResolvedValue(mapping(true))
    const { findByText, queryByText } = render(<ShipmentDetailScreen />)
    fireEvent.press(await findByText('Documents'))
    expect(await findByText('documents tab')).toBeTruthy()
    expect(queryByText(DISABLED)).toBeNull()
  })

  it('keeps the tab selectable but shows the disabled message when off', async () => {
    getDriverMapping.mockResolvedValue(mapping(false))
    const { findByText, queryByText } = render(<ShipmentDetailScreen />)
    await waitFor(() => expect(getDriverMapping).toHaveBeenCalled())
    fireEvent.press(await findByText('Documents'))
    expect(await findByText(DISABLED)).toBeTruthy()
    expect(queryByText('documents tab')).toBeNull()
    expect(mockDocumentsTab).not.toHaveBeenCalled()
  })

  it('lands a ?tab=documents link on the message when off', async () => {
    mockTab = 'documents'
    getDriverMapping.mockResolvedValue(mapping(false))
    const { findByText } = render(<ShipmentDetailScreen />)
    expect(await findByText(DISABLED)).toBeTruthy()
    // Never mounted (so never fetched) while /me/driver was pending.
    expect(mockDocumentsTab).not.toHaveBeenCalled()
  })

  it('still shows the documents when the mapping call fails', async () => {
    mockTab = 'documents'
    getDriverMapping.mockRejectedValue(new Error('offline'))
    const { findByText, queryByText } = render(<ShipmentDetailScreen />)
    expect(await findByText('documents tab')).toBeTruthy()
    await waitFor(() => expect(getDriverMapping).toHaveBeenCalled())
    expect(queryByText(DISABLED)).toBeNull()
  })
})
