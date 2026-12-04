/**
 * Integration tests for the admin tenant payments routes
 * (/api/admin/tenants/:tenantId/payment-account). The PLATFORM_ADMIN gate is
 * adminAuthMiddleware's (covered by __tests__/admin-auth.test.ts); buildApp()
 * injects the admin identity.
 *
 * Requires a live PostgreSQL database. Skipped automatically when DATABASE_URL
 * is not set.
 */
import { describe, it, expect, afterAll, beforeAll, beforeEach, afterEach } from 'vitest'
import { Hono } from 'hono'
import type { AdminEnv } from '../../types'
import { db } from '../../db'
import { adminTenantsRouter } from './tenants'

const hasDb = Boolean(process.env['DATABASE_URL'])
const SLUG = 'test-admin-tenant-payments'
const ADMIN_EMAIL = 'admin@platform.com'
const ACCOUNT_ID = 'acct_adminPaymentsTest1'

let tenantId: string

type JsonBody = Record<string, unknown>
const json = (res: Response) => res.json() as Promise<JsonBody>
const put = (body: unknown): RequestInit => ({
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

function buildApp() {
  const app = new Hono<AdminEnv>()
  app.use('*', async (c, next) => {
    c.set('adminSub', 'admin-sub-123')
    c.set('adminEmail', ADMIN_EMAIL)
    await next()
  })
  app.route('/tenants', adminTenantsRouter)
  return app
}

async function clean() {
  await db.tenantPaymentAccount.deleteMany({ where: { tenantId } })
  await db.auditLog.deleteMany({ where: { resourceId: tenantId, action: 'SET_PLATFORM_FEE' } })
}

async function seedAccount() {
  await db.tenantPaymentAccount.create({
    data: { tenantId, stripeAccountId: ACCOUNT_ID, detailsSubmitted: true },
  })
}

afterAll(async () => {
  if (hasDb) {
    await clean().catch(() => undefined)
    await db.$disconnect()
  }
})

describe.skipIf(!hasDb)('admin tenant payments routes (integration)', () => {
  beforeAll(async () => {
    const t = await db.tenant.upsert({
      where: { slug: SLUG },
      create: { name: 'Test Tenant (Admin Payments)', slug: SLUG },
      update: {},
    })
    tenantId = t.id
  })

  beforeEach(async () => {
    process.env['PAYMENTS_ENABLED'] = 'true'
    await clean()
  })
  afterEach(() => {
    delete process.env['PAYMENTS_ENABLED']
  })

  it('GET reports configured:false and no account when PAYMENTS_ENABLED is off', async () => {
    await seedAccount()
    delete process.env['PAYMENTS_ENABLED']
    const res = await buildApp().request(`/tenants/${tenantId}/payment-account`)
    expect(res.status).toBe(200)
    expect((await json(res))['data']).toEqual({ configured: false, account: null })
  })

  it('GET returns null account before the tenant starts onboarding', async () => {
    const res = await buildApp().request(`/tenants/${tenantId}/payment-account`)
    expect(res.status).toBe(200)
    expect((await json(res))['data']).toEqual({ configured: true, account: null })
  })

  it('GET returns the account with status and the default 0 + 0 fee', async () => {
    await seedAccount()
    const res = await buildApp().request(`/tenants/${tenantId}/payment-account`)
    expect(res.status).toBe(200)
    const data = (await json(res))['data'] as JsonBody
    expect(data['configured']).toBe(true)
    expect(data['account']).toMatchObject({
      status: 'RESTRICTED',
      stripeAccountId: ACCOUNT_ID,
      feeBps: 0,
      feeFlatCents: 0,
      requirementsDue: [],
    })
  })

  it('GET 404s an unknown tenant', async () => {
    const res = await buildApp().request(
      `/tenants/00000000-0000-0000-0000-000000000000/payment-account`,
    )
    expect(res.status).toBe(404)
  })

  it('PUT /fee sets the fee and writes an audit row with before and after', async () => {
    await seedAccount()
    const res = await buildApp().request(
      `/tenants/${tenantId}/payment-account/fee`,
      put({ feeBps: 50, feeFlatCents: 25 }),
    )
    expect(res.status).toBe(200)
    expect((await json(res))['data']).toMatchObject({ feeBps: 50, feeFlatCents: 25 })

    const row = await db.tenantPaymentAccount.findUnique({ where: { tenantId } })
    expect(row).toMatchObject({ feeBps: 50, feeFlatCents: 25 })

    const audit = await db.auditLog.findFirst({
      where: { action: 'SET_PLATFORM_FEE', resourceId: tenantId },
    })
    expect(audit?.adminEmail).toBe(ADMIN_EMAIL)
    expect(audit?.before).toMatchObject({ feeBps: 0, feeFlatCents: 0 })
    expect(audit?.after).toMatchObject({ feeBps: 50, feeFlatCents: 25 })
  })

  it('PUT /fee rejects a fee outside the domain limits, changing nothing', async () => {
    await seedAccount()
    for (const body of [
      { feeBps: 1_001, feeFlatCents: 0 },
      { feeBps: 0, feeFlatCents: 5_001 },
      { feeBps: 1.5, feeFlatCents: 0 },
      { feeBps: -1, feeFlatCents: 0 },
    ]) {
      const res = await buildApp().request(`/tenants/${tenantId}/payment-account/fee`, put(body))
      expect(res.status).toBe(400)
      expect((await json(res))['code']).toBe('INVALID_PLATFORM_FEE')
    }
    const row = await db.tenantPaymentAccount.findUnique({ where: { tenantId } })
    expect(row).toMatchObject({ feeBps: 0, feeFlatCents: 0 })
  })

  it('PUT /fee rejects unknown or missing fields', async () => {
    await seedAccount()
    for (const body of [
      { feeBps: 10 },
      { feeBps: 10, feeFlatCents: 0, stripeAccountId: 'acct_evil' },
      { feeBps: '10', feeFlatCents: 0 },
    ]) {
      const res = await buildApp().request(`/tenants/${tenantId}/payment-account/fee`, put(body))
      expect(res.status).toBe(400)
      expect((await json(res))['code']).toBe('VALIDATION_ERROR')
    }
  })

  it('PUT /fee 404s when the tenant has not started onboarding', async () => {
    const res = await buildApp().request(
      `/tenants/${tenantId}/payment-account/fee`,
      put({ feeBps: 50, feeFlatCents: 0 }),
    )
    expect(res.status).toBe(404)
    expect((await json(res))['code']).toBe('PAYMENT_ACCOUNT_NOT_FOUND')
    expect(
      await db.auditLog.count({ where: { action: 'SET_PLATFORM_FEE', resourceId: tenantId } }),
    ).toBe(0)
  })

  it('PUT /fee 404s when PAYMENTS_ENABLED is off', async () => {
    await seedAccount()
    delete process.env['PAYMENTS_ENABLED']
    const res = await buildApp().request(
      `/tenants/${tenantId}/payment-account/fee`,
      put({ feeBps: 50, feeFlatCents: 0 }),
    )
    expect(res.status).toBe(404)
    const row = await db.tenantPaymentAccount.findUnique({ where: { tenantId } })
    expect(row?.feeBps).toBe(0)
  })
})
