// Files in chat: picking, checking and sending them (upload, then post), and
// showing received ones. The API sits behind a fake `apiFetch`; the S3 PUT is a
// plain `fetch`, faked separately so the test can see it carries no auth header.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError } from '@pegasus/api-http'
import type { ChatAttachment, ChatMessage } from '@/api/queries/chat'

type Call = { path: string; init?: RequestInit }
type PostBody = { clientMessageId: string; body: string; attachmentUploadIds?: string[] }
let calls: Call[] = []
let messages: ChatMessage[] = []
let onPost: (body: PostBody) => unknown
let onUrl: (id: string, variant: string) => unknown
const s3Put = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()

const msg = (extra: Partial<ChatMessage>): ChatMessage => ({
  id: 'm-1',
  clientMessageId: 'cid-m-1',
  body: 'hello',
  bodyIsPlaceholder: false,
  attachments: [],
  author: { id: 'u-ann', name: 'Ann Lee' },
  mentionedUserIds: [],
  createdAt: '2026-12-20T10:00:00.000Z',
  deletedAt: null,
  ...extra,
})

vi.mock('@/api/client', () => ({
  apiFetch: async (path: string, init?: RequestInit) => {
    calls.push({ path, ...(init ? { init } : {}) })
    const body = init?.body ? (JSON.parse(String(init.body)) as never) : undefined
    if (path.endsWith('/attachments/upload-url')) {
      const n = calls.filter((c) => c.path === path).length
      return { uploadId: `up-${n}`, uploadUrl: `https://s3.test/up-${n}`, expiresInSeconds: 900 }
    }
    const url = /\/attachments\/([^/]+)\/url\?variant=(\w+)$/.exec(path)
    if (url) return onUrl(url[1]!, url[2]!)
    if (path.includes('/messages') && init?.method === 'POST') return onPost(body!)
    if (path.includes('/messages')) return path.includes('after=') ? [] : messages
    if (path.endsWith('/read')) return { lastReadAt: null }
    if (path === '/api/v1/chat/rooms/shipment/100') {
      return {
        room: { id: 'r', entityType: 'shipment', entityId: '100', lastMessageAt: null },
        membership: null,
        unreadCount: 0,
      }
    }
    return []
  },
}))

import { ConversationPane } from './ConversationPane'

const photo = (name = 'dock.jpg', type = 'image/jpeg') => new File(['12345'], name, { type })
const uploadCalls = () => calls.filter((c) => c.path.endsWith('/upload-url'))
const postCalls = () =>
  calls
    .filter((c) => c.path.endsWith('/messages') && c.init?.method === 'POST')
    .map((c) => JSON.parse(String(c.init!.body)) as PostBody)

async function openPane() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <ConversationPane
        room={{ entityType: 'shipment', entityId: '100' }}
        myUserId="me"
        isAdmin={false}
        onBack={() => {}}
      />
    </QueryClientProvider>,
  )
  await waitFor(() => expect(screen.getByLabelText('Message')).not.toBeDisabled())
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
}
const pick = (...files: File[]) =>
  fireEvent.change(screen.getByLabelText('Choose files to attach'), { target: { files } })
const clickSend = () => fireEvent.click(screen.getByRole('button', { name: 'Send' }))

