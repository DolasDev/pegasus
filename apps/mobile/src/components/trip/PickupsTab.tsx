import React from 'react'
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import type { ShipmentGroup } from '../../utils/trip-groups'
import type { LonghaulActivity } from '../../types/longhaul'
import type { ItineraryItem } from '../../types/itinerary'
import {
  completedOn,
  etaActivityLabel,
  formatArrivalWindow,
  formatEtaDate,
  windowAnchorDay,
} from '../../utils/driver-eta'
import { formatLonghaulSpread } from '../../utils/longhaul-format'
import { formatClock } from '../../chat/format'
import { colors, fontSize, spacing, borderRadius, touchTarget } from '../../theme/colors'

// ---------------------------------------------------------------------------
// Trip screen → Pickups: per shipment, its actual weight and its Pack / Load
// activities — each with its arrival window and "I've arrived".
//
// The window is written to legacy through the driver ETA route (window only:
// no date, no Confirmed). "I've arrived" is the itinerary's act fact, so it
// needs the act's itinerary item: the screen reads today's itinerary and an
// act is offered "I've arrived" only when it is on it — the same today-only
// rule as the Itinerary screen. A recorded arrival can always be undone.
// ---------------------------------------------------------------------------

/** `undefined` = still loading, `null` = none recorded. */
export type WeightState = number | null | undefined

interface Props {
  /** Each shipment with its Pack / Load activities. */
  groups: ShipmentGroup[]
  /** Actual weight per order; absent ⇒ the tenant has driver weights off. */
  weights?: Record<string, WeightState>
  onEnterWeight: (orderNum: string) => void
  /** Absent ⇒ windows are read-only (tenant has driver ETAs off). */
  onEditWindow?: (activity: LonghaulActivity) => void
  /** Is this activity the caller's own (so they may write to it)? */
  canEdit: (activity: LonghaulActivity) => boolean
  /** Today's itinerary item for an activity, if it is on it. */
  arrivalItem: (activity: LonghaulActivity) => ItineraryItem | undefined
  onArrived: (activity: LonghaulActivity, item: ItineraryItem) => void
  /** Item key with a write in flight. */
  busyKey: string | null
  /** The phone's local day, `YYYY-MM-DD`. */
  today: string
}

export function PickupsTab({
  groups,
  weights,
  onEnterWeight,
  onEditWindow,
  canEdit,
  arrivalItem,
  onArrived,
  busyKey,
  today,
}: Props) {
  if (groups.length === 0) {
    return <Text style={styles.empty}>No shipments on this trip.</Text>
  }
  return (
    <>
      {groups.map((g) => (
        <View key={g.orderNum} style={styles.group} testID={`pickups-${g.orderNum}`}>
          <Text style={styles.groupTitle} numberOfLines={1}>
            #{g.orderNum}
            {g.shipperName ? ` · ${g.shipperName}` : ''}
          </Text>
          {weights ? (
            <WeightCard
              orderNum={g.orderNum}
              weight={weights[g.orderNum]}
              onPress={() => onEnterWeight(g.orderNum)}
            />
          ) : null}
          {g.activities.length === 0 ? (
            <Text style={styles.none}>No pack or load on this shipment.</Text>
          ) : (
            g.activities.map((a) => {
              const mine = canEdit(a)
              const item = mine ? arrivalItem(a) : undefined
              return (
                <PickupActivityCard
                  key={a.id}
                  activity={a}
                  onEditWindow={onEditWindow && mine ? () => onEditWindow(a) : undefined}
                  item={item}
                  onArrived={item ? () => onArrived(a, item) : undefined}
                  busy={item != null && busyKey === item.key}
                  today={today}
                />
              )
            })
          )}
        </View>
      ))}
    </>
  )
}

function WeightCard({
  orderNum,
  weight,
  onPress,
}: {
  orderNum: string
  weight: WeightState
  onPress: () => void
}) {
  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Text style={styles.title}>Actual weight</Text>
        {weight === undefined ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : (
          <Text style={styles.value} testID={`weight-${orderNum}`}>
            {weight == null ? 'Not entered' : `${weight.toLocaleString('en-US')} lbs`}
          </Text>
        )}
      </View>
      <TouchableOpacity
        style={styles.button}
        onPress={onPress}
        disabled={weight === undefined}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityLabel={`${weight == null ? 'Enter' : 'Change'} actual weight for #${orderNum}`}
      >
        <Text style={styles.buttonText}>
          {weight == null ? 'Enter actual weight' : 'Change actual weight'}
        </Text>
      </TouchableOpacity>
    </View>
  )
}

