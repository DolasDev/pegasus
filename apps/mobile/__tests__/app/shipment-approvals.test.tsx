import React from 'react'
import { fireEvent, render, waitFor } from '@testing-library/react-native'
import ShipmentDetailScreen from '../../app/shipment/[orderNum]'
import { TripService } from '../../src/services/tripService'

// The Approvals tab appears only when /me/driver says the tenant opted in and its
// MoveManager serves them; a `?tab=approvals` link without it lands on Details.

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
jest.mock('../../src/components/approvals/ApprovalsTab', () => {
  const { Text } = jest.requireActual('react-native')
  return { ApprovalsTab: () => <Text>approvals tab</Text> }
})
jest.mock('../../src/components/DocumentsTab', () => ({ DocumentsTab: () => null }))
jest.mock('../../src/components/chat/ChatThreadView', () => ({ ChatThreadView: () => null }))
jest.mock('../../src/components/labor/ActivityLaborTab', () => ({ ActivityLaborTab: () => null }))
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }))

const getShipment = TripService.getShipment as jest.Mock
const getDriverMapping = TripService.getDriverMapping as jest.Mock

const mapping = (driverApprovalsEnabled: boolean, driverMemosEnabled = false) => ({
  longhaulDriverId: 42,
  localDriverEmployeeId: null,
  driverEtaEnabled: false,
  driverWeightEnabled: false,
  driverPaperworkEnabled: false,
  driverMemosEnabled,
  driverApprovalsEnabled,
})

beforeEach(() => {
  jest.clearAllMocks()
  mockTab = undefined
  getShipment.mockResolvedValue({ order_num: 1234 })
})

describe('Shipment detail — approvals', () => {
  it('shows an Approvals tab when enabled, and opens it', async () => {
    getDriverMapping.mockResolvedValue(mapping(true))
    const { findByText } = render(<ShipmentDetailScreen />)
    fireEvent.press(await findByText('Approvals'))
    expect(await findByText('approvals tab')).toBeTruthy()
    // Two rows of tabs: Documents is not shortened.
    expect(await findByText('Documents')).toBeTruthy()
  })

  it('shows all six tabs, with Documents in full, when memos are on too', async () => {
    getDriverMapping.mockResolvedValue(mapping(true, true))
    const { findByText, getByText } = render(<ShipmentDetailScreen />)
    await findByText('Approvals')
    for (const label of ['Details', 'Documents', 'Labor', 'Memos', 'Chat']) {
      expect(getByText(label)).toBeTruthy()
    }
  })

  it('opens straight to it from ?tab=approvals', async () => {
    mockTab = 'approvals'
    getDriverMapping.mockResolvedValue(mapping(true))
    const { findByText } = render(<ShipmentDetailScreen />)
    expect(await findByText('approvals tab')).toBeTruthy()
  })

  it.each([
    ['the tenant or its site has it off', () => getDriverMapping.mockResolvedValue(mapping(false))],
    ['the mapping call fails', () => getDriverMapping.mockRejectedValue(new Error('offline'))],
  ])('has no Approvals tab when %s, even from ?tab=approvals', async (_label, arrange) => {
    mockTab = 'approvals'
    arrange()
    const { findByText, queryByText } = render(<ShipmentDetailScreen />)
    expect(await findByText('Details')).toBeTruthy()
    await waitFor(() => expect(getDriverMapping).toHaveBeenCalled())
    expect(queryByText('Approvals')).toBeNull()
    expect(queryByText('approvals tab')).toBeNull()
    // Four tabs: the Documents label is unchanged.
    expect(queryByText('Documents')).toBeTruthy()
    expect(await findByText('Key dates'.toUpperCase())).toBeTruthy()
  })
})
