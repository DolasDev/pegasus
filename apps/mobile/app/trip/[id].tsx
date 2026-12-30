import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useLocalSearchParams, useRouter, Stack } from 'expo-router'
import { TripStatusBadge } from '../../src/components/TripStatusBadge'
import { EtaEditorModal } from '../../src/components/EtaEditorModal'
import { WeightEntryModal } from '../../src/components/WeightEntryModal'
import { DeliveriesTab } from '../../src/components/trip/DeliveriesTab'
import { PickupsTab, type WeightState } from '../../src/components/trip/PickupsTab'
import { TripResponseCard } from '../../src/components/trip/TripResponseCard'
import { isDriverEtaActivity, isWindowOnlyActivity } from '../../src/utils/driver-eta'
import { activityOwner, groupByShipment } from '../../src/utils/trip-groups'
import { actualWeightOf } from '../../src/utils/actual-weight'
import { localDay } from '../../src/utils/itinerary'
import { logger } from '../../src/utils/logger'
import { TripService } from '../../src/services/tripService'
import { ItineraryService } from '../../src/services/itineraryService'
import { formatLonghaulDate, formatLonghaulSpread } from '../../src/utils/longhaul-format'
import type {
  LonghaulActivity,
  LonghaulTripDetail,
  LonghaulShipment,
} from '../../src/types/longhaul'
import type { ItineraryItem } from '../../src/types/itinerary'
import { colors, fontSize, spacing, borderRadius } from '../../src/theme/colors'

// ---------------------------------------------------------------------------
// Trip detail — four tabs, like the shipment screen's:
//
//   Details     the trip summary.
//   Shipments   the trip's shipments; each opens its shipment screen.
//   Pickups     per shipment: actual weight, and each Pack / Load with its
//               arrival window and "I've arrived".
//   Deliveries  per shipment: the Delivery / SIT-IN ETAs and "I've submitted
//               the paperwork".
//
// A link may carry `?tab=` (the To Do "enter time" task opens Deliveries).
// Every write is gated as on the other screens: the tenant settings from
// /me/driver, and only on the caller's own activities (the API refuses another
// driver's with 403 NOT_YOUR_ACTIVITY).
// ---------------------------------------------------------------------------

type TripTab = 'details' | 'shipments' | 'pickups' | 'deliveries'

/** The `?tab=` a link may carry. */
function initialTab(raw: string | undefined): TripTab {
  return raw === 'shipments' || raw === 'pickups' || raw === 'deliveries' ? raw : 'details'
}

/** The itinerary item key of a longhaul activity (lib/itinerary/longhaul-activity-rows). */
function activityItemKey(activityId: number): string {
  return `longhaul-activity:${activityId}`
}

interface DriverGates {
  driverId: number | null
  etaEnabled: boolean
  weightEnabled: boolean
  paperworkEnabled: boolean
  tripAcceptEnabled: boolean
}

const GATES_OFF: DriverGates = {
  driverId: null,
  etaEnabled: false,
  weightEnabled: false,
  paperworkEnabled: false,
  tripAcceptEnabled: false,
}

