import React, { useEffect, useState } from 'react'
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { borderRadius, colors, fontSize, spacing, touchTarget } from '../theme/colors'
import { reportDriverReady, withdrawDriverReady } from '../services/driverReady'
import type { DriverReadyInput, DriverReadyView } from '../types'
import { formatEtaDate, shiftDateOnly, toDateOnly, todayDateOnly } from '../utils/driver-eta'
import { readyFormError } from '../utils/driver-ready'
import { logger } from '../utils/logger'

// ---------------------------------------------------------------------------
// The driver tells dispatch when and where they'll be ready for their next
// load. It shows on dispatch's Availability board with a phone icon, one step
// below dispatch's own entry.
//
// Steppers instead of a native date picker, like the ETA editor: no new native
// dependency, and big touch targets. A ready date before today means nothing,
// so the stepper stops at today.
// ---------------------------------------------------------------------------

interface Props {
  visible: boolean
  view: DriverReadyView
  onClose: () => void
  onSaved: (view: DriverReadyView) => void
}

/** Start from the driver's own last update, else what the board shows now. */
function initialDraft(view: DriverReadyView): DriverReadyInput {
  const today = todayDateOnly()
  const source = view.driverReport ?? view
  const shown = toDateOnly(source.date ?? null)
  return {
    date: shown && shown > today ? shown : today,
    city: source.city ?? '',
    state: source.state ?? '',
  }
}

export function ReadyEditorModal({ visible, view, onClose, onSaved }: Props) {
  const [draft, setDraft] = useState<DriverReadyInput>(() => initialDraft(view))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (visible) {
      setDraft(initialDraft(view))
      setError(null)
      setBusy(false)
    }
  }, [visible, view])

  const today = todayDateOnly()
  const update = (patch: Partial<DriverReadyInput>) => setDraft((d) => ({ ...d, ...patch }))

  const run = async (action: () => Promise<DriverReadyView>, what: string) => {
    setBusy(true)
    setError(null)
    try {
      onSaved(await action())
    } catch (err) {
      logger.error(`Driver ready ${what} failed`, err)
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.')
      setBusy(false)
    }
  }

  const send = () => {
    const problem = readyFormError(draft)
    if (problem) {
      setError(problem)
      return
    }
    void run(() => reportDriverReady(draft), 'save')
  }

  const close = () => {
    if (!busy) onClose()
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close}>
      <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
        <View style={styles.header}>
          <TouchableOpacity onPress={close} disabled={busy} hitSlop={12}>
            <Text style={[styles.headerAction, busy && styles.disabled]}>Cancel</Text>
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Ready for next load</Text>
          <TouchableOpacity onPress={send} disabled={busy} hitSlop={12}>
            <Text style={[styles.headerAction, styles.save, busy && styles.disabled]}>Send</Text>
          </TouchableOpacity>
        </View>

        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <Text style={styles.hint}>
            Tell dispatch when and where you&apos;ll be empty and ready for your next load.
          </Text>

          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Ready date</Text>
            <View style={styles.stepperRow}>
              <StepButton
                label="‹"
                accessibilityLabel="Previous day"
                onPress={() => update({ date: shiftDateOnly(draft.date, -1) })}
                disabled={busy || draft.date <= today}
              />
              <Text style={styles.stepperValue} testID="ready-date">
                {formatEtaDate(draft.date)}
              </Text>
              <StepButton
                label="›"
                accessibilityLabel="Next day"
                onPress={() => update({ date: shiftDateOnly(draft.date, 1) })}
                disabled={busy}
              />
            </View>
          </View>

          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Where</Text>
            <View style={styles.placeRow}>
              <TextInput
                style={[styles.input, styles.cityInput]}
                value={draft.city}
                onChangeText={(city) => update({ city })}
                placeholder="City"
                accessibilityLabel="City"
                autoCapitalize="words"
                autoCorrect={false}
                maxLength={100}
                editable={!busy}
              />
              <TextInput
                style={[styles.input, styles.stateInput]}
                value={draft.state}
                onChangeText={(state) => update({ state })}
                placeholder="ST"
                accessibilityLabel="State"
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={2}
                editable={!busy}
              />
            </View>
          </View>

          {error ? <Text style={styles.error}>{error}</Text> : null}
          {busy ? <ActivityIndicator color={colors.primary} /> : null}

          {view.driverReport ? (
            <TouchableOpacity
              style={styles.withdraw}
              onPress={() => void run(withdrawDriverReady, 'withdraw')}
              disabled={busy}
              accessibilityRole="button"
            >
              <Text style={styles.withdrawText}>Withdraw my update</Text>
            </TouchableOpacity>
          ) : null}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  )
}

function StepButton({
  label,
  accessibilityLabel,
  onPress,
  disabled,
}: {
  label: string
  accessibilityLabel: string
  onPress: () => void
  disabled: boolean
}) {
  return (
    <TouchableOpacity
      style={[styles.stepButton, disabled && styles.disabled]}
      onPress={onPress}
      disabled={disabled}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
    >
      <Text style={styles.stepButtonText}>{label}</Text>
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.backgroundLight },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    backgroundColor: colors.background,
  },
  headerTitle: { fontSize: fontSize.large, fontWeight: '700', color: colors.textPrimary },
  headerAction: { fontSize: fontSize.medium, color: colors.textSecondary },
  save: { color: colors.primary, fontWeight: '700' },
  disabled: { opacity: 0.4 },
  body: { padding: spacing.md, gap: spacing.md },
  hint: { fontSize: fontSize.medium, color: colors.textSecondary },
  card: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.large,
    borderWidth: 2,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
  },
  sectionTitle: {
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.textSecondary,
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  stepperRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  stepperValue: {
    flex: 1,
    textAlign: 'center',
    fontSize: fontSize.large,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  stepButton: {
    minWidth: touchTarget.minHeight,
    minHeight: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: borderRadius.medium,
    borderWidth: 2,
    borderColor: colors.border,
  },
  stepButtonText: { fontSize: fontSize.xlarge, fontWeight: '700', color: colors.primary },
  placeRow: { flexDirection: 'row', gap: spacing.sm },
  input: {
    minHeight: touchTarget.minHeight,
    borderWidth: 2,
    borderColor: colors.border,
    borderRadius: borderRadius.medium,
    paddingHorizontal: spacing.sm,
    fontSize: fontSize.large,
    color: colors.textPrimary,
    backgroundColor: colors.background,
  },
  cityInput: { flex: 1 },
  stateInput: { width: 72, textAlign: 'center' },
  error: { fontSize: fontSize.medium, color: colors.error, fontWeight: '600' },
  withdraw: { alignItems: 'center', paddingVertical: spacing.md },
  withdrawText: { fontSize: fontSize.medium, color: colors.error, fontWeight: '600' },
})
