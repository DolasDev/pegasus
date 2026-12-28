import React, { useState } from 'react'
import { Image, Linking, Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { chatAttachmentKind } from '@pegasus/domain'
import { useAttachmentUrl } from '../../chat/attachmentUrls'
import { fileUri, formatFileSize } from '../../chat/files'
import { ChatService, type ChatAttachment } from '../../services/chatService'
import { logger } from '../../utils/logger'
import { borderRadius, colors, fontSize, spacing } from '../../theme/colors'

// ---------------------------------------------------------------------------
// Files in a chat thread. A received photo is a thumbnail that opens larger;
// anything else, and a photo with no thumbnail, is a tile that opens the
// original in the phone's browser (as the Documents tab does). A thumbnail's
// box has its final size from the start, so a picture arriving doesn't move
// the thread.
// ---------------------------------------------------------------------------

const THUMB = 160

/** Opens the original through a fresh URL. */
function useOpenOriginal(id: string) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const open = async () => {
    setBusy(true)
    setFailed(false)
    try {
      const { url } = await ChatService.getAttachmentUrl(id, 'original')
      if (!url) throw new Error('No URL for the original')
      await Linking.openURL(url)
    } catch (error) {
      logger.warn('Chat: could not open a file', error)
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return { open, busy, failed }
}

type HoldProps = {
  /** The message's own long press (delete): a file would otherwise swallow it. */
  onLongPress?: () => void
}

function FileTile({ file, onLongPress }: { file: ChatAttachment } & HoldProps) {
  const { open, busy, failed } = useOpenOriginal(file.id)
  return (
    <Pressable
      style={[styles.tile, busy && styles.dim]}
      onPress={() => void open()}
      onLongPress={onLongPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={`Open ${file.filename}`}
    >
      <Text style={styles.tileIcon}>📄</Text>
      <View style={styles.tileText}>
        <Text style={styles.tileName} numberOfLines={1} ellipsizeMode="middle">
          {file.filename}
        </Text>
        <Text style={[styles.tileMeta, failed && styles.failed]}>
          {failed ? 'Couldn’t open' : formatFileSize(file.sizeBytes)}
        </Text>
      </View>
    </Pressable>
  )
}

function PhotoViewer({ file, onClose }: { file: ChatAttachment; onClose: () => void }) {
  const { url, unavailable, onBroken } = useAttachmentUrl(file.id, 'web')
  const { open, busy, failed } = useOpenOriginal(file.id)
  return (
    <Modal visible animationType="fade" onRequestClose={onClose}>
      <SafeAreaView style={styles.viewer} edges={['top', 'bottom']}>
        <View style={styles.viewerBar}>
          <Pressable onPress={onClose} accessibilityRole="button" hitSlop={12}>
            <Text style={styles.viewerAction}>Close</Text>
          </Pressable>
          <Text style={styles.viewerTitle} numberOfLines={1} ellipsizeMode="middle">
            {file.filename}
          </Text>
          <Pressable
            onPress={() => void open()}
            disabled={busy}
            accessibilityRole="button"
            hitSlop={12}
          >
            <Text style={[styles.viewerAction, busy && styles.dim]}>Download</Text>
          </Pressable>
        </View>
        {failed ? <Text style={styles.viewerNote}>Couldn’t download</Text> : null}
        {url && !unavailable ? (
          <Image
            source={{ uri: url }}
            style={styles.viewerImage}
            resizeMode="contain"
            onError={onBroken}
            accessibilityLabel={`${file.filename}, larger`}
          />
        ) : (
          <View style={styles.viewerEmpty}>
            <Text style={styles.viewerNote}>
              {unavailable
                ? 'No preview available. Download the photo to see it.'
                : 'Preparing preview…'}
            </Text>
          </View>
        )}
      </SafeAreaView>
    </Modal>
  )
}

function PhotoTile({ file, onLongPress }: { file: ChatAttachment } & HoldProps) {
  const { url, unavailable, onBroken } = useAttachmentUrl(file.id, 'thumb')
  const [open, setOpen] = useState(false)
  if (unavailable) return <FileTile file={file} onLongPress={onLongPress} />
  return (
    <>
      <Pressable
        style={styles.thumb}
        onPress={() => setOpen(true)}
        onLongPress={onLongPress}
        accessibilityRole="button"
        accessibilityLabel={`View ${file.filename}`}
      >
        {url ? (
          <Image source={{ uri: url }} style={styles.thumbImage} onError={onBroken} />
        ) : (
          <Text style={styles.thumbNote}>Preparing preview…</Text>
        )}
      </Pressable>
      {open ? <PhotoViewer file={file} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

/** The files of a message the server has. */
export function MessageAttachments({
  files,
  onLongPress,
}: { files: readonly ChatAttachment[] } & HoldProps) {
  if (files.length === 0) return null
  return (
    <View style={styles.group}>
      {files.map((f) =>
        f.kind === 'image' ? (
          <PhotoTile key={f.id} file={f} onLongPress={onLongPress} />
        ) : (
          <FileTile key={f.id} file={f} onLongPress={onLongPress} />
        ),
      )}
    </View>
  )
}

type LocalFile = { key: string; filename: string; mimeType: string; sizeBytes: number } & (
  { uri: string } | { path: string }
)

/** Files still on this phone: in the composer (removable) or on their way. */
export function LocalFiles({
  files,
  onRemove,
}: {
  files: readonly LocalFile[]
  onRemove?: (key: string) => void
}) {
  if (files.length === 0) return null
  return (
    <View style={styles.group}>
      {files.map((f) => (
        <View key={f.key} style={styles.local}>
          {chatAttachmentKind(f.mimeType) === 'image' ? (
            <Image
              source={{ uri: 'uri' in f ? f.uri : fileUri(f) }}
              style={styles.localImage}
              accessibilityIgnoresInvertColors
            />
          ) : (
            <Text style={styles.tileIcon}>📄</Text>
          )}
          <View style={styles.tileText}>
            <Text style={styles.localName} numberOfLines={1} ellipsizeMode="middle">
              {f.filename}
            </Text>
            <Text style={styles.tileMeta}>{formatFileSize(f.sizeBytes)}</Text>
          </View>
          {onRemove ? (
            <Pressable
              onPress={() => onRemove(f.key)}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${f.filename}`}
              hitSlop={10}
            >
              <Text style={styles.remove}>✕</Text>
            </Pressable>
          ) : null}
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  group: { gap: spacing.xs, marginVertical: 2 },
  dim: { opacity: 0.5 },
  failed: { color: colors.error },
  tile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 48,
    maxWidth: 240,
    paddingHorizontal: spacing.sm,
    borderRadius: borderRadius.medium,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  tileIcon: { fontSize: 22 },
  tileText: { flexShrink: 1 },
  tileName: { fontSize: fontSize.medium, fontWeight: '600', color: colors.textPrimary },
  tileMeta: { fontSize: 12, color: colors.textSecondary },
  thumb: {
    width: THUMB,
    height: THUMB,
    borderRadius: borderRadius.medium,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.borderDark,
  },
  thumbImage: { width: THUMB, height: THUMB },
  thumbNote: { fontSize: 12, color: colors.textPrimary, textAlign: 'center', padding: spacing.sm },
  viewer: { flex: 1, backgroundColor: '#000' },
  viewerBar: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md },
  viewerTitle: {
    flex: 1,
    textAlign: 'center',
    fontSize: fontSize.small,
    color: colors.textLight,
  },
  viewerAction: { fontSize: fontSize.medium, fontWeight: '700', color: colors.textLight },
  viewerImage: { flex: 1 },
  viewerEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  viewerNote: { color: colors.textLight, textAlign: 'center', padding: spacing.md },
  local: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.xs,
    borderRadius: borderRadius.medium,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  localImage: { width: 40, height: 40, borderRadius: borderRadius.small },
  localName: { fontSize: fontSize.small, fontWeight: '600', color: colors.textPrimary },
  remove: {
    fontSize: fontSize.medium,
    color: colors.textSecondary,
    paddingHorizontal: spacing.sm,
  },
})
