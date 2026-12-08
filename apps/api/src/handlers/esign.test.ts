/**
 * Integration tests for e-sign (customer portal Phase 2b,
 * plans/completed/esign.md): the m2m task route, the public portal routes
 * (task, viewed, consent, sign, signed copy) and the signing-records read.
 *
 * Real Postgres, Cedar offline, and the REAL renderer: documents are rendered
 * and stamped by the render child process (as in render.test.ts), so the
 * fields, hashes and signed bytes are the real thing. Only S3 is faked: an
 * in-memory versioned store per bucket that records each put's retention.
 *
 * Requires a live PostgreSQL database. Skipped when DATABASE_URL is not set.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type * as DomainEvents from '../lib/domain-events'

vi.mock('../middleware/dual-auth', () => ({
  dualAuthMiddleware: vi.fn(async (_c, next) => {
    await next()
  }),
}))
// The real emitter, wrapped so a test can fail the finish once.
vi.mock('../lib/domain-events', async (importOriginal) => {
  const real = await importOriginal<typeof DomainEvents>()
  return { ...real, emitDomainEvent: vi.fn(real.emitDomainEvent) }
})

import type { AppEnv } from '../types'
import { db } from '../db'
import { createTenantDb } from '../lib/prisma'
import { registerTestErrorHandler } from '../test-helpers'
import { dualAuthMiddleware } from '../middleware/dual-auth'
import { emitDomainEvent } from '../lib/domain-events'
import { setPortalDepsForTests, type CodeEmail } from '../lib/portal-access'
import {
  generateDocument,
  setDocumentGenerationDepsForTests,
  type DocumentGenerationDeps,
} from '../lib/document-generation'
import { setEsignDepsForTests, SIGNED_RETENTION_DAYS, type EsignDeps } from '../lib/esign/deps'
import { DISCLOSURE_VERSION } from '../lib/esign/disclosure'
import { renderDocument, stampDocument, type ChildCommand } from '../document-render/render'
import { loadPlatformTemplate } from '../document-render/templates'
import type { CertificateData, EsignField } from '../document-render/contract'
import { portalLinksHandler } from './portal-links'
import { portalPublicHandler } from './portal-public'
import { signingRecordsHandler } from './signing-records'

const hasDb = Boolean(process.env['DATABASE_URL'])
const SLUG_A = 'test-esign-a'
const SLUG_B = 'test-esign-b'
const EMAIL = 'jane.signer@esign.test'
const DAY = 24 * 60 * 60_000

let tenantA: string
let tenantB: string

const child: ChildCommand = {
  command: process.execPath,
  args: ['--import', 'tsx', path.join(__dirname, '../document-render/child-entry.ts')],
}
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

// ── Fakes: S3 only ────────────────────────────────────────────────────────────
const originals = new Map<string, Buffer>() // `${key}@${version}`
const signed = new Map<string, Buffer>()
const retention = new Map<string, Date>()
let puts = 0
let signedPuts = 0
/** The certificate the last stamp request carried. */
let lastCertificate: CertificateData | null = null
let now = new Date()
let emails: CodeEmail[] = []
let restorePortal: () => void = () => undefined

const genDeps: Partial<DocumentGenerationDeps> = {
  render: (req) => renderDocument(req, { child }),
  async putPdf(key, bytes) {
    const v = `g${++puts}`
    originals.set(`${key}@${v}`, Buffer.from(bytes))
    return { versionId: v }
  },
  async getPdf(key, v) {
    const b = originals.get(`${key}@${v}`)
    if (!b) throw new Error('NoSuchVersion')
    return b
  },
  presign: async (key, v) => `https://s3.test/${key}?versionId=${v}`,
  now: () => now,
}

