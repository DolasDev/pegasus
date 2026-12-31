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
import { useFocusEffect, useRouter } from 'expo-router'
import { MetricCard } from '../../src/components/MetricCard'
import { useTrips } from '../../src/context/TripsContext'
import { getDriverMetrics } from '../../src/services/driverMetrics'
import { logger } from '../../src/utils/logger'
import { formatMoney, formatPayMonth } from '../../src/utils/pay-format'
import type { DriverMetrics } from '../../src/types'
import { colors, fontSize, spacing, touchTarget } from '../../src/theme/colors'

const UNAVAILABLE = 'Unavailable'

type LoadError = 'not_linked' | 'failed'

/**
 * The driver's own money. The two balances are never summed: the running
 * balance already adds this month's settlements, and the pending total counts
 * the ones not yet paid out, so the same settlement can be in both.
 *
 * The totals and the breakdown always show. The links to the lists behind them
 * need the company's setting (driverPayDetailEnabled).
 */
export default function AccountScreen() {
  const router = useRouter()
  const { driverPayDetailEnabled } = useTrips()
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
  const breakdown = financials?.balanceBreakdown ?? null
  const monthEnd = financials?.monthEnd ?? null
  const showLinks = driverPayDetailEnabled && financials !== null
  const openDetail = (tab: 'activity' | 'pending') =>
    router.push({ pathname: '/pay-detail', params: { tab } })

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
            value={formatMoney(financials?.runningBalance)}
            subtitle={financials?.runningBalance == null ? UNAVAILABLE : undefined}
            accent={colors.primary}
          />
        </View>
        {breakdown ? (
          <View style={styles.breakdown}>
            <BreakdownLine id="opening" label="Opening balance" amount={breakdown.opening} />
            <BreakdownLine
              id="settlements"
              label="Settlements this month"
              amount={breakdown.settlements}
            />
            <BreakdownLine
              id="advances"
              label="Advances & payments"
              amount={-breakdown.advancesAndPayments}
            />
            <BreakdownLine
              id="other"
              label="Other deductions"
              amount={-breakdown.otherDeductions}
            />
          </View>
        ) : null}
        {showLinks ? (
          <DetailLink label="See this month's activity" onPress={() => openDetail('activity')} />
        ) : null}
        <View style={styles.row}>
          <MetricCard
            label="Pending Balance"
            value={formatMoney(financials?.pendingSettlement.total)}
            subtitle={
              financials ? `${financials.pendingSettlement.count} awaiting payout` : UNAVAILABLE
            }
            accent={colors.primary}
          />
        </View>
        {showLinks ? (
          <DetailLink label="See pending settlements" onPress={() => openDetail('pending')} />
        ) : null}
        {financials ? (
          <Text style={styles.note}>
            Pending settlements may already be included in your current balance.
          </Text>
        ) : null}
        {financials?.escrowHeld != null ? (
          <View style={styles.row}>
            <MetricCard
              label="Escrow Held"
              value={formatMoney(financials.escrowHeld)}
              subtitle="This month's escrow is already taken out of your current balance."
            />
          </View>
        ) : null}
        {monthEnd ? (
          <View style={styles.row}>
            <MetricCard
              label={`Last Month-End (${formatPayMonth(monthEnd)})`}
              value={formatMoney(monthEnd.balance)}
            />
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  )
}

function BreakdownLine({ id, label, amount }: { id: string; label: string; amount: number }) {
  return (
    <View style={styles.breakdownLine} testID={`breakdown-${id}`} accessible>
      <Text style={styles.breakdownLabel}>{label}</Text>
      <Text style={styles.breakdownAmount}>{formatMoney(amount)}</Text>
    </View>
  )
}

function DetailLink({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <TouchableOpacity style={styles.link} onPress={onPress} accessibilityRole="button">
      <Text style={styles.linkText}>{label}</Text>
      <Text style={styles.linkText}>›</Text>
    </TouchableOpacity>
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
  breakdown: {
    paddingHorizontal: spacing.sm,
    marginBottom: spacing.md,
    gap: spacing.sm,
  },
  breakdownLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  breakdownLabel: {
    flex: 1,
    fontSize: fontSize.medium,
    color: colors.textSecondary,
  },
  breakdownAmount: {
    fontSize: fontSize.medium,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  link: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: touchTarget.minHeight,
    paddingHorizontal: spacing.sm,
    marginBottom: spacing.md,
  },
  linkText: {
    fontSize: fontSize.medium,
    fontWeight: '700',
    color: colors.brand,
  },
  note: {
    marginBottom: spacing.md,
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
