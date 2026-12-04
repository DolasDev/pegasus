import { adminFetch } from './client'

// ---------------------------------------------------------------------------
// Tenant online payments (plan online-payments Phase 1b): the tenant's Stripe
// connected account, and Pegasus's platform fee on its charges. Mirrors toDto
// in apps/api/src/handlers/admin/tenant-payments.ts. Limits mirror
// MAX_PLATFORM_FEE_* in @pegasus/domain; the API enforces them.
// ---------------------------------------------------------------------------

export type PaymentAccountStatus = 'NOT_STARTED' | 'ONBOARDING' | 'RESTRICTED' | 'ACTIVE'

export interface AdminPaymentAccount {
  status: PaymentAccountStatus
  stripeAccountId: string
  livemode: boolean
  chargesEnabled: boolean
  payoutsEnabled: boolean
  detailsSubmitted: boolean
  requirementsDue: string[]
  disabledReason: string | null
  feeBps: number
  feeFlatCents: number
  stripeSyncedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface TenantPaymentsState {
  /** False when PAYMENTS_ENABLED is off in this environment. */
  configured: boolean
  /** Null until the tenant starts Stripe onboarding. */
  account: AdminPaymentAccount | null
}

export interface PlatformFee {
  feeBps: number
  feeFlatCents: number
}

export function getTenantPayments(tenantId: string): Promise<TenantPaymentsState> {
  return adminFetch<TenantPaymentsState>(`/api/admin/tenants/${tenantId}/payment-account`)
}

export function setPlatformFee(tenantId: string, fee: PlatformFee): Promise<AdminPaymentAccount> {
  return adminFetch<AdminPaymentAccount>(`/api/admin/tenants/${tenantId}/payment-account/fee`, {
    method: 'PUT',
    body: JSON.stringify(fee),
  })
}

/** `250` basis points → `2.50%`. */
export function formatBps(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`
}
