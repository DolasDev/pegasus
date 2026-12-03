/**
 * Integration tests for /api/v1/payments (a tenant's Stripe connected account).
 *
 * Runs the real router against Postgres through `createTenantDb`, with Cedar
 * evaluated offline and Stripe replaced by FakeStripeClient. Skipped when
 * DATABASE_URL is not set.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type { AppEnv } from '../types'
import { db } from '../db'
import { createTenantDb } from '../lib/prisma'
import { registerTestErrorHandler } from '../test-helpers'
import { setStripeFactory } from '../lib/stripe'
import { PaymentsNotConfiguredError } from '../lib/stripe/config'
import { FakeStripeClient } from '../lib/stripe/fake'
import { paymentsSetupHandler } from './payments-setup'

const hasDb = Boolean(process.env['DATABASE_URL'])

let tenantA: string
let tenantB: string
let fake: FakeStripeClient
let livemode = false

function appAs(tenantId: string, roles: string[], opts: { apiClient?: boolean } = {}) {
  const app = new Hono<AppEnv>()
  registerTestErrorHandler(app)
  app.use('*', async (c, next) => {
    c.set('tenantId', tenantId)
    c.set('userId', 'u-1')
    c.set('correlationId', 'corr-test')
    c.set('principal', { sub: 'sub-1', tenantId, roleNames: roles })
    if (opts.apiClient) c.set('apiClient', { id: 'ac-1' } as never)
    c.set('db', createTenantDb(db as unknown as PrismaClient, tenantId) as unknown as PrismaClient)
    await next()
  })
  app.route('/payments', paymentsSetupHandler)
  return app
}

const admin = (tenantId: string) => appAs(tenantId, ['tenant_admin'])
const post = { method: 'POST' }

async function body<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T
}

afterAll(async () => {
  if (!hasDb) return
  for (const t of [tenantA, tenantB].filter(Boolean)) {
    await db.tenantPaymentAccount.deleteMany({ where: { tenantId: t } }).catch(() => undefined)
  }
  delete process.env['PAYMENTS_ENABLED']
  delete process.env['PAYMENTS_WEB_URL']
  setStripeFactory(null)
  await db.$disconnect()
})

describe.skipIf(!hasDb)('/payments (integration)', () => {
  beforeAll(async () => {
    process.env['AUTHZ_OFFLINE'] = 'true'
    const upsert = (slug: string, name: string) =>
      db.tenant.upsert({ where: { slug }, create: { name, slug }, update: { name } })
    tenantA = (await upsert('test-payments-a', 'Acme Movers')).id
    tenantB = (await upsert('test-payments-b', 'Bravo Van Lines')).id
  })

  beforeEach(async () => {
    process.env['PAYMENTS_ENABLED'] = 'true'
    process.env['PAYMENTS_WEB_URL'] = 'https://pegasus.example/'
    livemode = false
    fake = new FakeStripeClient()
    setStripeFactory(async () => ({
      client: fake,
      keys: { secretKey: 'sk_test_fake', webhookSecret: 'whsec_x', livemode },
    }))
    await db.tenantPaymentAccount.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } })
  })

  it('404s every route when PAYMENTS_ENABLED is off', async () => {
    delete process.env['PAYMENTS_ENABLED']
    expect((await admin(tenantA).request('/payments/account')).status).toBe(404)
    expect((await admin(tenantA).request('/payments/account/onboarding-link', post)).status).toBe(
      404,
    )
  })

  it('refuses non-admins and API clients', async () => {
    expect((await appAs(tenantA, ['sales']).request('/payments/account')).status).toBe(403)
    const res = await appAs(tenantA, ['tenant_admin'], { apiClient: true }).request(
      '/payments/account',
    )
    expect(res.status).toBe(403)
    expect((await body(res))['code']).toBe('PAYMENTS_HUMANS_ONLY')
  })

  it('reports NOT_STARTED before the tenant connects', async () => {
    const res = await admin(tenantA).request('/payments/account')
    expect(res.status).toBe(200)
    const { data } = await body<{ data: Record<string, unknown> }>(res)
    expect(data).toMatchObject({ status: 'NOT_STARTED', stripeAccountId: null, dashboardUrl: null })
  })

  it('creates the account once and returns an onboarding link back to settings', async () => {
    const res = await admin(tenantA).request('/payments/account/onboarding-link', post)
    expect(res.status).toBe(200)
    const { data } = await body<{ data: { url: string; expiresAt: string } }>(res)
    expect(data.url).toMatch(/^https:\/\/connect\.stripe\.test\/setup\/acct_/)

    const linkCall = fake.calls.find((c) => c.op === 'createOnboardingLink')!.arg as Record<
      string,
      string
    >
    expect(linkCall['returnUrl']).toBe('https://pegasus.example/settings/app/billing?stripe=return')
    expect(linkCall['refreshUrl']).toBe(
      'https://pegasus.example/settings/app/billing?stripe=refresh',
    )

    // A second click reuses the stored account — no second create.
    await admin(tenantA).request('/payments/account/onboarding-link', post)
    expect(fake.calls.filter((c) => c.op === 'createConnectedAccount')).toHaveLength(1)

    const row = await db.tenantPaymentAccount.findUnique({ where: { tenantId: tenantA } })
    expect(row).toMatchObject({ livemode: false, feeBps: 0, feeFlatCents: 0 })

    const status = await body<{ data: Record<string, unknown> }>(
      await admin(tenantA).request('/payments/account'),
    )
    expect(status.data).toMatchObject({
      status: 'ONBOARDING',
      stripeAccountId: row!.stripeAccountId,
      requirementsDue: ['business_profile.url', 'external_account'],
      dashboardUrl: 'https://dashboard.stripe.com',
    })
  })

  it('concurrent first clicks end with ONE account row and one Stripe account', async () => {
    const results = await Promise.all(
      [1, 2, 3].map(() => admin(tenantA).request('/payments/account/onboarding-link', post)),
    )
    expect(results.map((r) => r.status)).toEqual([200, 200, 200])
    expect(await db.tenantPaymentAccount.count({ where: { tenantId: tenantA } })).toBe(1)
    expect(fake.accounts.size).toBe(1)
  })

  it('sync re-reads the account from Stripe', async () => {
    await admin(tenantA).request('/payments/account/onboarding-link', post)
    const row = await db.tenantPaymentAccount.findUnique({ where: { tenantId: tenantA } })
    fake.setFlags(row!.stripeAccountId, {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
      requirementsDue: [],
      disabledReason: null,
    })
    const res = await admin(tenantA).request('/payments/account/sync', post)
    const { data } = await body<{ data: Record<string, unknown> }>(res)
    expect(data).toMatchObject({ status: 'ACTIVE', requirementsDue: [], disabledReason: null })
  })

  it('tenants never see or touch each other’s account', async () => {
    await admin(tenantA).request('/payments/account/onboarding-link', post)
    const b = await body<{ data: Record<string, unknown> }>(
      await admin(tenantB).request('/payments/account'),
    )
    expect(b.data['status']).toBe('NOT_STARTED')

    await admin(tenantB).request('/payments/account/onboarding-link', post)
    const [a, bRow] = await Promise.all([
      db.tenantPaymentAccount.findUnique({ where: { tenantId: tenantA } }),
      db.tenantPaymentAccount.findUnique({ where: { tenantId: tenantB } }),
    ])
    expect(a!.stripeAccountId).not.toBe(bRow!.stripeAccountId)
    // B's onboarding link was minted for B's own account.
    const lastLink = fake.calls.filter((c) => c.op === 'createOnboardingLink').at(-1)!.arg as {
      accountId: string
    }
    expect(lastLink.accountId).toBe(bRow!.stripeAccountId)
  })

  it('409s when the stored account is from the other Stripe mode', async () => {
    await admin(tenantA).request('/payments/account/onboarding-link', post)
    livemode = true
    const res = await admin(tenantA).request('/payments/account/onboarding-link', post)
    expect(res.status).toBe(409)
    expect((await body(res))['code']).toBe('PAYMENTS_MODE_MISMATCH')
  })

  it('503s with PAYMENTS_NOT_CONFIGURED when there are no platform keys', async () => {
    setStripeFactory(async () => {
      throw new PaymentsNotConfiguredError()
    })
    const res = await admin(tenantA).request('/payments/account/onboarding-link', post)
    expect(res.status).toBe(503)
    expect((await body(res))['code']).toBe('PAYMENTS_NOT_CONFIGURED')
    // Reading status needs no keys.
    expect((await admin(tenantA).request('/payments/account')).status).toBe(200)
  })

  it('ignores any fee fields in the request body (fees are admin-managed)', async () => {
    await admin(tenantA).request('/payments/account/onboarding-link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ feeBps: 0, feeFlatCents: 0, stripeAccountId: 'acct_evil' }),
    })
    const row = await db.tenantPaymentAccount.findUnique({ where: { tenantId: tenantA } })
    expect(row!.stripeAccountId).not.toBe('acct_evil')
    expect(row).toMatchObject({ feeBps: 0, feeFlatCents: 0 })
  })
})
