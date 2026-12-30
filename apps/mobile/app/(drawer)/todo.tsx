import React, { useCallback, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  SectionList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useFocusEffect, useRouter } from 'expo-router'
import { AddDocumentModal } from '../../src/components/AddDocumentModal'
import { BlockTaskModal } from '../../src/components/BlockTaskModal'
import { DOCUMENTS_DISABLED_MESSAGE } from '../../src/components/DocumentsDisabled'
import { ItineraryEtaModal, type EtaDraft } from '../../src/components/ItineraryEtaModal'
import { PaperworkSubmitModal } from '../../src/components/PaperworkSubmitModal'
import { WeightEntryModal } from '../../src/components/WeightEntryModal'
import { useTasks } from '../../src/context/TasksContext'
import { useTrips } from '../../src/context/TripsContext'
import { ItineraryService } from '../../src/services/itineraryService'
import { TaskService, snoozeUntilTomorrow } from '../../src/services/taskService'
import type { DriverTask } from '../../src/types/tasks'
import type { ItineraryItem } from '../../src/types/itinerary'
import { formatDay, localDay } from '../../src/utils/itinerary'
import { groupTasks, taskSubject, type TaskOrderGroup } from '../../src/utils/tasks'
import { logger } from '../../src/utils/logger'
import { colors, fontSize, spacing, borderRadius } from '../../src/theme/colors'

// ---------------------------------------------------------------------------
// To Do — the driver's open tasks, computed by the API from their itinerary
// and the order documents (task queue plan, Phase 1). A task clears itself
// when its data arrives: "Mark done" posts the same DONE fact the itinerary's
// button does, "Upload" opens the document modal with the type preset, and
// "Enter time" opens the ETA editor (a trip activity's on its trip screen,
// which writes legacy; any other act's here, window on). "Enter weight" and
// "Submit" (paperwork) open the shipment screen's own forms here, and "Answer"
// opens the offered trip, whose card has no "Can't do it": Decline is that.
// "Later" snoozes until 6 am tomorrow. "Can't do it" blocks the task with a
// reason and tells operations (andon); a blocked task stays on the list, marked,
// until it's done or unblocked.
// ---------------------------------------------------------------------------

type Upload = { orderNum: number; documentType: string }

