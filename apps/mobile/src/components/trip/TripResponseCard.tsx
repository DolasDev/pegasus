import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { ApiError } from '@pegasus/api-http'
import {
  TripResponseService,
  newTripResponseKey,
  type TripResponseKind,
  type TripResponseState,
} from '../../services/tripResponseService'
import { logger } from '../../utils/logger'
import { colors, fontSize, spacing, borderRadius, touchTarget } from '../../theme/colors'

// ---------------------------------------------------------------------------
// Accept / Decline on an Offered trip, on the trip screen's Details tab.
// Shown only when the tenant opted in (/me/driver driverTripAcceptEnabled).
// Both answers are provisional: the trip's planner approves or rejects them,
// and the driver hears back by push (`trip.response_decided`).
// ---------------------------------------------------------------------------

interface Props {
  tripId: string | number
  /** Called after the driver answers, so the screen can refresh the trip. */
  onResponded?: () => void
}

const REASON_MAX = 500

/** One line for where the driver's latest answer stands; null for nothing to say. */
export function responseStatusText(state: TripResponseState): string | null {
  const r = state.latest
  switch (state.blocker) {
    case 'RESPONSE_PENDING':
      return r?.kind === 'decline'
        ? 'You declined this trip. Waiting for your planner to approve.'
        : 'You accepted this trip. Waiting for your planner to approve.'
    case 'ACCEPT_REJECTED':
      return 'Your planner did not approve your acceptance of this trip.'
    case 'DECLINE_APPROVED':
      return 'You declined this trip and your planner approved it.'
    case 'PLANNER_NOT_MAPPED':
      return 'Contact dispatch to respond to this offer.'
    case 'NOT_OFFERED':
      return r?.kind === 'accept' && r.status === 'approved'
        ? 'Your planner approved your acceptance.'
        : null
    case null:
      return r?.kind === 'decline' && r.status === 'rejected'
        ? 'Your planner kept this trip offered to you.'
        : null
    default:
      return null
  }
}

export function TripResponseCard({ tripId, onResponded }: Props) {
  const [state, setState] = useState<TripResponseState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [declining, setDeclining] = useState(false)
  const [reason, setReason] = useState('')
  const [sending, setSending] = useState(false)
  // One key per answer: a retried send of the same answer reuses it.
  const keyRef = useRef<{ action: TripResponseKind; key: string } | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      setState(await TripResponseService.getState(tripId))
    } catch (err) {
      // Not this driver's trip, or the feature is off: show nothing.
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        setState({ latest: null, canRespond: false, blocker: 'NOT_YOUR_TRIP' })
        return
      }
      logger.warn('Failed to load trip response', err)
      setError('Could not load your answer to this trip.')
    }
  }, [tripId])

  useEffect(() => {
    void load()
  }, [load])

  async function send(action: TripResponseKind) {
    if (keyRef.current?.action !== action) {
      keyRef.current = { action, key: newTripResponseKey() }
    }
    setSending(true)
    setError(null)
    try {
      const next = await TripResponseService.respond(tripId, {
        clientKey: keyRef.current.key,
        action,
        ...(action === 'decline' ? { reason } : {}),
      })
      keyRef.current = null
      setState(next)
      setDeclining(false)
      setReason('')
      onResponded?.()
    } catch (err) {
      logger.warn('Failed to send trip response', err)
      setError(err instanceof Error ? err.message : 'Could not send your answer.')
      // A refusal (the trip changed, the planner can't be reached) reloads the state.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        keyRef.current = null
        void load()
      }
    } finally {
      setSending(false)
    }
  }

  function confirmAccept() {
    Alert.alert(
      'Accept this trip?',
      'Your planner will be asked to approve it. The trip stays Offered until they do.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Accept', onPress: () => void send('accept') },
      ],
    )
  }

  if (state === null && !error) {
    return (
      <View style={styles.card}>
        <ActivityIndicator color={colors.primary} />
      </View>
    )
  }
  if (state?.blocker === 'NOT_YOUR_TRIP') return null

  const status = state ? responseStatusText(state) : null
  const latest = state?.latest ?? null
  // The planner's note, on a decided answer the screen still talks about.
  const note = latest && latest.status !== 'pending' && status ? latest.decisionNote : null
  if (!status && !state?.canRespond && !error) return null

  return (
    <View style={styles.card} testID="trip-response-card">
      <Text style={styles.title}>Your answer</Text>
      {status ? (
        <Text style={styles.status} testID="trip-response-status">
          {status}
        </Text>
      ) : null}
      {latest?.status === 'pending' && latest.reason ? (
        <Text style={styles.detail}>Your reason: {latest.reason}</Text>
      ) : null}
      {note ? (
        <Text style={styles.detail} testID="trip-response-note">
          Planner’s note: {note}
        </Text>
      ) : null}
      {error ? (
        <TouchableOpacity onPress={() => void load()} accessibilityRole="button">
          <Text style={styles.error}>{error} Tap to retry.</Text>
        </TouchableOpacity>
      ) : null}

      {state?.canRespond && !declining ? (
        <View style={styles.row}>
          <TouchableOpacity
            style={[styles.button, styles.accept]}
            onPress={confirmAccept}
            disabled={sending}
            accessibilityRole="button"
            testID="trip-response-accept"
          >
            <Text style={styles.buttonText}>Accept</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.button, styles.decline]}
            onPress={() => setDeclining(true)}
            disabled={sending}
            accessibilityRole="button"
            testID="trip-response-decline"
          >
            <Text style={[styles.buttonText, styles.declineText]}>Decline</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {state?.canRespond && declining ? (
        <View style={styles.declineBox}>
          <TextInput
            style={styles.input}
            placeholder="Reason (optional)"
            placeholderTextColor={colors.textDisabled}
            value={reason}
            onChangeText={setReason}
            maxLength={REASON_MAX}
            multiline
            editable={!sending}
            testID="trip-response-reason"
          />
          <View style={styles.row}>
            <TouchableOpacity
              style={[styles.button, styles.decline]}
              onPress={() => {
                setDeclining(false)
                setReason('')
              }}
              disabled={sending}
              accessibilityRole="button"
            >
              <Text style={[styles.buttonText, styles.declineText]}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.button, styles.accept]}
              onPress={() => void send('decline')}
              disabled={sending}
              accessibilityRole="button"
              testID="trip-response-send-decline"
            >
              <Text style={styles.buttonText}>{sending ? 'Sending…' : 'Send decline'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}
      {sending && !declining ? <ActivityIndicator color={colors.primary} /> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.sm,
    padding: spacing.md,
    marginTop: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.medium,
    backgroundColor: colors.background,
  },
  title: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textPrimary },
  status: { fontSize: fontSize.medium, color: colors.textPrimary },
  detail: { fontSize: fontSize.medium, color: colors.textSecondary },
  error: { fontSize: fontSize.medium, color: colors.error },
  row: { flexDirection: 'row', gap: spacing.sm },
  button: {
    flex: 1,
    minHeight: touchTarget.minHeight,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: borderRadius.medium,
    paddingHorizontal: spacing.md,
  },
  accept: { backgroundColor: colors.brand },
  decline: { backgroundColor: colors.background, borderWidth: 1, borderColor: colors.borderDark },
  buttonText: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textLight },
  declineText: { color: colors.textPrimary },
  declineBox: { gap: spacing.sm },
  input: {
    minHeight: 64,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.medium,
    padding: spacing.sm,
    fontSize: fontSize.medium,
    color: colors.textPrimary,
    textAlignVertical: 'top',
  },
})
