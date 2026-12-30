import { test, expect, type Route } from '@playwright/test'

// ---------------------------------------------------------------------------
// Move chat page (/messages) — Playwright browser spec.
//
// Drives the real e2e-mode tenant-web build, with the chat API mocked through
// `page.route`. The local e2e stack can't host a real two-person chat: the
// SKIP_AUTH API has one synthetic identity and no legacy (pegII) database, and
// a room's first post must find its order there. So the "other session" is the
// mock adding a colleague's reply, which the page must pick up by polling.
// The server rules (access, idempotency, unread counts) are covered by
// apps/api/src/handlers/chat.test.ts against Postgres.
//
// Tagged @local-only: every chat call is mocked and the session is the e2e
// seam's, so it means nothing against a real staging API.
// ---------------------------------------------------------------------------

test.skip(!!process.env['E2E_SKIP'], 'Postgres unavailable — skipping E2E tests')
test.skip(
  !process.env['WEB_URL'],
  'WEB_URL not set — skipping browser tests (serve the e2e-mode tenant-web build first)',
)

const WEB_URL = process.env['WEB_URL'] ?? 'http://localhost:4173'
const ORDER = 4242
const ME = 'me-user'

type Msg = {
  id: string
  clientMessageId: string
  body: string | null
  author: { id: string; name: string }
  mentionedUserIds: string[]
  createdAt: string
  deletedAt: string | null
}

const json = (route: Route, data: unknown, status = 200) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify({ data }),
  })

