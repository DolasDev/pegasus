import React from 'react'
import { ScrollView } from 'react-native'
import { fireEvent, render, waitFor } from '@testing-library/react-native'
import ShipmentDetailScreen from '../../app/shipment/[orderNum]'
import { TripService } from '../../src/services/tripService'

// The Memos tab appears only when /me/driver says the tenant opted in and its
// MoveManager takes memos; a `?tab=memos` link without it lands on Details.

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
jest.mock('../../src/components/memos/MemosTab', () => {
  const { Text } = jest.requireActual('react-native')
  return { MemosTab: () => <Text>memos tab</Text> }
})
jest.mock('../../src/components/DocumentsTab', () => ({ DocumentsTab: () => null }))
jest.mock('../../src/components/chat/ChatThreadView', () => ({ ChatThreadView: () => null }))
jest.mock('../../src/components/labor/ActivityLaborTab', () => ({ ActivityLaborTab: () => null }))
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }))

const getShipment = TripService.getShipment as jest.Mock
const getDriverMapping = TripService.getDriverMapping as jest.Mock

const mapping = (driverMemosEnabled: boolean) => ({
  longhaulDriverId: 42,
  localDriverEmployeeId: null,
  driverEtaEnabled: false,
  driverWeightEnabled: false,
  driverPaperworkEnabled: false,
  driverMemosEnabled,
  driverApprovalsEnabled: false,
})

beforeEach(() => {
  jest.clearAllMocks()
  mockTab = undefined
  getShipment.mockResolvedValue({ order_num: 1234 })
})

describe('Shipment detail — memos', () => {
  it('shows a Memos tab when enabled, and opens it', async () => {
    getDriverMapping.mockResolvedValue(mapping(true))
    const { findByText } = render(<ShipmentDetailScreen />)
    fireEvent.press(await findByText('Memos'))
    expect(await findByText('memos tab')).toBeTruthy()
    // Five tabs: Documents is shortened to fit.
    expect(await findByText('Docs')).toBeTruthy()
  })

  it('lets a tap reach the memo modal while the keyboard is up', async () => {
    // A modal opened from inside this ScrollView is its React descendant. Without
    // "handled", the first tap on the modal's Cancel only closes the keyboard.
    mockTab = 'memos'
    getDriverMapping.mockResolvedValue(mapping(true))
    const { findByText, UNSAFE_getByType } = render(<ShipmentDetailScreen />)
    await findByText('memos tab')
    expect(UNSAFE_getByType(ScrollView).props.keyboardShouldPersistTaps).toBe('handled')
  })

  it('opens straight to it from ?tab=memos', async () => {
    mockTab = 'memos'
    getDriverMapping.mockResolvedValue(mapping(true))
    const { findByText } = render(<ShipmentDetailScreen />)
    expect(await findByText('memos tab')).toBeTruthy()
  })

  it.each([
    ['the tenant or its site has it off', () => getDriverMapping.mockResolvedValue(mapping(false))],
    ['the mapping call fails', () => getDriverMapping.mockRejectedValue(new Error('offline'))],
  ])('has no Memos tab when %s, even from ?tab=memos', async (_label, arrange) => {
    mockTab = 'memos'
    arrange()
    const { findByText, queryByText } = render(<ShipmentDetailScreen />)
    expect(await findByText('Details')).toBeTruthy()
    await waitFor(() => expect(getDriverMapping).toHaveBeenCalled())
    expect(queryByText('Memos')).toBeNull()
    expect(queryByText('memos tab')).toBeNull()
    // Four tabs: the Documents label is unchanged.
    expect(queryByText('Documents')).toBeTruthy()
    expect(await findByText('Key dates'.toUpperCase())).toBeTruthy()
  })
})
