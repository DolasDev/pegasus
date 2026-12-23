import { useCallback, useState } from 'react'
import {
  DomainError,
  MAX_CHAT_ATTACHMENTS,
  chatAttachmentMimeType,
  validateChatAttachment,
} from '@pegasus/domain'
import type { OutgoingFile } from './thread-state'

// ---------------------------------------------------------------------------
// The files picked for the message being written: checked as they are added
// (the API checks them again), and uploaded only when the message is sent.
// ---------------------------------------------------------------------------

export type AttachmentDraft = {
  files: OutgoingFile[]
  /** Why the last pick, drop or paste wasn't taken in full. */
  errors: string[]
  add: (picked: Iterable<File>) => void
  remove: (key: string) => void
  clear: () => void
}

export function useAttachmentDraft(): AttachmentDraft {
  const [files, setFiles] = useState<OutgoingFile[]>([])
  const [errors, setErrors] = useState<string[]>([])

  const add = useCallback(
    (picked: Iterable<File>) => {
      const next = [...files]
      const problems: string[] = []
      for (const file of picked) {
        if (next.length >= MAX_CHAT_ATTACHMENTS) {
          problems.push(`Up to ${MAX_CHAT_ATTACHMENTS} files per message`)
          break
        }
        try {
          const { mimeType } = validateChatAttachment({
            filename: file.name,
            mimeType: chatAttachmentMimeType(file.name, file.type),
            sizeBytes: file.size,
          })
          next.push({ key: crypto.randomUUID(), file, mimeType })
        } catch (err) {
          if (!(err instanceof DomainError)) throw err
          problems.push(`${file.name}: ${err.message}`)
        }
      }
      setFiles(next)
      setErrors(problems)
    },
    [files],
  )
  const remove = useCallback((key: string) => {
    setFiles((all) => all.filter((f) => f.key !== key))
    setErrors([])
  }, [])
  const clear = useCallback(() => {
    setFiles([])
    setErrors([])
  }, [])

  return { files, errors, add, remove, clear }
}
