import React, { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import type {
  ApprovalCrate,
  ApprovalLine,
  ApprovalStatus,
  OrderApprovals,
  ThirdPartyGroup,
} from '@pegasus/domain'
import { ApprovalsService } from '../../services/approvalsService'
import { formatLonghaulSpread } from '../../utils/longhaul-format'
import { logger } from '../../utils/logger'
import { colors, fontSize, spacing, borderRadius, touchTarget } from '../../theme/colors'

// ---------------------------------------------------------------------------
// The shipment screen's Approvals tab, view-only: accessorial approvals, third-
// party services by vendor, and crates. Shown only when /me/driver says
// driverApprovalsEnabled.
//
// Accessorials nobody has decided are collapsed: most are the account's defaults
// and would bury the decided ones. Crates with no service carry no badge,
// because MoveManager doesn't record whether they were approved.
// ---------------------------------------------------------------------------

const STATUS_COLOR: Record<ApprovalStatus, string> = {
  authorized: colors.success,
  cod: colors.info,
  shipper: colors.info,
  not_authorized: colors.error,
  canceled: colors.error,
  pending: colors.pending,
  unknown: colors.textSecondary,
}

function vendorDates(g: ThirdPartyGroup): string | null {
  const parts: string[] = []
  if (g.originDateFrom || g.originDateTo) {
    parts.push(`Origin ${formatLonghaulSpread(g.originDateFrom, g.originDateTo)}`)
  }
  if (g.destinationDateFrom || g.destinationDateTo) {
    parts.push(`Destination ${formatLonghaulSpread(g.destinationDateFrom, g.destinationDateTo)}`)
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

export function ApprovalsTab({ orderNum }: { orderNum: string | number }) {
  const [data, setData] = useState<OrderApprovals | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showPending, setShowPending] = useState(false)

  const load = useCallback(async () => {
    setError(null)
    try {
      setData(await ApprovalsService.get(orderNum))
    } catch (err) {
      logger.warn('Failed to load approvals', err)
      setError(err instanceof Error ? err.message : 'Could not load approvals.')
    }
  }, [orderNum])

  useEffect(() => {
    void load()
  }, [load])

  if (error) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>{error}</Text>
        <TouchableOpacity
          onPress={() => void load()}
          style={styles.button}
          accessibilityRole="button"
        >
          <Text style={styles.buttonText}>Try again</Text>
        </TouchableOpacity>
      </View>
    )
  }
  if (!data) return <ActivityIndicator color={colors.primary} style={styles.spinner} />

  const { accessorials, pendingAccessorials: pending, thirdParty, otherCrates } = data
  if (accessorials.length + pending.length + thirdParty.length + otherCrates.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>No approvals or third-party services on this order.</Text>
      </View>
    )
  }

  return (
    <View>
      {accessorials.length + pending.length > 0 ? (
        <Section title="Accessorial approvals">
          {accessorials.map((l) => (
            <Line key={l.id} line={l} />
          ))}
          {pending.length > 0 ? (
            <TouchableOpacity
              onPress={() => setShowPending((v) => !v)}
              style={styles.pendingToggle}
              accessibilityRole="button"
              accessibilityState={{ expanded: showPending }}
              testID="approvals-pending"
            >
              <Text style={styles.buttonText}>
                {pending.length} not decided yet {showPending ? '▴' : '▾'}
              </Text>
            </TouchableOpacity>
          ) : null}
          {showPending ? pending.map((l) => <Line key={l.id} line={l} />) : null}
        </Section>
      ) : null}

      {thirdParty.length > 0 ? (
        <Section title="Third-party services">
          {thirdParty.map((g) => {
            const dates = vendorDates(g)
            return (
              <View key={g.orderId ?? 'none'} testID={`vendor-${g.orderId ?? 'none'}`}>
                <Text style={styles.vendor}>
                  {g.vendorName ?? 'Vendor not listed'}
                  {g.isQuote ? ' (quote only)' : ''}
                </Text>
                {dates ? <Text style={styles.vendorDates}>{dates}</Text> : null}
                {g.services.map((l) => (
                  <Line key={l.id} line={l} />
                ))}
              </View>
            )
          })}
        </Section>
      ) : null}

      {otherCrates.length > 0 ? (
        <Section title="Other crates">
          {otherCrates.map((c) => (
            <View key={c.id} style={styles.card} testID={`crate-${c.id}`}>
              <Crate crate={c} showQuantity />
            </View>
          ))}
        </Section>
      ) : null}
    </View>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title.toUpperCase()}</Text>
      {children}
    </View>
  )
}

