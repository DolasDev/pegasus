import React, { useEffect, useState } from 'react'
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  TouchableOpacity,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useLocalSearchParams, Stack } from 'expo-router'
import { TripStatusBadge } from '../../src/components/TripStatusBadge'
import { DocumentsTab } from '../../src/components/DocumentsTab'
import { DocumentsDisabled } from '../../src/components/DocumentsDisabled'
import { ChatThreadView } from '../../src/components/chat/ChatThreadView'
import { shipmentRoom } from '../../src/services/chatService'
import { ActivityLaborTab } from '../../src/components/labor/ActivityLaborTab'
import { ApprovalsTab } from '../../src/components/approvals/ApprovalsTab'
import { MemosTab } from '../../src/components/memos/MemosTab'
import { WeightEntryModal } from '../../src/components/WeightEntryModal'
import { TripService } from '../../src/services/tripService'
import { formatLonghaulDate, formatLonghaulSpread } from '../../src/utils/longhaul-format'
import { actualWeightOf } from '../../src/utils/actual-weight'
import type { LonghaulShipment } from '../../src/types/longhaul'
import { colors, fontSize, spacing, borderRadius, touchTarget } from '../../src/theme/colors'

// ---------------------------------------------------------------------------
// Curated shipment detail — mirrors the high-value fields the tenant-web
// operations ShipmentDetail panel shows, grouped for a phone. The one edit on
// Details is the actual weight, when the tenant opted in; the web's coverage and
// comment editors are intentionally not ported.
// ---------------------------------------------------------------------------

type Row = { label: string; value: string }

type ShipmentTab = 'details' | 'documents' | 'approvals' | 'labor' | 'memos' | 'chat'

/** The `?tab=` a link may carry (a chat push opens `?tab=chat`). */
function initialTab(raw: string | undefined): ShipmentTab {
  return raw === 'documents' ||
    raw === 'approvals' ||
    raw === 'labor' ||
    raw === 'memos' ||
    raw === 'chat'
    ? raw
    : 'details'
}

function str(value: unknown): string {
  if (value == null || value === '') return '—'
  return String(value)
}

function join(parts: Array<string | null | undefined>, sep = ', '): string {
  const v = parts.filter((p) => p != null && String(p).trim() !== '').join(sep)
  return v || '—'
}

