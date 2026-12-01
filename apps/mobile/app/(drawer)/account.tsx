import React, { useCallback, useState } from 'react'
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
import { useFocusEffect } from 'expo-router'
import { MetricCard } from '../../src/components/MetricCard'
import { getDriverMetrics } from '../../src/services/driverMetrics'
import { logger } from '../../src/utils/logger'
import type { DriverMetrics } from '../../src/types'
import { colors, fontSize, spacing } from '../../src/theme/colors'

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const UNAVAILABLE = 'Unavailable'

type LoadError = 'not_linked' | 'failed'

function money(value: number | null | undefined): string {
  return value == null ? '—' : currency.format(value)
}

/**
 * The driver's own money. The two balances are never summed: the running
 * balance already adds this month's settlements, and the pending total counts
 * the ones not yet paid out, so the same settlement can be in both.
 */
export default function AccountScreen() {
  const [metrics, setMetrics] = useState<DriverMetrics | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [error, setError] = useState<LoadError | null>(null)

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
      logger.error('Failed to load driver account', err)
      setError('failed')
    } finally {
      setIsLoading(false)
      setIsRefreshing(false)
    }
  }, [])

  // Drawer screens stay mounted, so reload on every visit, not just the first.
  useFocusEffect(
    useCallback(() => {
      void load()
    }, [load]),
  )

  const onRefresh = () => {
    setIsRefreshing(true)
    void load()
  }

  const retry = () => {
    setError(null)
    setIsLoading(true)
    void load()
  }

  if (isLoading) {
    return (
      <SafeAreaView style={styles.centered}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={styles.loadingText}>Loading account…</Text>
      </SafeAreaView>
    )
  }

  if (error || !metrics) {
    return (
      <SafeAreaView style={styles.centered}>
        <Text style={styles.errorText}>
          {error === 'not_linked'
            ? "Your account isn't linked to a driver yet — ask your dispatcher."
            : "We couldn't load your account."}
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

  const { financials } = metrics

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
        <View style={styles.row}>
          <MetricCard
            label="Current Balance"
            value={money(financials?.runningBalance)}
            subtitle={financials?.runningBalance == null ? UNAVAILABLE : undefined}
            accent={colors.primary}
          />
        </View>
        <View style={styles.row}>
          <MetricCard
            label="Pending Balance"
            value={money(financials?.pendingSettlement.total)}
            subtitle={
              financials ? `${financials.pendingSettlement.count} awaiting payout` : UNAVAILABLE
            }
            accent={colors.primary}
          />
        </View>
        {financials ? (
          <Text style={styles.note}>
            Pending settlements may already be included in your current balance.
          </Text>
        ) : null}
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
  row: {
    flexDirection: 'row',
    marginBottom: spacing.md,
  },
  note: {
    fontSize: fontSize.small,
    color: colors.textSecondary,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.backgroundLight,
  },
  loadingText: {
    marginTop: spacing.md,
    fontSize: fontSize.large,
    color: colors.textSecondary,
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
})
