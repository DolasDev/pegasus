import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import * as Dialog from '@radix-ui/react-dialog'
import { Download, FileText, X } from 'lucide-react'
import { chatAttachmentKind } from '@pegasus/domain'
import {
  chatAttachmentUrlQueryOptions,
  fetchAttachmentUrl,
  type ChatAttachment,
} from '@/api/queries/chat'
import { cn } from '@/lib/utils'
import { formatFileSize } from '../format'
import type { OutgoingFile } from '../thread-state'

// ---------------------------------------------------------------------------
// Files in chat. Received photos show as thumbnails that open larger; anything
// else, and a photo with no thumbnail, is a tile that downloads. Every URL is
// asked for when it is needed, because they expire in minutes.
//
// A thumbnail's box has its final size while the preview is made, so a picture arriving
// doesn't move the thread under the reader.
// ---------------------------------------------------------------------------

/** Fetches a fresh URL for the original and downloads it under its own name. */
function useDownload(file: ChatAttachment) {
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const download = async () => {
    setBusy(true)
    setFailed(false)
    try {
      const { url } = await fetchAttachmentUrl(file.id, 'original')
      if (!url) throw new Error('no url')
      const a = document.createElement('a')
      a.href = url
      a.rel = 'noopener'
      a.click()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return { download, failed, busy }
}

function FileTile({ file }: { file: ChatAttachment }) {
  const { download, failed, busy } = useDownload(file)
  return (
    <button
      type="button"
      onClick={() => void download()}
      disabled={busy}
      aria-label={`Download ${file.filename}`}
      title={file.filename}
      className="flex w-64 max-w-full items-center gap-2 rounded-lg border bg-background px-3 py-2 text-left text-sm hover:bg-accent disabled:opacity-60"
    >
      <FileText size={20} className="shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{file.filename}</span>
        <span className={cn('block text-xs text-muted-foreground', failed && 'text-destructive')}>
          {failed ? 'Couldn’t download' : formatFileSize(file.sizeBytes)}
        </span>
      </span>
      <Download size={16} className="shrink-0 text-muted-foreground" />
    </button>
  )
}

function LargerView({ file, onClose }: { file: ChatAttachment; onClose: () => void }) {
  const web = useQuery(chatAttachmentUrlQueryOptions(file.id, 'web'))
  const { download, failed, busy } = useDownload(file)
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/80" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-4 z-50 flex flex-col items-center gap-3 outline-none"
        >
          <div className="flex w-full items-center gap-2 text-white">
            <Dialog.Title className="min-w-0 flex-1 truncate text-sm font-medium">
              {file.filename}
            </Dialog.Title>
            {failed && <span className="text-sm">Couldn’t download</span>}
            <button
              type="button"
              onClick={() => void download()}
              disabled={busy}
              aria-label={`Download ${file.filename}`}
              className="rounded p-2 hover:bg-white/20 disabled:opacity-60"
            >
              <Download size={18} />
            </button>
            <Dialog.Close aria-label="Close" className="rounded p-2 hover:bg-white/20">
              <X size={18} />
            </Dialog.Close>
          </div>
          <div className="flex min-h-0 w-full flex-1 items-center justify-center">
            {web.data?.url ? (
              <img
                src={web.data.url}
                alt={file.filename}
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <p className="text-sm text-white">
                {web.isError || web.data?.variantStatus === 'unavailable'
                  ? 'No preview available. Download the photo to see it.'
                  : 'Preparing preview…'}
              </p>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function PhotoTile({ file }: { file: ChatAttachment }) {
  const thumb = useQuery(chatAttachmentUrlQueryOptions(file.id, 'thumb'))
  const [open, setOpen] = useState(false)
  const [broken, setBroken] = useState<string | null>(null)
  const url = thumb.data?.url
  if (
    thumb.isError ||
    thumb.data?.variantStatus === 'unavailable' ||
    (url && broken === url && !thumb.isFetching)
  ) {
    return <FileTile file={file} />
  }
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={!url}
        aria-label={`View ${file.filename}`}
        title={file.filename}
        className="flex h-40 w-40 items-center justify-center overflow-hidden rounded-lg border bg-muted"
      >
        {url ? (
          <img
            src={url}
            alt={file.filename}
            className="h-full w-full object-cover"
            onError={() => {
              // Most likely an expired URL: get a new one. If that one fails
              // too, the tile above takes over.
              setBroken(url)
              if (broken === null) void thumb.refetch()
            }}
          />
        ) : (
          <span className="px-2 text-center text-xs text-muted-foreground">Preparing preview…</span>
        )}
      </button>
      {open && <LargerView file={file} onClose={() => setOpen(false)} />}
    </>
  )
}

/** The files of a received or sent message. */
export function MessageAttachments({
  files,
  mine,
}: {
  files: readonly ChatAttachment[]
  mine: boolean
}) {
  if (files.length === 0) return null
  return (
    <div className={cn('flex flex-wrap gap-1.5', mine && 'justify-end')}>
      {files.map((f) =>
        f.kind === 'image' ? <PhotoTile key={f.id} file={f} /> : <FileTile key={f.id} file={f} />,
      )}
    </div>
  )
}

/** A preview of a file that is still only on this computer. */
function LocalPreview({ item }: { item: OutgoingFile }) {
  const [url, setUrl] = useState<string | null>(null)
  const isPhoto = chatAttachmentKind(item.mimeType) === 'image'
  useEffect(() => {
    if (!isPhoto) return
    const made = URL.createObjectURL(item.file)
    setUrl(made)
    return () => URL.revokeObjectURL(made)
  }, [isPhoto, item.file])
  return url ? (
    <img src={url} alt="" className="h-8 w-8 shrink-0 rounded object-cover" />
  ) : (
    <FileText size={18} className="shrink-0 text-muted-foreground" />
  )
}

/** Files waiting in the composer (removable) or on their way (not). */
export function OutgoingFiles({
  files,
  onRemove,
}: {
  files: readonly OutgoingFile[]
  onRemove?: (key: string) => void
}) {
  if (files.length === 0) return null
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Attached files">
      {files.map((f) => (
        <li
          key={f.key}
          className="flex max-w-56 items-center gap-2 rounded-md border bg-background px-2 py-1 text-xs text-foreground"
        >
          <LocalPreview item={f} />
          <span className="min-w-0">
            <span className="block truncate" title={f.file.name}>
              {f.file.name}
            </span>
            <span className="block text-muted-foreground">{formatFileSize(f.file.size)}</span>
          </span>
          {onRemove && (
            <button
              type="button"
              onClick={() => onRemove(f.key)}
              aria-label={`Remove ${f.file.name}`}
              className="rounded p-0.5 text-muted-foreground hover:text-destructive"
            >
              <X size={14} />
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}
