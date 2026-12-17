import React, { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { PaperworkService, type PaperworkState } from '../services/paperworkService'
import { PaperworkSubmitModal } from './PaperworkSubmitModal'
import { logger } from '../utils/logger'
import { colors, fontSize, spacing, borderRadius, touchTarget } from '../theme/colors'

// ---------------------------------------------------------------------------
// The "paperwork submitted" status and button, on the shipment's Documents tab
// and the trip screen's Deliveries tab. Shown only when
// the tenant opted in and its MoveManager has the update (/me/driver
// driverPaperworkEnabled).
// ---------------------------------------------------------------------------

interface Props {
  orderNum: string | number
  /** Heading; the trip screen lists one card per shipment, so it names the order. */
  title?: string
}

/** A submission time in the phone's own time zone, e.g. "Dec 3, 9:05 AM". */
export function formatPaperworkTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** Who the task went to, for the waiting line. */
function waitingFor(state: PaperworkState): string {
  const s = state.submission
  if (s?.assigneeName) return s.assigneeName
  return s?.assigneeKind === 'dispatcher' ? 'your dispatcher' : 'the office'
}

export function PaperworkCard({ orderNum, title = 'Paperwork' }: Props) {
  const [state, setState] = useState<PaperworkState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const load = useCallback(async () => {
    setError(null)
    try {
      setState(await PaperworkService.getState(orderNum))
    } catch (err) {
      logger.warn('Failed to load paperwork status', err)
      setError('Could not load the paperwork status.')
    }
  }, [orderNum])

  useEffect(() => {
    void load()
  }, [load])

  const s = state?.submission ?? null

  let status: string | null = null
  if (s?.status === 'received') {
    status = `Received by ${s.receivedByName ?? 'the office'}${
      s.receivedAt ? `, ${formatPaperworkTime(s.receivedAt)}` : ''
    }`
  } else if (s?.status === 'submitted' && state) {
    status = `Submitted${s.submittedAt ? ` ${formatPaperworkTime(s.submittedAt)}` : ''}, waiting for ${waitingFor(state)}`
  }

  return (
    <View style={styles.card} testID="paperwork-card">
      <Text style={styles.title}>{title}</Text>
      {state === null && !error ? <ActivityIndicator color={colors.primary} /> : null}
      {status ? (
        <Text
          style={[styles.status, s?.status === 'received' && styles.received]}
          testID="paperwork-status"
        >
          {status}
        </Text>
      ) : null}
      {error ? (
        <TouchableOpacity onPress={() => void load()} accessibilityRole="button">
          <Text style={styles.error}>{error} Tap to retry.</Text>
        </TouchableOpacity>
      ) : null}
      {state?.canSubmit ? (
        <TouchableOpacity
          style={styles.button}
          onPress={() => setSubmitting(true)}
          activeOpacity={0.8}
          accessibilityRole="button"
          testID="paperwork-submit"
        >
          <Text style={styles.buttonText}>
            {s ? 'Submit paperwork again' : 'I’ve submitted the paperwork'}
          </Text>
        </TouchableOpacity>
      ) : null}
      <PaperworkSubmitModal
        visible={submitting}
        orderNum={orderNum}
        onClose={() => setSubmitting(false)}
        onSubmitted={(next) => {
          setState(next)
          setSubmitting(false)
        }}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.sm,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.medium,
    backgroundColor: colors.background,
  },
  title: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textPrimary },
  status: { fontSize: fontSize.medium, color: colors.textSecondary },
  received: { color: colors.delivered, fontWeight: '600' },
  error: { fontSize: fontSize.medium, color: colors.error },
  button: {
    minHeight: touchTarget.minHeight,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: borderRadius.medium,
    backgroundColor: colors.brand,
    paddingHorizontal: spacing.md,
  },
  buttonText: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textLight },
})
