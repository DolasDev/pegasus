import React, { useRef, useState } from 'react'
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { useRouter } from 'expo-router'
import Constants from 'expo-constants'
import * as Device from 'expo-device'
import { MAX_SUPPORT_BODY_LENGTH, MAX_SUPPORT_SUBJECT_LENGTH } from '@pegasus/domain'
import { SupportService } from '../../src/services/supportService'
import { useSupport } from '../../src/support/SupportContext'
import { supportDeviceContext } from '../../src/support/format'
import { newClientMessageId } from '../../src/chat/thread-state'
import { borderRadius, colors, fontSize, spacing } from '../../src/theme/colors'

// ---------------------------------------------------------------------------
// New support request. Pushed on the ROOT stack (app/_layout.tsx) so iOS draws
// its back chevron. The subject is required: Steve's alert email carries it,
// and without one the API would use the message's first line, which puts the
// message text in the email. One clientMessageId per draft (see
// useSupportThread): a retry replays the request instead of opening a second
// thread.
// ---------------------------------------------------------------------------

export default function NewSupportRequestScreen() {
  const router = useRouter()
  const { refresh } = useSupport()
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const draftId = useRef(newClientMessageId())

  const subjectOk = subject.trim().length > 0 && subject.length <= MAX_SUPPORT_SUBJECT_LENGTH
  const bodyOk = body.trim().length > 0 && body.length <= MAX_SUPPORT_BODY_LENGTH
  const canSend = subjectOk && bodyOk && !sending

  const submit = async () => {
    if (!canSend) return
    setSending(true)
    setError(null)
    try {
      const { thread } = await SupportService.openThread({
        clientMessageId: draftId.current,
        subject: subject.trim(),
        body: body.trim(),
        context: supportDeviceContext({
          os: Platform.OS,
          osVersion: Platform.Version,
          model: Device.modelName,
          version: Constants.expoConfig?.version,
          build: Constants.nativeBuildVersion,
        }),
      })
      void refresh()
      router.replace(`/support/${thread.id}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error')
      setSending(false)
    }
  }

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 100 : 0}
    >
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <Text style={styles.intro}>
          A bug, a question, or something you’d like Pegasus to do. Pegasus support will reply here,
          and you’ll see it in your Activity.
        </Text>
        <Text style={styles.label}>Subject</Text>
        <TextInput
          style={styles.input}
          value={subject}
          onChangeText={setSubject}
          maxLength={MAX_SUPPORT_SUBJECT_LENGTH}
          placeholder="e.g. Trip dates show the wrong day"
          placeholderTextColor={colors.textDisabled}
          accessibilityLabel="Subject"
        />
        <Text style={styles.label}>What’s going on?</Text>
        <TextInput
          style={[styles.input, styles.body]}
          value={body}
          onChangeText={setBody}
          multiline
          textAlignVertical="top"
          placeholder="What you were doing, what you expected, and what happened instead."
          placeholderTextColor={colors.textDisabled}
          accessibilityLabel="Message"
        />
        <Text style={[styles.hint, body.length > MAX_SUPPORT_BODY_LENGTH && styles.hintError]}>
          {body.length}/{MAX_SUPPORT_BODY_LENGTH} · Your app version and phone model are attached.
        </Text>
        {error ? (
          <Text style={styles.error} accessibilityRole="alert">
            Couldn’t send: {error}. Try again.
          </Text>
        ) : null}
        <View style={styles.actions}>
          <Pressable
            style={[styles.send, !canSend && styles.sendDisabled]}
            onPress={submit}
            disabled={!canSend}
            accessibilityRole="button"
            accessibilityLabel="Send"
          >
            <Text style={styles.sendText}>{sending ? 'Sending…' : 'Send'}</Text>
          </Pressable>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background },
  container: { padding: spacing.md, gap: spacing.sm },
  intro: { fontSize: fontSize.medium, color: colors.textSecondary, marginBottom: spacing.sm },
  label: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textPrimary },
  input: {
    minHeight: 48,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: 1,
    borderColor: colors.borderDark,
    borderRadius: borderRadius.large,
    fontSize: fontSize.large,
    color: colors.textPrimary,
  },
  body: { minHeight: 160 },
  hint: { fontSize: fontSize.small, color: colors.textSecondary },
  hintError: { color: colors.error },
  error: { fontSize: fontSize.medium, color: colors.error },
  actions: { alignItems: 'flex-end', marginTop: spacing.sm },
  send: {
    minHeight: 48,
    minWidth: 120,
    paddingHorizontal: spacing.lg,
    borderRadius: borderRadius.large,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendDisabled: { opacity: 0.5 },
  sendText: { fontSize: fontSize.large, fontWeight: '700', color: colors.textLight },
})
