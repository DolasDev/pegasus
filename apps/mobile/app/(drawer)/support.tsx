import React, { useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { useRouter } from 'expo-router'
import { useSupport } from '../../src/support/SupportContext'
import { formatSupportTime, statusLabel } from '../../src/support/format'
import type { SupportThread } from '../../src/services/supportService'
import { borderRadius, colors, fontSize, spacing } from '../../src/theme/colors'

// ---------------------------------------------------------------------------
// Help — the user's support requests to Pegasus support, newest first, and a
// "New request" button. Each row opens the full-screen thread
// (app/support/[id].tsx). Ported from tenant-web's /support page.
// ---------------------------------------------------------------------------

export default function SupportScreen() {
  const router = useRouter()
  const { availability, threads, loaded, error, refresh } = useSupport()
  const [refreshing, setRefreshing] = useState(false)

  const onRefresh = async () => {
    setRefreshing(true)
    await refresh()
    setRefreshing(false)
  }

  if (availability === 'off') {
    return (
      <View style={styles.centered}>
        <Text style={styles.emptyText}>Help isn’t available for your company yet.</Text>
      </View>
    )
  }

  return (
    <View style={styles.container}>
      <View style={styles.toolbar}>
        <Text style={styles.intro}>
          A bug, a question, or something you’d like Pegasus to do. Pegasus support replies here.
        </Text>
        <Pressable
          style={styles.newButton}
          onPress={() => router.push('/support/new')}
          accessibilityRole="button"
        >
          <Text style={styles.newButtonText}>New request</Text>
        </Pressable>
      </View>

      {!loaded ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : (
        <FlatList
          data={threads}
          keyExtractor={(t) => t.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
          contentContainerStyle={threads.length === 0 ? styles.emptyContainer : undefined}
          ListEmptyComponent={
            <View style={styles.centered}>
              <Text style={styles.emptyTitle}>
                {error ? 'Couldn’t load your requests' : 'No requests yet'}
              </Text>
              <Text style={styles.emptyText}>
                {error ? 'Pull down to try again.' : 'Tap “New request” to ask Pegasus support.'}
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <ThreadRow thread={item} onPress={() => router.push(`/support/${item.id}`)} />
          )}
        />
      )}
    </View>
  )
}

function ThreadRow({ thread, onPress }: { thread: SupportThread; onPress: () => void }) {
  return (
    <Pressable
      style={styles.row}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${thread.subject}, ${statusLabel(thread.status)}${thread.unread ? ', new reply' : ''}`}
    >
      <View style={styles.rowTop}>
        <Text style={[styles.title, thread.unread && styles.bold]} numberOfLines={1}>
          {thread.subject}
        </Text>
        <Text style={styles.time}>{formatSupportTime(thread.lastMessageAt)}</Text>
      </View>
      <View style={styles.rowBottom}>
        <Text style={[styles.status, thread.unread && styles.statusUnread]}>
          {statusLabel(thread.status)}
        </Text>
        {thread.unread ? <View style={styles.dot} accessibilityLabel="New reply" /> : null}
      </View>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  toolbar: {
    padding: spacing.md,
    gap: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  intro: { fontSize: fontSize.medium, color: colors.textSecondary },
  newButton: {
    minHeight: 48,
    borderRadius: borderRadius.large,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  newButtonText: { fontSize: fontSize.large, fontWeight: '700', color: colors.textLight },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  emptyContainer: { flexGrow: 1 },
  emptyTitle: {
    fontSize: fontSize.xlarge,
    fontWeight: '700',
    color: colors.textPrimary,
    marginBottom: spacing.sm,
    textAlign: 'center',
  },
  emptyText: { fontSize: fontSize.medium, color: colors.textSecondary, textAlign: 'center' },
  row: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    minHeight: 64,
    gap: 2,
  },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { flex: 1, fontSize: fontSize.large, color: colors.textPrimary },
  bold: { fontWeight: '700' },
  time: { fontSize: fontSize.small, color: colors.textSecondary },
  rowBottom: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  status: { flex: 1, fontSize: fontSize.medium, color: colors.textSecondary },
  statusUnread: { color: colors.info, fontWeight: '600' },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.info },
})