beforeEach(() => {
  calls = []
  messages = []
  onPost = (b) =>
    msg({
      id: 'm-new',
      clientMessageId: b.clientMessageId,
      body: b.body || 'Photo',
      bodyIsPlaceholder: !b.body,
      author: { id: 'me', name: 'Me' },
    })
  onUrl = (_id, variant) => ({
    url: `https://s3.test/${variant}.jpg`,
    variant,
    expiresInSeconds: 300,
  })
  s3Put.mockReset()
  s3Put.mockImplementation(async () => new Response(null, { status: 200 }))
  vi.stubGlobal('fetch', s3Put)
  URL.createObjectURL = vi.fn(() => 'blob:local')
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => vi.unstubAllGlobals())

describe('sending files', () => {
  it('uploads on send, not on pick, then posts the upload ids in order', async () => {
    await openPane()
    pick(photo('a.jpg'), photo('b.HEIC', ''))
    expect(screen.getByText('a.jpg')).toBeInTheDocument()
    expect(uploadCalls()).toHaveLength(0)

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'two files' } })
    clickSend()
    await waitFor(() => expect(postCalls()).toHaveLength(1))
    expect(uploadCalls().map((c) => JSON.parse(String(c.init!.body)))).toEqual([
      { filename: 'a.jpg', mimeType: 'image/jpeg', sizeBytes: 5 },
      // The browser gave no type: it comes from the extension.
      { filename: 'b.HEIC', mimeType: 'image/heic', sizeBytes: 5 },
    ])
    expect(postCalls()[0]).toMatchObject({
      body: 'two files',
      attachmentUploadIds: ['up-1', 'up-2'],
    })
    // Exactly the signed headers: the declared type, and no Authorization.
    expect(s3Put.mock.calls.map(([url]) => url).sort()).toEqual([
      'https://s3.test/up-1',
      'https://s3.test/up-2',
    ])
    for (const [url, init] of s3Put.mock.calls) {
      expect(init.method).toBe('PUT')
      expect(init.headers).toEqual({
        'Content-Type': url.endsWith('1') ? 'image/jpeg' : 'image/heic',
      })
    }
    // The composer is empty again.
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull()
  })

  it('sends files with no text, and leaves the field out when there are none', async () => {
    await openPane()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    pick(photo())
    clickSend()
    await waitFor(() => expect(postCalls()).toHaveLength(1))
    expect(postCalls()[0]).toMatchObject({ body: '', attachmentUploadIds: ['up-1'] })
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'text' } })
    clickSend()
    await waitFor(() => expect(postCalls()).toHaveLength(2))
    expect(postCalls()[1]).not.toHaveProperty('attachmentUploadIds')
  })

  it('takes files from a drop and a paste, and lets one be removed', async () => {
    await openPane()
    const pane = screen.getByRole('region')
    fireEvent.dragOver(pane, { dataTransfer: { types: ['Files'] } })
    expect(screen.getByText('Drop files to attach')).toBeInTheDocument()
    fireEvent.drop(pane, { dataTransfer: { types: ['Files'], files: [photo('dropped.jpg')] } })
    expect(screen.queryByText('Drop files to attach')).toBeNull()
    fireEvent.paste(screen.getByLabelText('Message'), {
      clipboardData: { files: [photo('pasted.png', 'image/png')], types: ['Files'] },
    })
    // A copied spreadsheet range carries a picture too: the text wins.
    fireEvent.paste(screen.getByLabelText('Message'), {
      clipboardData: { files: [photo('cells.png', 'image/png')], types: ['text/plain', 'Files'] },
    })
    expect(screen.getByText('dropped.jpg')).toBeInTheDocument()
    expect(screen.getByText('pasted.png')).toBeInTheDocument()
    expect(screen.queryByText('cells.png')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Remove dropped.jpg' }))
    expect(screen.queryByText('dropped.jpg')).toBeNull()
  })

  it('says why a file was not added', async () => {
    await openPane()
    pick(photo('clip.mp4', 'video/mp4'))
    expect(screen.getByRole('alert')).toHaveTextContent('clip.mp4: Only photos, PDF')
    const big = photo('big.pdf', 'application/pdf')
    Object.defineProperty(big, 'size', { value: 26 * 1024 * 1024 })
    pick(big)
    expect(screen.getByRole('alert')).toHaveTextContent('big.pdf: Files can be up to 25 MB')
    pick(...Array.from({ length: 11 }, (_, i) => photo(`p${i}.jpg`)))
    expect(screen.getByRole('alert')).toHaveTextContent('Up to 10 files per message')
    expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(10)
  })

  it('retries only the upload that failed, under the same clientMessageId', async () => {
    let broken = true
    s3Put.mockImplementation(async (url) =>
      url.endsWith('up-2') && broken
        ? new Response(null, { status: 503 })
        : new Response(null, { status: 200 }),
    )
    await openPane()
    pick(photo('a.jpg'), photo('b.jpg'))
    clickSend()
    const failed = await screen.findByText(/Not sent/)
    expect(postCalls()).toHaveLength(0)
    broken = false
    fireEvent.click(within(failed).getByText('Retry'))
    await waitFor(() => expect(postCalls()).toHaveLength(1))
    expect(uploadCalls()).toHaveLength(3)
    expect(postCalls()[0]!.attachmentUploadIds).toEqual(['up-1', 'up-3'])
  })

  it('keeps the uploads when only the post failed, and starts over when they were refused', async () => {
    const errors = [
      new ApiError('boom', 'INTERNAL', 500),
      new ApiError('gone', 'CHAT_UPLOAD_NOT_FOUND', 404),
    ]
    const ok = onPost
    onPost = (b) => {
      const err = errors.shift()
      if (err) throw err
      return ok(b)
    }
    await openPane()
    pick(photo())
    clickSend()
    fireEvent.click(await screen.findByText('Retry'))
    await waitFor(() => expect(postCalls()).toHaveLength(2))
    expect(uploadCalls()).toHaveLength(1)
    fireEvent.click(await screen.findByText('Retry'))
    await waitFor(() => expect(postCalls()).toHaveLength(3))
    expect(uploadCalls()).toHaveLength(2)
    expect(postCalls().map((p) => p.attachmentUploadIds)).toEqual([['up-1'], ['up-1'], ['up-2']])
    expect(new Set(postCalls().map((p) => p.clientMessageId)).size).toBe(1)
  })
})

