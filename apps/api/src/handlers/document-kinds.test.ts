// Mounting checks through the REAL app (not a bare Hono): /document-kinds is
// public, /generated-documents demands auth, and neither shadows the
// session-only /documents handler. The #447 failure mode was exactly a
// catch-all middleware on one mount swallowing another prefix's requests.
import { describe, expect, it } from 'vitest'
import { app } from '../app'

describe('GET /api/v1/document-kinds (public)', () => {
  it('serves the kinds without credentials', async () => {
    const res = await app.request('/api/v1/document-kinds')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { kind: string }[] }
    expect(body.data.map((k) => k.kind)).toEqual(['rights-receipt', 'estimate', 'bill-of-lading'])
  })

  it('serves one kind with its schema and bundled sample', async () => {
    const res = await app.request('/api/v1/document-kinds/estimate')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { schema: { type: string }; sample: object } }
    expect(body.data.schema.type).toBe('object')
    expect(body.data.sample).toHaveProperty('estimate')
  })

  it('answers 404 for an unknown kind', async () => {
    expect((await app.request('/api/v1/document-kinds/invoice')).status).toBe(404)
  })
})

describe('route placement', () => {
  it('generated documents demand credentials (with the flag on)', async () => {
    const saved = process.env['DOCUMENT_GENERATION_ENABLED']
    process.env['DOCUMENT_GENERATION_ENABLED'] = 'true'
    try {
      const res = await app.request('/api/v1/generated-documents', { method: 'POST' })
      expect(res.status).toBe(401)
    } finally {
      if (saved === undefined) delete process.env['DOCUMENT_GENERATION_ENABLED']
      else process.env['DOCUMENT_GENERATION_ENABLED'] = saved
    }
  })

  it('leaves /api/v1/documents to its own handler: flag-off generation does not 404 it', async () => {
    const saved = process.env['DOCUMENT_GENERATION_ENABLED']
    delete process.env['DOCUMENT_GENERATION_ENABLED']
    try {
      // The document-management handler answers (auth refusal), not our flag's 404.
      const res = await app.request('/api/v1/documents/00000000-0000-4000-8000-000000000000')
      expect(res.status).toBe(401)
    } finally {
      if (saved !== undefined) process.env['DOCUMENT_GENERATION_ENABLED'] = saved
    }
  })
})
