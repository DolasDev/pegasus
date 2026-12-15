import React, { useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Stack, useLocalSearchParams } from 'expo-router'
import { ApiError } from '@pegasus/api-http'
import { MAX_SUPPORT_BODY_LENGTH } from '@pegasus/domain'
import { useSupportThread } from '../../src/support/useSupportThread'
import { formatSupportTime, statusLabel } from '../../src/support/format'
import type { SupportMessage } from '../../src/services/supportService'
import { borderRadius, colors, fontSize, spacing } from '../../src/theme/colors'

// ---------------------------------------------------------------------------
// One support request: the conversation with Pegasus support and a reply box.
// Pushed on the ROOT stack (app/_layout.tsx) so iOS draws its back chevron;
// opened from Help, a new request, an Activity row or a `support.reply` push.
// Ported from tenant-web's ThreadPane.
// ---------------------------------------------------------------------------

export default function SupportThreadScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  return (
    <SafeAreaView style={styles.container} edges={['bottom']}>
      <SupportThreadView key={id} threadId={id ?? ''} />
    </SafeAreaView>
  )
}

function SupportThreadView({ threadId }: { threadId: string }) {
  const { data, error, sending, sendError, send } = useSupportThread(threadId)
  const [draft, setDraft] = useState('')
  const scroll = useRef<ScrollView>(null)
  const count = data?.messages.length ?? 0
  useEffect(() => {
    if (count > 0) scroll.current?.scrollToEnd({ animated: false })
  }, [count])

  if (!data) {
    if (error) {
      const gone = error instanceof ApiError && error.status === 404
      return (
        <View style={styles.centered}>
          <Stack.Screen options={{ title: 'Help' }} />
          <Text style={styles.emptyText}>
            {gone ? 'That request doesn’t exist or isn’t yours.' : 'Couldn’t load this request.'}
          </Text>
        </View>
      )
    }
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    )
  }

  const { thread, messages } = data
  const tooLong = draft.length > MAX_SUPPORT_BODY_LENGTH
  const canSend = draft.trim().length > 0 && !tooLong && !sending

  const submit = async () => {
    if (!canSend) return
    if (await send(draft)) setDraft('')
  }

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 100 : 0}
    >
      <Stack.Screen options={{ title: thread.subject }} />
      <View style={styles.subheader}>
        <Text style={styles.status}>{statusLabel(thread.status)}</Text>
      </View>
      <ScrollView
        ref={scroll}
        style={styles.flex}
        contentContainerStyle={styles.list}
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
      >
        {messages.map((m) => (
          <Bubble key={m.id} message={m} />
        ))}
      </ScrollView>
      {thread.status === 'resolved' ? (
        <Text style={styles.resolved}>This request is resolved. Writing again reopens it.</Text>
      ) : null}
      {sendError ? (
        <Text style={styles.error} accessibilityRole="alert">
          Couldn’t send: {sendError}. Try again.
        </Text>
      ) : null}
      <View style={styles.composer}>
        <TextInput
          style={[styles.input, tooLong && styles.inputError]}
          value={draft}
          onChangeText={setDraft}
          placeholder="Write a reply…"
          placeholderTextColor={colors.textDisabled}
          multiline
          accessibilityLabel="Reply"
        />
        <Pressable
          style={[styles.send, !canSend && styles.sendDisabled]}
          onPress={submit}
          disabled={!canSend}
          accessibilityRole="button"
          accessibilityLabel="Send reply"
        >
          <Text style={styles.sendText}>{sending ? '…' : 'Send'}</Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  )
}

function Bubble({ message: m }: { message: SupportMessage }) {
  const mine = m.authorKind === 'customer'
  return (
    <View style={[styles.bubbleWrap, mine ? styles.right : styles.left]}>
      <Text style={styles.meta}>
        {mine ? 'You' : m.authorName} · {formatSupportTime(m.createdAt)}
      </Text>
      <View style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleTheirs]}>
        <Text style={[styles.bubbleText, mine && styles.bubbleTextMine]} selectable>
          {m.body}
        </Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.backgroundLight },
  flex: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  emptyText: { fontSize: fontSize.large, color: colors.textSecondary, textAlign: 'center' },
  subheader: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.background,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  status: { fontSize: fontSize.medium, color: colors.textSecondary },
  list: { padding: spacing.md, gap: spacing.md },
  bubbleWrap: { maxWidth: '85%' },
  left: { alignSelf: 'flex-start', alignItems: 'flex-start' },
  right: { alignSelf: 'flex-end', alignItems: 'flex-end' },
  meta: { fontSize: fontSize.small, color: colors.textSecondary, marginBottom: 2 },
  bubble: {
    borderRadius: borderRadius.large,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  bubbleMine: { backgroundColor: colors.primary },
  bubbleTheirs: { backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border },
  bubbleText: { fontSize: fontSize.large, color: colors.textPrimary },
  bubbleTextMine: { color: colors.textLight },
  resolved: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    fontSize: fontSize.small,
    color: colors.textSecondary,
  },
  error: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    fontSize: fontSize.medium,
    color: colors.error,
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.sm,
    padding: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
  input: {
    flex: 1,
    minHeight: 48,
    maxHeight: 140,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: 1,
    borderColor: colors.borderDark,
    borderRadius: borderRadius.large,
    fontSize: fontSize.large,
    color: colors.textPrimary,
  },
  inputError: { borderColor: colors.error },
  send: {
    minHeight: 48,
    paddingHorizontal: spacing.md,
    borderRadius: borderRadius.large,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendDisabled: { opacity: 0.5 },
  sendText: { fontSize: fontSize.large, fontWeight: '700', color: colors.textLight },
})
