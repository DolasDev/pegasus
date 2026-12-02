// In-memory StripeClient for tests. Honors idempotency keys like Stripe does
// (same key → same account), records every call, and lets a test flip an
// account's flags to simulate onboarding progress.

import type { OnboardingLink, StripeAccountSnapshot, StripeClient } from './client'

export class FakeStripeClient implements StripeClient {
  readonly accounts = new Map<string, StripeAccountSnapshot>()
  readonly calls: Array<{ op: string; arg: unknown }> = []
  private readonly byIdempotencyKey = new Map<string, string>()
  private seq = 0

  async createConnectedAccount(input: {
    tenantId: string
    idempotencyKey: string
  }): Promise<StripeAccountSnapshot> {
    this.calls.push({ op: 'createConnectedAccount', arg: input })
    const existing = this.byIdempotencyKey.get(input.idempotencyKey)
    if (existing) return this.accounts.get(existing)!
    const id = `acct_fake${++this.seq}${input.tenantId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}`
    const acct: StripeAccountSnapshot = {
      id,
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      requirementsDue: ['business_profile.url', 'external_account'],
      disabledReason: 'requirements.past_due',
    }
    this.accounts.set(id, acct)
    this.byIdempotencyKey.set(input.idempotencyKey, id)
    return acct
  }

  async retrieveAccount(accountId: string): Promise<StripeAccountSnapshot> {
    this.calls.push({ op: 'retrieveAccount', arg: accountId })
    const acct = this.accounts.get(accountId)
    if (!acct) throw new Error(`No such account: ${accountId}`)
    return acct
  }

  async createOnboardingLink(input: {
    accountId: string
    returnUrl: string
    refreshUrl: string
  }): Promise<OnboardingLink> {
    this.calls.push({ op: 'createOnboardingLink', arg: input })
    return {
      url: `https://connect.stripe.test/setup/${input.accountId}`,
      expiresAt: new Date(Date.now() + 300_000),
    }
  }

  /** Simulates the tenant finishing onboarding (or Stripe restricting them). */
  setFlags(accountId: string, patch: Partial<StripeAccountSnapshot>): void {
    const acct = this.accounts.get(accountId)
    if (!acct) throw new Error(`No such account: ${accountId}`)
    this.accounts.set(accountId, { ...acct, ...patch })
  }
}
