import React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { DeliveryEtaCard } from '../DeliveryEtaCard'
import { PaperworkCard } from '../PaperworkCard'
import type { ShipmentGroup } from '../../utils/trip-groups'
import type { LonghaulActivity } from '../../types/longhaul'
import { colors, fontSize, spacing } from '../../theme/colors'

// ---------------------------------------------------------------------------
// Trip screen → Deliveries: per shipment, the Delivery / SIT-IN ETA cards and
// the "I've submitted the paperwork" card.
// ---------------------------------------------------------------------------

interface Props {
  /** Each shipment with its Delivery / SIT-IN activities. */
  groups: ShipmentGroup[]
  /** Absent ⇒ the ETA cards are read-only (tenant has driver ETAs off). */
  onEditEta?: (activity: LonghaulActivity) => void
  /** May this activity's ETA be edited by the caller (it is theirs)? */
  canEdit: (activity: LonghaulActivity) => boolean
  paperworkEnabled: boolean
}

export function DeliveriesTab({ groups, onEditEta, canEdit, paperworkEnabled }: Props) {
  if (groups.length === 0) {
    return <Text style={styles.empty}>No shipments on this trip.</Text>
  }
  return (
    <>
      {groups.map((g) => (
        <View key={g.orderNum} style={styles.group} testID={`deliveries-${g.orderNum}`}>
          <Text style={styles.groupTitle} numberOfLines={1}>
            #{g.orderNum}
            {g.shipperName ? ` · ${g.shipperName}` : ''}
          </Text>
          {g.activities.length === 0 ? (
            <Text style={styles.none}>No delivery on this shipment yet.</Text>
          ) : (
            g.activities.map((a) => (
              <DeliveryEtaCard
                key={a.id}
                activity={a}
                onPress={onEditEta && canEdit(a) ? () => onEditEta(a) : undefined}
              />
            ))
          )}
          {paperworkEnabled ? (
            <PaperworkCard orderNum={g.orderNum} title={`Paperwork · #${g.orderNum}`} />
          ) : null}
        </View>
      ))}
    </>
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
  none: { fontSize: fontSize.medium, color: colors.textSecondary, marginBottom: spacing.md },
  empty: { fontSize: fontSize.medium, color: colors.textSecondary, textAlign: 'center' },
})
