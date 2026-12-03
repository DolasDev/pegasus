import React, { useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import {
  PAPERWORK_METHOD_LABELS,
  PaperworkService,
  newPaperworkKey,
  type PaperworkMethod,
  type PaperworkState,
} from '../services/paperworkService'
import { localDay } from '../utils/itinerary'
import { logger } from '../utils/logger'
import { colors, fontSize, spacing, borderRadius, touchTarget } from '../theme/colors'

// ---------------------------------------------------------------------------
// Tell the office a shipment's paperwork was submitted to the van line. The
// API creates a MoveManager task, due today, for the move's financial
// coordinator; completing it there tells the driver it was received.
// ---------------------------------------------------------------------------

interface Props {
  visible: boolean
  orderNum: string | number
  onClose: () => void
  onSubmitted: (state: PaperworkState) => void
}

const METHODS: PaperworkMethod[] = ['portal', 'email', 'other']
const NOTE_MAX = 500

export function PaperworkSubmitModal({ visible, orderNum, onClose, onSubmitted }: Props) {
  const [method, setMethod] = useState<PaperworkMethod | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // One key per opening of the sheet: a retry after a failure resends it, so
  // the office never gets two tasks for one submission.
  const keyRef = useRef(newPaperworkKey())

  useEffect(() => {
    if (visible) {
      keyRef.current = newPaperworkKey()
      setMethod(null)
      setNote('')
      setError(null)
      setBusy(false)
    }
  }, [visible, orderNum])

  const close = () => {
    if (!busy) onClose()
  }

  const submit = async () => {
    if (!method) {
      setError('Choose how you sent the paperwork.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const state = await PaperworkService.submit(orderNum, {
        clientKey: keyRef.current,
        method,
        note,
        today: localDay(),
      })
      onSubmitted(state)
    } catch (err) {
      logger.error('Paperwork submit failed', err)
      setError(
        err instanceof Error ? err.message : 'Could not send this to the office. Please try again.',
      )
      setBusy(false)
    }
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close}>
      <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
        <View style={styles.header}>
          <TouchableOpacity onPress={close} disabled={busy} hitSlop={12}>
            <Text style={[styles.headerAction, busy && styles.disabled]}>Cancel</Text>
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Paperwork submitted</Text>
          <TouchableOpacity
            onPress={() => void submit()}
            disabled={busy}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Send to the office"
          >
            <Text style={[styles.headerAction, styles.send, busy && styles.disabled]}>Send</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.body}>
          <Text style={styles.order}>#{orderNum}</Text>
          <Text style={styles.help}>
            Let the office know you’ve submitted this shipment’s paperwork. They’ll confirm when
            it’s received.
          </Text>
          <Text style={styles.label}>How did you send it?</Text>
          {METHODS.map((m) => (
            <TouchableOpacity
              key={m}
              style={[styles.option, method === m && styles.optionSelected]}
              onPress={() => setMethod(m)}
              disabled={busy}
              accessibilityRole="radio"
              accessibilityState={{ selected: method === m }}
              testID={`paperwork-method-${m}`}
            >
              <Text style={[styles.optionText, method === m && styles.optionTextSelected]}>
                {PAPERWORK_METHOD_LABELS[m]}
              </Text>
            </TouchableOpacity>
          ))}
          <Text style={styles.label}>Note (optional)</Text>
          <TextInput
            style={styles.input}
            value={note}
            onChangeText={setNote}
            placeholder="e.g. Sent to the van line at 9am"
            maxLength={NOTE_MAX}
            multiline
            editable={!busy}
            accessibilityLabel="Note for the office"
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {busy ? <ActivityIndicator color={colors.primary} /> : null}
        </View>
      </SafeAreaView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerTitle: { fontSize: fontSize.large, fontWeight: '700', color: colors.textPrimary },
  headerAction: { fontSize: fontSize.medium, color: colors.textSecondary },
  send: { color: colors.primary, fontWeight: '700' },
  disabled: { opacity: 0.4 },
  body: { padding: spacing.md, gap: spacing.sm },
  order: { fontSize: fontSize.large, fontWeight: '700', color: colors.textPrimary },
  help: { fontSize: fontSize.medium, color: colors.textSecondary },
  label: {
    fontSize: fontSize.medium,
    fontWeight: '600',
    color: colors.textPrimary,
    marginTop: spacing.sm,
  },
  option: {
    minHeight: touchTarget.minHeight,
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.medium,
    paddingHorizontal: spacing.md,
  },
  optionSelected: { borderColor: colors.brand, backgroundColor: colors.backgroundLight },
  optionText: { fontSize: fontSize.medium, color: colors.textPrimary },
  optionTextSelected: { fontWeight: '700', color: colors.brand },
  input: {
    minHeight: touchTarget.minHeight * 2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.medium,
    padding: spacing.md,
    fontSize: fontSize.medium,
    color: colors.textPrimary,
    textAlignVertical: 'top',
  },
  error: { fontSize: fontSize.medium, color: colors.error },
})
