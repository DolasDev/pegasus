/**
 * Integration tests for the customer portal: the tenant side a workflow calls
 * (/portal/links — ensure, read, revoke) and the public endpoint a customer
 * uses (code, verify, home).
 *
 * Runs the real routers against Postgres, with Cedar evaluated offline. The
 * auth middleware is replaced by one that sets the caller; the KMS seal and the
 * SES code email are swapped through setPortalDepsForTests, and the SMS sender
 * is mocked, so a sent code can be read back.
 *
 * Requires a live PostgreSQL database. Skipped automatically when DATABASE_URL
 * is not set.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi, type Mock } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'

vi.mock('../services/sms/outbound', () => ({ sendTenantSms: vi.fn() }))
vi.mock('../middleware/dual-auth', () => ({
  dualAuthMiddleware: vi.fn(async (_c, next) => {
    await next()
  }),
}))

import type { AppEnv } from '../types'
import { db } from '../db'
import { createTenantDb } from '../lib/prisma'
import { registerTestErrorHandler } from '../test-helpers'
import { sendTenantSms } from '../services/sms/outbound'
import { dualAuthMiddleware } from '../middleware/dual-auth'
import {
  MAX_FAILED_ATTEMPTS,
  OTP_SENDS_PER_DESTINATION_PER_DAY,
  OTP_SENDS_PER_LINK_PER_HOUR,
  setPortalDepsForTests,
  type CodeEmail,
} from '../lib/portal-access'
import { portalLinksHandler } from './portal-links'
import { portalPublicHandler } from './portal-public'

const hasDb = Boolean(process.env['DATABASE_URL'])
const sms = sendTenantSms as unknown as Mock

const SLUG_A = 'test-portal-a'
const SLUG_B = 'test-portal-b'
const EMAIL = 'jane.customer@portal.test'

let tenantA: string
let tenantB: string
let emails: CodeEmail[] = []
let emailFails = false
let restoreDeps: () => void = () => undefined

function tenantApp(tenantId: string, roles: string[] = ['workflow_runtime']) {
  vi.mocked(dualAuthMiddleware).mockImplementation(async (c, next) => {
    c.set('tenantId', tenantId)
    c.set('userId', `svc-${roles[0]}`)
    c.set('correlationId', 'corr-test')
    c.set('principal', { sub: 'svc', tenantId, roleNames: roles })
    c.set('db', createTenantDb(db as unknown as PrismaClient, tenantId) as unknown as PrismaClient)
    await next()
  })
  const app = new Hono<AppEnv>()
  registerTestErrorHandler(app)
  app.route('/portal', portalLinksHandler)
  return app
}

const publicApp = () => {
  const app = new Hono<AppEnv>()
  registerTestErrorHandler(app)
  app.route('/p', portalPublicHandler)
  return app
}

const jsonInit = (body: unknown, method = 'POST', headers: Record<string, string> = {}) => ({
  method,
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
})

async function data<T = Record<string, unknown>>(res: Response): Promise<T> {
  return ((await res.json()) as { data: T }).data
}

const ensureBody = (orderRef = '9100', email = EMAIL, extra: Record<string, unknown> = {}) => ({
  orderRef,
  contact: { name: 'Jane Customer', email, ...((extra['contact'] as object) ?? {}) },
  ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'contact')),
})

const ensure = (tenantId = tenantA, body: unknown = ensureBody(), roles?: string[]) =>
  tenantApp(tenantId, roles).request('/portal/links', jsonInit(body, 'PUT'))

type LinkDto = { url: string; created: boolean; reissued: boolean; status: string }

async function ensureToken(orderRef = '9100', email = EMAIL): Promise<string> {
  const res = await ensure(tenantA, ensureBody(orderRef, email))
  expect([200, 201]).toContain(res.status)
  const { url } = await data<LinkDto>(res)
  return url.split('/portal/')[1]!
}

const otp = (token: string) =>
  publicApp().request(`/p/${token}/otp`, {
    method: 'POST',
    headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1', 'user-agent': 'TestBrowser/1.0' },
  })
const verify = (token: string, code: string) =>
  publicApp().request(`/p/${token}/verify`, jsonInit({ code }))
const home = (token: string, session?: string) =>
  publicApp().request(`/p/${token}/home`, {
    headers: session ? { 'x-portal-session': session } : {},
  })

const lastEmailCode = () => emails.at(-1)!.code

async function signIn(token: string): Promise<string> {
  expect((await otp(token)).status).toBe(200)
  const res = await verify(token, lastEmailCode())
  expect(res.status).toBe(200)
  return (await data<{ session: string }>(res)).session
}

async function wipe() {
  for (const t of [tenantA, tenantB]) {
    if (t) await db.portalLink.deleteMany({ where: { tenantId: t } })
  }
}

afterAll(async () => {
  if (!hasDb) return
  await wipe().catch(() => undefined)
  await db.$disconnect()
})

describe.skipIf(!hasDb)('customer portal (integration)', () => {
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
    restoreDeps()
  })

  beforeEach(async () => {
    process.env['CUSTOMER_PORTAL_ENABLED'] = 'true'
    process.env['CUSTOMER_PORTAL_PUBLIC_WEB_URL'] = 'https://tenant.example/'
    emails = []
    emailFails = false
    restoreDeps()
    // A reversible stand-in for KMS that still binds the tenant, like the real
    // encryption context does.
    restoreDeps = setPortalDepsForTests({
      sealToken: async (token, tenantId) => Buffer.from(`${tenantId}|${token}`).toString('base64'),
      unsealToken: async (ct, tenantId) => {
        const [t, token] = Buffer.from(ct, 'base64').toString().split('|')
        if (t !== tenantId) throw new Error('context mismatch')
        return token!
      },
      sendCodeEmail: async (e) => {
        if (emailFails) throw new Error('SES down')
        emails.push(e)
      },
    })
    sms.mockReset()
    sms.mockResolvedValue({ kind: 'sent', id: 1, status: 'Queued', alreadySent: false })
    await wipe()
  })

  // ── feature flag ───────────────────────────────────────────────────────────
  it('404s both surfaces when the portal is off', async () => {
    const token = await ensureToken()
    process.env['CUSTOMER_PORTAL_ENABLED'] = 'false'
    expect((await ensure()).status).toBe(404)
    expect((await otp(token)).status).toBe(404)
  })

  // ── ensure ─────────────────────────────────────────────────────────────────
  it('creates one link per order and returns the same url on repeat', async () => {
    const first = await ensure()
    expect(first.status).toBe(201)
    const a = await data<LinkDto>(first)
    expect(a).toMatchObject({ created: true, reissued: false, status: 'active' })
    expect(a.url).toMatch(/^https:\/\/tenant\.example\/portal\/cpl_[0-9a-f]{48}$/)

    const again = await ensure()
    expect(again.status).toBe(200)
    const b = await data<LinkDto>(again)
    expect(b).toMatchObject({ created: false, reissued: false, url: a.url })
    expect(await db.portalLink.count({ where: { tenantId: tenantA } })).toBe(1)
  })

  it('stores only the hash and a sealed copy of the token', async () => {
    const token = await ensureToken()
    const row = await db.portalLink.findFirstOrThrow({ where: { tenantId: tenantA } })
    expect(JSON.stringify(row)).not.toContain(token)
    expect(row.contactEmail).toBe(EMAIL)
  })

  it('a new contact keeps the url but kills codes already sent', async () => {
    const token = await ensureToken()
    expect((await otp(token)).status).toBe(200)
    const oldCode = lastEmailCode()

    const res = await ensure(tenantA, ensureBody('9100', 'new.address@portal.test'))
    expect(res.status).toBe(200)
    expect((await data<LinkDto>(res)).url).toContain(token)

    expect((await (await verify(token, oldCode)).json()) as { code: string }).toMatchObject({
      code: 'CODE_EXPIRED',
    })
    expect((await otp(token)).status).toBe(200)
    expect(emails.at(-1)!.to).toBe('new.address@portal.test')

    const audit = await db.portalAudit.findMany({
      where: { action: 'contact.changed', link: { tenantId: tenantA } },
    })
    expect(audit).toHaveLength(1)
    expect(audit[0]!.detail).toMatchObject({
      from: { email: EMAIL },
      to: { email: 'new.address@portal.test' },
    })
  })

  it('a new contact ends live sessions', async () => {
    const token = await ensureToken()
    const session = await signIn(token)
    await ensure(tenantA, ensureBody('9100', 'new.address@portal.test'))
    expect((await home(token, session)).status).toBe(401)
  })

  it('revoke kills the link; ensuring again issues a new url', async () => {
    const token = await ensureToken()
    const revoked = await tenantApp(tenantA).request('/portal/links/9100/revoke', {
      method: 'POST',
    })
    expect(revoked.status).toBe(200)
    expect((await data<LinkDto>(revoked)).status).toBe('revoked')
    expect((await otp(token)).status).toBe(404)

    const res = await ensure()
    const dto = await data<LinkDto>(res)
    expect(dto).toMatchObject({ reissued: true, status: 'active' })
    expect(dto.url).not.toContain(token)
    expect((await otp(token)).status).toBe(404)
    expect((await otp(dto.url.split('/portal/')[1]!)).status).toBe(200)
  })

  it('validates the body', async () => {
    const bad = [
      ensureBody('has space'),
      ensureBody('9100', 'not-an-email'),
      ensureBody('9100', EMAIL, { channel: 'sms' }),
      ensureBody('9100', EMAIL, { contact: { phone: '555-1212' } }),
      { ...ensureBody(), extra: true },
    ]
    for (const body of bad) {
      const res = await ensure(tenantA, body)
      expect(res.status, JSON.stringify(body)).toBe(400)
    }
  })

  // ── authorisation and tenancy ──────────────────────────────────────────────
  it('staff (viewer) read the link without its url, and cannot ensure', async () => {
    await ensureToken()
    expect((await ensure(tenantA, ensureBody(), ['viewer'])).status).toBe(403)
    const res = await tenantApp(tenantA, ['viewer']).request('/portal/links/9100')
    expect(res.status).toBe(200)
    const dto = await data<LinkDto & { audit: Array<{ action: string }> }>(res)
    expect(dto.url).toBeNull()
    expect(dto.audit.map((a) => a.action)).toContain('link.created')
  })

  it("another tenant can't see the link", async () => {
    await ensureToken()
    expect((await tenantApp(tenantB).request('/portal/links/9100')).status).toBe(404)
    const res = await ensure(tenantB)
    expect(res.status).toBe(201)
  })

  // ── code, verify, home ─────────────────────────────────────────────────────
  it('sends the code to the contact on file and signs the customer in', async () => {
    const token = await ensureToken()
    const sent = await otp(token)
    expect(sent.status).toBe(200)
    expect(await data(sent)).toMatchObject({
      sent: true,
      channel: 'email',
      destinationHint: 'j•••@portal.test',
    })
    expect(emails).toHaveLength(1)
    expect(emails[0]).toMatchObject({ to: EMAIL, fromName: 'Acme Movers', minutes: 10 })
    expect(sent.headers.get('cache-control')).toBe('no-store')

    const session = await (async () => {
      const res = await verify(token, lastEmailCode())
      expect(res.status).toBe(200)
      return (await data<{ session: string }>(res)).session
    })()
    expect(session).toMatch(/^cps_[0-9a-f]{48}$/)

    const link = await db.portalLink.findFirstOrThrow({ where: { tenantId: tenantA } })
    await db.portalTask.createMany({
      data: [
        { tenantId: tenantA, linkId: link.id, kind: 'esign', title: 'Sign your estimate' },
        {
          tenantId: tenantA,
          linkId: link.id,
          kind: 'esign',
          title: 'Done already',
          status: 'completed',
        },
        {
          tenantId: tenantA,
          linkId: link.id,
          kind: 'esign',
          title: 'Withdrawn',
          status: 'cancelled',
        },
      ],
    })
    const res = await home(token, session)
    expect(res.status).toBe(200)
    // A signed e-sign task stays listed (its signed copy is downloaded from it);
    // a cancelled one doesn't.
    expect(await data(res)).toMatchObject({
      company: { name: 'Acme Movers' },
      order: { reference: '9100' },
      customer: { name: 'Jane Customer' },
      tasks: [
        { kind: 'esign', status: 'open', title: 'Sign your estimate' },
        { kind: 'esign', status: 'completed', title: 'Done already' },
      ],
    })

    const audit = await db.portalAudit.findMany({
      where: { linkId: link.id, actor: 'customer' },
      orderBy: { at: 'asc' },
    })
    expect(audit.map((a) => a.action)).toEqual(['otp.sent', 'otp.verified'])
    expect(audit[0]).toMatchObject({ ip: '203.0.113.7', userAgent: 'TestBrowser/1.0' })
  })

  it('home needs a session for this link', async () => {
    const token = await ensureToken('9100')
    const other = await ensureToken('9200')
    const otherSession = await signIn(other)
    expect((await home(token)).status).toBe(401)
    expect((await home(token, otherSession)).status).toBe(401)
  })

  it('refuses a code sent to an address the link no longer names (contact-change race)', async () => {
    const token = await ensureToken()
    await otp(token)
    const code = lastEmailCode()
    // The race: the contact changes AFTER the old address's code row was
    // written but without killAccess catching it — simulate by editing the
    // snapshot directly, leaving the code unconsumed.
    await db.portalLink.updateMany({
      where: { tenantId: tenantA },
      data: { contactEmail: 'new.address@portal.test' },
    })
    const res = await verify(token, code)
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'CODE_EXPIRED' })
  })

  it("records API Gateway's source IP over a client-sent X-Forwarded-For", async () => {
    const token = await ensureToken()
    const res = await publicApp().request(
      `/p/${token}/otp`,
      { method: 'POST', headers: { 'x-forwarded-for': '6.6.6.6' } },
      { requestContext: { http: { sourceIp: '198.51.100.20' } } },
    )
    expect(res.status).toBe(200)
    // Scoped to this tenant's link: other test files (e-sign) write otp.sent rows
    // concurrently.
    const row = await db.portalAudit.findFirstOrThrow({
      where: { action: 'otp.sent', link: { tenantId: tenantA } },
    })
    expect(row.ip).toBe('198.51.100.20')
  })

  it('a code works once', async () => {
    const token = await ensureToken()
    await otp(token)
    const code = lastEmailCode()
    expect((await verify(token, code)).status).toBe(200)
    expect((await verify(token, code)).status).toBe(400)
  })

  it(`burns the link after ${MAX_FAILED_ATTEMPTS} wrong codes`, async () => {
    const token = await ensureToken()
    await otp(token)
    const wrong = lastEmailCode() === '000000' ? '111111' : '000000'
    for (let i = 1; i < MAX_FAILED_ATTEMPTS; i++) {
      const res = await verify(token, wrong)
      expect(await res.json()).toMatchObject({
        code: 'CODE_INCORRECT',
        attemptsLeft: MAX_FAILED_ATTEMPTS - i,
      })
    }
    expect((await verify(token, wrong)).status).toBe(404)
    expect((await verify(token, lastEmailCode())).status).toBe(404)
    const link = await db.portalLink.findFirstOrThrow({ where: { tenantId: tenantA } })
    expect(link.burnedAt).not.toBeNull()
  })

  it(`caps sends at ${OTP_SENDS_PER_LINK_PER_HOUR} per link per hour`, async () => {
    const token = await ensureToken()
    for (let i = 0; i < OTP_SENDS_PER_LINK_PER_HOUR; i++) {
      expect((await otp(token)).status).toBe(200)
    }
    const res = await otp(token)
    expect(res.status).toBe(429)
    expect(emails).toHaveLength(OTP_SENDS_PER_LINK_PER_HOUR)
  })

  it(`caps one address at ${OTP_SENDS_PER_DESTINATION_PER_DAY} codes a day across links`, async () => {
    const tokens: string[] = []
    for (let i = 0; i < 4; i++) tokens.push(await ensureToken(`95${i}`))
    let ok = 0
    let limited = 0
    for (const token of tokens) {
      for (let i = 0; i < OTP_SENDS_PER_LINK_PER_HOUR; i++) {
        const res = await otp(token)
        if (res.status === 200) ok++
        if (res.status === 429) limited++
      }
    }
    expect(ok).toBe(OTP_SENDS_PER_DESTINATION_PER_DAY)
    expect(limited).toBe(4 * OTP_SENDS_PER_LINK_PER_HOUR - OTP_SENDS_PER_DESTINATION_PER_DAY)
  })

  it('a failed send withdraws the code and costs nothing', async () => {
    const token = await ensureToken()
    emailFails = true
    expect((await otp(token)).status).toBe(502)
    expect(await db.portalOtp.count({ where: { link: { tenantId: tenantA } } })).toBe(0)
  })

  it('sends by SMS when the link asks for it', async () => {
    const res = await ensure(
      tenantA,
      ensureBody('9100', EMAIL, { channel: 'sms', contact: { phone: '+14045550499' } }),
    )
    const token = (await data<LinkDto>(res)).url.split('/portal/')[1]!
    const sent = await otp(token)
    expect(sent.status).toBe(200)
    expect(await data(sent)).toMatchObject({ channel: 'sms', destinationHint: '•••• 0499' })
    expect(emails).toHaveLength(0)
    expect(sms).toHaveBeenCalledTimes(1)
    expect(sms.mock.calls[0]![2]).toMatchObject({ to: '+14045550499' })
  })

  it('rejects malformed and unknown tokens with the same 404', async () => {
    expect((await otp('nope')).status).toBe(404)
    expect((await otp(`cpl_${'0'.repeat(48)}`)).status).toBe(404)
  })
})