const esignFakes: Partial<EsignDeps> = {
  stamp: (req) => {
    lastCertificate = req.stamp.certificate
    return stampDocument(req, { child })
  },
  async putSigned(key, bytes, sha256Hex, retainUntil) {
    expect(sha(bytes)).toBe(sha256Hex)
    const v = `s${++signedPuts}`
    signed.set(`${key}@${v}`, Buffer.from(bytes))
    retention.set(`${key}@${v}`, retainUntil)
    return { versionId: v }
  },
  async getSigned(key, v) {
    const b = signed.get(`${key}@${v}`)
    if (!b) throw new Error('NoSuchVersion')
    return b
  },
  presignSigned: async (key, v) => `https://s3.test/signed/${key}?versionId=${v}`,
  now: () => now,
}

// ── Apps ──────────────────────────────────────────────────────────────────────
function tenantApp(tenantId: string, roles: string[] = ['workflow_runtime']) {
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
  a.route('/portal', portalLinksHandler)
  a.route('/sr', signingRecordsHandler)
  return a
}
const publicApp = () => {
  const a = new Hono<AppEnv>()
  registerTestErrorHandler(a)
  a.route('/p', portalPublicHandler)
  return a
}

const json = (body: unknown, method = 'POST', headers: Record<string, string> = {}) => ({
  method,
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
})
async function data<T = Record<string, unknown>>(res: Response): Promise<T> {
  return ((await res.json()) as { data: T }).data
}

// ── Helpers ───────────────────────────────────────────────────────────────────
async function ensureLink(orderRef: string, tenantId = tenantA, email = EMAIL): Promise<string> {
  const res = await tenantApp(tenantId).request(
    '/portal/links',
    json({ orderRef, contact: { name: 'Jane Signer', email } }, 'PUT'),
  )
  expect([200, 201]).toContain(res.status)
  return (await data<{ url: string }>(res)).url.split('/portal/')[1]!
}

async function generate(
  kind: 'rights-receipt' | 'estimate' | 'bill-of-lading',
  subjectRef: string,
  patch: (d: Record<string, unknown>) => void = () => undefined,
  tenantId = tenantA,
) {
  const data = structuredClone(loadPlatformTemplate(kind).sample) as Record<string, unknown>
  patch(data)
  const tenantDb = createTenantDb(db as unknown as PrismaClient, tenantId) as unknown as Parameters<
    typeof generateDocument
  >[0]
  const out = await generateDocument(tenantDb, {
    tenantId,
    principalId: 'client:test',
    kind,
    data,
    subjectRef,
  })
  if (!out.ok) throw new Error(JSON.stringify(out.error))
  return out.document
}

const createTask = (orderRef: string, body: unknown, tenantId = tenantA) =>
  tenantApp(tenantId).request(`/portal/links/${orderRef}/esign-tasks`, json(body))

async function signIn(token: string): Promise<string> {
  const pub = publicApp()
  expect((await pub.request(`/p/${token}/otp`, { method: 'POST' })).status).toBe(200)
  const res = await pub.request(`/p/${token}/verify`, json({ code: emails.at(-1)!.code }))
  expect(res.status).toBe(200)
  return (await data<{ session: string }>(res)).session
}

const META = { 'x-forwarded-for': '203.0.113.9', 'user-agent': 'SignerBrowser/2.0' }
const session = (s: string) => ({ 'x-portal-session': s, ...META })
const getTask = (token: string, s: string, taskId: string) =>
  publicApp().request(`/p/${token}/tasks/${taskId}`, { headers: session(s) })
const viewed = (token: string, s: string, taskId: string) =>
  publicApp().request(`/p/${token}/tasks/${taskId}/viewed`, json({}, 'POST', session(s)))
const consent = (token: string, s: string, documentId: string, version = DISCLOSURE_VERSION) =>
  publicApp().request(`/p/${token}/consent`, json({ version, documentId }, 'POST', session(s)))
const sign = (token: string, s: string, taskId: string, body: unknown) =>
  publicApp().request(`/p/${token}/tasks/${taskId}/sign`, json(body, 'POST', session(s)))