export default function TodoScreen() {
  const { tasks, meta, loading, error, enabled, refresh } = useTasks()
  const { driverDocumentsEnabled } = useTrips()
  const router = useRouter()
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [upload, setUpload] = useState<Upload | null>(null)
  // The order each form is open for.
  const [weighing, setWeighing] = useState<number | null>(null)
  const [paperwork, setPaperwork] = useState<number | null>(null)
  const [etaItem, setEtaItem] = useState<ItineraryItem | null>(null)
  const [etaBusy, setEtaBusy] = useState(false)
  const [blocking, setBlocking] = useState<DriverTask | null>(null)
  const [blockBusy, setBlockBusy] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(false)

  // One read per visit to the screen (plus pull-to-refresh), never on a timer.
  useFocusEffect(
    useCallback(() => {
      void refresh()
    }, [refresh]),
  )

  const handleRefresh = async () => {
    setIsRefreshing(true)
    await refresh()
    setIsRefreshing(false)
  }

  const act = async (task: DriverTask, run: () => Promise<unknown>, failure: string) => {
    setBusyKey(task.key)
    try {
      await run()
      await refresh()
    } catch (err) {
      logger.warn(failure, err)
      Alert.alert(failure, err instanceof Error ? err.message : 'Please try again.')
    } finally {
      setBusyKey(null)
    }
  }

  /** Load the act the task is about (the editor needs the itinerary item) and open its ETA editor. */
  const openEta = async (task: DriverTask, itemKey: string, day: string) => {
    setBusyKey(task.key)
    try {
      const { items } = await ItineraryService.getMyItinerary(day, day)
      const item = items.find((i) => i.key === itemKey)
      if (item) setEtaItem(item)
      else {
        Alert.alert('Couldn’t find that act', 'It may have moved. Pull to refresh your To Do.')
      }
    } catch (err) {
      logger.warn('Failed to load the act for its ETA', err)
      Alert.alert('Couldn’t open it', err instanceof Error ? err.message : 'Please try again.')
    } finally {
      setBusyKey(null)
    }
  }

  const saveEta = async (eta: EtaDraft | null) => {
    if (!etaItem) return
    setEtaBusy(true)
    try {
      await ItineraryService.setEta(etaItem, eta)
      setEtaItem(null)
      await refresh()
    } catch (err) {
      logger.warn('Failed to save an ETA from To Do', err)
      Alert.alert('Couldn’t save it', err instanceof Error ? err.message : 'Please try again.')
    } finally {
      setEtaBusy(false)
    }
  }

  const doTask = (task: DriverTask) => {
    const target = task.target
    switch (target.kind) {
      case 'upload-document':
        if (!driverDocumentsEnabled) {
          Alert.alert('Documents', DOCUMENTS_DISABLED_MESSAGE)
          return
        }
        setUpload({ orderNum: target.orderNum, documentType: target.documentType })
        return
      case 'mark-done':
        void act(
          task,
          () => ItineraryService.setDone({ key: target.itemKey, day: target.day }, localDay()),
          'Couldn’t mark it done',
        )
        return
      case 'enter-eta':
        if (target.tripId !== null) router.push(`/trip/${target.tripId}?tab=deliveries`)
        else void openEta(task, target.itemKey, target.day)
        return
      case 'respond-trip':
        router.push(`/trip/${target.tripId}`)
        return
      case 'enter-weight':
        setWeighing(target.orderNum)
        return
      case 'submit-paperwork':
        setPaperwork(target.orderNum)
        return
      default:
        // A target a newer API knows and this build doesn't: never guess (an
        // older build guessed mark-done, which is why the API now asks).
        logger.warn('Unknown task target', target)
    }
  }

  const snooze = (task: DriverTask) =>
    void act(task, () => TaskService.snooze(task.key, snoozeUntilTomorrow()), 'Couldn’t snooze it')

  const unblock = (task: DriverTask) =>
    void act(task, () => TaskService.unblock(task.key), 'Couldn’t unblock it')

  const submitBlock = async (reason: string) => {
    if (!blocking) return
    setBlockBusy(true)
    try {
      const { notified } = await TaskService.block(blocking.key, reason, localDay())
      setBlocking(null)
      if (notified === 0 && !blocking.blocked) {
        Alert.alert(
          'Nobody was notified',
          'Neither your dispatcher nor anyone with an operations role is set up in Pegasus. Call the office.',
        )
      }
      await refresh()
    } catch (err) {
      logger.warn('Failed to block a task', err)
      Alert.alert('Couldn’t send it', err instanceof Error ? err.message : 'Please try again.')
    } finally {
      setBlockBusy(false)
    }
  }

  if (loading && !isRefreshing && !meta) {
    return (
      <SafeAreaView style={styles.centered} edges={['bottom', 'left', 'right']}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={styles.centeredText}>Loading your To Do…</Text>
      </SafeAreaView>
    )
  }

  if (error && !meta) {
    return (
      <SafeAreaView style={styles.centered} edges={['bottom', 'left', 'right']}>
        <Text style={styles.emptyTitle}>Couldn’t load your To Do</Text>
        <Text style={styles.emptySubtext}>{error}</Text>
        <TouchableOpacity style={styles.retryButton} onPress={() => void refresh()}>
          <Text style={styles.retryText}>Retry</Text>
        </TouchableOpacity>
      </SafeAreaView>
    )
  }

  if (meta && !enabled) {
    return (
      <SafeAreaView style={styles.centered} edges={['bottom', 'left', 'right']}>
        <Text style={styles.emptyTitle}>To Do is off</Text>
        <Text style={styles.emptySubtext}>Your company hasn’t turned on driver tasks yet.</Text>
      </SafeAreaView>
    )
  }

  const partial = (meta?.failedSources.length ?? 0) + (meta?.unavailable.length ?? 0) > 0
  const sections = groupTasks(tasks).map((s) => ({ ...s, data: s.orders }))

  return (
    <SafeAreaView style={styles.container} edges={['bottom', 'left', 'right']}>
      {partial ? (
        <View style={styles.partialBanner} accessibilityRole="alert">
          <Text style={styles.partialText}>
            Some of your work couldn’t be loaded, so this list may be missing tasks. Pull to
            refresh.
          </Text>
        </View>
      ) : null}
      <SectionList
        sections={sections}
        keyExtractor={(g) => g.key}
        stickySectionHeadersEnabled
        renderSectionHeader={({ section }) => (
          <View style={styles.sectionHeader}>
            <Text
              style={[styles.sectionHeaderText, section.bucket === 'overdue' && styles.overdue]}
            >
              {section.title}
            </Text>
          </View>
        )}
        renderItem={({ item: group }) => (
          <OrderCard
            group={group}
            busyKey={busyKey}
            onOpen={() =>
              router.push(
                group.orderNum === null ? `/trip/${group.tripId}` : `/shipment/${group.orderNum}`,
              )
            }
            onDo={doTask}
            onSnooze={snooze}
            onBlock={setBlocking}
            onUnblock={unblock}
          />
        )}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <View style={styles.centered}>
            <Text style={styles.emptyTitle}>All caught up</Text>
            <Text style={styles.emptySubtext}>
              {meta && meta.hidden > 0
                ? `Nothing to do now (${meta.hidden} snoozed).`
                : 'Nothing to do right now. Pull down to refresh.'}
            </Text>
          </View>
        }
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => void handleRefresh()}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
      />
      <BlockTaskModal
        task={blocking}
        busy={blockBusy}
        onClose={() => setBlocking(null)}
        onSubmit={(reason) => void submitBlock(reason)}
      />
      <ItineraryEtaModal
        item={etaItem}
        busy={etaBusy}
        windowByDefault
        onClose={() => setEtaItem(null)}
        onSave={(eta) => void saveEta(eta)}
      />
      <WeightEntryModal
        visible={weighing !== null}
        orderNum={weighing ?? ''}
        currentWeight={null}
        onClose={() => setWeighing(null)}
        onSaved={() => {
          setWeighing(null)
          void refresh()
        }}
      />
      <PaperworkSubmitModal
        visible={paperwork !== null}
        orderNum={paperwork ?? ''}
        onClose={() => setPaperwork(null)}
        onSubmitted={() => {
          setPaperwork(null)
          void refresh()
        }}
      />
      <AddDocumentModal
        visible={upload !== null}
        orderNum={upload?.orderNum ?? ''}
        initialType={upload?.documentType}
        onClose={() => setUpload(null)}
        onUploaded={() => {
          setUpload(null)
          void refresh()
        }}
      />
    </SafeAreaView>
  )
}

