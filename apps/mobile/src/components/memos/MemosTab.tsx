import React, { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { DRIVER_MEMO_RECIPIENT_LABELS, isDriverMemoRecipient } from '@pegasus/domain'
import {
  MemoService,
  type DriverMemo,
  type DriverMemoStatus,
  type ShipmentMemos,
} from '../../services/memoService'
import { MemoComposeModal } from './MemoComposeModal'
import { logger } from '../../utils/logger'
import { colors, fontSize, spacing, borderRadius, touchTarget } from '../../theme/colors'

// ---------------------------------------------------------------------------
// The shipment screen's Memos tab: memos drivers sent on this order to its ops,
// customer service or finance coordinator, newest first, with whether the
// office acknowledged each one. The order's other MoveManager memos are never
// shown. Shown only when /me/driver says driverMemosEnabled.
// ---------------------------------------------------------------------------

const STATUS: Record<DriverMemoStatus, { label: string; color: string }> = {
  sending: { label: 'Sending', color: colors.pending },
  sent: { label: 'Sent', color: colors.info },
  acknowledged: { label: 'Acknowledged', color: colors.success },
  deleted: { label: 'Removed by office', color: colors.textSecondary },
  failed: { label: 'Not sent', color: colors.error },
  unknown: { label: 'Sent', color: colors.info },
}

function when(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
}

function recipientLine(m: DriverMemo): string {
  const role = isDriverMemoRecipient(m.recipientRole)
    ? DRIVER_MEMO_RECIPIENT_LABELS[m.recipientRole]
    : m.recipientRole
  return m.personName ? `To ${m.personName} (${role.toLowerCase()})` : `To ${role.toLowerCase()}`
}

export function MemosTab({ orderNum }: { orderNum: string | number }) {
  const [data, setData] = useState<ShipmentMemos | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [composing, setComposing] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setData(await MemoService.list(orderNum))
      setError(null)
    } catch (err) {
      logger.warn('Failed to load memos', err)
      setError(err instanceof Error ? err.message : 'Could not load memos.')
    } finally {
      setLoading(false)
    }
  }, [orderNum])

  useEffect(() => {
    void load()
  }, [load])

  if (loading && !data) {
    return <ActivityIndicator color={colors.primary} style={styles.spinner} />
  }

  if (error && !data) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>{error}</Text>
        <TouchableOpacity
          onPress={() => void load()}
          style={styles.retry}
          accessibilityRole="button"
        >
          <Text style={styles.retryText}>Try again</Text>
        </TouchableOpacity>
      </View>
    )
  }

  const memos = data?.memos ?? []
  const canSend = data?.canSend === true && (data?.recipients ?? []).some((r) => r.assigned)

  return (
    <View>
      <TouchableOpacity
        style={[styles.newButton, !canSend && styles.newButtonDisabled]}
        onPress={() => setComposing(true)}
        disabled={!canSend}
        accessibilityRole="button"
        testID="memo-new"
      >
        <Text style={styles.newButtonText}>Write a memo to the office</Text>
      </TouchableOpacity>
      {data && !data.canSend ? (
        <Text style={styles.note} testID="memo-unavailable">
          The office’s MoveManager can’t take memos right now. You can still read the memos below.
        </Text>
      ) : null}

      {memos.length === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.emptyText}>No memos from drivers on this shipment yet.</Text>
        </View>
      ) : (
        memos.map((m) => {
          const s = STATUS[m.status] ?? STATUS.unknown
          return (
            <View key={m.id} style={styles.card} testID={`memo-${m.id}`}>
              <View style={styles.cardHeader}>
                <Text style={styles.recipient}>{recipientLine(m)}</Text>
                <View style={[styles.badge, { borderColor: s.color }]}>
                  <Text style={[styles.badgeText, { color: s.color }]}>{s.label}</Text>
                </View>
              </View>
              <Text style={styles.meta}>
                {[when(m.createdAt), m.driverName, m.memoTypeLabel].filter(Boolean).join(' · ')}
              </Text>
              <Text style={styles.text}>{m.text}</Text>
            </View>
          )
        })
      )}

      {data ? (
        <MemoComposeModal
          visible={composing}
          orderNum={orderNum}
          recipients={data.recipients}
          memoTypes={data.memoTypes}
          onClose={() => setComposing(false)}
          onSent={(memo) => {
            setComposing(false)
            setData((prev) =>
              prev
                ? { ...prev, memos: [memo, ...prev.memos.filter((x) => x.id !== memo.id)] }
                : prev,
            )
            void load()
          }}
        />
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  spinner: { marginTop: spacing.xl },
  newButton: {
    minHeight: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: borderRadius.medium,
    backgroundColor: colors.primary,
    marginBottom: spacing.md,
  },
  newButtonDisabled: { opacity: 0.4 },
  newButtonText: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textLight },
  note: { fontSize: fontSize.small, color: colors.textSecondary, marginBottom: spacing.md },
  empty: { alignItems: 'center', padding: spacing.xl, gap: spacing.md },
  emptyText: { fontSize: fontSize.medium, color: colors.textSecondary, textAlign: 'center' },
  retry: {
    minHeight: touchTarget.minHeight,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: borderRadius.medium,
    borderWidth: 1,
    borderColor: colors.primary,
  },
  retryText: { fontSize: fontSize.medium, fontWeight: '600', color: colors.primary },
  card: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.large,
    borderWidth: 2,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.md,
    gap: spacing.xs,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.sm,
  },
  recipient: { flex: 1, fontSize: fontSize.medium, fontWeight: '700', color: colors.textPrimary },
  badge: {
    borderWidth: 1,
    borderRadius: borderRadius.medium,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
  badgeText: { fontSize: fontSize.small, fontWeight: '700' },
  meta: { fontSize: fontSize.small, color: colors.textSecondary },
  text: { fontSize: fontSize.medium, color: colors.textPrimary },
})