const TYPED = { method: 'typed', name: 'Jane Signer' }
const receiptValues = { 'agreement.initials': 'JS', 'shipper.signature': true }

type TaskView = {
  document: { id: string; fields: EsignField[]; url: string; pdfSha256: string }
  consent: { accepted: boolean; version: string; text?: string }
  signed: { signingRecordId: string } | null
  tooLate: boolean
}

/** Link + receipt + task + session + viewed + consent: ready to sign. */
async function readyToSign(orderRef: string) {
  const token = await ensureLink(orderRef)
  const doc = await generate('rights-receipt', orderRef)
  const created = await createTask(orderRef, { documentId: doc.id })
  expect(created.status).toBe(201)
  const task = await data<{ id: string }>(created)
  const s = await signIn(token)
  expect((await viewed(token, s, task.id)).status).toBe(200)
  expect((await consent(token, s, doc.id)).status).toBe(200)
  return { token, doc, taskId: task.id, s }
}

async function wipe() {
  for (const t of [tenantA, tenantB]) {
    if (!t) continue
    await db.signingRecord.deleteMany({ where: { tenantId: t } })
    await db.esignConsent.deleteMany({ where: { tenantId: t } })
    await db.domainEvent.deleteMany({
      where: { tenantId: t, eventType: { in: ['document.generated', 'document.signed'] } },
    })
    await db.generatedDocument.deleteMany({ where: { tenantId: t } })
    await db.portalLink.deleteMany({ where: { tenantId: t } })
  }
}

afterAll(async () => {
  if (!hasDb) return
  await wipe().catch(() => undefined)
  await db.$disconnect()
})

