// ---------------------------------------------------------------------------
// Signing records — /api/v1/signing-records (customer portal Phase 2b,
// plans/in-progress/esign.md E13).
//
//   GET /:id    ReadSigningRecord  the record of one e-sign task's signing and a
//                                  5-minute URL to the signed copy (stamped,
//                                  with its completion certificate), issued
//                                  after the stored bytes hash to signedSha256
//
// A workflow learns the id from `document.signed`. Dual auth (m2m for
// workflows, session for staff); 404 unless CUSTOMER_PORTAL_ENABLED and
// DOCUMENT_GENERATION_ENABLED.
// ---------------------------------------------------------------------------

import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { Actions } from '../authz/actions'
import { dualAuthMiddleware } from '../middleware/dual-auth'
import { requirePermission } from '../middleware/rbac'
import { DOWNLOAD_URL_TTL_SECONDS, isDocumentGenerationEnabled } from '../lib/document-generation'
import { isPortalEnabled } from '../lib/portal-access'
import { EsignError, readSigningRecord } from '../lib/esign/service'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const signingRecordsHandler = new Hono<AppEnv>()

signingRecordsHandler.use('*', async (c, next) => {
  if (!isPortalEnabled() || !isDocumentGenerationEnabled()) {
    return c.json({ error: 'Not found', code: 'NOT_FOUND' }, 404)
  }
  await next()
})
signingRecordsHandler.use('*', dualAuthMiddleware)

signingRecordsHandler.get('/:id', requirePermission(Actions.ReadSigningRecord), async (c) => {
  const id = c.req.param('id') ?? ''
  if (!UUID.test(id))
    return c.json({ error: 'No signed record with this id', code: 'NOT_FOUND' }, 404)
  try {
    const { record, url } = await readSigningRecord(c.get('db'), c.get('tenantId'), id)
    return c.json({
      data: {
        id: record.id,
        documentId: record.generatedDocumentId,
        kind: record.generatedDocument.kind,
        taskId: record.taskId,
        orderRef: record.orderRef,
        signers: record.signers,
        signer: {
          name: record.signerName,
          verifiedChannel: record.verifiedChannel,
          verifiedTo: record.verifiedTo,
        },
        adoption: { method: record.adoptionMethod, name: record.adoptedName },
        values: record.values,
        consent: {
          version: record.consent.disclosureVersion,
          textSha256: record.consent.textSha256,
          acceptedAt: record.consent.acceptedAt.toISOString(),
        },
        originalSha256: record.originalSha256,
        signedSha256: record.signedSha256,
        pageCount: record.pageCount,
        sizeBytes: record.sizeBytes,
        retainUntil: record.retainUntil?.toISOString() ?? null,
        signedAt: record.signedAt?.toISOString() ?? null,
        url,
        urlExpiresInSeconds: DOWNLOAD_URL_TTL_SECONDS,
      },
    })
  } catch (err) {
    if (err instanceof EsignError) {
      return c.json({ error: err.message, code: err.code, ...err.extra }, err.status)
    }
    throw err
  }
})
