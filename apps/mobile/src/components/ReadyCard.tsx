import React, { useCallback, useEffect, useState } from 'react'
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { colors, fontSize, spacing } from '../theme/colors'
import { getDriverReady } from '../services/driverReady'
import type { DriverReadyView } from '../types'
import { formatEtaDate } from '../utils/driver-eta'
import { formatReadyPlace, readyHiddenNote, readySourceLabel } from '../utils/driver-ready'
import { logger } from '../utils/logger'
import { ReadyEditorModal } from './ReadyEditorModal'

// ---------------------------------------------------------------------------
// Dashboard card: when and where the driver will be ready for their next load,
// exactly as dispatch sees it on Operations → Availability, and (when the
// company allows it) a way to send dispatch an update.
//
// Loads on its own so a failure never costs the driver the rest of the
// dashboard. Renders nothing when there is nothing to show (an API that
// predates the route, or a login not linked to a driver).
// ---------------------------------------------------------------------------

interface Props {
  /** Bumped by the dashboard's pull-to-refresh. */
  refreshKey: number
}

type State =
  | { status: 'loading' }
  | { status: 'hidden' }
  | { status: 'failed' }
  | { status: 'ready'; view: DriverReadyView }

export function ReadyCard({ refreshKey }: Props) {
  const [state, setState] = useState<State>({ status: 'loading' })
  const [editing, setEditing] = useState(false)

  const load = useCallback(async () => {
    try {
      const view = await getDriverReady()
      setState(view ? { status: 'ready', view } : { status: 'hidden' })
    } catch (err) {
      logger.warn('Failed to load driver ready date', err)
      setState({ status: 'failed' })
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  if (state.status === 'loading' || state.status === 'hidden') return null

  if (state.status === 'failed') {
    return (
      <View style={styles.card}>
        <Text style={styles.title}>READY FOR NEXT LOAD</Text>
        <Text style={styles.muted}>Couldn&apos;t load your ready date. Pull down to refresh.</Text>
      </View>
    )
  }

  const { view } = state
  const place = formatReadyPlace(view.city, view.state)
  const hidden = readyHiddenNote(view)

  return (
    <View style={styles.card}>
      <View style={styles.titleRow}>
        <Text style={styles.title}>READY FOR NEXT LOAD</Text>
        {view.canSubmit ? (
          <TouchableOpacity
            onPress={() => setEditing(true)}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Update your ready date"
          >
            <Text style={styles.update}>Update</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {view.date ? <Text style={styles.date}>{formatEtaDate(view.date)}</Text> : null}
      {place ? <Text style={styles.place}>{place}</Text> : null}
      <Text style={styles.muted}>{readySourceLabel(view)}</Text>
      {hidden ? <Text style={styles.note}>{hidden}</Text> : null}

      {view.canSubmit ? (
        <ReadyEditorModal
          visible={editing}
          view={view}
          onClose={() => setEditing(false)}
          onSaved={(next) => {
            setState({ status: 'ready', view: next })
            setEditing(false)
          }}
        />
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.md,
    gap: spacing.xs,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: fontSize.small, fontWeight: '700', color: colors.textSecondary },
  update: { fontSize: fontSize.medium, fontWeight: '700', color: colors.primary },
  date: { fontSize: fontSize.xlarge, fontWeight: '700', color: colors.textPrimary },
  place: { fontSize: fontSize.large, fontWeight: '600', color: colors.textPrimary },
  muted: { fontSize: fontSize.medium, color: colors.textSecondary },
  note: { fontSize: fontSize.small, color: colors.textSecondary, fontStyle: 'italic' },
})