test.describe('move chat @local-only', () => {
  test('post a message, see a colleague reply arrive, and clear the unread badge', async ({
    page,
  }) => {
    const messages: Msg[] = [
      {
        id: 'm-001',
        clientMessageId: 'seed-0001',
        body: 'Truck is loaded, leaving at 6',
        author: { id: 'ann', name: 'Ann Lee' },
        mentionedUserIds: [],
        createdAt: new Date(Date.now() - 60_000).toISOString(),
        deletedAt: null,
      },
    ]
    let lastReadAt: string | null = null
    const posted: Array<{ clientMessageId: string; body: string }> = []

    const unread = () =>
      messages.filter((m) => m.author.id !== ME && (!lastReadAt || m.createdAt > lastReadAt)).length

    // The permissions call carries the caller's id and the feature that
    // shows Messages.
    await page.route('**/api/v1/me/permissions', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          roles: ['tenant_admin'],
          permissions: ['chat:read', 'chat:post'],
          capabilities: { longhaul: true, reporting: false },
          features: ['messages'],
          userId: ME,
        }),
      }),
    )

    await page.route('**/api/v1/chat/**', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const path = url.pathname
      const method = req.method()

      if (path === '/api/v1/chat/inbox') {
        const last = messages[messages.length - 1]!
        return json(route, [
          {
            room: {
              id: 'room-1',
              entityType: 'shipment',
              entityId: String(ORDER),
              lastMessageAt: last.createdAt,
            },
            lastMessage: {
              id: last.id,
              authorName: last.author.name,
              preview: last.body,
              createdAt: last.createdAt,
            },
            unreadCount: unread(),
            unreadMentionCount: 0,
            following: true,
            muted: false,
          },
        ])
      }
      if (path === '/api/v1/chat/summaries') {
        return json(route, [
          {
            orderNum: ORDER,
            shipperName: 'SMITH, JOHN',
            origin: 'Austin, TX',
            destination: 'Denver, CO',
            packDate: '2026-10-21',
            loadDate: null,
            deliveryDate: null,
          },
        ])
      }
      const room = `/api/v1/chat/rooms/shipment/${ORDER}`
      if (path === room) {
        return json(route, {
          room: {
            id: 'room-1',
            entityType: 'shipment',
            entityId: String(ORDER),
            lastMessageAt: null,
          },
          membership: { following: true, muted: false, lastReadAt },
          unreadCount: unread(),
        })
      }
      if (path === `${room}/mentionable`) {
        return json(route, [{ userId: 'ann', name: 'Ann Lee', kind: 'employee' }])
      }
      if (path === `${room}/read`) {
        lastReadAt = (req.postDataJSON() as { at: string }).at
        return json(route, { lastReadAt })
      }
      if (path === `${room}/messages` && method === 'POST') {
        const body = req.postDataJSON() as { clientMessageId: string; body: string }
        posted.push(body)
        const row: Msg = {
          id: `m-${String(messages.length + 1).padStart(3, '0')}`,
          clientMessageId: body.clientMessageId,
          body: body.body,
          author: { id: ME, name: 'Me' },
          mentionedUserIds: [],
          createdAt: new Date().toISOString(),
          deletedAt: null,
        }
        messages.push(row)
        return json(route, row, 201)
      }
      if (path === `${room}/messages`) {
        const after = url.searchParams.get('after')
        const at = after ? messages.findIndex((m) => m.id === after) : -1
        return json(route, after ? messages.slice(at + 1) : messages)
      }
      return route.fulfill({ status: 404, body: '{}' })
    })

    await page.goto(`${WEB_URL}/messages`)

    // The nav badge counts the unread message.
    const nav = page.getByRole('link', { name: /Messages/ })
    await expect(nav.getByLabel('1 unread messages')).toBeVisible()

    // A new message while its conversation isn't open: a pop-up, and the title count.
    messages.push({
      id: 'm-002',
      clientMessageId: 'seed-0002',
      body: 'Running ten minutes late',
      author: { id: 'ann', name: 'Ann Lee' },
      mentionedUserIds: [],
      createdAt: new Date(Date.now() - 30_000).toISOString(),
      deletedAt: null,
    })
    const alert = page.getByTestId('chat-alert')
    await expect(alert).toContainText('New message from Ann Lee', { timeout: 20_000 })
    await expect(alert).toContainText('Running ten minutes late')
    await expect(page).toHaveTitle(/^\(2\) /)
    await alert.getByRole('button', { name: 'Dismiss' }).click()
    await expect(alert).toHaveCount(0)

    // The list shows the move with its shipper; opening it marks it read.
    await page.getByRole('button', { name: /#4242/ }).click()
    await expect(page).toHaveURL(new RegExp(`/messages/shipment/${ORDER}$`))
    const thread = page.getByRole('region', { name: `Chat for order ${ORDER}` })
    await expect(thread.getByText('Truck is loaded, leaving at 6', { exact: true })).toBeVisible()
    await expect(thread.getByRole('heading', { level: 2 })).toHaveText('#4242 · Smith, John')
    await expect(nav.getByLabel(/unread messages/)).toHaveCount(0)
    await expect(page).toHaveTitle(/^Pegasus/)

    // Post: Enter sends, the message stays, and the composer clears.
    const box = thread.getByRole('textbox', { name: 'Message' })
    await box.fill('On my way to the warehouse')
    await box.press('Enter')
    await expect(thread.getByText('On my way to the warehouse', { exact: true })).toBeVisible()
    await expect(box).toHaveValue('')
    expect(posted).toHaveLength(1)
    expect(posted[0]!.clientMessageId).toMatch(/^[A-Za-z0-9_-]{8,64}$/)

    // A colleague replies from another session; the open room polls it in.
    messages.push({
      id: 'm-900',
      clientMessageId: 'other-session-1',
      body: 'Great, gate code is 1234',
      author: { id: 'ann', name: 'Ann Lee' },
      mentionedUserIds: [],
      createdAt: new Date(Date.now() + 1_000).toISOString(),
      deletedAt: null,
    })
    await expect(thread.getByText('Great, gate code is 1234', { exact: true })).toBeVisible({
      timeout: 10_000,
    })
  })

  // Driver rooms (plans/completed/eb40b2ae-driver-chat.md): an Operations user picks a
  // mapped driver and writes in that driver's room.
  test('Operations starts a driver chat from the picker and posts in it', async ({ page }) => {
    const DRIVER = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
    const messages: Msg[] = []
    const inboxCalls: string[] = []

    await page.route('**/api/v1/me/permissions', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          roles: ['long_distance_dispatch'],
          permissions: ['chat:read', 'chat:post'],
          capabilities: { longhaul: true, reporting: false },
          features: ['messages'],
          userId: ME,
        }),
      }),
    )

    await page.route('**/api/v1/chat/**', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const path = url.pathname
      const room = `/api/v1/chat/rooms/driver/${DRIVER}`
      const driver = {
        userId: DRIVER,
        name: 'Dan Driver',
        longhaulDriverId: 12,
        localDriverEmployeeId: null,
      }

      if (path === '/api/v1/chat/inbox') {
        inboxCalls.push(url.search)
        return json(route, [])
      }
      if (path === '/api/v1/chat/drivers') return json(route, [driver])
      if (path === '/api/v1/chat/summaries') {
        return json(route, url.searchParams.get('entityType') === 'driver' ? [driver] : [])
      }
      if (path === room) {
        return json(route, {
          room: { id: null, entityType: 'driver', entityId: DRIVER, lastMessageAt: null },
          membership: null,
          unreadCount: 0,
        })
      }
      if (path === `${room}/mentionable`) {
        return json(route, [{ userId: DRIVER, name: 'Dan Driver', kind: 'driver' }])
      }
      if (path === `${room}/read`) return json(route, { lastReadAt: null })
      if (path === `${room}/messages` && req.method() === 'POST') {
        const body = req.postDataJSON() as { clientMessageId: string; body: string }
        const row: Msg = {
          id: `m-${messages.length + 1}`,
          clientMessageId: body.clientMessageId,
          body: body.body,
          author: { id: ME, name: 'Me' },
          mentionedUserIds: [],
          createdAt: new Date().toISOString(),
          deletedAt: null,
        }
        messages.push(row)
        return json(route, row, 201)
      }
      if (path === `${room}/messages`) {
        const after = url.searchParams.get('after')
        const at = after ? messages.findIndex((m) => m.id === after) : -1
        return json(route, after ? messages.slice(at + 1) : messages)
      }
      return route.fulfill({ status: 404, body: '{}' })
    })

    await page.goto(`${WEB_URL}/messages`)
    await page.getByRole('button', { name: /New driver chat/ }).click()
    await page.getByRole('button', { name: 'Dan Driver' }).click()
    await expect(page).toHaveURL(new RegExp(`/messages/driver/${DRIVER}$`))

    const thread = page.getByRole('region', { name: 'Driver chat with Dan Driver' })
    await expect(thread.getByRole('heading', { level: 2 })).toHaveText('Driver chat · Dan Driver')
    await expect(thread.getByText('Longhaul #12')).toBeVisible()

    const box = thread.getByRole('textbox', { name: 'Message' })
    await box.fill('Call me when you are loaded')
    await box.press('Enter')
    await expect(thread.getByText('Call me when you are loaded', { exact: true })).toBeVisible()
    expect(messages).toHaveLength(1)
    // The web client asks the inbox for driver rooms too.
    expect(inboxCalls.some((q) => q.includes('types=shipment,driver'))).toBe(true)
  })

  // Files in chat (plans/*/chat-files.md): picking uploads nothing; sending
  // PUTs the bytes to storage and then posts. Storage is mocked too.
  test('sends a photo and a document, and opens the photo larger', async ({ page }) => {
    // 1x1 PNG.
    const PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    )
    const S3 = 'https://pegasus-documents-test.s3.us-east-1.amazonaws.com'
    const room = `/api/v1/chat/rooms/shipment/${ORDER}`
    type Attachment = {
      id: string
      filename: string
      mimeType: string
      sizeBytes: number
      kind: 'image' | 'file'
    }
    const uploads: Array<Omit<Attachment, 'id' | 'kind'>> = []
    const puts: Array<{ path: string; type: string | undefined; auth: string | undefined }> = []
    const posted: Array<{ body: string; attachmentUploadIds?: string[] }> = []
    const messages: Array<Msg & { bodyIsPlaceholder: boolean; attachments: Attachment[] }> = []
    let thumbAsks = 0

    await page.route('**/api/v1/me/permissions', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          roles: ['tenant_admin'],
          permissions: ['chat:read', 'chat:post'],
          capabilities: { longhaul: true, reporting: false },
          features: ['messages'],
          userId: ME,
        }),
      }),
    )

    await page.route(`${S3}/**`, async (route) => {
      const req = route.request()
      const cors = {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'PUT, GET',
        'access-control-allow-headers': '*',
      }
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      const path = new URL(req.url()).pathname
      if (req.method() === 'PUT') {
        const headers = req.headers()
        puts.push({ path, type: headers['content-type'], auth: headers['authorization'] })
        return route.fulfill({ status: 200, headers: cors })
      }
      if (path.endsWith('/original')) {
        return route.fulfill({
          status: 200,
          headers: { 'content-disposition': 'attachment; filename="bol.pdf"' },
          contentType: 'application/pdf',
          body: '%PDF-1.4',
        })
      }
      return route.fulfill({ status: 200, contentType: 'image/png', body: PNG })
    })

    await page.route('**/api/v1/chat/**', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const path = url.pathname
      if (path === '/api/v1/chat/inbox' || path === '/api/v1/chat/summaries') return json(route, [])
      if (path === room) {
        return json(route, {
          room: { id: 'r', entityType: 'shipment', entityId: String(ORDER), lastMessageAt: null },
          membership: null,
          unreadCount: 0,
        })
      }
      if (path === `${room}/mentionable`) return json(route, [])
      if (path === `${room}/read`) return json(route, { lastReadAt: null })
      if (path === `${room}/attachments/upload-url`) {
        uploads.push(req.postDataJSON() as (typeof uploads)[number])
        const uploadId = `up-${uploads.length}`
        return json(route, { uploadId, uploadUrl: `${S3}/${uploadId}`, expiresInSeconds: 900 }, 201)
      }
      const file = /^\/api\/v1\/chat\/attachments\/([^/]+)\/url$/.exec(path)
      if (file) {
        const variant = url.searchParams.get('variant')
        // The first thumbnail ask comes before the converter has finished.
        if (variant === 'thumb' && ++thumbAsks === 1) {
          return json(route, {
            url: null,
            variant,
            variantStatus: 'pending',
            expiresInSeconds: 300,
          })
        }
        return json(route, { url: `${S3}/${file[1]}/${variant}`, variant, expiresInSeconds: 300 })
      }
      if (path === `${room}/messages` && req.method() === 'POST') {
        const body = req.postDataJSON() as {
          clientMessageId: string
          body: string
          attachmentUploadIds?: string[]
        }
        posted.push(body)
        const row = {
          id: `m-${messages.length + 1}`,
          clientMessageId: body.clientMessageId,
          body: body.body || '2 files',
          bodyIsPlaceholder: !body.body,
          attachments: (body.attachmentUploadIds ?? []).map((id) => {
            const u = uploads[Number(id.slice(3)) - 1]!
            const kind = u.mimeType.startsWith('image/') ? ('image' as const) : ('file' as const)
            return { ...u, id: `at-${id}`, kind }
          }),
          author: { id: ME, name: 'Me' },
          mentionedUserIds: [],
          createdAt: new Date().toISOString(),
          deletedAt: null,
        }
        messages.push(row)
        return json(route, row, 201)
      }
      if (path === `${room}/messages`) {
        return json(route, url.searchParams.has('after') ? [] : messages)
      }
      return route.fulfill({ status: 404, body: '{}' })
    })

    await page.goto(`${WEB_URL}/messages/shipment/${ORDER}`)
    const thread = page.getByRole('region', { name: `Chat for order ${ORDER}` })
    await expect(thread.getByRole('textbox', { name: 'Message' })).toBeEnabled()

    await thread.getByLabel('Choose files to attach').setInputFiles([
      { name: 'dock.png', mimeType: 'image/png', buffer: PNG },
      { name: 'bol.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') },
    ])
    await expect(thread.getByRole('button', { name: 'Remove dock.png' })).toBeVisible()
    expect(uploads).toHaveLength(0)

    await thread.getByRole('button', { name: 'Send' }).click()
    const thumb = thread.getByRole('img', { name: 'dock.png' })
    await expect(thumb).toBeVisible({ timeout: 15_000 })
    // The picture really loaded, not just an <img> with a URL.
    await expect
      .poll(() => thumb.evaluate((img) => (img as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0)
    await expect(thread.getByText('2 files')).toHaveCount(0)
    await expect(thread.getByRole('button', { name: 'Remove dock.png' })).toHaveCount(0)

    expect(puts.map((p) => p.path).sort()).toEqual(['/up-1', '/up-2'])
    expect(puts.map((p) => p.type).sort()).toEqual(['application/pdf', 'image/png'])
    expect(puts.every((p) => p.auth === undefined)).toBe(true)
    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ body: '', attachmentUploadIds: ['up-1', 'up-2'] })

    await thread.getByRole('button', { name: 'View dock.png' }).click()
    const viewer = page.getByRole('dialog', { name: 'dock.png' })
    await expect(viewer.getByRole('img')).toHaveAttribute('src', `${S3}/at-up-1/web`)
    await page.keyboard.press('Escape')
    await expect(viewer).toHaveCount(0)

    const download = page.waitForEvent('download')
    await thread.getByRole('button', { name: 'Download bol.pdf' }).click()
    expect((await download).suggestedFilename()).toBe('bol.pdf')
    // Still in the conversation: a download must not navigate away.
    await expect(page).toHaveURL(new RegExp(`/messages/shipment/${ORDER}$`))
  })
})
