import React, { useEffect } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { useRouter, useSegments } from 'expo-router'
import { Drawer } from 'expo-router/drawer'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { DrawerContent } from '../../src/components/DrawerContent'
import { UserMenuButton } from '../../src/components/UserMenuButton'
import { TripsProvider, useTrips } from '../../src/context/TripsContext'
import { TasksProvider } from '../../src/context/TasksContext'
import { ActivityProvider } from '../../src/context/ActivityContext'
import { ActivityBell } from '../../src/components/ActivityBell'
import { useScreenAccess, type MobileFeature } from '../../src/auth/screenAccess'
import { colors, fontSize } from '../../src/theme/colors'

export default function DrawerLayout() {
  return (
    <GestureHandlerRootView style={styles.root}>
      <TripsProvider>
        <ActivityProvider>
          <DrawerNavigator />
        </ActivityProvider>
      </TripsProvider>
    </GestureHandlerRootView>
  )
}

/** The feature each guarded drawer route needs. `/` is the Dashboard: no second segment. */
const SCREEN_FEATURES: Record<string, MobileFeature | undefined> = {
  index: 'driver.dashboard',
  trips: 'driver.trips',
  itinerary: 'driver.itinerary',
  account: 'driver.account',
  // The To Do is built from the caller's own itinerary.
  todo: 'driver.itinerary',
}

/**
 * Sends a user off a screen they don't get: an Operations user who is not a
 * driver has no Dashboard, so they land on Labor. That can depend on the
 * /me/driver call, so for them the navigator waits for it (`pending`) rather
 * than flashing the Dashboard and redirecting. Everyone else renders at once.
 */
function DrawerNavigator() {
  const { can, pending } = useScreenAccess()
  const { driverId, localDriverId } = useTrips()
  // Only a mapped driver has an itinerary, and so a To Do.
  const tasksActive = can('driver.itinerary') && (driverId != null || localDriverId != null)
  const router = useRouter()
  const segments = useSegments() as string[]

  const needed = segments[0] === '(drawer)' ? SCREEN_FEATURES[segments[1] ?? 'index'] : undefined
  const landing = can('labor.company') || can('labor.mine') ? '/labor' : '/messages'
  const redirect = !pending && needed !== undefined && !can(needed)
  useEffect(() => {
    if (redirect) router.replace(landing)
  }, [redirect, landing, router])

  if (pending) {
    return (
      <View style={styles.pending}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    )
  }

  return (
    <TasksProvider active={tasksActive}>
      <Drawer
        drawerContent={(props) => <DrawerContent {...props} />}
        screenOptions={({ navigation }) => ({
          headerStyle: { backgroundColor: colors.backgroundDark },
          headerTintColor: colors.textLight,
          headerTitleStyle: {
            fontWeight: '700',
            fontSize: fontSize.xlarge,
          },
          headerLeft: () => (
            <Pressable
              onPress={() => navigation.openDrawer()}
              style={styles.headerButton}
              accessibilityRole="button"
              accessibilityLabel="Open navigation drawer"
              hitSlop={12}
            >
              <Text style={styles.hamburger}>☰</Text>
            </Pressable>
          ),
          headerRight: () => (
            <View style={styles.headerRight}>
              <ActivityBell />
              <UserMenuButton />
            </View>
          ),
          drawerActiveTintColor: colors.primary,
          drawerInactiveTintColor: colors.textPrimary,
        })}
      >
        <Drawer.Screen name="index" options={{ title: 'Dashboard' }} />
        <Drawer.Screen name="itinerary" options={{ title: 'My Itinerary' }} />
        <Drawer.Screen name="trips" options={{ title: 'My Trips' }} />
        <Drawer.Screen name="account" options={{ title: 'Account' }} />
        <Drawer.Screen name="messages" options={{ title: 'Messages' }} />
        <Drawer.Screen name="labor" options={{ title: 'Labor' }} />
        <Drawer.Screen name="todo" options={{ title: 'To Do' }} />
        <Drawer.Screen name="activity" options={{ title: 'Activity' }} />
        <Drawer.Screen name="support" options={{ title: 'Help' }} />
      </Drawer>
    </TasksProvider>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  headerRight: { flexDirection: 'row', alignItems: 'center' },
  pending: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  headerButton: {
    paddingHorizontal: 16,
    paddingVertical: 4,
  },
  hamburger: {
    color: colors.textLight,
    fontSize: 28,
    fontWeight: '700',
  },
})
