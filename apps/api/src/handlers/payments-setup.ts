// ---------------------------------------------------------------------------
// /api/v1/payments — a tenant's Stripe connected account (online payments,
// plans/in-progress/online-payments.md Phase 1a).
//
//   GET  /account                 status + what Stripe still needs
//   POST /account/onboarding-link creates the connected account on first call
//                                 (idempotent per tenant), returns a fresh
//                                 single-use Stripe-hosted onboarding URL
//   POST /account/sync            re-reads the account from Stripe (the SPA calls
//                                 it when the tenant returns from onboarding)
//
// Tenant admins only (ManagePaymentAccount), signed-in users only (no API
// clients: onboarding is a person filling in Stripe's form). Gated by
// PAYMENTS_ENABLED (404 when off). The platform fee is NOT settable here — it is
// admin-managed (plan D9) — and every Stripe id comes from this tenant's own row.
// ---------------------------------------------------------------------------

import { Hono, type Context, type Next } from 'hono'
import { paymentAccountStatus } from '@pegasus/domain'
import type { AppEnv } from '../types'
import { requirePermission } from '../middleware/rbac'
import { Actions } from '../authz/actions'
import { logger } from '../lib/logger'
import {
  getStripe,
  paymentsEnabled,
  paymentsWebUrl,
  PaymentsNotConfiguredError,
  StripeApiError,
} from '../lib/stripe'
import {
  applyAccountSnapshot,
  createPaymentAccount,
  findPaymentAccount,
  type PaymentAccountRow,
} from '../repositories/payment-account.repository'

type C = Context<AppEnv>

/** Where the tenant manages their own payouts, disputes and bank details. */
export const STRIPE_DASHBOARD_URL = 'https://dashboard.stripe.com'

/** The settings page the onboarding flow returns to. */
export const SETTINGS_PATH = '/settings/app/billing'

export const paymentsSetupHandler = new Hono<AppEnv>()

paymentsSetupHandler.use('*', async (c: C, next: Next) => {
  if (!paymentsEnabled()) return c.json({ error: 'Not found', code: 'NOT_FOUND' }, 404)
  if (c.get('apiClient')) {
    return c.json(
      { error: 'Payment setup is for signed-in users only', code: 'PAYMENTS_HUMANS_ONLY' },
      403,
    )
  }
  await next()
})

paymentsSetupHandler.onError((err, c) => {
  if (err instanceof PaymentsNotConfiguredError) {
    return c.json(
      { error: 'Online payments are not configured yet', code: 'PAYMENTS_NOT_CONFIGURED' },
      503,
    )
  }
  if (err instanceof StripeApiError) {
    logger.error('Stripe API call failed', {
      status: err.status,
      stripeType: err.stripeType,
      stripeCode: err.stripeCode,
      message: err.message,
    })
    return c.json({ error: 'Stripe could not complete the request', code: 'STRIPE_ERROR' }, 502)
  }
  throw err
})

function accountDto(row: PaymentAccountRow | null) {
  return {
    status: paymentAccountStatus(row),
    stripeAccountId: row?.stripeAccountId ?? null,
    livemode: row?.livemode ?? null,
    chargesEnabled: row?.chargesEnabled ?? false,
    payoutsEnabled: row?.payoutsEnabled ?? false,
    detailsSubmitted: row?.detailsSubmitted ?? false,
    requirementsDue: Array.isArray(row?.requirementsDue) ? row.requirementsDue : [],
    disabledReason: row?.disabledReason ?? null,
    stripeSyncedAt: row?.stripeSyncedAt?.toISOString() ?? null,
    dashboardUrl: row ? STRIPE_DASHBOARD_URL : null,
  }
}

function modeMismatch(c: C) {
  return c.json(
    {
      error: 'This tenant’s Stripe account was created in a different mode (test vs live)',
      code: 'PAYMENTS_MODE_MISMATCH',
    },
    409,
  )
}

paymentsSetupHandler.get('/account', requirePermission(Actions.ManagePaymentAccount), async (c) => {
  const row = await findPaymentAccount(c.get('db'), c.get('tenantId'))
  return c.json({ data: accountDto(row) })
})

paymentsSetupHandler.post(
  '/account/onboarding-link',
  requirePermission(Actions.ManagePaymentAccount),
  async (c) => {
    const db = c.get('db')
    const tenantId = c.get('tenantId')
    const { client, keys } = await getStripe()

    let row = await findPaymentAccount(db, tenantId)
    if (row && row.livemode !== keys.livemode) return modeMismatch(c)
    if (!row) {
      // Same key for every first call from this tenant (in this mode): a double
      // click or a retry after a timeout returns the SAME Stripe account.
      const snapshot = await client.createConnectedAccount({
        tenantId,
        idempotencyKey: `pegasus-tenant-account-${keys.livemode ? 'live' : 'test'}-${tenantId}`,
      })
      row = await createPaymentAccount(db, { tenantId, snapshot, livemode: keys.livemode })
      logger.info('Stripe connected account created', {
        tenantId,
        stripeAccountId: row.stripeAccountId,
      })
    }

    const base = `${paymentsWebUrl()}${SETTINGS_PATH}`
    const link = await client.createOnboardingLink({
      accountId: row.stripeAccountId,
      returnUrl: `${base}?stripe=return`,
      refreshUrl: `${base}?stripe=refresh`,
    })
    return c.json({ data: { url: link.url, expiresAt: link.expiresAt.toISOString() } })
  },
)

paymentsSetupHandler.post(
  '/account/sync',
  requirePermission(Actions.ManagePaymentAccount),
  async (c) => {
    const db = c.get('db')
    const row = await findPaymentAccount(db, c.get('tenantId'))
    if (!row) return c.json({ data: accountDto(null) })
    const { client, keys } = await getStripe()
    if (row.livemode !== keys.livemode) return modeMismatch(c)
    const snapshot = await client.retrieveAccount(row.stripeAccountId)
    const updated = await applyAccountSnapshot(db, row.stripeAccountId, snapshot)
    return c.json({ data: accountDto(updated) })
  },
)
