import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import type { PaymentAccountStatus } from '@pegasus/domain'
import { apiFetch } from '@/api/client'

// ---------------------------------------------------------------------------
// Online payments: the tenant's Stripe connected account
// (apps/api/src/handlers/payments-setup.ts; plan online-payments Phase 1b).
// The whole surface answers 404 when PAYMENTS_ENABLED is off, which the page
// already hides through the `payments` capability. Tenant admins only.
// ---------------------------------------------------------------------------

export type PaymentAccount = {
  status: PaymentAccountStatus
  stripeAccountId: string | null
  /** Test-mode (false) or live (true) account; null before onboarding starts. */
  livemode: boolean | null
  chargesEnabled: boolean
  payoutsEnabled: boolean
  detailsSubmitted: boolean
  /** Stripe's requirement ids, e.g. `individual.verification.document`. */
  requirementsDue: string[]
  disabledReason: string | null
  stripeSyncedAt: string | null
  /** Where the tenant manages payouts, disputes and bank details. */
  dashboardUrl: string | null
}

export type OnboardingLink = { url: string; expiresAt: string }

export const paymentAccountKeys = {
  detail: () => ['payments', 'account'] as const,
}

export const paymentAccountQueryOptions = queryOptions({
  queryKey: paymentAccountKeys.detail(),
  queryFn: () => apiFetch<PaymentAccount>('/api/v1/payments/account'),
})

/** Gets a fresh single-use Stripe onboarding link (creating the account on first use). */
export function useCreateOnboardingLink() {
  return useMutation({
    mutationFn: () =>
      apiFetch<OnboardingLink>('/api/v1/payments/account/onboarding-link', { method: 'POST' }),
  })
}

/** Re-reads the account from Stripe; used when the tenant returns from onboarding. */
export function useSyncPaymentAccount() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => apiFetch<PaymentAccount>('/api/v1/payments/account/sync', { method: 'POST' }),
    onSuccess: (data) => {
      qc.setQueryData(paymentAccountKeys.detail(), data)
    },
  })
}
