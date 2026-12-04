// ---------------------------------------------------------------------------
// Generated documents — /api/v1/generated-documents
// (plans/in-progress/document-generation-api.md).
//
//   POST /       GenerateDocument      validate, render, store, record
//   GET  /:id    ReadGeneratedDocument metadata + a 5-minute URL to the exact
//                                      stored version, after a hash check
//
// Not under /documents: that prefix belongs to the session-only document
// management handler, and a second sub-app there would put its middleware in
// front of those routes. Dual auth (m2m for workflows, session for staff);
// DOCUMENT_GENERATION_ENABLED gates everything (404 when off).
// ---------------------------------------------------------------------------

import { Hono, type Context } from 'hono'
import { z } from 'zod'
import type { GeneratedDocument } from '@prisma/client'
import type { AppEnv } from '../types'
import { Actions } from '../authz/actions'
import { dualAuthMiddleware } from '../middleware/dual-auth'
import { requirePermission } from '../middleware/rbac'
import { logger } from '../lib/logger'
import {
  RendererUnavailableError,
  generateDocument,
  isDocumentGenerationEnabled,
  readGeneratedDocument,
} from '../lib/document-generation'

type C = Context<AppEnv>

/** Same alphabet as portal order refs, so a subjectRef can be an orderRef. */
const REF = /^[A-Za-z0-9._-]{1,64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const GenerateBody = z
  .object({
    kind: z.string().min(1).max(64),
    data: z.unknown(),
    subjectRef: z
      .string()
      .regex(REF, 'subjectRef must be 1-64 characters of letters, digits, ".", "_" or "-"')
      .optional(),
    requestKey: z
      .string()
      .regex(/^[A-Za-z0-9._:-]{1,128}$/, 'requestKey must be 1-128 of letters, digits, ". _ : -"')
      .optional(),
  })
  .strict()

function principal(c: C): string {
  const userId = c.get('userId')
  if (userId) return `user:${userId}`
  const client = c.get('apiClient')
  if (client) return `client:${client.id}`
  return 'unknown'
}

function dto(d: GeneratedDocument) {
  return {
    id: d.id,
    kind: d.kind,
    subjectRef: d.subjectRef,
    requestKey: d.requestKey,
    pageCount: d.pageCount,
    sizeBytes: d.sizeBytes,
    pdfSha256: d.pdfSha256,
    dataSha256: d.dataSha256,
    template: {
      source: d.templateSource,
      sha256: d.templateSha256,
      typstVersion: d.typstVersion,
      rendererPackageVersion: d.rendererPackageVersion,
    },
    fields: d.fields,
    createdBy: d.createdBy,
    createdAt: d.createdAt.toISOString(),
  }
}

export const generatedDocumentsHandler = new Hono<AppEnv>()

generatedDocumentsHandler.use('*', async (c, next) => {
  if (!isDocumentGenerationEnabled()) return c.json({ error: 'Not found', code: 'NOT_FOUND' }, 404)
  await next()
})
generatedDocumentsHandler.use('*', dualAuthMiddleware)

// ── POST / — generate and store ────────────────────────────────────────────────
generatedDocumentsHandler.post('/', requirePermission(Actions.GenerateDocument), async (c) => {
  const parsed = GenerateBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const where = issue?.path.length ? `${issue.path.join('.')}: ` : ''
    return c.json(
      { error: `${where}${issue?.message ?? 'Invalid body'}`, code: 'VALIDATION_ERROR' },
      400,
    )
  }
  const tenantId = c.get('tenantId')
  let outcome: Awaited<ReturnType<typeof generateDocument>>
  try {
    outcome = await generateDocument(c.get('db'), {
      tenantId,
      principalId: principal(c),
      kind: parsed.data.kind,
      data: parsed.data.data,
      subjectRef: parsed.data.subjectRef,
      requestKey: parsed.data.requestKey,
    })
  } catch (err) {
    if (
      err instanceof RendererUnavailableError ||
      (err instanceof Error && err.name === 'TimeoutError')
    ) {
      logger.error('document renderer unavailable', { tenantId, error: String(err) })
      return c.json(
        { error: 'The document renderer is unavailable; retry', code: 'RENDERER_UNAVAILABLE' },
        503,
      )
    }
    throw err
  }

  if (!outcome.ok) {
    const e = outcome.error
    switch (e.code) {
      case 'UNKNOWN_KIND':
        return c.json({ error: e.message, code: e.code }, 400)
      case 'KIND_NOT_AVAILABLE':
        return c.json({ error: e.message, code: e.code }, 422)
      case 'DATA_INVALID':
        return c.json({ error: e.message, code: e.code, issues: e.issues }, 422)
      case 'REQUEST_KEY_CONFLICT':
        return c.json({ error: e.message, code: e.code, documentId: e.documentId }, 409)
      case 'RENDER_FAILED':
        logger.warn('document render failed', {
          tenantId,
          renderCode: e.renderCode,
          message: e.message,
        })
        return c.json(
          { error: e.message, code: e.code, renderCode: e.renderCode, diagnostics: e.diagnostics },
          422,
        )
      case 'INTEGRITY_FAILED':
        logger.error('generated document integrity check failed', { tenantId, message: e.message })
        return c.json({ error: e.message, code: e.code }, 500)
    }
  }
  logger.info('document generated', {
    tenantId,
    documentId: outcome.document.id,
    kind: outcome.document.kind,
    created: outcome.created,
  })
  return c.json(
    { data: { ...dto(outcome.document), created: outcome.created } },
    outcome.created ? 201 : 200,
  )
})

// ── GET /:id — metadata + a short-lived URL to the stored bytes ───────────────
generatedDocumentsHandler.get(
  '/:id',
  requirePermission(Actions.ReadGeneratedDocument),
  async (c) => {
    const id = c.req.param('id') ?? ''
    if (!UUID.test(id)) return c.json({ error: 'Document not found', code: 'NOT_FOUND' }, 404)
    const tenantId = c.get('tenantId')
    const r = await readGeneratedDocument(c.get('db'), tenantId, id)
    if (!r.ok && r.code === 'NOT_FOUND')
      return c.json({ error: 'Document not found', code: 'NOT_FOUND' }, 404)
    if (!r.ok) {
      logger.error('stored document failed its hash check', { tenantId, documentId: id })
      return c.json(
        { error: 'The stored document failed its integrity check', code: 'INTEGRITY_FAILED' },
        500,
      )
    }
    return c.json({
      data: { ...dto(r.document), url: r.url, urlExpiresInSeconds: r.expiresInSeconds },
    })
  },
)
