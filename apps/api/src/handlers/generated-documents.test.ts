/**
 * Integration tests for /generated-documents (plans/in-progress/document-generation-api.md)
 * and the public /document-kinds introspection.
 *
 * Real routers against Postgres, with Cedar evaluated offline. The auth
 * middleware is replaced by one that sets the caller; the render Lambda, S3 and
 * the presigner are swapped through setDocumentGenerationDepsForTests, with an
 * in-memory versioned object store.
 *
 * Requires a live PostgreSQL database. Skipped automatically when DATABASE_URL
 * is not set.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'

vi.mock('../middleware/dual-auth', () => ({
  dualAuthMiddleware: vi.fn(async (_c, next) => {
    await next()
  }),
}))

import type { AppEnv } from '../types'
import { db } from '../db'
import { createTenantDb } from '../lib/prisma'
import { registerTestErrorHandler } from '../test-helpers'
import { dualAuthMiddleware } from '../middleware/dual-auth'
import {
  RendererUnavailableError,
  canonicalJson,
  setDocumentGenerationDepsForTests,
  type DocumentGenerationDeps,
} from '../lib/document-generation'
import { DOCUMENT_KINDS } from '../lib/document-kinds'
import type { PlatformRenderRequest, RenderResult } from '../document-render/contract'
import { generatedDocumentsHandler } from './generated-documents'
import { documentKindsHandler } from './document-kinds'

const hasDb = Boolean(process.env['DATABASE_URL'])
const SLUG_A = 'test-gendoc-a'
const SLUG_B = 'test-gendoc-b'

let tenantA: string
let tenantB: string

// ── Fakes ─────────────────────────────────────────────────────────────────────
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
const store = new Map<string, Buffer>() // `${key}@${versionId}` → bytes
let renders: PlatformRenderRequest[] = []
let renderImpl: (req: PlatformRenderRequest) => Promise<RenderResult>
let putCount = 0

function fakePdf(req: PlatformRenderRequest): Buffer {
  return Buffer.from(`%PDF-1.7 fake ${req.platform.kind} ${canonicalJson(req.data)}`)
}
const okRender = async (req: PlatformRenderRequest): Promise<RenderResult> => {
  const bytes = fakePdf(req)
  return {
    ok: true,
    pdfBase64: bytes.toString('base64'),
    sha256: sha(bytes),
    templateSha256: 'a'.repeat(64),
    pageCount: 1,
    fields: [
      {
        id: 'shipper.signature',
        kind: 'signature',
        label: 'Shipper signature',
        required: true,
        signer: 'shipper',
        page: 1,
        x: 10,
        y: 20,
        w: 100,
        h: 30,
        pageWidth: 612,
        pageHeight: 792,
      },
    ],
    typstVersion: '0.14.2',
    rendererPackageVersion: '0.7.0',
    warnings: [],
  }
}

const deps: Partial<DocumentGenerationDeps> = {
  render: (req) => {
    renders.push(req)
    return renderImpl(req)
  },
  async putPdf(key, bytes, sha256Hex) {
    expect(sha(bytes)).toBe(sha256Hex)
    putCount += 1
    const versionId = `v${putCount}`
    store.set(`${key}@${versionId}`, Buffer.from(bytes))
    return { versionId }
  },
  async getPdf(key, versionId) {
    const b = store.get(`${key}@${versionId}`)
    if (!b) throw new Error('NoSuchVersion')
    return b
  },
  presign: async (key, versionId) => `https://s3.test/${key}?versionId=${versionId}&sig=x`,
  now: () => new Date('2026-12-04T12:00:00Z'),
}

function app(tenantId: string, roles: string[] = ['workflow_runtime']) {
  vi.mocked(dualAuthMiddleware).mockImplementation(async (c, next) => {
    c.set('tenantId', tenantId)
    c.set('userId', `svc-${roles[0]}`)
    c.set('correlationId', 'corr-test')
    c.set('principal', { sub: 'svc', tenantId, roleNames: roles })
    c.set('db', createTenantDb(db as unknown as PrismaClient, tenantId) as unknown as PrismaClient)
    await next()
  })
  const a = new Hono<AppEnv>()
  registerTestErrorHandler(a)
  a.route('/gd', generatedDocumentsHandler)
  a.route('/kinds', documentKindsHandler)
  return a
}

const post = (body: unknown, tenantId = tenantA, roles?: string[]) =>
  app(tenantId, roles).request('/gd', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
const get = (id: string, tenantId = tenantA, roles?: string[]) =>
  app(tenantId, roles).request(`/gd/${id}`)

type Doc = {
  id: string
  kind: string
  created: boolean
  pdfSha256: string
  dataSha256: string
  url?: string
  template: { sha256: string }
}
const body = async <T = Doc>(res: Response) => ((await res.json()) as { data: T }).data
const sample = (kind: 'rights-receipt' | 'estimate') =>
  structuredClone(DOCUMENT_KINDS[kind].sample) as Record<string, unknown>

async function wipe() {
  for (const t of [tenantA, tenantB]) {
    if (!t) continue
    await db.generatedDocument.deleteMany({ where: { tenantId: t } })
    await db.domainEvent.deleteMany({ where: { tenantId: t, eventType: 'document.generated' } })
  }
}

afterAll(async () => {
  if (!hasDb) return
  await wipe().catch(() => undefined)
  await db.$disconnect()
})

describe.skipIf(!hasDb)('generated documents (integration)', () => {
  const savedEnv = { ...process.env }

  beforeAll(async () => {
    process.env['AUTHZ_OFFLINE'] = 'true'
    process.env['DOCUMENT_GENERATION_ENABLED'] = 'true'
    const upsert = (slug: string, name: string) =>
      db.tenant.upsert({ where: { slug }, create: { name, slug }, update: { name } })
    tenantA = (await upsert(SLUG_A, 'Acme Movers')).id
    tenantB = (await upsert(SLUG_B, 'Other Movers')).id
    setDocumentGenerationDepsForTests(deps)
  })

  afterAll(() => {
    process.env = savedEnv
    setDocumentGenerationDepsForTests(null)
  })

  beforeEach(async () => {
    process.env['DOCUMENT_GENERATION_ENABLED'] = 'true'
    renders = []
    renderImpl = okRender
    store.clear()
    await wipe()
  })

  it('404s every route while the flag is off', async () => {
    process.env['DOCUMENT_GENERATION_ENABLED'] = 'false'
    expect((await post({ kind: 'estimate', data: sample('estimate') })).status).toBe(404)
    expect((await get('00000000-0000-4000-8000-000000000000')).status).toBe(404)
  })

  it('generates, stores the exact bytes and records the document + event', async () => {
    const res = await post({
      kind: 'rights-receipt',
      data: sample('rights-receipt'),
      subjectRef: 'NW-1',
    })
    expect(res.status).toBe(201)
    const d = await body(res)
    expect(d).toMatchObject({
      kind: 'rights-receipt',
      created: true,
      template: { sha256: 'a'.repeat(64) },
    })

    // The renderer got the platform form, with a creation time from `now`.
    expect(renders).toEqual([
      {
        platform: { kind: 'rights-receipt' },
        data: sample('rights-receipt'),
        creationTimestamp: Date.parse('2026-12-04T12:00:00Z') / 1000,
      },
    ])
    const row = await db.generatedDocument.findUniqueOrThrow({ where: { id: d.id } })
    expect(row).toMatchObject({
      tenantId: tenantA,
      subjectRef: 'NW-1',
      s3Key: `generated/${tenantA}/${d.id}.pdf`,
      s3VersionId: 'v1',
      templateSource: 'platform',
      dataSha256: sha(canonicalJson(sample('rights-receipt'))),
      createdBy: 'user:svc-workflow_runtime',
    })
    expect(sha(store.get(`${row.s3Key}@v1`)!)).toBe(row.pdfSha256)

    const events = await db.domainEvent.findMany({
      where: { tenantId: tenantA, eventType: 'document.generated' },
    })
    expect(events.map((e) => e.payload)).toEqual([
      {
        documentId: d.id,
        kind: 'rights-receipt',
        subjectRef: 'NW-1',
        pdfSha256: row.pdfSha256,
        pageCount: 1,
      },
    ])
  })

  it('replays a requestKey with the same data and refuses it with different data', async () => {
    const data = sample('estimate')
    const first = await body(await post({ kind: 'estimate', data, requestKey: 'wf-1:step-2' }))
    expect(first.created).toBe(true)

    // Same data, keys in another order: the same document, no second render.
    const reordered = Object.fromEntries(Object.entries(data).reverse())
    const again = await post({ kind: 'estimate', data: reordered, requestKey: 'wf-1:step-2' })
    expect(again.status).toBe(200)
    expect(await body(again)).toMatchObject({ id: first.id, created: false })
    expect(renders).toHaveLength(1)

    const changed = sample('estimate') as { shipper: { name: string } }
    changed.shipper.name = 'Someone Else'
    const conflict = await post({ kind: 'estimate', data: changed, requestKey: 'wf-1:step-2' })
    expect(conflict.status).toBe(409)
    expect(await conflict.json()).toMatchObject({
      code: 'REQUEST_KEY_CONFLICT',
      documentId: first.id,
    })
    expect(
      await db.domainEvent.count({ where: { tenantId: tenantA, eventType: 'document.generated' } }),
    ).toBe(1)
  })

  it('answers concurrent retries with one requestKey with one document', async () => {
    const data = sample('rights-receipt')
    const [a, b] = await Promise.all([
      post({ kind: 'rights-receipt', data, requestKey: 'race-1' }),
      post({ kind: 'rights-receipt', data, requestKey: 'race-1' }),
    ])
    const [da, dbb] = [await body(a), await body(b)]
    expect(da.id).toBe(dbb.id)
    expect([da.created, dbb.created].sort()).toEqual([false, true])
    expect(await db.generatedDocument.count({ where: { tenantId: tenantA } })).toBe(1)
  })

  it('refuses bad input before rendering', async () => {
    const bad = sample('estimate') as { estimate: { totalCents: number } }
    bad.estimate.totalCents += 1
    const invalid = await post({ kind: 'estimate', data: bad })
    expect(invalid.status).toBe(422)
    expect(await invalid.json()).toMatchObject({
      code: 'DATA_INVALID',
      issues: [{ path: 'estimate.totalCents' }],
    })

    const bol = await post({ kind: 'bill-of-lading', data: {} })
    expect(bol.status).toBe(422)
    expect(await bol.json()).toMatchObject({ code: 'KIND_NOT_AVAILABLE' })

    expect((await post({ kind: 'invoice', data: {} })).status).toBe(400)
    expect((await post({ kind: 'estimate', data: {}, extra: 1 })).status).toBe(400)
    expect((await post({ kind: 'estimate', data: {}, subjectRef: 'has space' })).status).toBe(400)
    expect(renders).toEqual([])
  })

  it('maps renderer outcomes: compile errors, an unavailable renderer, a hash mismatch', async () => {
    renderImpl = async () => ({
      ok: false,
      code: 'COMPILE_FAILED',
      message: 'unknown variable: x',
      diagnostics: [
        { severity: 'error', message: 'unknown variable: x', path: 'main.typ', line: 3 },
      ],
    })
    const failed = await post({ kind: 'estimate', data: sample('estimate') })
    expect(failed.status).toBe(422)
    expect(await failed.json()).toMatchObject({
      code: 'RENDER_FAILED',
      renderCode: 'COMPILE_FAILED',
      diagnostics: [{ line: 3 }],
    })

    renderImpl = async () => {
      throw new RendererUnavailableError('render function error: Unhandled')
    }
    const down = await post({ kind: 'estimate', data: sample('estimate') })
    expect(down.status).toBe(503)
    expect(await down.json()).toMatchObject({ code: 'RENDERER_UNAVAILABLE' })

    renderImpl = async (req) =>
      ({ ...(await okRender(req)), sha256: 'b'.repeat(64) }) as RenderResult
    const putsBefore = putCount
    const mismatch = await post({ kind: 'estimate', data: sample('estimate') })
    expect(mismatch.status).toBe(500)
    expect(await mismatch.json()).toMatchObject({ code: 'INTEGRITY_FAILED' })
    expect(putCount).toBe(putsBefore) // nothing stored

    expect(await db.generatedDocument.count({ where: { tenantId: tenantA } })).toBe(0)
  })

  it('reads a document back through a URL to its exact version, after a hash check', async () => {
    const d = await body(await post({ kind: 'estimate', data: sample('estimate') }))
    const res = await get(d.id)
    expect(res.status).toBe(200)
    const read = await body(res)
    expect(read).toMatchObject({ id: d.id, pdfSha256: d.pdfSha256 })
    expect(read.url).toContain(`versionId=`)

    // Another tenant can't see it; a malformed id is a plain 404.
    expect((await get(d.id, tenantB)).status).toBe(404)
    expect((await get('not-a-uuid')).status).toBe(404)

    // Bytes that no longer match the recorded hash are never handed out.
    const row = await db.generatedDocument.findUniqueOrThrow({ where: { id: d.id } })
    store.set(`${row.s3Key}@${row.s3VersionId}`, Buffer.from('%PDF tampered'))
    const tampered = await get(d.id)
    expect(tampered.status).toBe(500)
    expect(await tampered.json()).toMatchObject({ code: 'INTEGRITY_FAILED' })
  })

  it('keeps generate and read off the viewer baseline', async () => {
    const d = await body(await post({ kind: 'estimate', data: sample('estimate') }))
    expect(
      (await post({ kind: 'estimate', data: sample('estimate') }, tenantA, ['viewer'])).status,
    ).toBe(403)
    expect((await get(d.id, tenantA, ['viewer'])).status).toBe(403)
    expect((await get(d.id, tenantA, ['tenant_admin'])).status).toBe(200)
  })
})

describe('document kinds (public introspection)', () => {
  it('lists every platform kind and serves a kind’s schema + sample', async () => {
    const a = new Hono<AppEnv>()
    a.route('/kinds', documentKindsHandler)
    const list = (await (await a.request('/kinds')).json()) as {
      data: { kind: string; generatable: boolean }[]
    }
    expect(list.data.map((k) => [k.kind, k.generatable])).toEqual([
      ['rights-receipt', true],
      ['estimate', true],
      ['bill-of-lading', false],
    ])
    const est = (await (await a.request('/kinds/estimate')).json()) as {
      data: { schema: { type: string }; sample: unknown }
    }
    expect(est.data.schema.type).toBe('object')
    expect(est.data.sample).toEqual(DOCUMENT_KINDS.estimate.sample)
    expect((await a.request('/kinds/invoice')).status).toBe(404)
  })
})
