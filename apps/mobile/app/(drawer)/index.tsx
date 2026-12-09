import React, { useCallback, useEffect, useState } from 'react'
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  RefreshControl,
  ActivityIndicator,
  TouchableOpacity,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import { MetricCard } from '../../src/components/MetricCard'
import { PermissionBanner } from '../../src/components/PermissionBanner'
import { ReadyCard } from '../../src/components/ReadyCard'
import { getDriverMetrics } from '../../src/services/driverMetrics'
import { useTrips } from '../../src/context/TripsContext'
import { useTasks } from '../../src/context/TasksContext'
import { topTasks } from '../../src/utils/tasks'
import { formatDay } from '../../src/utils/itinerary'
import { logger } from '../../src/utils/logger'
import type { DriverMetrics } from '../../src/types'
import { colors, fontSize, spacing } from '../../src/theme/colors'

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const UNAVAILABLE = 'Unavailable'
const DASH = '—'

type LoadError = 'not_linked' | 'failed'

function money(value: number | null | undefined): string {
  return value == null ? DASH : currency.format(value)
}

export default function DashboardScreen() {
  const [metrics, setMetrics] = useState<DriverMetrics | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [error, setError] = useState<LoadError | null>(null)
  // Bumped on pull-to-refresh so the ready-date card reloads with everything else.
  const [refreshKey, setRefreshKey] = useState(0)
  const router = useRouter()
  const { offeredCount, refresh: refreshTrips } = useTrips()
  const { enabled: todoEnabled, tasks, dueCount, refresh: refreshTasks } = useTasks()
  const top = topTasks(tasks)

  const load = useCallback(async () => {
    try {
      const result = await getDriverMetrics()
      if (result.status === 'not_linked') {
        setMetrics(null)
        setError('not_linked')
      } else {
        setMetrics(result.metrics)
        setError(null)
      }
    } catch (err) {
      logger.error('Failed to load driver metrics', err)
      setError('failed')
    } finally {
      setIsLoading(false)
      setIsRefreshing(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const onRefresh = () => {
    setIsRefreshing(true)
    setRefreshKey((k) => k + 1)
    void refreshTrips()
    void refreshTasks()
    load()
  }

  const retry = () => {
    setError(null)
    setIsLoading(true)
    void load()
  }

  if (isLoading) {
    return (
      <SafeAreaView style={styles.loading}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={styles.loadingText}>Loading dashboard…</Text>
      </SafeAreaView>
    )
  }

  if (error || !metrics) {
    return (
      <SafeAreaView style={styles.loading}>
        <Text style={styles.errorText}>
          {error === 'not_linked'
            ? "Your account isn't linked to a driver yet — ask your dispatcher."
            : "We couldn't load your dashboard."}
        </Text>
        <TouchableOpacity
          style={styles.retryButton}
          onPress={retry}
          accessibilityRole="button"
          accessibilityLabel="Retry"
        >
          <Text style={styles.retryText}>Retry</Text>
        </TouchableOpacity>
      </SafeAreaView>
    )
  }

  const { trips, financials } = metrics
  const monthEnd = financials?.monthEnd ?? null
  const balanceLines: string[] = []
  if (financials?.escrowHeld != null)
    balanceLines.push(`Escrow held ${money(financials.escrowHeld)}`)
  if (monthEnd) {
    balanceLines.push(
      `Month-end ${MONTHS[monthEnd.month - 1] ?? monthEnd.month} ${monthEnd.year} ${money(monthEnd.balance)}`,
    )
  }
  const balanceKnown = financials?.runningBalance != null

  return (
    <SafeAreaView style={styles.container} edges={['bottom', 'left', 'right']}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={onRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
      >
        <PermissionBanner
          snoozeable
          message="Notifications are off, so you’ll miss trip assignments and messages from dispatch."
        />
        {todoEnabled ? (
          <TouchableOpacity
            style={styles.todoCard}
            activeOpacity={0.7}
            onPress={() => router.push('/todo')}
            accessibilityRole="button"
            accessibilityLabel={`To Do: ${dueCount} due. Open To Do.`}
          >
            <Text style={styles.todoTitle}>TO DO{dueCount > 0 ? ` · ${dueCount} due` : ''}</Text>
            {top.length === 0 ? (
              <Text style={styles.todoEmpty}>All caught up</Text>
            ) : (
              top.map((t) => (
                <Text
                  key={t.key}
                  style={[styles.todoRow, t.bucket === 'overdue' && styles.todoOverdue]}
                  numberOfLines={1}
                >
                  {t.title} · #{t.orderNum} · {formatDay(t.due)}
                </Text>
              ))
            )}
          </TouchableOpacity>
        ) : null}

        <ReadyCard refreshKey={refreshKey} />

        <Text style={styles.sectionTitle}>TODAY AT A GLANCE</Text>

        <View style={styles.row}>
          <TouchableOpacity
            style={styles.tappable}
            activeOpacity={0.7}
            onPress={() => router.push('/trips')}
            accessibilityRole="button"
            accessibilityLabel={`Offered trips: ${offeredCount}. Open My Trips.`}
          >
            <MetricCard
              label="Offered Trips"
              value={String(offeredCount)}
              subtitle={offeredCount > 0 ? 'Tap to review' : 'None queued'}
              accent={offeredCount > 0 ? colors.warning : undefined}
            />
          </TouchableOpacity>
          <View style={styles.gap} />
          <TouchableOpacity
            style={styles.tappable}
            activeOpacity={0.7}
            onPress={() => router.push('/trips')}
            accessibilityRole="button"
            accessibilityLabel="Open My Trips"
          >
            <MetricCard
              label="Active Shipments"
              value={trips ? String(trips.activeShipments) : DASH}
              subtitle={trips ? 'Assigned to you' : UNAVAILABLE}
            />
          </TouchableOpacity>
        </View>

        <View style={styles.row}>
          <MetricCard
            label="Account Balance"
            value={money(financials?.runningBalance)}
            subtitle={balanceKnown ? undefined : UNAVAILABLE}
            subtitleLines={balanceLines}
            accent={colors.primary}
          />
          <View style={styles.gap} />
          <MetricCard
            label="Completed (wk)"
            value={trips ? String(trips.completedThisWeek) : DASH}
            subtitle={trips ? 'This week' : UNAVAILABLE}
          />
        </View>

        <View style={styles.row}>
          <MetricCard
            label="Pending Settlement"
            value={money(financials?.pendingSettlement.total)}
            subtitle={
              financials ? `${financials.pendingSettlement.count} awaiting payout` : UNAVAILABLE
            }
            accent={colors.primary}
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.backgroundLight,
  },
  content: {
    padding: spacing.md,
  },
  todoCard: {
    backgroundColor: colors.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.md,
    gap: spacing.xs,
  },
  todoTitle: { fontSize: fontSize.small, fontWeight: '700', color: colors.textSecondary },
  todoEmpty: { fontSize: fontSize.medium, color: colors.textSecondary },
  todoRow: { fontSize: fontSize.medium, fontWeight: '600', color: colors.textPrimary },
  todoOverdue: { color: colors.error },
  sectionTitle: {
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.textSecondary,
    letterSpacing: 1,
    marginBottom: spacing.md,
  },
  row: {
    flexDirection: 'row',
    marginBottom: spacing.md,
  },
  gap: {
    width: spacing.md,
  },
  tappable: {
    flex: 1,
  },
  filler: {
    flex: 1,
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.backgroundLight,
  },
  errorText: {
    fontSize: fontSize.large,
    color: colors.textPrimary,
    textAlign: 'center',
    paddingHorizontal: spacing.lg,
  },
  retryButton: {
    marginTop: spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderRadius: 8,
    backgroundColor: colors.primary,
  },
  retryText: {
    color: colors.background,
    fontWeight: '700',
    fontSize: fontSize.large,
  },
  loadingText: {
    marginTop: spacing.md,
    fontSize: fontSize.large,
    color: colors.textSecondary,
  },
})