const ACTION_LABELS: Record<string, string> = {
  'mark-done': 'Mark done',
  'upload-document': 'Upload',
  'enter-eta': 'Enter time',
  'respond-trip': 'Answer',
  'enter-weight': 'Enter weight',
  'submit-paperwork': 'Submit',
}

function OrderCard({
  group,
  busyKey,
  onOpen,
  onDo,
  onSnooze,
  onBlock,
  onUnblock,
}: {
  group: TaskOrderGroup
  busyKey: string | null
  onOpen: () => void
  onDo: (t: DriverTask) => void
  onSnooze: (t: DriverTask) => void
  onBlock: (t: DriverTask) => void
  onUnblock: (t: DriverTask) => void
}) {
  return (
    <View style={styles.card}>
      <TouchableOpacity
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={
          group.orderNum === null ? `Open trip ${group.tripId}` : `Open order ${group.orderNum}`
        }
      >
        <Text style={styles.cardTitle}>
          {group.orderNum === null
            ? `Offered trip · #${group.tripId}`
            : `${group.shipperName ?? 'Order'} · #${group.orderNum}`}
        </Text>
      </TouchableOpacity>
      {group.tasks.map((t) => {
        const busy = busyKey === t.key
        return (
          <View key={t.key} style={styles.taskRow} testID={`task-${t.key}`}>
            <View style={styles.taskText}>
              <Text style={styles.taskTitle}>{t.title}</Text>
              <Text style={styles.taskDue}>{formatDay(t.due)}</Text>
              {t.blocked ? <Text style={styles.blocked}>Blocked: {t.blocked.reason}</Text> : null}
              {t.orderNum === null ? null : (
                <TouchableOpacity
                  onPress={() => (t.blocked ? onUnblock(t) : onBlock(t))}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel={`${t.blocked ? 'Unblock' : 'Can’t do it'}: ${t.title}, ${taskSubject(t)}`}
                >
                  <Text style={styles.link}>{t.blocked ? 'Unblock' : 'Can’t do it'}</Text>
                </TouchableOpacity>
              )}
            </View>
            {busy ? <ActivityIndicator size="small" color={colors.primary} /> : null}
            <TouchableOpacity
              onPress={() => onSnooze(t)}
              disabled={busy}
              style={styles.secondaryButton}
              accessibilityRole="button"
              accessibilityLabel={`Later: ${t.title}, ${taskSubject(t)}`}
            >
              <Text style={styles.secondaryText}>Later</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => onDo(t)}
              disabled={busy}
              style={styles.primaryButton}
              accessibilityRole="button"
              accessibilityLabel={`${t.title}, ${taskSubject(t)}`}
            >
              <Text style={styles.primaryText}>{ACTION_LABELS[t.target.kind] ?? 'Open'}</Text>
            </TouchableOpacity>
          </View>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.backgroundLight },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    backgroundColor: colors.backgroundLight,
  },
  centeredText: { marginTop: spacing.md, fontSize: fontSize.large, color: colors.textSecondary },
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
    lineHeight: 22,
  },
  retryButton: {
    marginTop: spacing.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: borderRadius.medium,
    backgroundColor: colors.primary,
  },
  retryText: { color: colors.textLight, fontWeight: '700', fontSize: fontSize.medium },
  partialBanner: {
    backgroundColor: colors.warning,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  partialText: { fontSize: fontSize.medium, color: colors.textPrimary, fontWeight: '600' },
  listContent: { padding: spacing.md, flexGrow: 1 },
  sectionHeader: {
    backgroundColor: colors.backgroundLight,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  sectionHeaderText: { fontSize: fontSize.large, fontWeight: '700', color: colors.textPrimary },
  overdue: { color: colors.error },
  card: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.large,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.sm,
    gap: spacing.sm,
  },
  cardTitle: { fontSize: fontSize.large, fontWeight: '700', color: colors.textPrimary },
  taskRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  taskText: { flex: 1 },
  taskTitle: { fontSize: fontSize.medium, fontWeight: '600', color: colors.textPrimary },
  taskDue: { fontSize: fontSize.small, color: colors.textSecondary },
  blocked: { fontSize: fontSize.small, fontWeight: '700', color: colors.error },
  link: { fontSize: fontSize.small, color: colors.primary, marginTop: 2 },
  primaryButton: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: borderRadius.medium,
    backgroundColor: colors.primary,
  },
  primaryText: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textLight },
  secondaryButton: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: borderRadius.medium,
    borderWidth: 1,
    borderColor: colors.border,
  },
  secondaryText: { fontSize: fontSize.medium, fontWeight: '600', color: colors.textPrimary },
})