describe.skipIf(!hasDb)('e-sign (integration)', () => {
  const savedEnv = { ...process.env }

  beforeAll(async () => {
    process.env['AUTHZ_OFFLINE'] = 'true'
    const upsert = (slug: string, name: string) =>
      db.tenant.upsert({ where: { slug }, create: { name, slug }, update: { name } })
    tenantA = (await upsert(SLUG_A, 'Acme Movers')).id
    tenantB = (await upsert(SLUG_B, 'Other Movers')).id
  })

  afterAll(() => {
    process.env = savedEnv
    restorePortal()
    setDocumentGenerationDepsForTests(null)
    setEsignDepsForTests(null)
  })

  beforeEach(async () => {
    process.env['CUSTOMER_PORTAL_ENABLED'] = 'true'
    process.env['DOCUMENT_GENERATION_ENABLED'] = 'true'
    process.env['CUSTOMER_PORTAL_PUBLIC_WEB_URL'] = 'https://tenant.example/'
    now = new Date()
    emails = []
    originals.clear()
    signed.clear()
    retention.clear()
    restorePortal()
    restorePortal = setPortalDepsForTests({
      sealToken: async (token, tenantId) => Buffer.from(`${tenantId}|${token}`).toString('base64'),
      unsealToken: async (ct) => Buffer.from(ct, 'base64').toString().split('|')[1]!,
      sendCodeEmail: async (e) => {
        emails.push(e)
      },
    })
    setDocumentGenerationDepsForTests(genDeps)
    setEsignDepsForTests(esignFakes)
    await wipe()
  })

  it('signs a rights receipt end to end: consent after viewing, stamped copy under retention, task completed, event', async () => {
    const token = await ensureLink('E-100')
    const doc = await generate('rights-receipt', 'E-100')

    const created = await createTask('E-100', { documentId: doc.id })
    expect(created.status).toBe(201)
    const task = await data<{ id: string; documentId: string; kind: string }>(created)
    expect(task).toMatchObject({ kind: 'esign', documentId: doc.id })
    // Idempotent per (link, document).
    const again = await createTask('E-100', { documentId: doc.id })
    expect(again.status).toBe(200)
    expect((await data<{ id: string }>(again)).id).toBe(task.id)

    const s = await signIn(token)
    const home = await data<{ tasks: { id: string; kind: string }[] }>(
      await publicApp().request(`/p/${token}/home`, { headers: session(s) }),
    )
    expect(home.tasks).toEqual([expect.objectContaining({ id: task.id, kind: 'esign' })])

    const view = await data<TaskView>(await getTask(token, s, task.id))
    expect(view.document.fields.map((f) => f.id).sort()).toEqual(
      ['agreement.initials', 'shipper.date', 'shipper.signature'].sort(),
    )
    expect(view.consent).toMatchObject({ accepted: false, version: DISCLOSURE_VERSION })
    expect(view.consent.text).toContain('Acme Movers')
    expect(view.consent.text).toContain('paper')
    expect(view.document.url).toContain('versionId=')

    // Consent is refused until the document was opened; signing until consent.
    const early = await consent(token, s, doc.id)
    expect(early.status).toBe(409)
    expect(await early.json()).toMatchObject({ code: 'DOCUMENT_NOT_VIEWED' })
    const noConsent = await sign(token, s, task.id, {
      adoption: TYPED,
      values: receiptValues,
      agree: true,
    })
    expect(await noConsent.json()).toMatchObject({ code: 'CONSENT_REQUIRED' })
    expect((await viewed(token, s, task.id)).status).toBe(200)
    expect((await consent(token, s, doc.id, 'esign-disclosure-v0')).status).toBe(409)
    expect((await consent(token, s, doc.id)).status).toBe(200)

    // Server-side validation: required initials missing, a date sent, an unknown field.
    const bad = await sign(token, s, task.id, {
      adoption: TYPED,
      values: {
        'shipper.signature': true,
        'shipper.date': '1999-01-01',
        'carrier.signature': true,
      },
      agree: true,
    })
    expect(bad.status).toBe(422)
    const issues = ((await bad.json()) as { issues: { field: string }[] }).issues.map(
      (i) => i.field,
    )
    expect(issues.sort()).toEqual(
      ['agreement.initials', 'carrier.signature', 'shipper.date'].sort(),
    )
    // `agree` must be literally true.
    expect((await sign(token, s, task.id, { adoption: TYPED, values: receiptValues })).status).toBe(
      400,
    )

    const ok = await sign(token, s, task.id, {
      adoption: TYPED,
      values: receiptValues,
      agree: true,
    })
    expect(ok.status).toBe(200)
    const { signingRecordId, signedSha256 } = await data<{
      signingRecordId: string
      signedSha256: string
    }>(ok)

    const record = await db.signingRecord.findUniqueOrThrow({ where: { id: signingRecordId } })
    expect(record).toMatchObject({
      status: 'signed',
      taskId: task.id,
      originalSha256: doc.pdfSha256,
      signedSha256,
      adoptionMethod: 'typed',
      adoptedName: 'Jane Signer',
      verifiedChannel: 'email',
      verifiedTo: EMAIL,
      signers: ['shipper'],
    })
    expect(record.values).toMatchObject({
      'agreement.initials': 'JS',
      'shipper.signature': true,
      'shipper.date': now.toISOString().slice(0, 10),
    })
    const stored = signed.get(`${record.s3Key}@${record.s3VersionId}`)!
    expect(sha(stored)).toBe(signedSha256)
    expect(stored.subarray(0, 5).toString()).toBe('%PDF-')
    const until = retention.get(`${record.s3Key}@${record.s3VersionId}`)!
    expect(until.getTime() - now.getTime()).toBe(SIGNED_RETENTION_DAYS * DAY)
    expect(record.retainUntil?.getTime()).toBe(until.getTime())
    const trail = record.auditTrail as { action: string; ip: string | null }[]
    expect(trail.map((e) => e.action)).toEqual(
      expect.arrayContaining([
        'otp.verified',
        'document.viewed',
        'consent.accepted',
        'document.signed',
      ]),
    )
    expect(trail.at(-1)).toMatchObject({ action: 'document.signed', ip: '203.0.113.9' })

    expect(await db.portalTask.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({
      status: 'completed',
    })
    const events = await db.domainEvent.findMany({
      where: { tenantId: tenantA, eventType: 'document.signed' },
    })
    expect(events.map((e) => e.payload)).toEqual([
      {
        signingRecordId,
        documentId: doc.id,
        taskId: task.id,
        orderRef: 'E-100',
        kind: 'rights-receipt',
        originalSha256: doc.pdfSha256,
        signedSha256,
        signers: ['shipper'],
      },
    ])

    // Signed once only; the customer and the workflow can both fetch the copy.
    const twice = await sign(token, s, task.id, {
      adoption: TYPED,
      values: receiptValues,
      agree: true,
    })
    expect(twice.status).toBe(409)
    expect(await twice.json()).toMatchObject({ code: 'ALREADY_SIGNED' })
    const copy = await publicApp().request(`/p/${token}/tasks/${task.id}/signed`, {
      headers: session(s),
    })
    expect(copy.status).toBe(200)
    expect((await data<{ url: string }>(copy)).url).toContain(`versionId=${record.s3VersionId}`)
    const viewAfter = await data<TaskView>(await getTask(token, s, task.id))
    expect(viewAfter.signed).toMatchObject({ signingRecordId })
    // A fresh session still finds it from home, to download the signed copy.
    const s2 = await signIn(token)
    const homeAfter = await data<{ tasks: { id: string; status: string }[] }>(
      await publicApp().request(`/p/${token}/home`, { headers: session(s2) }),
    )
    expect(homeAfter.tasks).toEqual([expect.objectContaining({ id: task.id, status: 'completed' })])

    // The workflow can also find the record from the order's link.
    const linkRead = await data<{ tasks: { id: string; signingRecordId: string | null }[] }>(
      await tenantApp(tenantA).request('/portal/links/E-100'),
    )
    expect(linkRead.tasks).toEqual([
      expect.objectContaining({ id: task.id, signingRecordId, documentId: doc.id }),
    ])

    const rec = await tenantApp(tenantA).request(`/sr/${signingRecordId}`)
    expect(rec.status).toBe(200)
    expect(await data(rec)).toMatchObject({
      id: signingRecordId,
      kind: 'rights-receipt',
      signedSha256,
      originalSha256: doc.pdfSha256,
      consent: { version: DISCLOSURE_VERSION },
    })
    expect((await tenantApp(tenantB).request(`/sr/${signingRecordId}`)).status).toBe(404)
    // The viewer baseline can't read signed copies.
    expect((await tenantApp(tenantA, ['viewer']).request(`/sr/${signingRecordId}`)).status).toBe(
      403,
    )

    // A stored copy that no longer matches its hash is never handed out.
    signed.set(`${record.s3Key}@${record.s3VersionId}`, Buffer.from('%PDF-tampered'))
    expect((await tenantApp(tenantA).request(`/sr/${signingRecordId}`)).status).toBe(500)
  }, 120_000)

  it('warns when the printed shipper name is not the contact, and the certificate shows both', async () => {
    const token = await ensureLink('E-500') // contact "Jane Signer"
    const other = await generate('rights-receipt', 'E-500') // prints "Jane Q. Customer"
    const same = await generate('rights-receipt', 'E-500', (d) => {
      ;(d['shipper'] as { name: string }).name = '  JANE  signer. '
    })
    expect(other.shipperName).toBe('Jane Q. Customer')

    const warned = await createTask('E-500', { documentId: other.id })
    expect(warned.status).toBe(201) // a warning, not a refusal
    const warnedTask = await data<{ id: string; warnings: unknown[] }>(warned)
    expect(warnedTask.warnings).toEqual([
      expect.objectContaining({
        code: 'SIGNER_NAME_MISMATCH',
        documentName: 'Jane Q. Customer',
        contactName: 'Jane Signer',
      }),
    ])
    // The repeat (idempotent) still says so.
    expect(
      (await data<{ warnings: unknown[] }>(await createTask('E-500', { documentId: other.id })))
        .warnings,
    ).toHaveLength(1)
    const audit = await db.portalAudit.findFirstOrThrow({
      where: {
        action: 'task.created',
        link: { tenantId: tenantA, orderRef: 'E-500' },
        detail: { path: ['taskId'], equals: warnedTask.id },
      },
    })
    expect(audit.detail).toMatchObject({ warning: 'SIGNER_NAME_MISMATCH' })

    const clean = await createTask('E-500', { documentId: same.id })
    const cleanTask = await data<{ id: string; warnings: unknown[] }>(clean)
    expect(cleanTask.warnings).toEqual([])

    const s = await signIn(token)
    for (const t of [warnedTask, cleanTask]) {
      expect((await viewed(token, s, t.id)).status).toBe(200)
    }
    expect((await consent(token, s, other.id)).status).toBe(200)
    const body = { adoption: TYPED, values: receiptValues, agree: true }

    lastCertificate = null
    expect((await sign(token, s, warnedTask.id, body)).status).toBe(200)
    expect(lastCertificate).toMatchObject({
      printedName: 'Jane Q. Customer',
      signer: expect.objectContaining({ name: 'Jane Signer' }),
    })
    lastCertificate = null
    expect((await sign(token, s, cleanTask.id, body)).status).toBe(200)
    expect(lastCertificate).not.toBeNull()
    expect(lastCertificate).not.toHaveProperty('printedName')
  }, 120_000)

  it('stamps a drawn signature', async () => {
    const { token, taskId, s } = await readyToSign('E-101')
    const res = await sign(token, s, taskId, {
      adoption: {
        method: 'drawn',
        aspect: 4,
        strokes: [
          [
            [0.1, 0.5],
            [0.4, 0.2],
            [0.8, 0.7],
          ],
        ],
      },
      values: receiptValues,
      agree: true,
    })
    expect(res.status).toBe(200)
    const rec = await db.signingRecord.findFirstOrThrow({ where: { taskId } })
    expect(rec).toMatchObject({ adoptionMethod: 'drawn', adoptedName: null })
    expect(rec.strokesSha256).toMatch(/^[0-9a-f]{64}$/)
  }, 120_000)

  it('makes one signed copy when two signs race', async () => {
    const { token, taskId, s } = await readyToSign('E-102')
    const body = { adoption: TYPED, values: receiptValues, agree: true }
    const [a, b] = await Promise.all([sign(token, s, taskId, body), sign(token, s, taskId, body)])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    expect(await db.signingRecord.count({ where: { taskId } })).toBe(1)
    expect(signed.size).toBe(1)
  }, 120_000)

  it('finishes a signing whose copy was stored but not completed, without storing again', async () => {
    const { token, taskId, s } = await readyToSign('E-103')
    // Fail the finish once (after the put): the next attempt must reuse the stored copy.
    vi.mocked(emitDomainEvent).mockRejectedValueOnce(new Error('db blip'))
    const first = await sign(token, s, taskId, {
      adoption: TYPED,
      values: receiptValues,
      agree: true,
    })
    expect(first.status).toBe(500)
    const pending = await db.signingRecord.findFirstOrThrow({ where: { taskId } })
    expect(pending).toMatchObject({ status: 'signing' })
    expect(pending.s3VersionId).toBeTruthy()
    const stampedAt = pending.signedAt
    expect(stampedAt?.getTime()).toBe(now.getTime())
    const before = signedPuts
    // The retry comes later; the record keeps the time on its certificate.
    now = new Date(now.getTime() + 60 * 60_000)
    const retry = await sign(token, s, taskId, {
      adoption: TYPED,
      values: receiptValues,
      agree: true,
    })
    expect(retry.status).toBe(200)
    expect(signedPuts).toBe(before)
    expect(await db.signingRecord.findFirstOrThrow({ where: { taskId } })).toMatchObject({
      status: 'signed',
      s3VersionId: pending.s3VersionId,
      signedAt: stampedAt,
    })
  }, 120_000)

  it('releases the claim when stamping fails, so the customer can try again', async () => {
    const { token, taskId, s } = await readyToSign('E-104')
    setEsignDepsForTests({
      ...esignFakes,
      stamp: async () => ({ ok: false, code: 'TIMEOUT', message: 'slow', diagnostics: [] }),
    })
    const failed = await sign(token, s, taskId, {
      adoption: TYPED,
      values: receiptValues,
      agree: true,
    })
    expect(failed.status).toBe(500)
    expect(await db.signingRecord.count({ where: { taskId } })).toBe(0)
    setEsignDepsForTests(esignFakes)
    expect(
      (await sign(token, s, taskId, { adoption: TYPED, values: receiptValues, agree: true }))
        .status,
    ).toBe(200)
  }, 120_000)

  it('bill of lading: 3-day rule at creation and at signing; valuation choice required; origin fields refused', async () => {
    const day = (n: number) => new Date(now.getTime() + n * DAY).toISOString().slice(0, 10)
    const token = await ensureLink('B-200')

    const late = await generate('bill-of-lading', 'B-200', (d) => {
      ;(d['bol'] as Record<string, unknown>)['loadDate'] = day(2)
    })
    const tooLate = await createTask('B-200', { documentId: late.id })
    expect(tooLate.status).toBe(409)
    expect(await tooLate.json()).toMatchObject({
      code: 'BOL_TOO_LATE',
      loadDate: day(2),
      daysBeforeLoad: 2,
    })

    const bol = await generate('bill-of-lading', 'B-200', (d) => {
      ;(d['bol'] as Record<string, unknown>)['loadDate'] = day(5)
    })
    expect(bol.loadDate?.toISOString().slice(0, 10)).toBe(day(5))
    const created = await createTask('B-200', { documentId: bol.id })
    expect(created.status).toBe(201)
    const taskId = (await data<{ id: string }>(created)).id

    const s = await signIn(token)
    const view = await data<TaskView>(await getTask(token, s, taskId))
    expect(view.document.fields.map((f) => f.id).sort()).toEqual(
      [
        'shipper.premove.date',
        'shipper.premove.signature',
        'valuation.fvp',
        'valuation.initials',
        'valuation.released',
      ].sort(),
    )
    expect(view.tooLate).toBe(false)
    await viewed(token, s, taskId)
    await consent(token, s, bol.id)

    const base = { 'valuation.initials': 'JS', 'shipper.premove.signature': true }
    const noChoice = await sign(token, s, taskId, { adoption: TYPED, values: base, agree: true })
    expect(noChoice.status).toBe(422)
    expect(await noChoice.json()).toMatchObject({ issues: [{ field: 'choice:valuation' }] })
    const both = await sign(token, s, taskId, {
      adoption: TYPED,
      values: { ...base, 'valuation.fvp': true, 'valuation.released': true },
      agree: true,
    })
    expect(await both.json()).toMatchObject({
      issues: [{ field: 'choice:valuation', message: 'choose only one option' }],
    })
    const origin = await sign(token, s, taskId, {
      adoption: TYPED,
      values: { ...base, 'valuation.fvp': true, 'shipper.origin.signature': true },
      agree: true,
    })
    expect(await origin.json()).toMatchObject({ issues: [{ field: 'shipper.origin.signature' }] })

    // The rule is about the signing date: three days later it's too late.
    now = new Date(now.getTime() + 3 * DAY)
    const after = await sign(token, s, taskId, {
      adoption: TYPED,
      values: { ...base, 'valuation.fvp': true },
      agree: true,
    })
    expect(after.status).toBe(409)
    expect(await after.json()).toMatchObject({ code: 'BOL_TOO_LATE' })
    now = new Date(now.getTime() - 3 * DAY)

    const ok = await sign(token, s, taskId, {
      adoption: TYPED,
      values: { ...base, 'valuation.fvp': true },
      agree: true,
    })
    expect(ok.status).toBe(200)
    const rec = await db.signingRecord.findFirstOrThrow({ where: { taskId } })
    expect(rec.values).toMatchObject({ 'valuation.fvp': true, 'valuation.initials': 'JS' })
    expect(rec.values).not.toHaveProperty('valuation.released')
  }, 180_000)

  it('scopes tasks to their link and documents to their order and tenant', async () => {
    const tokenA = await ensureLink('E-300')
    const tokenOther = await ensureLink('E-301', tenantA, 'someone.else@esign.test')
    const doc = await generate('rights-receipt', 'E-300')
    const taskId = (await data<{ id: string }>(await createTask('E-300', { documentId: doc.id })))
      .id

    // Another link's session (same tenant) can't see or sign it.
    const sOther = await signIn(tokenOther)
    expect((await getTask(tokenOther, sOther, taskId)).status).toBe(404)
    expect(
      (
        await sign(tokenOther, sOther, taskId, {
          adoption: TYPED,
          values: receiptValues,
          agree: true,
        })
      ).status,
    ).toBe(404)
    // Nor a session for the right link used on the wrong token.
    const sA = await signIn(tokenA)
    expect((await getTask(tokenOther, sA, taskId)).status).toBe(401)

    // A document made for another order can't be put on this link.
    const mismatch = await createTask('E-301', { documentId: doc.id })
    expect(mismatch.status).toBe(409)
    expect(await mismatch.json()).toMatchObject({ code: 'SUBJECT_MISMATCH' })
    // Nor another tenant's document.
    await ensureLink('E-300', tenantB)
    expect((await createTask('E-300', { documentId: doc.id }, tenantB)).status).toBe(404)
    // The viewer baseline can't create tasks.
    const viewerApp = tenantApp(tenantA, ['viewer'])
    expect(
      (await viewerApp.request('/portal/links/E-300/esign-tasks', json({ documentId: doc.id })))
        .status,
    ).toBe(403)
  }, 120_000)

  it('asks for consent again after the contact changes', async () => {
    const { token, doc, taskId, s } = await readyToSign('E-400')
    expect((await data<TaskView>(await getTask(token, s, taskId))).consent.accepted).toBe(true)
    // A contact change kills the session; the new contact signs in and must consent.
    await ensureLink('E-400', tenantA, 'new.contact@esign.test')
    const s2 = await signIn(token)
    const view = await data<TaskView>(await getTask(token, s2, taskId))
    expect(view.consent.accepted).toBe(false)
    expect(doc.id).toBe(view.document.id)
    // The previous contact's view doesn't count: this sign-in must open it.
    const stale = await consent(token, s2, doc.id)
    expect(await stale.json()).toMatchObject({ code: 'DOCUMENT_NOT_VIEWED' })
    expect((await viewed(token, s2, taskId)).status).toBe(200)
    expect((await consent(token, s2, doc.id)).status).toBe(200)
  }, 120_000)

  it('404s e-sign when document generation is off', async () => {
    const { token, taskId, s } = await readyToSign('E-500')
    process.env['DOCUMENT_GENERATION_ENABLED'] = 'false'
    expect((await getTask(token, s, taskId)).status).toBe(404)
    expect((await createTask('E-500', { documentId: taskId })).status).toBe(404)
    expect((await tenantApp(tenantA).request(`/sr/${taskId}`)).status).toBe(404)
  }, 120_000)
})