export default function ShipmentDetailScreen() {
  const { orderNum, tab: tabParam } = useLocalSearchParams<{ orderNum: string; tab?: string }>()
  const [shipment, setShipment] = useState<LonghaulShipment | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<ShipmentTab>(() => initialTab(tabParam))

  // Tenant opt-in for entering weights: off until /me/driver answers, and off if
  // it fails (the API refuses the write either way).
  const [weightEnabled, setWeightEnabled] = useState(false)
  const [enteringWeight, setEnteringWeight] = useState(false)
  // Same for "paperwork submitted" (also needs the site's MoveManager update).
  const [paperworkEnabled, setPaperworkEnabled] = useState(false)
  // Same for order memos (also needs the site's MoveManager to take memos).
  const [memosEnabled, setMemosEnabled] = useState(false)
  // Same for approvals (also needs the site's MoveManager to serve them).
  const [approvalsEnabled, setApprovalsEnabled] = useState(false)
  // Documents are opt-OUT: null while /me/driver is pending (the tab shows a
  // spinner, so a ?tab=documents link fetches nothing for a tenant that turned
  // them off); only an explicit false turns them off, and a failed call turns
  // them on.
  const [documentsEnabled, setDocumentsEnabled] = useState<boolean | null>(null)

  useEffect(() => {
    let active = true
    TripService.getDriverMapping()
      .then((m) => {
        if (!active) return
        setWeightEnabled(m.driverWeightEnabled)
        setPaperworkEnabled(m.driverPaperworkEnabled)
        setMemosEnabled(m.driverMemosEnabled)
        setApprovalsEnabled(m.driverApprovalsEnabled)
        setDocumentsEnabled(m.driverDocumentsEnabled !== false)
      })
      .catch(() => {
        if (active) setDocumentsEnabled(true)
      })
    return () => {
      active = false
    }
  }, [])

  // A second push tap while this screen is already open changes only the param.
  useEffect(() => {
    if (tabParam) setTab(initialTab(tabParam))
  }, [tabParam])

  useEffect(() => {
    let active = true
    async function load() {
      if (!orderNum) return
      setIsLoading(true)
      setError(null)
      try {
        const data = await TripService.getShipment(orderNum)
        if (active) setShipment(data)
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load shipment')
      } finally {
        if (active) setIsLoading(false)
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [orderNum])

  if (isLoading) {
    return (
      <SafeAreaView style={styles.centered} edges={['bottom']}>
        <Stack.Screen options={{ title: `#${orderNum}` }} />
        <ActivityIndicator size="large" color={colors.primary} />
      </SafeAreaView>
    )
  }

  if (error || !shipment) {
    return (
      <SafeAreaView style={styles.centered} edges={['bottom']}>
        <Stack.Screen options={{ title: `#${orderNum}` }} />
        <Text style={styles.emptyTitle}>Couldn’t load shipment</Text>
        <Text style={styles.emptySubtext}>{error ?? 'Shipment not found.'}</Text>
      </SafeAreaView>
    )
  }

  const s = shipment
  const move: Row[] = [
    { label: 'Account', value: str(s.ba_name) },
    { label: 'Move', value: str(s.move_desc) },
    { label: 'Booker', value: str(s.booker_name) },
    { label: 'Driver', value: str(s.driver_name) },
    { label: 'Trip', value: s.TripMaster_id == null ? '—' : `#${s.TripMaster_id}` },
  ]
  const dates: Row[] = [
    { label: 'Pack (spread)', value: formatLonghaulSpread(s.pack_date2, s.plan_pack) },
    { label: 'Pack (actual)', value: formatLonghaulDate(s.pack_actual) },
    { label: 'Load (spread)', value: formatLonghaulSpread(s.load_date2, s.plan_load) },
    { label: 'Load (actual)', value: formatLonghaulDate(s.load_actual) },
    { label: 'SIT', value: formatLonghaulDate(s.sit_date) },
    { label: 'Delivery (spread)', value: formatLonghaulSpread(s.del_date2, s.plan_del) },
    { label: 'Delivery (actual)', value: formatLonghaulDate(s.del_actual) },
  ]
  const locations: Row[] = [
    { label: 'Origin', value: join([s.origin_address1, s.origin_address2]) },
    {
      label: 'Origin city',
      value: join([join([s.shipper_city, s.shipper_state], ', '), s.origin_zip], ' '),
    },
    { label: 'Destination', value: join([s.destination_address1, s.destination_address2]) },
    {
      label: 'Destination city',
      value: join([join([s.consignee_city, s.consignee_state], ', '), s.destination_zip], ' '),
    },
  ]
  const actualWeight = actualWeightOf(s)
  const weight: Row[] = [
    { label: 'Est weight', value: str(s.total_est_wt) },
    {
      label: 'Actual weight',
      value: actualWeight == null ? '—' : `${actualWeight.toLocaleString('en-US')} lbs`,
    },
  ]
  const notes: Row[] = [
    { label: 'Special instructions', value: str(s.disp_instructions) },
    { label: 'Survey remarks', value: str(s.survey_remarks) },
    { label: 'Long distance instructions', value: str(s.pegasus_shadow?.lng_dis_comments) },
  ]

  // A `?tab=` link to a tab this tenant doesn't have lands on Details.
  const missing = (tab === 'memos' && !memosEnabled) || (tab === 'approvals' && !approvalsEnabled)
  const shown: ShipmentTab = missing ? 'details' : tab

  // A row of five is too narrow for "Approvals", so with it the tabs take two
  // rows of up to three. Without it, five fit once "Documents" is shortened.
  const twoRows = approvalsEnabled

  const tabs = (
    <View style={[styles.tabBar, twoRows && styles.tabBarTwoRows]}>
      <Tab
        wide={twoRows}
        label="Details"
        active={shown === 'details'}
        onPress={() => setTab('details')}
      />
      <Tab
        wide={twoRows}
        label={memosEnabled && !twoRows ? 'Docs' : 'Documents'}
        active={shown === 'documents'}
        onPress={() => setTab('documents')}
      />
      {approvalsEnabled ? (
        <Tab
          wide={twoRows}
          label="Approvals"
          active={shown === 'approvals'}
          onPress={() => setTab('approvals')}
        />
      ) : null}
      <Tab
        wide={twoRows}
        label="Labor"
        active={shown === 'labor'}
        onPress={() => setTab('labor')}
      />
      {memosEnabled ? (
        <Tab
          wide={twoRows}
          label="Memos"
          active={shown === 'memos'}
          onPress={() => setTab('memos')}
        />
      ) : null}
      <Tab wide={twoRows} label="Chat" active={shown === 'chat'} onPress={() => setTab('chat')} />
    </View>
  )

  // The chat thread is an inverted FlatList that owns its own scrolling, so
  // it replaces the ScrollView instead of nesting inside it. The header card
  // is dropped there to leave the thread room above the keyboard.
  if (shown === 'chat') {
    const chatOrder = Number(s.order_num)
    return (
      <SafeAreaView style={styles.container} edges={['bottom']}>
        <Stack.Screen options={{ title: `#${s.order_num}` }} />
        <View style={styles.chatHeader}>{tabs}</View>
        <ChatThreadView key={chatOrder} room={shipmentRoom(chatOrder)} />
      </SafeAreaView>
    )
  }

  const header = (
    <>
      <View style={styles.headerCard}>
        <View style={styles.headerRow}>
          <Text style={styles.orderNum}>#{s.order_num}</Text>
          {s.status_status ? <TripStatusBadge status={s.status_status} /> : null}
        </View>
        {s.shipper_name ? <Text style={styles.shipper}>{s.shipper_name}</Text> : null}
      </View>

      {tabs}
    </>
  )

  return (
    <SafeAreaView style={styles.container} edges={['bottom']}>
      <Stack.Screen options={{ title: `#${s.order_num}` }} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {header}

        {shown === 'details' ? (
          <>
            <Section title="Move" rows={move} />
            <Section title="Key dates" rows={dates} />
            <Section title="Locations" rows={locations} stacked />
            <Section title="Weight" rows={weight} />
            {weightEnabled ? (
              <TouchableOpacity
                style={styles.weightButton}
                onPress={() => setEnteringWeight(true)}
                activeOpacity={0.7}
                accessibilityRole="button"
              >
                <Text style={styles.weightButtonText}>
                  {actualWeight == null ? 'Enter actual weight' : 'Change actual weight'}
                </Text>
              </TouchableOpacity>
            ) : null}
            <Section title="Notes" rows={notes} stacked />
          </>
        ) : shown === 'labor' ? (
          <ActivityLaborTab orderNum={s.order_num} />
        ) : shown === 'approvals' ? (
          <ApprovalsTab orderNum={s.order_num} />
        ) : shown === 'memos' ? (
          <MemosTab orderNum={s.order_num} />
        ) : documentsEnabled === null ? (
          <ActivityIndicator style={styles.tabLoading} color={colors.primary} />
        ) : documentsEnabled ? (
          <DocumentsTab orderNum={s.order_num} paperworkEnabled={paperworkEnabled} />
        ) : (
          <DocumentsDisabled />
        )}
      </ScrollView>
      <WeightEntryModal
        visible={enteringWeight}
        orderNum={s.order_num}
        currentWeight={actualWeight}
        onClose={() => setEnteringWeight(false)}
        onSaved={(saved) => {
          setShipment((prev) => (prev ? { ...prev, shadow_weight: saved } : prev))
          setEnteringWeight(false)
        }}
      />
    </SafeAreaView>
  )
}

function Tab({
  label,
  active,
  onPress,
  wide,
}: {
  label: string
  active: boolean
  onPress: () => void
  /** A third of the row, so six tabs wrap into two rows of three. */
  wide?: boolean
}) {
  return (
    <TouchableOpacity
      style={[styles.tab, wide && styles.tabThird, active && styles.tabActive]}
      onPress={onPress}
      activeOpacity={0.7}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
    >
      <Text style={[styles.tabText, active && styles.tabTextActive]}>{label}</Text>
    </TouchableOpacity>
  )
}

function Section({ title, rows, stacked }: { title: string; rows: Row[]; stacked?: boolean }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title.toUpperCase()}</Text>
      <View style={styles.card}>
        {rows.map((r, i) => (
          <View
            key={r.label}
            style={[
              styles.row,
              stacked && styles.rowStacked,
              i === rows.length - 1 && styles.rowLast,
            ]}
          >
            <Text style={[styles.label, stacked && styles.labelStacked]}>{r.label}</Text>
            <Text style={[styles.value, stacked && styles.valueStacked]}>{r.value}</Text>
          </View>
        ))}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.backgroundLight },
  content: { padding: spacing.md },
  chatHeader: { paddingHorizontal: spacing.md, paddingTop: spacing.md, marginBottom: -spacing.md },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    backgroundColor: colors.backgroundLight,
  },
  headerCard: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.large,
    padding: spacing.lg,
    borderWidth: 2,
    borderColor: colors.border,
    marginBottom: spacing.lg,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  orderNum: {
    fontSize: fontSize.xxlarge,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  shipper: {
    fontSize: fontSize.large,
    color: colors.textSecondary,
    marginTop: spacing.xs,
  },
  tabLoading: { marginTop: spacing.xl },
  tabBar: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  tabBarTwoRows: { flexWrap: 'wrap' },
  tab: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: spacing.md,
    borderRadius: borderRadius.medium,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  tabThird: { flexBasis: '30%' },
  tabActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  tabText: { fontSize: fontSize.medium, fontWeight: '600', color: colors.textPrimary },
  tabTextActive: { color: colors.textLight },
  weightButton: {
    minHeight: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: borderRadius.medium,
    backgroundColor: colors.primary,
    marginBottom: spacing.lg,
  },
  weightButtonText: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textLight },
  section: { marginBottom: spacing.lg },
  sectionTitle: {
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.textSecondary,
    letterSpacing: 1,
    marginBottom: spacing.sm,
  },
  card: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.large,
    borderWidth: 2,
    borderColor: colors.border,
    paddingHorizontal: spacing.lg,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  rowStacked: {
    flexDirection: 'column',
    gap: spacing.xs,
  },
  rowLast: {
    borderBottomWidth: 0,
  },
  label: {
    fontSize: fontSize.medium,
    fontWeight: '600',
    color: colors.textSecondary,
    flexShrink: 0,
  },
  labelStacked: {
    fontSize: fontSize.small,
    letterSpacing: 0.3,
  },
  value: {
    fontSize: fontSize.medium,
    color: colors.textPrimary,
    flex: 1,
    textAlign: 'right',
  },
  valueStacked: {
    textAlign: 'left',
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
