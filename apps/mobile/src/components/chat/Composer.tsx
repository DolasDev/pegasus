import React, { useState } from 'react'
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { MAX_CHAT_ATTACHMENTS, MAX_CHAT_BODY_LENGTH } from '@pegasus/domain'
import type { PickedFile } from '../../chat/files'
import {
  canTakePhoto,
  pickDocuments,
  pickPhotos,
  takePhoto,
  type PickResult,
} from '../../chat/pickFiles'
import {
  getPermission,
  openPermissionSettings,
  requestPermission,
  settingsSteps,
} from '../../services/permissions'
import { logger } from '../../utils/logger'
import { borderRadius, colors, fontSize, spacing } from '../../theme/colors'
import { LocalFiles } from './Attachments'

// ---------------------------------------------------------------------------
// The message box, with "+" for a photo or a file. Files are only checked here;
// they upload when the message is sent. The choices are a row rather than a
// modal menu: iOS can't open a picker while a modal is still closing.
// ---------------------------------------------------------------------------

/** Asks for the camera if it has to. True when a photo can be taken. */
async function cameraAllowed(): Promise<boolean> {
  const before = await getPermission('camera')
  if (before === 'blocked') {
    Alert.alert('Camera access is off', `To take a photo, turn it on: ${settingsSteps('camera')}`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Open Settings', onPress: () => void openPermissionSettings() },
    ])
    return false
  }
  return (await requestPermission('camera')) === 'granted'
}

export function Composer({
  onSend,
}: {
  onSend: (body: string, files: readonly PickedFile[]) => Promise<void>
}) {
  const [draft, setDraft] = useState('')
  const [files, setFiles] = useState<PickedFile[]>([])
  const [menu, setMenu] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  const room = MAX_CHAT_ATTACHMENTS - files.length
  const canSend = !busy && (draft.trim() !== '' || files.length > 0)

  const add = async (pick: (room: number) => Promise<PickResult>) => {
    setMenu(false)
    setNote(null)
    setBusy(true)
    try {
      const picked = await pick(room)
      setFiles((now) => [...now, ...picked.files])
      if (picked.problems.length > 0) setNote(picked.problems.join('\n'))
    } catch (error) {
      logger.warn('Chat: picking a file failed', error)
      setNote('That didn’t work. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const camera = async (n: number): Promise<PickResult> => {
    if (await cameraAllowed()) return takePhoto(n)
    return { files: [], problems: [] }
  }

  const submit = async () => {
    const body = draft.trim()
    if (files.length === 0) {
      setDraft('')
      setNote(null)
      void onSend(body, [])
      return
    }
    setBusy(true)
    setNote(null)
    try {
      await onSend(body, files)
      setDraft('')
      setFiles([])
      setMenu(false)
    } catch (error) {
      logger.warn('Chat: could not keep the files to send', error)
      setNote('Couldn’t prepare the files. Check that your phone has free space.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <View style={styles.wrap}>
      {note ? (
        <Text style={styles.note} accessibilityRole="alert">
          {note}
        </Text>
      ) : null}
      {files.length > 0 ? (
        <ScrollView style={styles.files} keyboardShouldPersistTaps="handled">
          <LocalFiles
            files={files}
            onRemove={
              busy ? undefined : (key) => setFiles((now) => now.filter((f) => f.key !== key))
            }
          />
        </ScrollView>
      ) : null}
      {menu ? (
        <View style={styles.menu}>
          {canTakePhoto() ? <Choice label="Take photo" onPress={() => void add(camera)} /> : null}
          <Choice label="Photo library" onPress={() => void add(pickPhotos)} />
          <Choice label="File" onPress={() => void add(pickDocuments)} />
        </View>
      ) : null}
      <View style={styles.row}>
        <Pressable
          style={[styles.plus, (busy || room <= 0) && styles.disabled]}
          onPress={() => setMenu((m) => !m)}
          disabled={busy || room <= 0}
          accessibilityRole="button"
          accessibilityLabel="Add a photo or file"
          accessibilityState={{ expanded: menu }}
        >
          <Text style={styles.plusText}>{menu ? '×' : '+'}</Text>
        </Pressable>
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          editable={!busy}
          placeholder="Message"
          placeholderTextColor={colors.textDisabled}
          multiline
          maxLength={MAX_CHAT_BODY_LENGTH}
          accessibilityLabel="Message"
        />
        <Pressable
          style={[styles.send, !canSend && styles.disabled]}
          onPress={() => void submit()}
          disabled={!canSend}
          accessibilityRole="button"
          accessibilityLabel="Send"
        >
          <Text style={styles.sendText}>Send</Text>
        </Pressable>
      </View>
    </View>
  )
}

function Choice({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable style={styles.choice} onPress={onPress} accessibilityRole="button">
      <Text style={styles.choiceText}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  wrap: {
    padding: spacing.sm,
    gap: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
  note: { fontSize: fontSize.small, color: colors.error },
  files: { maxHeight: 170 },
  menu: { flexDirection: 'row', gap: spacing.sm },
  choice: {
    flex: 1,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: borderRadius.medium,
    borderWidth: 1,
    borderColor: colors.borderDark,
  },
  choiceText: { fontSize: fontSize.small, fontWeight: '700', color: colors.textPrimary },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm },
  plus: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: colors.borderDark,
  },
  plusText: { fontSize: 26, lineHeight: 30, color: colors.textPrimary },
  input: {
    flex: 1,
    minHeight: 48,
    maxHeight: 140,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: 1,
    borderColor: colors.borderDark,
    borderRadius: borderRadius.xl,
    fontSize: fontSize.large,
    color: colors.textPrimary,
  },
  send: {
    minHeight: 48,
    paddingHorizontal: spacing.md,
    borderRadius: borderRadius.xl,
    backgroundColor: colors.primary,
    justifyContent: 'center',
  },
  disabled: { opacity: 0.4 },
  sendText: { color: colors.textLight, fontSize: fontSize.large, fontWeight: '700' },
})
