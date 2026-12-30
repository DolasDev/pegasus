import React from 'react'
import { render, fireEvent, within } from '@testing-library/react-native'
import { TouchableOpacity } from 'react-native'
import { DrawerContent } from '../DrawerContent'
import type { FeatureKey } from '@pegasus/auth'
import { useScreenAccess } from '../../auth/screenAccess'

jest.mock('@react-navigation/drawer', () => {
  const React = jest.requireActual('react')
  const { View, TouchableOpacity } = jest.requireActual('react-native')
  return {
    DrawerContentScrollView: ({ children }: { children: React.ReactNode }) =>
      React.createElement(View, null, children),
    DrawerItem: ({ label, onPress }: { label: () => React.ReactNode; onPress: () => void }) =>
      React.createElement(TouchableOpacity, { onPress }, label()),
  }
})
jest.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ session: { email: 'a@b.co' } }),
}))
jest.mock('../../context/TripsContext', () => ({ useTrips: () => ({ offeredCount: 0 }) }))
jest.mock('../../chat/ChatContext', () => ({ useChat: () => ({ unreadTotal: 0 }) }))
jest.mock('../../auth/screenAccess', () => ({ useScreenAccess: jest.fn() }))
const mockTasks = { enabled: false, dueCount: 0 }
jest.mock('../../context/TasksContext', () => ({ useTasks: () => mockTasks }))
const mockSupport = { availability: 'unknown', unreadCount: 0 }
jest.mock('../../support/SupportContext', () => ({ useSupport: () => mockSupport }))

const DRIVER_SCREENS: FeatureKey[] = [
  'driver.dashboard',
  'driver.itinerary',
  'driver.trips',
  'driver.account',
]
const DRIVER: FeatureKey[] = [...DRIVER_SCREENS, 'labor.mine', 'labor.company']
const OPS_ONLY: FeatureKey[] = ['labor.company']
const navigate = jest.fn()
const props = { navigation: { navigate } } as unknown as React.ComponentProps<typeof DrawerContent>

function renderDrawer(features: FeatureKey[]) {
  ;(useScreenAccess as jest.Mock).mockReturnValue({
    can: (key: FeatureKey) => features.includes(key),
  })
  return render(<DrawerContent {...props} />)
}

describe('DrawerContent', () => {
  afterEach(() => {
    mockTasks.enabled = false
    mockTasks.dueCount = 0
    mockSupport.availability = 'unknown'
    mockSupport.unreadCount = 0
  })

  it('shows Help with its unread count only once support answered', () => {
    expect(renderDrawer(DRIVER).queryByText('Help')).toBeNull()
    mockSupport.availability = 'off'
    expect(renderDrawer(DRIVER).queryByText('Help')).toBeNull()
    mockSupport.availability = 'on'
    mockSupport.unreadCount = 2
    const { getByText, getByLabelText } = renderDrawer(OPS_ONLY)
    expect(getByLabelText('2 unread support replies')).toBeTruthy()
    fireEvent.press(getByText('Help'))
    expect(navigate).toHaveBeenCalledWith('support')
  })

  it('shows To Do with its due count only when the tenant turned it on', () => {
    expect(renderDrawer(DRIVER).queryByText('To Do')).toBeNull()
    mockTasks.enabled = true
    mockTasks.dueCount = 4
    const { getByText, getByLabelText } = renderDrawer(DRIVER)
    expect(getByLabelText('4 tasks due')).toBeTruthy()
    fireEvent.press(getByText('To Do'))
    expect(navigate).toHaveBeenCalledWith('todo')
  })

  it('lists Dashboard first and opens the home screen', () => {
    mockTasks.enabled = true
    const { getByText, UNSAFE_getAllByType } = renderDrawer(DRIVER)
    const [first] = UNSAFE_getAllByType(TouchableOpacity)
    expect(within(first!).getByText('Dashboard')).toBeTruthy()
    fireEvent.press(getByText('Dashboard'))
    expect(navigate).toHaveBeenCalledWith('index')
  })

  it('shows My Itinerary, My Trips, Account, Messages and Labor to a driver', () => {
    const { getByText } = renderDrawer(DRIVER)
    fireEvent.press(getByText('My Itinerary'))
    expect(navigate).toHaveBeenCalledWith('itinerary')
    fireEvent.press(getByText('Account'))
    expect(navigate).toHaveBeenCalledWith('account')
    expect(getByText('My Trips')).toBeTruthy()
    expect(getByText('Messages')).toBeTruthy()
    fireEvent.press(getByText('Labor'))
    expect(navigate).toHaveBeenCalledWith('labor')
  })

  it('shows an Operations-only user just Labor and Messages', () => {
    const { getByText, queryByText } = renderDrawer(OPS_ONLY)
    expect(queryByText('Dashboard')).toBeNull()
    expect(queryByText('My Trips')).toBeNull()
    expect(queryByText('My Itinerary')).toBeNull()
    expect(queryByText('Account')).toBeNull()
    expect(getByText('Messages')).toBeTruthy()
    expect(getByText('Labor')).toBeTruthy()
  })

  it.each([
    ['driver.dashboard', 'Dashboard'],
    ['driver.itinerary', 'My Itinerary'],
    ['driver.trips', 'My Trips'],
    ['driver.account', 'Account'],
    ['labor.company', 'Labor'],
    ['labor.mine', 'Labor'],
  ] as const)('%s alone shows %s, beside Messages', (feature, label) => {
    const { getByText, UNSAFE_getAllByType } = renderDrawer([feature])
    expect(getByText(label)).toBeTruthy()
    expect(getByText('Messages')).toBeTruthy()
    expect(UNSAFE_getAllByType(TouchableOpacity)).toHaveLength(2)
  })

  it('hides Labor from a user who is neither', () => {
    const { getByText, queryByText } = renderDrawer(DRIVER_SCREENS)
    expect(queryByText('Labor')).toBeNull()
    expect(getByText('My Trips')).toBeTruthy()
    expect(getByText('Messages')).toBeTruthy()
  })

  it('renders pressable rows', () => {
    const { UNSAFE_getAllByType } = renderDrawer(DRIVER)
    expect(UNSAFE_getAllByType(TouchableOpacity)).toHaveLength(6)
  })
})
