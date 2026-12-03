// ---------------------------------------------------------------------------
// Stripe Connect webhook — POST /api/integrations/stripe/webhook
// (online payments, plans/in-progress/online-payments.md Phase 1a).
//
// Mounted pre-tenant: Stripe's delivery carries no session. Registered in Stripe
// as a CONNECT endpoint (events from connected accounts), so each event names
// the tenant's account in its top-level `account` field; the tenant is resolved
// from that, never from metadata.
//
//   1. Gate: 404 when PAYMENTS_ENABLED is off.
//   2. Read the raw body ONCE as text, verify `Stripe-Signature` over it before
//      any JSON parse. No signing secret configured ⇒ reject everything (fail
//      closed). Bad signature ⇒ 400.
//   3. Reject an event whose `livemode` differs from the platform key's mode.
//   4. Ledger (StripeEvent): an event already processed is acked and skipped; a
//      redelivery of one whose handling failed is handled again.
//   5. `account.updated` ⇒ re-read the account FROM STRIPE (events can arrive out
//      of order; the payload may be stale) and store the fresh flags. Unknown
//      account ⇒ 200 + log (nothing to update; Stripe shouldn't retry).
//      Other event types ⇒ recorded and acked; Phase 2 adds payment events.
//   6. A handling error ⇒ 500, so Stripe retries with backoff.
// ---------------------------------------------------------------------------

import { Hono } from 'hono'
import { db } from '../db'
import type { AppEnv } from '../types'
import { logger } from '../lib/logger'
import { getStripe, paymentsEnabled, PaymentsNotConfiguredError } from '../lib/stripe'
import { verifyStripeSignature } from '../lib/stripe/signature'
import {
  applyAccountSnapshot,
  beginStripeEvent,
  failStripeEvent,
  findPaymentAccountByStripeId,
  finishStripeEvent,
} from '../repositories/payment-account.repository'

export const stripeWebhookHandler = new Hono<AppEnv>()

interface StripeEventEnvelope {
  id: string
  type: string
  account: string | null
  livemode: boolean
}

function parseEnvelope(rawBody: string): StripeEventEnvelope | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const e = parsed as Record<string, unknown>
  if (typeof e['id'] !== 'string' || typeof e['type'] !== 'string') return null
  if (typeof e['livemode'] !== 'boolean') return null
  return {
    id: e['id'],
    type: e['type'],
    account: typeof e['account'] === 'string' ? e['account'] : null,
    livemode: e['livemode'],
  }
}

stripeWebhookHandler.post('/webhook', async (c) => {
  if (!paymentsEnabled()) return c.json({ error: 'Not found' }, 404)

  // 2. Raw body first — re-serialised JSON would not match the signature.
  const rawBody = await c.req.text()

  let stripe
  try {
    stripe = await getStripe()
  } catch (err) {
    if (err instanceof PaymentsNotConfiguredError) {
      return c.json({ error: 'Payments not configured' }, 503)
    }
    throw err
  }

  const sig = verifyStripeSignature({
    rawBody,
    header: c.req.header('stripe-signature'),
    secret: stripe.keys.webhookSecret,
    nowSeconds: Math.floor(Date.now() / 1000),
  })
  if (!sig.ok) {
    logger.warn('Stripe webhook rejected', { reason: sig.reason })
    return c.json({ error: 'Invalid signature' }, sig.reason === 'NO_SECRET' ? 503 : 400)
  }

  const evt = parseEnvelope(rawBody)
  if (!evt) return c.json({ error: 'Malformed event' }, 400)

  // 3. A test-mode event must never touch a live-mode deployment, and vice versa.
  if (evt.livemode !== stripe.keys.livemode) {
    logger.warn('Stripe webhook livemode mismatch', { eventId: evt.id, livemode: evt.livemode })
    return c.json({ error: 'Event mode does not match this environment' }, 400)
  }

  // 4. Ledger.
  if ((await beginStripeEvent(db, evt)) === 'already_processed') {
    return c.json({ received: true, duplicate: true })
  }

  try {
    if (evt.type === 'account.updated' && evt.account) {
      const row = await findPaymentAccountByStripeId(db, evt.account)
      if (!row) {
        logger.warn('Stripe account.updated for an unknown account', {
          eventId: evt.id,
          account: evt.account,
        })
      } else {
        // 5. Fresh read from Stripe, not the event payload.
        const snapshot = await stripe.client.retrieveAccount(evt.account)
        await applyAccountSnapshot(db, evt.account, snapshot)
        logger.info('Stripe account synced from webhook', {
          eventId: evt.id,
          tenantId: row.tenantId,
          chargesEnabled: snapshot.chargesEnabled,
          payoutsEnabled: snapshot.payoutsEnabled,
        })
      }
    }
    await finishStripeEvent(db, evt.id)
    return c.json({ received: true })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('Stripe webhook handling failed', { eventId: evt.id, type: evt.type, message })
    await failStripeEvent(db, evt.id, message).catch(() => undefined)
    return c.json({ error: 'Handling failed' }, 500)
  }
})
