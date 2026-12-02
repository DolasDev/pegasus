// ---------------------------------------------------------------------------
// Stripe client — the few Connect calls Phase 1a needs, over `fetch`.
//
// No `stripe` npm package: three form-encoded POST/GETs don't justify a
// dependency, a lockfile change, or the Lambda bundling risk. Handlers depend on
// the `StripeClient` interface; tests use `FakeStripeClient` (./fake.ts).
//
// UNTESTED AGAINST REAL STRIPE until platform test keys exist (plan Phase 0).
// Request shapes were read from docs.stripe.com on 2026-12-02:
//   - POST /v1/accounts with controller properties (no `type`):
//     https://docs.stripe.com/connect/migrate-to-controller-properties
//   - POST /v1/account_links (type=account_onboarding):
//     https://docs.stripe.com/api/account_links/create
//   - Idempotency-Key on every v1 POST: https://docs.stripe.com/api/idempotent_requests
// ---------------------------------------------------------------------------

/** Pinned API version, so a Stripe-side default change can't alter responses. */
export const STRIPE_API_VERSION = '2026-11-18.endive'
const STRIPE_API_BASE = 'https://api.stripe.com'

/** The subset of Stripe's Account object Pegasus stores. */
export interface StripeAccountSnapshot {
  readonly id: string
  readonly chargesEnabled: boolean
  readonly payoutsEnabled: boolean
  readonly detailsSubmitted: boolean
  readonly requirementsDue: string[]
  readonly disabledReason: string | null
}

export interface OnboardingLink {
  readonly url: string
  readonly expiresAt: Date
}

export interface StripeClient {
  /** Creates the tenant's connected account. Idempotent per `idempotencyKey`. */
  createConnectedAccount(input: {
    tenantId: string
    idempotencyKey: string
  }): Promise<StripeAccountSnapshot>
  retrieveAccount(accountId: string): Promise<StripeAccountSnapshot>
  /** A single-use, short-lived Stripe-hosted onboarding URL. */
  createOnboardingLink(input: {
    accountId: string
    returnUrl: string
    refreshUrl: string
  }): Promise<OnboardingLink>
}

/** A Stripe API error, with Stripe's own `type`/`code` when it sent one. */
export class StripeApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly stripeType?: string,
    readonly stripeCode?: string,
  ) {
    super(message)
    this.name = 'StripeApiError'
  }
}

/**
 * The connected-account configuration (plan D2, Q0 — "tenant carries losses").
 * The Standard-equivalent controller values: the tenant pays Stripe's fees,
 * Stripe (not Pegasus) is liable for negative balances, Stripe collects the
 * onboarding requirements, and the tenant gets the full Stripe Dashboard.
 * `stripe_dashboard.type` can't be changed after creation. Kept in one place
 * so Q0's final answer from Stripe is a one-function change.
 */
export function connectedAccountParams(tenantId: string): Record<string, string> {
  return {
    'controller[fees][payer]': 'account',
    'controller[losses][payments]': 'stripe',
    'controller[requirement_collection]': 'stripe',
    'controller[stripe_dashboard][type]': 'full',
    'metadata[pegasus_tenant_id]': tenantId,
  }
}

interface RawAccount {
  id?: unknown
  charges_enabled?: unknown
  payouts_enabled?: unknown
  details_submitted?: unknown
  requirements?: { currently_due?: unknown; disabled_reason?: unknown } | null
}

export function toAccountSnapshot(raw: RawAccount): StripeAccountSnapshot {
  if (typeof raw.id !== 'string') throw new StripeApiError('Account response has no id', 502)
  const due = raw.requirements?.currently_due
  const reason = raw.requirements?.disabled_reason
  return {
    id: raw.id,
    chargesEnabled: raw.charges_enabled === true,
    payoutsEnabled: raw.payouts_enabled === true,
    detailsSubmitted: raw.details_submitted === true,
    requirementsDue: Array.isArray(due)
      ? due.filter((d): d is string => typeof d === 'string')
      : [],
    disabledReason: typeof reason === 'string' ? reason : null,
  }
}

export class HttpStripeClient implements StripeClient {
  constructor(
    private readonly secretKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async request(
    method: 'GET' | 'POST',
    path: string,
    form?: Record<string, string>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.secretKey}`,
      'Stripe-Version': STRIPE_API_VERSION,
    }
    if (form) headers['Content-Type'] = 'application/x-www-form-urlencoded'
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
    const res = await this.fetchImpl(`${STRIPE_API_BASE}${path}`, {
      method,
      headers,
      ...(form ? { body: new URLSearchParams(form).toString() } : {}),
      signal: AbortSignal.timeout(15_000),
    })
    const body = (await res.json().catch(() => null)) as {
      error?: { message?: string; type?: string; code?: string }
    } | null
    if (!res.ok) {
      const e = body?.error
      throw new StripeApiError(
        e?.message ?? `Stripe HTTP ${res.status}`,
        res.status,
        e?.type,
        e?.code,
      )
    }
    return body
  }

  async createConnectedAccount(input: {
    tenantId: string
    idempotencyKey: string
  }): Promise<StripeAccountSnapshot> {
    const raw = await this.request(
      'POST',
      '/v1/accounts',
      connectedAccountParams(input.tenantId),
      input.idempotencyKey,
    )
    return toAccountSnapshot(raw as RawAccount)
  }

  async retrieveAccount(accountId: string): Promise<StripeAccountSnapshot> {
    const raw = await this.request('GET', `/v1/accounts/${encodeURIComponent(accountId)}`)
    return toAccountSnapshot(raw as RawAccount)
  }

  async createOnboardingLink(input: {
    accountId: string
    returnUrl: string
    refreshUrl: string
  }): Promise<OnboardingLink> {
    const raw = (await this.request('POST', '/v1/account_links', {
      account: input.accountId,
      return_url: input.returnUrl,
      refresh_url: input.refreshUrl,
      type: 'account_onboarding',
    })) as { url?: unknown; expires_at?: unknown }
    if (typeof raw.url !== 'string' || typeof raw.expires_at !== 'number') {
      throw new StripeApiError('Account link response missing url/expires_at', 502)
    }
    return { url: raw.url, expiresAt: new Date(raw.expires_at * 1000) }
  }
}
