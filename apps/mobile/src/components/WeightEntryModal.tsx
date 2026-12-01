import React, { useEffect, useState } from 'react'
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
import { TripService } from '../services/tripService'
import { logger } from '../utils/logger'
import { parseActualWeight, weightEntryError } from '../utils/actual-weight'
import { colors, fontSize, spacing, borderRadius, touchTarget } from '../theme/colors'

// ---------------------------------------------------------------------------
// Enter a shipment's actual weight. The saved value is the one dispatch sees,
// and the API emits `shipment.actual_weight_entered` on every save.
// ---------------------------------------------------------------------------

interface Props {
  visible: boolean
  orderNum: string | number
  currentWeight: number | null
  onClose: () => void
  onSaved: (weight: number) => void
}

export function WeightEntryModal({ visible, orderNum, currentWeight, onClose, onSaved }: Props) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (visible) {
      setText(currentWeight == null ? '' : String(currentWeight))
      setError(null)
      setBusy(false)
    }
  }, [visible, orderNum, currentWeight])

  const close = () => {
    if (!busy) onClose()
  }

  const save = async () => {
    const weight = parseActualWeight(text)
    if (weight == null) {
      setError(weightEntryError)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const saved = await TripService.saveActualWeight(orderNum, weight)
      onSaved(saved.weight)
    } catch (err) {
      logger.error('Actual weight save failed', err)
      setError(err instanceof Error ? err.message : 'Could not save the weight. Please try again.')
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
          <Text style={styles.headerTitle}>Actual weight</Text>
          <TouchableOpacity
            onPress={() => void save()}
            disabled={busy}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Save actual weight"
          >
            <Text style={[styles.headerAction, styles.save, busy && styles.disabled]}>Save</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.body}>
          <Text style={styles.order}>#{orderNum}</Text>
          <Text style={styles.help}>
            Enter the shipment’s net weight in pounds. This replaces the actual weight dispatch
            sees.
          </Text>
          <TextInput
            style={styles.input}
            value={text}
            onChangeText={setText}
            placeholder="e.g. 8,420"
            keyboardType="number-pad"
            maxLength={7}
            editable={!busy}
            autoFocus
            accessibilityLabel="Actual weight in pounds"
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
  save: { color: colors.primary, fontWeight: '700' },
  disabled: { opacity: 0.4 },
  body: { padding: spacing.md, gap: spacing.md },
  order: { fontSize: fontSize.large, fontWeight: '700', color: colors.textPrimary },
  help: { fontSize: fontSize.medium, color: colors.textSecondary },
  input: {
    minHeight: touchTarget.minHeight,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.medium,
    padding: spacing.md,
    fontSize: fontSize.xlarge,
    color: colors.textPrimary,
  },
  error: { fontSize: fontSize.medium, color: colors.error },
})
