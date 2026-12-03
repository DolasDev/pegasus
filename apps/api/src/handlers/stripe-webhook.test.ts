/**
 * Integration tests for POST /api/integrations/stripe/webhook.
 *
 * Real router + Postgres; Stripe replaced by FakeStripeClient; deliveries are
 * signed with the same HMAC Stripe uses. Skipped when DATABASE_URL is not set.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { db } from '../db'
import { setStripeFactory } from '../lib/stripe'
import { FakeStripeClient } from '../lib/stripe/fake'
import { computeStripeSignature } from '../lib/stripe/signature'
import { stripeWebhookHandler } from './stripe-webhook'

const hasDb = Boolean(process.env['DATABASE_URL'])
const SECRET = 'whsec_test'

let tenantId: string
let fake: FakeStripeClient
let webhookSecret: string | null = SECRET
let accountId: string
let seq = 0

const app = new Hono<AppEnv>()
app.route('/stripe', stripeWebhookHandler)

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: `evt_test_${Date.now()}_${++seq}`,
    object: 'event',
    type: 'account.updated',
    account: accountId,
    livemode: false,
    data: { object: { id: accountId, charges_enabled: false } },
    ...overrides,
  }
}

function deliver(evt: unknown, opts: { secret?: string; t?: number; raw?: string } = {}) {
  const raw = opts.raw ?? JSON.stringify(evt)
  const t = opts.t ?? Math.floor(Date.now() / 1000)
  const sig = computeStripeSignature(raw, t, opts.secret ?? SECRET)
  return app.request('/stripe/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${sig}` },
    body: raw,
  })
}

async function row() {
  return db.tenantPaymentAccount.findUnique({ where: { tenantId } })
}

afterAll(async () => {
  if (!hasDb) return
  await db.tenantPaymentAccount.deleteMany({ where: { tenantId } }).catch(() => undefined)
  await db.stripeEvent
    .deleteMany({ where: { id: { startsWith: 'evt_test_' } } })
    .catch(() => undefined)
  delete process.env['PAYMENTS_ENABLED']
  setStripeFactory(null)
  await db.$disconnect()
})

describe.skipIf(!hasDb)('Stripe webhook (integration)', () => {
  beforeAll(async () => {
    tenantId = (
      await db.tenant.upsert({
        where: { slug: 'test-stripe-webhook' },
        create: { name: 'Webhook Movers', slug: 'test-stripe-webhook' },
        update: {},
      })
    ).id
  })

  beforeEach(async () => {
    process.env['PAYMENTS_ENABLED'] = 'true'
    webhookSecret = SECRET
    fake = new FakeStripeClient()
    setStripeFactory(async () => ({
      client: fake,
      keys: { secretKey: 'sk_test_fake', webhookSecret, livemode: false },
    }))
    await db.tenantPaymentAccount.deleteMany({ where: { tenantId } })
    const snap = await fake.createConnectedAccount({ tenantId, idempotencyKey: `k-${++seq}` })
    accountId = snap.id
    await db.tenantPaymentAccount.create({ data: { tenantId, stripeAccountId: accountId } })
  })

  it('404s when PAYMENTS_ENABLED is off', async () => {
    delete process.env['PAYMENTS_ENABLED']
    expect((await deliver(event())).status).toBe(404)
  })

  it('account.updated re-reads the account from Stripe, not the payload', async () => {
    fake.setFlags(accountId, {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
      requirementsDue: [],
      disabledReason: null,
    })
    // The payload claims charges are DISABLED (a stale, out-of-order event).
    const evt = event()
    const res = await deliver(evt)
    expect(res.status).toBe(200)
    expect(await row()).toMatchObject({ chargesEnabled: true, payoutsEnabled: true })
    expect(fake.calls.some((c) => c.op === 'retrieveAccount' && c.arg === accountId)).toBe(true)
    const ledger = await db.stripeEvent.findUnique({ where: { id: evt.id } })
    expect(ledger).toMatchObject({ processedAt: expect.any(Date), account: accountId, attempts: 1 })
  })

  it('a redelivery of a processed event is acked without re-handling', async () => {
    const evt = event()
    await deliver(evt)
    const reads = fake.calls.filter((c) => c.op === 'retrieveAccount').length
    const res = await deliver(evt)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ duplicate: true })
    expect(fake.calls.filter((c) => c.op === 'retrieveAccount').length).toBe(reads)
  })

  it('a failed handling returns 500 and the retry is handled (dedupe never drops it)', async () => {
    const evt = event()
    const real = fake.retrieveAccount.bind(fake)
    fake.retrieveAccount = async () => {
      throw new Error('Stripe timeout')
    }
    expect((await deliver(evt)).status).toBe(500)
    expect(await db.stripeEvent.findUnique({ where: { id: evt.id } })).toMatchObject({
      processedAt: null,
      error: 'Stripe timeout',
    })

    fake.retrieveAccount = real
    fake.setFlags(accountId, { detailsSubmitted: true })
    expect((await deliver(evt)).status).toBe(200)
    expect(await db.stripeEvent.findUnique({ where: { id: evt.id } })).toMatchObject({
      processedAt: expect.any(Date),
      error: null,
      attempts: 2,
    })
    expect((await row())!.detailsSubmitted).toBe(true)
  })

  it('an unknown connected account is acked (200) and changes nothing', async () => {
    const res = await deliver(event({ account: 'acct_somebodyelse' }))
    expect(res.status).toBe(200)
    expect(fake.calls.some((c) => c.op === 'retrieveAccount')).toBe(false)
  })

  it('other event types are recorded and acked', async () => {
    const evt = event({ type: 'payment_intent.succeeded' })
    expect((await deliver(evt)).status).toBe(200)
    expect(await db.stripeEvent.findUnique({ where: { id: evt.id } })).toMatchObject({
      processedAt: expect.any(Date),
    })
  })

  it('rejects a bad signature, a stale timestamp and a re-serialised body (400)', async () => {
    expect((await deliver(event(), { secret: 'whsec_wrong' })).status).toBe(400)
    expect((await deliver(event(), { t: Math.floor(Date.now() / 1000) - 600 })).status).toBe(400)

    const evt = event()
    const raw = JSON.stringify(evt)
    const t = Math.floor(Date.now() / 1000)
    const sig = computeStripeSignature(raw, t, SECRET)
    const res = await app.request('/stripe/webhook', {
      method: 'POST',
      headers: { 'stripe-signature': `t=${t},v1=${sig}` },
      body: JSON.stringify(evt, null, 2),
    })
    expect(res.status).toBe(400)
    expect(await db.stripeEvent.findUnique({ where: { id: evt.id } })).toBeNull()
  })

  it('fails closed with no webhook secret configured', async () => {
    webhookSecret = null
    const res = await deliver(event())
    expect(res.status).toBe(503)
  })

  it('rejects a live-mode event on a test-mode deployment', async () => {
    const evt = event({ livemode: true })
    expect((await deliver(evt)).status).toBe(400)
    expect(await db.stripeEvent.findUnique({ where: { id: evt.id } })).toBeNull()
  })

  it('rejects a signed but malformed event', async () => {
    expect((await deliver(null, { raw: '{"no":"id"}' })).status).toBe(400)
  })
})
