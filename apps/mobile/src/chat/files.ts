import * as FileSystem from 'expo-file-system/legacy'
import {
  chatAttachmentMimeType,
  validateChatAttachment,
  type ChatAttachmentInput,
} from '@pegasus/domain'

// ---------------------------------------------------------------------------
// Files on their way out of the phone. A picker hands back a file in the cache,
// which the OS may empty at any time, so a queued message keeps its own copies
// under the documents directory until it is sent or discarded:
//
//   chat-outbox/<userId>/<clientMessageId>/<n>.<ext>
//
// Only the path RELATIVE to chat-outbox/ is stored: on iOS the documents
// directory itself moves when the app is updated.
// ---------------------------------------------------------------------------

/** A file picked for a message and checked, still where the picker left it. */
export type PickedFile = ChatAttachmentInput & { key: string; uri: string }

/** A file of a message being sent. */
export type OutgoingFile = ChatAttachmentInput & {
  key: string
  /** `file://…` where the picker left it, or a path relative to the outbox folder. */
  path: string
  /** Set once its bytes are in S3, so a resend doesn't upload it again. */
  uploadId?: string
}

const ROOT = 'chat-outbox/'
const root = () => `${FileSystem.documentDirectory ?? ''}${ROOT}`
const userDir = (userId: string) => `${encodeURIComponent(userId)}/`
const messageDir = (userId: string, clientMessageId: string) =>
  `${userDir(userId)}${encodeURIComponent(clientMessageId)}/`

/** Where the file is right now. */
export function fileUri(file: Pick<OutgoingFile, 'path'>): string {
  return /^[a-z]+:/i.test(file.path) ? file.path : `${root()}${file.path}`
}

/** The file's real size, or null when it isn't there. */
export async function fileSize(uri: string): Promise<number | null> {
  const info = await FileSystem.getInfoAsync(uri)
  return info.exists && !info.isDirectory ? info.size : null
}

/** Copies a message's files to storage the OS won't clear. */
export async function keepFiles(
  userId: string,
  clientMessageId: string,
  files: readonly PickedFile[],
): Promise<OutgoingFile[]> {
  const dir = messageDir(userId, clientMessageId)
  await FileSystem.makeDirectoryAsync(`${root()}${dir}`, { intermediates: true })
  try {
    const kept: OutgoingFile[] = []
    for (const [i, { uri, ...file }] of files.entries()) {
      const ext = /\.[A-Za-z0-9]{1,8}$/.exec(file.filename)?.[0] ?? ''
      const path = `${dir}${i}${ext}`
      await FileSystem.copyAsync({ from: uri, to: `${root()}${path}` })
      kept.push({ ...file, path })
    }
    return kept
  } catch (error) {
    await dropFiles(userId, clientMessageId)
    throw error
  }
}

/** Deletes a message's copies. Never throws: a leftover is swept up later. */
export async function dropFiles(userId: string, clientMessageId: string): Promise<void> {
  await FileSystem.deleteAsync(`${root()}${messageDir(userId, clientMessageId)}`, {
    idempotent: true,
  }).catch(() => undefined)
}

/** Deletes this user's copies that belong to no queued message (a crash mid-send). */
export async function sweepFiles(userId: string, queuedIds: ReadonlySet<string>): Promise<void> {
  const dir = `${root()}${userDir(userId)}`
  if (!(await FileSystem.getInfoAsync(dir)).exists) return
  for (const name of await FileSystem.readDirectoryAsync(dir)) {
    const id = decodeURIComponent(name)
    if (!queuedIds.has(id)) await dropFiles(userId, id)
  }
}

/**
 * Checks one file against the rules the API applies, measuring it on disk: the
 * upload signs its length, and a picker may report the size of the original it
 * converted from. Throws DomainError with a message fit to show.
 */
export async function checkFile(input: {
  key: string
  uri: string
  filename: string
  mimeType: string
}): Promise<PickedFile> {
  const checked = validateChatAttachment({
    filename: input.filename,
    mimeType: chatAttachmentMimeType(input.filename, input.mimeType),
    sizeBytes: await fileSize(input.uri),
  })
  return { ...checked, key: input.key, uri: input.uri }
}

/** "340 KB", "1.5 MB". */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
