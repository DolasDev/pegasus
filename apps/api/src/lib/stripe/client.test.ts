// The HTTP client's request shapes, asserted against a stub fetch. These pin
// what we send to Stripe (from docs.stripe.com, 2026-12-02); they can't prove
// Stripe accepts it — that needs platform test keys (plan Phase 0).
import { describe, it, expect, vi } from 'vitest'
import { HttpStripeClient, STRIPE_API_VERSION, StripeApiError, toAccountSnapshot } from './client'

function stubFetch(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }))
}

const ACCOUNT = {
  id: 'acct_123',
  charges_enabled: false,
  payouts_enabled: false,
  details_submitted: false,
  requirements: { currently_due: ['external_account'], disabled_reason: 'requirements.past_due' },
}

function callOf(f: ReturnType<typeof stubFetch>) {
  const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
  return { url, init, headers: init.headers as Record<string, string> }
}

describe('HttpStripeClient.createConnectedAccount', () => {
  it('POSTs controller properties (no `type`), pins the version, sends the idempotency key', async () => {
    const f = stubFetch(200, ACCOUNT)
    const client = new HttpStripeClient('sk_test_x', f as unknown as typeof fetch)
    const acct = await client.createConnectedAccount({ tenantId: 't-1', idempotencyKey: 'k-1' })

    const { url, init, headers } = callOf(f)
    expect(url).toBe('https://api.stripe.com/v1/accounts')
    expect(init.method).toBe('POST')
    expect(headers['Authorization']).toBe('Bearer sk_test_x')
    expect(headers['Stripe-Version']).toBe(STRIPE_API_VERSION)
    expect(headers['Idempotency-Key']).toBe('k-1')
    expect(headers['Content-Type']).toBe('application/x-www-form-urlencoded')
    const form = Object.fromEntries(new URLSearchParams(String(init.body)))
    expect(form).toEqual({
      'controller[fees][payer]': 'account',
      'controller[losses][payments]': 'stripe',
      'controller[requirement_collection]': 'stripe',
      'controller[stripe_dashboard][type]': 'full',
      'metadata[pegasus_tenant_id]': 't-1',
    })
    expect(form['type']).toBeUndefined()
    expect(acct).toEqual({
      id: 'acct_123',
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      requirementsDue: ['external_account'],
      disabledReason: 'requirements.past_due',
    })
  })
})

describe('HttpStripeClient.createOnboardingLink', () => {
  it('POSTs account_onboarding with both URLs and returns url + expiry', async () => {
    const f = stubFetch(200, {
      object: 'account_link',
      url: 'https://connect.stripe.com/x',
      expires_at: 1_764_700_300,
    })
    const client = new HttpStripeClient('sk_test_x', f as unknown as typeof fetch)
    const link = await client.createOnboardingLink({
      accountId: 'acct_123',
      returnUrl: 'https://app/r',
      refreshUrl: 'https://app/f',
    })
    const { url, init } = callOf(f)
    expect(url).toBe('https://api.stripe.com/v1/account_links')
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({
      account: 'acct_123',
      return_url: 'https://app/r',
      refresh_url: 'https://app/f',
      type: 'account_onboarding',
    })
    expect(link).toEqual({
      url: 'https://connect.stripe.com/x',
      expiresAt: new Date(1_764_700_300_000),
    })
  })
})

describe('HttpStripeClient.retrieveAccount', () => {
  it('GETs the account with no body', async () => {
    const f = stubFetch(200, { ...ACCOUNT, charges_enabled: true, payouts_enabled: true })
    const client = new HttpStripeClient('sk_test_x', f as unknown as typeof fetch)
    const acct = await client.retrieveAccount('acct_123')
    const { url, init } = callOf(f)
    expect(url).toBe('https://api.stripe.com/v1/accounts/acct_123')
    expect(init.method).toBe('GET')
    expect(init.body).toBeUndefined()
    expect(acct.chargesEnabled).toBe(true)
  })

  it('throws StripeApiError carrying Stripe’s error type and code', async () => {
    const f = stubFetch(404, {
      error: {
        type: 'invalid_request_error',
        code: 'resource_missing',
        message: 'No such account',
      },
    })
    const client = new HttpStripeClient('sk_test_x', f as unknown as typeof fetch)
    const err = await client.retrieveAccount('acct_missing').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(StripeApiError)
    expect(err).toMatchObject({
      status: 404,
      stripeType: 'invalid_request_error',
      stripeCode: 'resource_missing',
    })
  })
})

describe('toAccountSnapshot', () => {
  it('defaults missing flags to false and requirements to empty', () => {
    expect(toAccountSnapshot({ id: 'acct_1' })).toEqual({
      id: 'acct_1',
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      requirementsDue: [],
      disabledReason: null,
    })
  })
})