function Line({ line }: { line: ApprovalLine }) {
  const color = STATUS_COLOR[line.status]
  return (
    <View style={styles.card} testID={`approval-${line.id}`}>
      <View style={styles.cardHeader}>
        <Text style={styles.description}>{line.description}</Text>
        <View style={[styles.badge, { borderColor: color }]}>
          <Text style={[styles.badgeText, { color }]}>{line.statusLabel}</Text>
        </View>
      </View>
      {line.where ? <Text style={styles.meta}>{line.where}</Text> : null}
      {line.detail ? <Text style={styles.text}>{line.detail}</Text> : null}
      {line.crate ? <Crate crate={line.crate} showQuantity={line.where === null} /> : null}
    </View>
  )
}

function Crate({ crate, showQuantity }: { crate: ApprovalCrate; showQuantity: boolean }) {
  const facts = [
    showQuantity && crate.quantity !== null ? `Qty ${crate.quantity}` : null,
    crate.room,
    crate.material,
  ].filter(Boolean)
  return (
    <View style={styles.crate}>
      <Text style={styles.crateItem}>{crate.item ?? 'Item not recorded'}</Text>
      {facts.length > 0 ? <Text style={styles.meta}>{facts.join(' · ')}</Text> : null}
      {crate.itemSize ? (
        <Text style={styles.text}>Item {crate.itemSize}</Text>
      ) : (
        <Text style={styles.meta}>Size not recorded</Text>
      )}
      {crate.crateSize ? <Text style={styles.text}>Crate {crate.crateSize}</Text> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  spinner: { marginTop: spacing.xl },
  empty: { alignItems: 'center', padding: spacing.xl, gap: spacing.md },
  emptyText: { fontSize: fontSize.medium, color: colors.textSecondary, textAlign: 'center' },
  button: {
    minHeight: touchTarget.minHeight,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: borderRadius.medium,
    borderWidth: 1,
    borderColor: colors.primary,
  },
  buttonText: { fontSize: fontSize.medium, fontWeight: '600', color: colors.primary },
  pendingToggle: {
    minHeight: touchTarget.minHeight,
    justifyContent: 'center',
    marginBottom: spacing.sm,
  },
  section: { marginBottom: spacing.lg },
  sectionTitle: {
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.textSecondary,
    letterSpacing: 1,
    marginBottom: spacing.sm,
  },
  vendor: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textPrimary },
  vendorDates: { fontSize: fontSize.small, color: colors.textSecondary },
  card: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.large,
    borderWidth: 2,
    borderColor: colors.border,
    padding: spacing.md,
    marginVertical: spacing.xs,
    gap: spacing.xs,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.sm,
  },
  description: { flex: 1, fontSize: fontSize.medium, fontWeight: '700', color: colors.textPrimary },
  badge: {
    borderWidth: 1,
    borderRadius: borderRadius.medium,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
  badgeText: { fontSize: fontSize.small, fontWeight: '700' },
  crate: { gap: 2 },
  crateItem: { fontSize: fontSize.medium, fontWeight: '600', color: colors.textPrimary },
  meta: { fontSize: fontSize.small, color: colors.textSecondary },
  text: { fontSize: fontSize.medium, color: colors.textPrimary },
})