describe('received files', () => {
  const file = (extra: Partial<ChatAttachment>): ChatAttachment => ({
    id: 'at-1',
    filename: 'dock.jpg',
    mimeType: 'image/jpeg',
    sizeBytes: 1_572_864,
    kind: 'image',
    ...extra,
  })

  it('shows a photo as a thumbnail, hides the stand-in text, and opens it larger', async () => {
    messages = [msg({ body: 'Photo', bodyIsPlaceholder: true, attachments: [file({})] })]
    await openPane()
    const thumb = await screen.findByRole('img', { name: 'dock.jpg' })
    expect(thumb).toHaveAttribute('src', 'https://s3.test/thumb.jpg')
    expect(screen.queryByText('Photo')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'View dock.jpg' }))
    const dialog = await screen.findByRole('dialog', { name: 'dock.jpg' })
    expect(await within(dialog).findByRole('img')).toHaveAttribute('src', 'https://s3.test/web.jpg')
    expect(within(dialog).getByRole('button', { name: 'Download dock.jpg' })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('keeps asking while a thumbnail is being made', async () => {
    let asked = 0
    onUrl = (_id, variant) =>
      ++asked === 1
        ? { url: null, variant, variantStatus: 'pending', expiresInSeconds: 300 }
        : { url: 'https://s3.test/ready.jpg', variant, expiresInSeconds: 300 }
    messages = [msg({ attachments: [file({})] })]
    await openPane()
    expect(await screen.findByText('Preparing preview…')).toBeInTheDocument()
    expect(
      await screen.findByRole('img', { name: 'dock.jpg' }, { timeout: 5_000 }),
    ).toHaveAttribute('src', 'https://s3.test/ready.jpg')
  })

  it('falls back to a download tile when there is no thumbnail', async () => {
    onUrl = (_id, variant) => ({
      url: null,
      variant,
      variantStatus: 'unavailable',
      expiresInSeconds: 300,
    })
    messages = [msg({ attachments: [file({})] })]
    await openPane()
    expect(await screen.findByRole('button', { name: 'Download dock.jpg' })).toHaveTextContent(
      '1.5 MB',
    )
  })

  it('downloads a document through a fresh URL, and says when it cannot', async () => {
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      hrefs.push(this.href)
    })
    const hrefs: string[] = []
    messages = [
      msg({
        attachments: [file({ filename: 'bol.pdf', mimeType: 'application/pdf', kind: 'file' })],
      }),
    ]
    await openPane()
    const tile = screen.getByRole('button', { name: 'Download bol.pdf' })
    expect(calls.some((c) => c.path.includes('/url?'))).toBe(false)
    fireEvent.click(tile)
    await waitFor(() => expect(hrefs).toEqual(['https://s3.test/original.jpg']))

    onUrl = () => {
      throw new ApiError('gone', 'NOT_FOUND', 404)
    }
    fireEvent.click(tile)
    expect(await screen.findByText('Couldn’t download')).toBeInTheDocument()
    clicked.mockRestore()
  })

  it('shows a message from an API that predates attachments, and a deleted one', async () => {
    const { attachments: _a, bodyIsPlaceholder: _b, ...old } = msg({ body: 'old API' })
    messages = [
      old,
      msg({ id: 'm-2', body: null, deletedAt: '2026-12-20T11:00:00.000Z', attachments: [] }),
    ]
    await openPane()
    expect(screen.getByText('old API')).toBeInTheDocument()
    expect(screen.getByText('Message deleted')).toBeInTheDocument()
  })
})
