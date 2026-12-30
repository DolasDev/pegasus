import React from 'react'
import type * as ReactModule from 'react'
import type * as ReactNative from 'react-native'
import { render } from '@testing-library/react-native'
import { useRouter, useSegments } from 'expo-router'
import DrawerLayout from '../../../app/(drawer)/_layout'
import type { FeatureKey } from '@pegasus/auth'
import { useScreenAccess } from '../../../src/auth/screenAccess'

jest.mock('expo-router/drawer', () => {
  const React = jest.requireActual<typeof ReactModule>('react')
  const { Text } = jest.requireActual<typeof ReactNative>('react-native')
  const Drawer = ({ children }: { children?: React.ReactNode }) =>
    React.createElement(React.Fragment, null, React.createElement(Text, null, 'DRAWER'), children)
  Drawer.Screen = () => null
  return { Drawer }
})
jest.mock('react-native-gesture-handler', () => ({
  GestureHandlerRootView: ({ children }: { children: React.ReactNode }) => children,
}))
const mockTrips = { driverId: null as number | null, localDriverId: null as number | null }
jest.mock('../../../src/context/TripsContext', () => ({
  TripsProvider: ({ children }: { children: React.ReactNode }) => children,
  useTrips: () => mockTrips,
}))
const mockTasksActive: boolean[] = []
jest.mock('../../../src/context/TasksContext', () => ({
  TasksProvider: ({ active, children }: { active: boolean; children: React.ReactNode }) => {
    mockTasksActive.push(active)
    return children
  },
}))
jest.mock('../../../src/components/DrawerContent', () => ({ DrawerContent: () => null }))
jest.mock('../../../src/components/UserMenuButton', () => ({ UserMenuButton: () => null }))
jest.mock('../../../src/auth/screenAccess', () => ({ useScreenAccess: jest.fn() }))

const replace = jest.fn()
const DRIVER: FeatureKey[] = [
  'driver.dashboard',
  'driver.itinerary',
  'driver.trips',
  'driver.account',
  'labor.mine',
  'labor.company',
]
const OPS_ONLY: FeatureKey[] = ['labor.company']

function setup(features: FeatureKey[], segments: string[], pending = false) {
  ;(useScreenAccess as jest.Mock).mockReturnValue({
    can: (key: FeatureKey) => features.includes(key),
    pending,
  })
  ;(useSegments as jest.Mock).mockReturnValue(segments)
  return render(<DrawerLayout />)
}

beforeEach(() => {
  ;(useRouter as jest.Mock).mockReturnValue({ replace })
  mockTrips.driverId = null
  mockTrips.localDriverId = null
  mockTasksActive.length = 0
})

describe('DrawerLayout', () => {
  it('sends an Operations-only user from the Dashboard to Labor', () => {
    const { getByText } = setup(OPS_ONLY, ['(drawer)'])
    expect(getByText('DRAWER')).toBeTruthy()
    expect(replace).toHaveBeenCalledWith('/labor')
  })

  it('sends an Operations-only user from My Trips to Labor', () => {
    setup(OPS_ONLY, ['(drawer)', 'trips'])
    expect(replace).toHaveBeenCalledWith('/labor')
  })

  it('sends an Operations-only user from To Do to Labor', () => {
    setup(OPS_ONLY, ['(drawer)', 'todo'])
    expect(replace).toHaveBeenCalledWith('/labor')
  })

  it('loads the To Do only for a mapped driver who is not Operations-only', () => {
    setup(DRIVER, ['(drawer)'])
    expect(mockTasksActive.at(-1)).toBe(false)
    mockTrips.localDriverId = 412
    setup(DRIVER, ['(drawer)'])
    expect(mockTasksActive.at(-1)).toBe(true)
    setup(OPS_ONLY, ['(drawer)', 'labor'])
    expect(mockTasksActive.at(-1)).toBe(false)
  })

  it('sends an Operations-only user from My Itinerary to Labor', () => {
    setup(OPS_ONLY, ['(drawer)', 'itinerary'])
    expect(replace).toHaveBeenCalledWith('/labor')
  })

  it('sends an Operations-only user from Account to Labor', () => {
    setup(OPS_ONLY, ['(drawer)', 'account'])
    expect(replace).toHaveBeenCalledWith('/labor')
  })

  it('leaves an Operations-only user on Labor and Messages, and on pushed screens', () => {
    setup(OPS_ONLY, ['(drawer)', 'labor'])
    setup(OPS_ONLY, ['(drawer)', 'messages'])
    setup(OPS_ONLY, ['labor', '[phone]'])
    expect(replace).not.toHaveBeenCalled()
  })

  it('does not redirect a driver', () => {
    for (const screen of [[], ['trips'], ['itinerary'], ['todo'], ['account']]) {
      setup(DRIVER, ['(drawer)', ...screen])
    }
    expect(replace).not.toHaveBeenCalled()
  })

  it('checks each screen on its own key', () => {
    setup(['driver.trips', 'labor.company'], ['(drawer)', 'trips'])
    expect(replace).not.toHaveBeenCalled()
    setup(['driver.trips', 'labor.company'], ['(drawer)', 'account'])
    expect(replace).toHaveBeenCalledWith('/labor')
  })

  it('sends a user with no driver screens and no Labor to Messages', () => {
    setup([], ['(drawer)'])
    expect(replace).toHaveBeenCalledWith('/messages')
  })

  it('waits rather than flashing the Dashboard while the answer is pending', () => {
    const { queryByText } = setup(OPS_ONLY, ['(drawer)'], true)
    expect(queryByText('DRAWER')).toBeNull()
    expect(replace).not.toHaveBeenCalled()
  })
})
