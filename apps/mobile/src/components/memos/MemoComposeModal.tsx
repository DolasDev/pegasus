import React, { useEffect, useRef, useState } from 'react'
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
import {
  DRIVER_MEMO_TEXT_MAX,
  driverMemoTextBlocker,
  type DriverMemoRecipientRole,
} from '@pegasus/domain'
import {
  MemoService,
  newMemoKey,
  type DriverMemo,
  type MemoRecipient,
  type MemoType,
} from '../../services/memoService'
import { logger } from '../../utils/logger'
import { colors, fontSize, spacing, borderRadius, touchTarget } from '../../theme/colors'

// ---------------------------------------------------------------------------
// Write a MoveManager order memo to one of the order's coordinators. The office
// sees it on the order and in that coordinator's "Memos I need to acknowledge",
// with the driver's name in the subject.
// ---------------------------------------------------------------------------

interface Props {
  visible: boolean
  orderNum: string | number
  recipients: MemoRecipient[]
  memoTypes: MemoType[]
  onClose: () => void
  onSent: (memo: DriverMemo) => void
}

const TEXT_WARNING = {
  CONTAINS_REJECTED: 'MoveManager won’t accept a memo with the word “rejected”. Please reword it.',
  TOO_LONG: `A memo can be at most ${DRIVER_MEMO_TEXT_MAX} characters.`,
} as const

export function MemoComposeModal({
  visible,
  orderNum,
  recipients,
  memoTypes,
  onClose,
  onSent,
}: Props) {
  const [recipient, setRecipient] = useState<DriverMemoRecipientRole | null>(null)
  const [memoType, setMemoType] = useState<number | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // One key per opening of the sheet: a retry after a failure resends it, so
  // the office never gets two memos for one send.
  const keyRef = useRef(newMemoKey())

  useEffect(() => {
    if (visible) {
      keyRef.current = newMemoKey()
      setRecipient(null)
      setMemoType(null)
      setText('')
      setError(null)
      setBusy(false)
    }
  }, [visible, orderNum])

  // Editing after a failure is a different memo: it gets a new key.
  const edit =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      if (error) keyRef.current = newMemoKey()
      setError(null)
      set(v)
    }

  const blocker = driverMemoTextBlocker(text)
  const warning =
    blocker === 'CONTAINS_REJECTED' || blocker === 'TOO_LONG' ? TEXT_WARNING[blocker] : null

  const close = () => {
    if (!busy) onClose()
  }

  const send = async () => {
    if (!recipient) return setError('Choose who the memo is for.')
    if (memoType === null) return setError('Choose a memo type.')
    if (blocker === 'EMPTY') return setError('Write a message first.')
    if (warning) return setError(warning)
    setBusy(true)
    setError(null)
    try {
      const memo = await MemoService.send(orderNum, {
        clientKey: keyRef.current,
        recipient,
        memoType,
        text,
      })
      onSent(memo)
    } catch (err) {
      logger.error('Memo send failed', err)
      setError(err instanceof Error ? err.message : 'Could not send the memo. Please try again.')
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
          <Text style={styles.headerTitle}>New memo</Text>
          <TouchableOpacity
            onPress={() => void send()}
            disabled={busy}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Send memo"
            testID="memo-send"
          >
            <Text style={[styles.headerAction, styles.send, busy && styles.disabled]}>Send</Text>
          </TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <Text style={styles.order}>#{orderNum}</Text>

          <Text style={styles.label}>To</Text>
          {recipients.map((r) => {
            const selected = recipient === r.role
            return (
              <TouchableOpacity
                key={r.role}
                style={[
                  styles.option,
                  selected && styles.optionSelected,
                  !r.assigned && styles.optionDisabled,
                ]}
                onPress={() => edit(setRecipient)(r.role)}
                disabled={busy || !r.assigned}
                accessibilityRole="radio"
                accessibilityState={{ selected, disabled: !r.assigned }}
                testID={`memo-recipient-${r.role}`}
              >
                <Text style={[styles.optionText, selected && styles.optionTextSelected]}>
                  {r.label}
                </Text>
                <Text style={styles.optionSub}>{r.assigned ? (r.name ?? '') : 'Not assigned'}</Text>
              </TouchableOpacity>
            )
          })}

          <Text style={styles.label}>Type</Text>
          <View style={styles.chips}>
            {memoTypes.map((t) => {
              const selected = memoType === t.code
              return (
                <TouchableOpacity
                  key={t.code}
                  style={[styles.chip, selected && styles.chipSelected]}
                  onPress={() => edit(setMemoType)(t.code)}
                  disabled={busy}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  testID={`memo-type-${t.code}`}
                >
                  <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                    {t.label}
                  </Text>
                </TouchableOpacity>
              )
            })}
          </View>

          <Text style={styles.label}>Message</Text>
          <TextInput
            style={styles.input}
            value={text}
            onChangeText={edit(setText)}
            placeholder="What does the office need to know?"
            maxLength={DRIVER_MEMO_TEXT_MAX}
            multiline
            editable={!busy}
            accessibilityLabel="Memo message"
            testID="memo-text"
          />
          <Text style={styles.counter}>
            {text.trim().length} / {DRIVER_MEMO_TEXT_MAX}
          </Text>
          {warning && !error ? (
            <Text style={styles.warning} testID="memo-warning">
              {warning}
            </Text>
          ) : null}
          {error ? (
            <Text style={styles.error} testID="memo-error">
              {error}
            </Text>
          ) : null}
          {busy ? <ActivityIndicator color={colors.primary} /> : null}
        </ScrollView>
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
    paddingVertical: spacing.sm,
  },
  optionSelected: { borderColor: colors.brand, backgroundColor: colors.backgroundLight },
  optionDisabled: { opacity: 0.45 },
  optionText: { fontSize: fontSize.medium, color: colors.textPrimary },
  optionTextSelected: { fontWeight: '700', color: colors.brand },
  optionSub: { fontSize: fontSize.small, color: colors.textSecondary },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    minHeight: touchTarget.minHeight,
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.medium,
    paddingHorizontal: spacing.md,
  },
  chipSelected: { borderColor: colors.brand, backgroundColor: colors.backgroundLight },
  chipText: { fontSize: fontSize.medium, color: colors.textPrimary },
  chipTextSelected: { fontWeight: '700', color: colors.brand },
  input: {
    minHeight: touchTarget.minHeight * 3,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.medium,
    padding: spacing.md,
    fontSize: fontSize.medium,
    color: colors.textPrimary,
    textAlignVertical: 'top',
  },
  counter: { fontSize: fontSize.small, color: colors.textSecondary, textAlign: 'right' },
  warning: { fontSize: fontSize.medium, color: colors.warning },
  error: { fontSize: fontSize.medium, color: colors.error },
})
