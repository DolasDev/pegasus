import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useLocalSearchParams } from 'expo-router'
import { ApiError } from '@pegasus/api-http'
import { getPayDetail } from '../src/services/payDetail'
import type { PayDetail } from '../src/types'
import { logger } from '../src/utils/logger'
import {
  activitySections,
  pendingSections,
  type PayEntry,
  type PayGroup,
  type PaySection,
} from '../src/utils/pay-detail'
import { formatMoney, formatPayMonth } from '../src/utils/pay-format'
import { borderRadius, colors, fontSize, spacing, touchTarget } from '../src/theme/colors'

// ---------------------------------------------------------------------------
// The lists behind the Account screen's two balances: settlements awaiting
// payout, and what was posted this month. Read live and never kept, so a failed
// load shows an error rather than old figures. Pending amounts are net and this
// month's settlements are gross, which is how each balance counts them.
// ---------------------------------------------------------------------------

type Tab = 'pending' | 'activity'

type Row =
  | { kind: 'section'; key: string; section: PaySection }
  | { kind: 'group'; key: string; group: PayGroup; open: boolean }
  | { kind: 'entry'; key: string; entry: PayEntry }

/** Flat rows, so the list only draws what is on screen however long a group is. */
function toRows(sections: PaySection[], open: ReadonlySet<string>): Row[] {
  return sections.flatMap((section): Row[] => [
    { kind: 'section', key: `section-${section.key}`, section },
    ...section.groups.flatMap((group): Row[] => {
      const isOpen = open.has(group.key)
      return [
        { kind: 'group', key: `group-${group.key}`, group, open: isOpen },
        ...(isOpen
          ? group.items.map((entry): Row => ({ kind: 'entry', key: `entry-${entry.key}`, entry }))
          : []),
      ]
    }),
  ])
}

export default function PayDetailScreen() {
  const params = useLocalSearchParams<{ tab?: string }>()
  const [tab, setTab] = useState<Tab>(params.tab === 'activity' ? 'activity' : 'pending')
  const [detail, setDetail] = useState<PayDetail | null>(null)
  const [error, setError] = useState<{ message: string; canRetry: boolean } | null>(null)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())

  const load = useCallback(async () => {
    try {
      setDetail(await getPayDetail())
      setError(null)
    } catch (err) {
      logger.warn('Failed to load pay detail', err)
      setDetail(null)
      // The API's own messages are written for the driver; other errors aren't.
      setError(
        err instanceof ApiError
          ? { message: err.message, canRetry: err.code !== 'DRIVER_PAY_DETAIL_DISABLED' }
          : { message: "We couldn't load your pay detail.", canRetry: true },
      )
    } finally {
      setIsRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const rows = useMemo(() => {
    if (!detail) return []
    const sections =
      tab === 'pending' ? pendingSections(detail.pending) : activitySections(detail.activity)
    return toRows(sections, open)
  }, [detail, tab, open])

  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    })

  if (error) {
    return (
      <SafeAreaView style={styles.centered}>
        <Text style={styles.message}>{error.message}</Text>
        {error.canRetry ? (
          <TouchableOpacity
            style={styles.retryButton}
            onPress={() => {
              setError(null)
              void load()
            }}
            accessibilityRole="button"
          >
            <Text style={styles.retryText}>Retry</Text>
          </TouchableOpacity>
        ) : null}
      </SafeAreaView>
    )
  }

  if (!detail) {
    return (
      <SafeAreaView style={styles.centered}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={styles.loadingText}>Loading pay detail…</Text>
      </SafeAreaView>
    )
  }

  const month = formatPayMonth(detail.activity)

  return (
    <SafeAreaView style={styles.container} edges={['bottom', 'left', 'right']}>
      <View style={styles.segments}>
        <Segment label="Pending" on={tab === 'pending'} onPress={() => setTab('pending')} />
        <Segment label="This month" on={tab === 'activity'} onPress={() => setTab('activity')} />
      </View>
      <FlatList
        data={rows}
        keyExtractor={(row) => row.key}
        contentContainerStyle={styles.content}
        ListHeaderComponent={
          tab === 'activity' && rows.length > 0 ? <Text style={styles.month}>{month}</Text> : null
        }
        ListEmptyComponent={
          <Text style={styles.message}>
            {tab === 'pending'
              ? 'No settlements are awaiting payout.'
              : `Nothing has been posted in ${month} yet.`}
          </Text>
        }
        renderItem={({ item }) => <RowView row={item} onToggle={toggle} />}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => {
              setIsRefreshing(true)
              void load()
            }}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
      />
    </SafeAreaView>
  )
}

