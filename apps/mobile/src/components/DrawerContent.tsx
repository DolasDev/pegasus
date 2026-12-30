import React from 'react'
import { View, Text, StyleSheet } from 'react-native'
import {
  DrawerContentScrollView,
  DrawerItem,
  type DrawerContentComponentProps,
} from '@react-navigation/drawer'
import { useAuth } from '../context/AuthContext'
import { useTrips } from '../context/TripsContext'
import { useChat } from '../chat/ChatContext'
import { useScreenAccess } from '../auth/screenAccess'
import { useTasks } from '../context/TasksContext'
import { useSupport } from '../support/SupportContext'
import { colors, fontSize, spacing } from '../theme/colors'

export function DrawerContent(props: DrawerContentComponentProps) {
  const { session } = useAuth()
  const { offeredCount } = useTrips()
  const { unreadTotal } = useChat()
  const { can } = useScreenAccess()
  const { enabled: todoEnabled, dueCount } = useTasks()
  // Help shows once the support list loaded (SUPPORT_ENABLED on), for everyone.
  const { availability: supportAvailability, unreadCount: supportUnread } = useSupport()

  return (
    <DrawerContentScrollView {...props} contentContainerStyle={styles.container}>
      <View style={styles.header}>
        <Text style={styles.appName}>Pegasus</Text>
        {session?.email ? (
          <Text style={styles.userEmail} numberOfLines={1}>
            {session.email}
          </Text>
        ) : null}
      </View>

      <View style={styles.items}>
        {can('driver.dashboard') ? (
          <DrawerItem
            label={() => <Text style={styles.itemLabel}>Dashboard</Text>}
            onPress={() => props.navigation.navigate('index')}
          />
        ) : null}
        {todoEnabled ? (
          <DrawerItem
            label={() => (
              <View style={styles.itemRow}>
                <Text style={styles.itemLabel}>To Do</Text>
                {dueCount > 0 ? (
                  <View style={styles.badge} accessibilityLabel={`${dueCount} tasks due`}>
                    <Text style={styles.badgeText}>{dueCount > 99 ? '99+' : dueCount}</Text>
                  </View>
                ) : null}
              </View>
            )}
            onPress={() => props.navigation.navigate('todo')}
          />
        ) : null}
        {can('driver.itinerary') ? (
          <DrawerItem
            label={() => <Text style={styles.itemLabel}>My Itinerary</Text>}
            onPress={() => props.navigation.navigate('itinerary')}
          />
        ) : null}
        {can('driver.trips') ? (
          <DrawerItem
            label={() => (
              <View style={styles.itemRow}>
                <Text style={styles.itemLabel}>My Trips</Text>
                {offeredCount > 0 ? (
                  <View style={styles.badge} accessibilityLabel={`${offeredCount} offered trips`}>
                    <Text style={styles.badgeText}>{offeredCount}</Text>
                  </View>
                ) : null}
              </View>
            )}
            onPress={() => props.navigation.navigate('trips')}
          />
        ) : null}
        {can('driver.account') ? (
          <DrawerItem
            label={() => <Text style={styles.itemLabel}>Account</Text>}
            onPress={() => props.navigation.navigate('account')}
          />
        ) : null}
        <DrawerItem
          label={() => (
            <View style={styles.itemRow}>
              <Text style={styles.itemLabel}>Messages</Text>
              {unreadTotal > 0 ? (
                <View
                  style={[styles.badge, styles.badgeUnread]}
                  accessibilityLabel={`${unreadTotal} unread messages`}
                >
                  <Text style={[styles.badgeText, styles.badgeTextUnread]}>
                    {unreadTotal > 99 ? '99+' : unreadTotal}
                  </Text>
                </View>
              ) : null}
            </View>
          )}
          onPress={() => props.navigation.navigate('messages')}
        />
        {can('labor.mine') || can('labor.company') ? (
          <DrawerItem
            label={() => <Text style={styles.itemLabel}>Labor</Text>}
            onPress={() => props.navigation.navigate('labor')}
          />
        ) : null}
        {supportAvailability === 'on' ? (
          <DrawerItem
            label={() => (
              <View style={styles.itemRow}>
                <Text style={styles.itemLabel}>Help</Text>
                {supportUnread > 0 ? (
                  <View
                    style={[styles.badge, styles.badgeUnread]}
                    accessibilityLabel={`${supportUnread} unread support ${supportUnread === 1 ? 'reply' : 'replies'}`}
                  >
                    <Text style={[styles.badgeText, styles.badgeTextUnread]}>
                      {supportUnread > 99 ? '99+' : supportUnread}
                    </Text>
                  </View>
                ) : null}
              </View>
            )}
            onPress={() => props.navigation.navigate('support')}
          />
        ) : null}
      </View>
    </DrawerContentScrollView>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    padding: spacing.lg,
    borderBottomWidth: 2,
    borderBottomColor: colors.border,
    marginBottom: spacing.md,
  },
  appName: {
    fontSize: fontSize.xlarge,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  userEmail: {
    marginTop: spacing.xs,
    fontSize: fontSize.small,
    color: colors.textSecondary,
  },
  items: {
    flex: 1,
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  itemLabel: {
    fontSize: fontSize.large,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  badge: {
    minWidth: 22,
    height: 22,
    paddingHorizontal: 6,
    borderRadius: 11,
    backgroundColor: colors.warning,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeUnread: {
    backgroundColor: colors.info,
  },
  badgeTextUnread: {
    color: colors.textLight,
  },
  badgeText: {
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.textPrimary,
  },
})