export default function TripDetailScreen() {
  const { id, tab: tabParam } = useLocalSearchParams<{ id: string; tab?: string }>()
  const router = useRouter()
  const [trip, setTrip] = useState<LonghaulTripDetail | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<TripTab>(() => initialTab(tabParam))
  const [editing, setEditing] = useState<LonghaulActivity | null>(null)
  // Tenant opt-ins and the caller's driver id. This screen sits outside the
  // drawer's TripsProvider, so it reads /me/driver itself; everything is off
  // until it answers, and off if it fails (the API refuses the writes either way).
  const [gates, setGates] = useState<DriverGates>(GATES_OFF)

  // Pickups: actual weight per order (the trip read carries none), today's
  // itinerary items for "I've arrived", and the weight being entered.
  const [weights, setWeights] = useState<Record<string, WeightState>>({})
  const weightsRequested = useRef(false)
  const [weighing, setWeighing] = useState<string | null>(null)
  const [arrivals, setArrivals] = useState<Map<string, ItineraryItem>>(new Map())
  const arrivalsRequested = useRef(false)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const today = localDay()

  useEffect(() => {
    let active = true
    TripService.getDriverMapping()
      .then((m) => {
        if (!active) return
        setGates({
          driverId: m.longhaulDriverId,
          etaEnabled: m.driverEtaEnabled,
          weightEnabled: m.driverWeightEnabled,
          paperworkEnabled: m.driverPaperworkEnabled,
          tripAcceptEnabled: m.driverTripAcceptEnabled,
        })
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

  // A second link tap while this screen is already open changes only the param.
  useEffect(() => {
    if (tabParam) setTab(initialTab(tabParam))
  }, [tabParam])

  useEffect(() => {
    let active = true
    async function load() {
      if (!id) return
      setIsLoading(true)
      setError(null)
      try {
        const data = await TripService.getTrip(id)
        if (active) setTrip(data)
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load trip')
      } finally {
        if (active) setIsLoading(false)
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [id])

  // "I've arrived" is offered only on today's acts, so today's itinerary is
  // all it needs — read the first time Pickups is shown (it reaches the legacy
  // sources). A failed read just leaves the button off.
  useEffect(() => {
    if (tab !== 'pickups' || arrivalsRequested.current) return
    arrivalsRequested.current = true
    let active = true
    ItineraryService.getMyItinerary(today, today)
      .then((res) => {
        if (!active) return
        const byKey = new Map<string, ItineraryItem>()
        for (const item of res.items) {
          if (item.source.kind === 'longhaul-activity') byKey.set(item.key, item)
        }
        setArrivals(byKey)
      })
      .catch((err) => logger.warn('Could not read today’s itinerary for arrivals', err))
    return () => {
      active = false
    }
  }, [tab, today])

  // Weights load the first time Pickups is shown, one shipment read each.
  const shipmentOrders = useMemo(
    () => (trip?.shipments ?? []).map((s) => String(s.order_num)),
    [trip],
  )
  useEffect(() => {
    if (tab !== 'pickups' || !gates.weightEnabled || weightsRequested.current) return
    if (shipmentOrders.length === 0) return
    weightsRequested.current = true
    for (const orderNum of shipmentOrders) {
      TripService.getShipment(orderNum)
        .then((s) => setWeights((w) => ({ ...w, [orderNum]: s ? actualWeightOf(s) : null })))
        .catch((err) => {
          logger.warn('Could not read the shipment weight', err)
          setWeights((w) => ({ ...w, [orderNum]: null }))
        })
    }
  }, [tab, gates.weightEnabled, shipmentOrders])

  const canEdit = useCallback(
    (a: LonghaulActivity) =>
      gates.driverId != null && activityOwner(a, trip?.driver_id) === gates.driverId,
    [gates.driverId, trip?.driver_id],
  )

  const arrivalItem = useCallback(
    (a: LonghaulActivity) => arrivals.get(activityItemKey(a.id)),
    [arrivals],
  )

  const writeArrived = async (item: ItineraryItem, arrived: string | null) => {
    setBusyKey(item.key)
    try {
      const updated = await ItineraryService.setArrived(item, arrived)
      setArrivals((m) => new Map(m).set(updated.key, updated))
    } catch (err) {
      Alert.alert('Not saved', err instanceof Error ? err.message : 'Please try again.')
    } finally {
      setBusyKey(null)
    }
  }

  // Confirm first: the arrival can reach the customer through the tenant's
  // workflows (e.g. a "your crew has arrived" text). Undo needs no confirm.
  const toggleArrived = (activity: LonghaulActivity, item: ItineraryItem) => {
    if (item.assertion?.arrived) {
      void writeArrived(item, null)
      return
    }
    Alert.alert(
      "I've arrived",
      `Tell dispatch you've arrived for ${item.actName} on order #${item.orderNum}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: "I've arrived", onPress: () => void writeArrived(item, localDay()) },
      ],
    )
  }

  if (isLoading) {
    return (
      <SafeAreaView style={styles.centered} edges={['bottom']}>
        <Stack.Screen options={{ title: `Trip ${id}` }} />
        <ActivityIndicator size="large" color={colors.primary} />
      </SafeAreaView>
    )
  }

  if (error || !trip) {
    return (
      <SafeAreaView style={styles.centered} edges={['bottom']}>
        <Stack.Screen options={{ title: `Trip ${id}` }} />
        <Text style={styles.emptyTitle}>Couldn’t load trip</Text>
        <Text style={styles.emptySubtext}>{error ?? 'Trip not found.'}</Text>
      </SafeAreaView>
    )
  }

  const shipments = trip.shipments ?? []
  const activities = trip.activities ?? []
  const weight = trip.total_actual_lbs ?? trip.total_estimated_lbs

  // Merge the saved row back in place so the card reflects it without a reload.
  const handleEtaSaved = (updated: LonghaulActivity) => {
    setTrip((t) =>
      t
        ? {
            ...t,
            activities: (t.activities ?? []).map((a) =>
              a.id === updated.id ? { ...a, ...updated } : a,
            ),
          }
        : t,
    )
    setEditing(null)
  }

  const tabs = (
    <View style={styles.tabBar}>
      <Tab label="Details" active={tab === 'details'} onPress={() => setTab('details')} />
      <Tab label="Shipments" active={tab === 'shipments'} onPress={() => setTab('shipments')} />
      <Tab label="Pickups" active={tab === 'pickups'} onPress={() => setTab('pickups')} />
      <Tab label="Deliveries" active={tab === 'deliveries'} onPress={() => setTab('deliveries')} />
    </View>
  )

  return (
    <SafeAreaView style={styles.container} edges={['bottom']}>
      <Stack.Screen options={{ title: `Trip ${trip.id}` }} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {tabs}

        {tab === 'details' ? (
          <>
            <View style={styles.summaryCard}>
              <View style={styles.summaryHeader}>
                <Text style={styles.summaryTitle} numberOfLines={2}>
                  Trip {trip.id}
                  {trip.trip_title ? ` · ${trip.trip_title}` : ''}
                </Text>
                <TripStatusBadge status={trip.status_status} />
              </View>
              <Text style={styles.driver}>{trip.driver_name?.trim() || 'Unassigned'}</Text>

              <View style={styles.grid}>
                <Field
                  label="Start"
                  value={formatLonghaulDate(trip.actual_first_day ?? trip.planned_first_day)}
                />
                <Field
                  label="End"
                  value={formatLonghaulDate(trip.actual_last_day ?? trip.planned_last_day)}
                />
                <Field label="Origin" value={trip.origin_geo_code ?? '—'} />
                <Field label="Destination" value={trip.destination_geo_code ?? '—'} />
                <Field
                  label="Weight"
                  value={weight == null ? '—' : weight.toLocaleString('en-US')}
                />
                <Field
                  label="Days"
                  value={trip.total_days == null ? '—' : String(trip.total_days)}
                />
                <Field label="Shipments" value={String(shipments.length)} />
              </View>
            </View>
            {/* Accept / Decline: provisional until the trip's planner answers. The
              API decides who may respond (the trip's driver, while Offered). */}
            {gates.tripAcceptEnabled ? <TripResponseCard tripId={trip.id} /> : null}
          </>
        ) : tab === 'shipments' ? (
          shipments.length === 0 ? (
            <Text style={styles.emptySubtext}>No shipments on this trip.</Text>
          ) : (
            shipments.map((s) => (
              <ShipmentRow
                key={String(s.order_num)}
                shipment={s}
                onPress={() => router.push(`/shipment/${encodeURIComponent(String(s.order_num))}`)}
              />
            ))
          )
        ) : tab === 'pickups' ? (
          <PickupsTab
            groups={groupByShipment(shipments, activities, isWindowOnlyActivity)}
            weights={gates.weightEnabled ? weights : undefined}
            onEnterWeight={setWeighing}
            onEditWindow={gates.etaEnabled ? setEditing : undefined}
            canEdit={canEdit}
            arrivalItem={arrivalItem}
            onArrived={toggleArrived}
            busyKey={busyKey}
            today={today}
          />
        ) : (
          <DeliveriesTab
            groups={groupByShipment(shipments, activities, isDriverEtaActivity)}
            onEditEta={gates.etaEnabled ? setEditing : undefined}
            canEdit={canEdit}
            paperworkEnabled={gates.paperworkEnabled}
          />
        )}
      </ScrollView>
      <EtaEditorModal
        visible={editing != null}
        activity={editing}
        onClose={() => setEditing(null)}
        onSaved={handleEtaSaved}
      />
      <WeightEntryModal
        visible={weighing != null}
        orderNum={weighing ?? ''}
        currentWeight={weighing != null ? (weights[weighing] ?? null) : null}
        onClose={() => setWeighing(null)}
        onSaved={(saved) => {
          if (weighing != null) setWeights((w) => ({ ...w, [weighing]: saved }))
          setWeighing(null)
        }}
      />
    </SafeAreaView>
  )
}

function Tab({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <TouchableOpacity
      style={[styles.tab, active && styles.tabActive]}
      onPress={onPress}
      activeOpacity={0.7}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
    >
      <Text
        style={[styles.tabText, active && styles.tabTextActive]}
        numberOfLines={1}
        adjustsFontSizeToFit
      >
        {label}
      </Text>
    </TouchableOpacity>
  )
}

function ShipmentRow({ shipment, onPress }: { shipment: LonghaulShipment; onPress: () => void }) {
  const origin = [shipment.shipper_city, shipment.shipper_state].filter(Boolean).join(', ')
  const dest = [shipment.consignee_city, shipment.consignee_state].filter(Boolean).join(', ')
  return (
    <TouchableOpacity style={styles.shipmentCard} onPress={onPress} activeOpacity={0.7}>
      <View style={styles.shipmentHeader}>
        <Text style={styles.shipmentOrder}>#{shipment.order_num}</Text>
        <Text style={styles.chevron}>›</Text>
      </View>
      {shipment.shipper_name ? (
        <Text style={styles.shipmentName} numberOfLines={1}>
          {shipment.shipper_name}
        </Text>
      ) : null}
      <Text style={styles.shipmentRoute} numberOfLines={1}>
        {origin || '—'} → {dest || '—'}
      </Text>
      <View style={styles.shipmentDates}>
        <DateChip
          label="Pack"
          value={formatLonghaulSpread(shipment.pack_date2, shipment.plan_pack)}
        />
        <DateChip
          label="Load"
          value={formatLonghaulSpread(shipment.load_date2, shipment.plan_load)}
        />
        <DateChip label="Del" value={formatLonghaulSpread(shipment.del_date2, shipment.plan_del)} />
      </View>
    </TouchableOpacity>
  )
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <Text style={styles.fieldValue} numberOfLines={1}>
        {value}
      </Text>
    </View>
  )
}

function DateChip({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.dateChip}>
      <Text style={styles.dateChipLabel}>{label}</Text>
      <Text style={styles.dateChipValue} numberOfLines={1}>
        {value}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.backgroundLight },
  content: { padding: spacing.md },
  tabBar: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xs,
    borderRadius: borderRadius.medium,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  tabActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  tabText: { fontSize: fontSize.medium, fontWeight: '600', color: colors.textPrimary },
  tabTextActive: { color: colors.textLight },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    backgroundColor: colors.backgroundLight,
  },
  summaryCard: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.large,
    padding: spacing.lg,
    borderWidth: 2,
    borderColor: colors.border,
    marginBottom: spacing.lg,
  },
  summaryHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  summaryTitle: {
    flex: 1,
    fontSize: fontSize.large,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  driver: {
    fontSize: fontSize.medium,
    color: colors.textSecondary,
    marginTop: spacing.xs,
    marginBottom: spacing.md,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  field: { width: '50%', marginBottom: spacing.sm },
  fieldLabel: {
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  fieldValue: {
    fontSize: fontSize.medium,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  shipmentCard: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.large,
    padding: spacing.lg,
    borderWidth: 2,
    borderColor: colors.border,
    marginBottom: spacing.md,
  },
  shipmentHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  shipmentOrder: {
    fontSize: fontSize.large,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  chevron: {
    fontSize: fontSize.xxlarge,
    color: colors.textSecondary,
  },
  shipmentName: {
    fontSize: fontSize.medium,
    fontWeight: '600',
    color: colors.textPrimary,
    marginTop: spacing.xs,
  },
  shipmentRoute: {
    fontSize: fontSize.medium,
    color: colors.textSecondary,
    marginTop: spacing.xs,
    marginBottom: spacing.sm,
  },
  shipmentDates: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  dateChip: {
    flex: 1,
    backgroundColor: colors.backgroundLight,
    borderRadius: borderRadius.medium,
    padding: spacing.sm,
  },
  dateChipLabel: {
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  dateChipValue: {
    fontSize: fontSize.small,
    color: colors.textPrimary,
    marginTop: 2,
  },
  emptyTitle: {
    fontSize: fontSize.xlarge,
    fontWeight: '700',
    color: colors.textPrimary,
    marginBottom: spacing.sm,
    textAlign: 'center',
  },
  emptySubtext: {
    fontSize: fontSize.medium,
    color: colors.textSecondary,
    textAlign: 'center',
  },
})