function RowView({ row, onToggle }: { row: Row; onToggle: (key: string) => void }) {
  if (row.kind === 'section') {
    return (
      <View style={styles.section} testID={row.key}>
        <Text style={styles.sectionTitle}>{row.section.title}</Text>
        <Text style={styles.sectionTotal}>{formatMoney(row.section.total)}</Text>
      </View>
    )
  }

  if (row.kind === 'entry') {
    const { title, lines, amount } = row.entry
    return (
      <View style={styles.entry} accessible>
        <Lines title={title} lines={lines} />
        <Text style={styles.amount}>{formatMoney(amount)}</Text>
      </View>
    )
  }

  const { group, open } = row
  const only = group.items.length === 1 ? group.items[0] : undefined
  if (only) {
    // Nothing to expand: the entry's own details go on the group's card.
    return (
      <View style={styles.card} accessible>
        <Lines
          title={group.title}
          lines={[...group.lines, only.title, ...only.lines].filter((l) => l !== group.title)}
          strong
        />
        <Text style={styles.amount}>{formatMoney(group.total)}</Text>
      </View>
    )
  }
  return (
    <TouchableOpacity
      style={styles.card}
      onPress={() => onToggle(group.key)}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
    >
      <Lines title={group.title} lines={[...group.lines, `${group.items.length} entries`]} strong />
      <Text style={styles.amount}>{formatMoney(group.total)}</Text>
      <Text style={styles.chevron}>{open ? '▴' : '▾'}</Text>
    </TouchableOpacity>
  )
}

function Lines({ title, lines, strong }: { title: string; lines: string[]; strong?: boolean }) {
  return (
    <View style={styles.lines}>
      <Text style={strong ? styles.title : styles.entryTitle}>{title}</Text>
      {lines.map((line) => (
        <Text key={line} style={styles.line}>
          {line}
        </Text>
      ))}
    </View>
  )
}

function Segment({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <TouchableOpacity
      style={[styles.segment, on && styles.segmentOn]}
      onPress={onPress}
      accessibilityRole="tab"
      accessibilityState={{ selected: on }}
      accessibilityLabel={label}
    >
      <Text style={[styles.segmentText, on && styles.segmentTextOn]}>{label}</Text>
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.backgroundLight },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.backgroundLight,
  },
  loadingText: { marginTop: spacing.md, fontSize: fontSize.large, color: colors.textSecondary },
  message: {
    padding: spacing.lg,
    fontSize: fontSize.large,
    color: colors.textPrimary,
    textAlign: 'center',
  },
  retryButton: {
    minHeight: touchTarget.minHeight,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: borderRadius.medium,
    backgroundColor: colors.primary,
  },
  retryText: { color: colors.background, fontWeight: '700', fontSize: fontSize.large },
  segments: {
    flexDirection: 'row',
    margin: spacing.md,
    marginBottom: 0,
    borderRadius: borderRadius.medium,
    borderWidth: 1,
    borderColor: colors.borderDark,
    backgroundColor: colors.background,
    overflow: 'hidden',
  },
  segment: {
    flex: 1,
    minHeight: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentOn: { backgroundColor: colors.primary },
  segmentText: { fontSize: fontSize.medium, fontWeight: '600', color: colors.textPrimary },
  segmentTextOn: { color: colors.textLight },
  content: { padding: spacing.md },
  month: { fontSize: fontSize.large, fontWeight: '700', color: colors.textPrimary },
  section: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: spacing.md,
    marginTop: spacing.md,
    marginBottom: spacing.xs,
  },
  sectionTitle: {
    flex: 1,
    fontSize: fontSize.medium,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  sectionTotal: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textPrimary },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: touchTarget.minHeight,
    marginVertical: spacing.xs,
    padding: spacing.md,
    borderRadius: borderRadius.large,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  entry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  lines: { flex: 1, gap: 2 },
  title: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textPrimary },
  entryTitle: { fontSize: fontSize.medium, color: colors.textPrimary },
  line: { fontSize: fontSize.small, color: colors.textSecondary },
  amount: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textPrimary },
  chevron: { fontSize: fontSize.medium, color: colors.textSecondary },
})
