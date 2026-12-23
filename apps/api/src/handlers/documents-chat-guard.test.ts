/**
 * A chat file is a Document row, but only the chat routes may serve it: every
 * principal holds ReadDocument / UploadDocument, so a generic documents route
 * would let anyone in the tenant read a driver-room photo. Every `/:documentId`
 * route must answer 404 and change nothing.
 *
 * Runs the real router and repository against Postgres (skipped without
 * DATABASE_URL). A shipment document goes through the same calls as the control.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'

vi.mock('../lib/documents-s3', () => ({
  buildS3Key: vi.fn(() => 'k'),
  documentsBucketName: vi.fn(() => 'bucket'),
  presignUpload: vi.fn(async () => 'https://s3.example/put'),
  presignDownload: vi.fn(async () => 'https://s3.example/get'),
}))

import type { AppEnv } from '../types'
import { db } from '../db'
import { createTenantDb } from '../lib/prisma'
import { registerTestErrorHandler } from '../test-helpers'
import { documentsHandler } from './documents'

const hasDb = Boolean(process.env['DATABASE_URL'])
let tenantId: string

function app() {
  const a = new Hono<AppEnv>()
  registerTestErrorHandler(a)
  a.use('*', async (c, next) => {
    c.set('tenantId', tenantId)
    c.set('userId', 'user-1')
    c.set('principal', { sub: 's', tenantId, roleNames: ['tenant_admin'] })
    c.set('db', createTenantDb(db as unknown as PrismaClient, tenantId) as unknown as PrismaClient)
    await next()
  })
  a.route('/', documentsHandler)
  return a
}

async function makeDoc(entityType: string, status: 'ACTIVE' | 'PENDING_UPLOAD') {
  return db.document.create({
    data: {
      tenantId,
      entityType,
      entityId: entityType === 'chat' ? 'driver-3f2504e0-4f89-41d3-9a0c-0305e82c3301' : '100',
      documentType: 'attachment',
      s3Bucket: 'bucket',
      s3Key: `k/${entityType}/${Math.random()}`,
      filename: 'a.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 10,
      status,
      uploadedBy: 'user-1',
    },
  })
}

const ROUTES: Array<[string, 'ACTIVE' | 'PENDING_UPLOAD', string, (id: string) => string]> = [
  ['get', 'ACTIVE', 'GET', (id) => `/${id}`],
  ['download-url', 'ACTIVE', 'GET', (id) => `/${id}/download-url`],
  ['download-url thumb', 'ACTIVE', 'GET', (id) => `/${id}/download-url?variant=thumb`],
  ['finalize', 'PENDING_UPLOAD', 'POST', (id) => `/${id}/finalize`],
  ['delete', 'ACTIVE', 'DELETE', (id) => `/${id}`],
  ['archive', 'ACTIVE', 'PATCH', (id) => `/${id}/archive`],
]

describe.skipIf(!hasDb)('documents routes refuse chat files (integration)', () => {
  beforeAll(async () => {
    process.env['AUTHZ_OFFLINE'] = 'true'
    const slug = 'test-documents-chat-guard'
    tenantId = (
      await db.tenant.upsert({ where: { slug }, create: { name: slug, slug }, update: {} })
    ).id
  })
  beforeEach(async () => {
    await db.document.deleteMany({ where: { tenantId } })
  })
  afterAll(async () => {
    await db.document.deleteMany({ where: { tenantId } })
    await db.$disconnect()
  })

  it.each(ROUTES)('%s: 404 for a chat file, unchanged', async (_name, status, method, path) => {
    const doc = await makeDoc('chat', status)
    const res = await app().request(path(doc.id), { method })
    expect(res.status).toBe(404)
    expect(await db.document.findUnique({ where: { id: doc.id } })).toEqual(doc)
  })

  it.each(ROUTES)('%s: still works for a shipment document', async (_n, status, method, path) => {
    const doc = await makeDoc('shipment', status)
    expect((await app().request(path(doc.id), { method })).status).toBe(200)
  })

  it('cannot list or reserve chat files through the generic routes', async () => {
    await makeDoc('chat', 'ACTIVE')
    expect((await app().request('/entity/chat/driver-x')).status).toBe(400)
    const res = await app().request('/upload-url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        entityType: 'chat',
        entityId: 'shipment-100',
        documentType: 'attachment',
        filename: 'a.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 10,
      }),
    })
    expect(res.status).toBe(400)
  })
})