function PickupActivityCard({
  activity,
  onEditWindow,
  item,
  onArrived,
  busy,
  today,
}: {
  activity: LonghaulActivity
  onEditWindow?: () => void
  item: ItineraryItem | undefined
  onArrived?: () => void
  busy: boolean
  today: string
}) {
  const label = etaActivityLabel(activity)
  const doneOn = completedOn(activity)
  const window = formatArrivalWindow(
    activity.arrival_window_start,
    activity.arrival_window_end,
    activity.arrival_window_tz,
  )
  const editable = doneOn == null && onEditWindow != null

  // The Itinerary screen's rule: offered on the act's own day until it is done;
  // a recorded arrival can always be undone.
  const mine = item?.assertion ?? null
  const arrived = mine?.arrived ?? null
  const legacyDone = item?.actual != null
  const canArrive =
    item != null && !legacyDone && !mine?.done && (arrived !== null || item.day === today)

  return (
    <View style={styles.card} testID={`pickup-activity-${activity.id}`}>
      <View style={styles.header}>
        <Text style={styles.title} numberOfLines={1}>
          {label}
        </Text>
        {doneOn ? <Text style={styles.done}>Done {formatEtaDate(doneOn)}</Text> : null}
      </View>
      <Text style={styles.sub}>
        Spread: {formatLonghaulSpread(activity.planned_start, activity.planned_end)}
      </Text>
      <Text style={styles.sub}>
        Arrival window:{' '}
        {window ? `${formatEtaDate(windowAnchorDay(activity))}, ${window}` : 'Not set'}
      </Text>
      {arrived ? (
        <Text style={styles.arrived}>
          Arrived {formatClock(arrived.at)}
          {arrived.day !== today ? ` · ${formatEtaDate(arrived.day)}` : ''}
        </Text>
      ) : null}
      {editable || canArrive ? (
        <View style={styles.actions}>
          {editable ? (
            <TouchableOpacity
              style={styles.action}
              onPress={onEditWindow}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel={`Set arrival window for ${label} #${activity.order_num}`}
            >
              <Text style={styles.actionText}>{window ? 'Change window' : 'Set window'}</Text>
            </TouchableOpacity>
          ) : null}
          {canArrive ? (
            <TouchableOpacity
              style={[styles.action, !arrived && styles.actionPrimary]}
              onPress={onArrived}
              disabled={busy}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel={`${arrived ? 'Undo arrived' : "I've arrived"}: ${label} #${activity.order_num}`}
            >
              {busy ? (
                <ActivityIndicator
                  size="small"
                  color={arrived ? colors.primary : colors.textLight}
                />
              ) : (
                <Text style={[styles.actionText, !arrived && styles.actionTextPrimary]}>
                  {arrived ? 'Undo arrived' : 'I’ve arrived'}
                </Text>
              )}
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  group: { marginBottom: spacing.xl },
  groupTitle: {
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.textSecondary,
    letterSpacing: 1,
    marginBottom: spacing.sm,
  },
  card: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.large,
    padding: spacing.lg,
    borderWidth: 2,
    borderColor: colors.border,
    marginBottom: spacing.md,
    gap: spacing.xs,
  },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { flex: 1, fontSize: fontSize.large, fontWeight: '700', color: colors.textPrimary },
  value: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textPrimary },
  done: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textSecondary },
  sub: { fontSize: fontSize.medium, color: colors.textSecondary },
  arrived: { fontSize: fontSize.medium, fontWeight: '700', color: colors.success },
  none: { fontSize: fontSize.medium, color: colors.textSecondary, marginBottom: spacing.md },
  empty: { fontSize: fontSize.medium, color: colors.textSecondary, textAlign: 'center' },
  button: {
    minHeight: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: borderRadius.medium,
    backgroundColor: colors.primary,
    marginTop: spacing.sm,
  },
  buttonText: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textLight },
  actions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  action: {
    flex: 1,
    minHeight: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: borderRadius.medium,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  actionPrimary: { backgroundColor: colors.brand, borderColor: colors.brand },
  actionText: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textPrimary },
  actionTextPrimary: { color: colors.textLight },
})
