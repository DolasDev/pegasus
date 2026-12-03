// ---------------------------------------------------------------------------
// Payments context (online payments through Stripe Connect)
//
// Each tenant gets its own connected Stripe account, created through
// Stripe-hosted onboarding; its customers' payments settle to that account and Pegasus may take a
// per-tenant platform fee. These are the pure rules: what state a tenant's
// payment account is in, what a valid platform fee is, and how the fee on a
// charge is computed. Stripe calls, persistence and the webhook live in the
// API layer. Plan: plans/in-progress/online-payments.md (Phase 1a).
// ---------------------------------------------------------------------------

import { DomainError } from '../shared/errors'

// ---------------------------------------------------------------------------
// Account status
// ---------------------------------------------------------------------------

/**
 * `NOT_STARTED` — the tenant has no connected account.
 * `ONBOARDING`  — an account exists but the tenant hasn't finished Stripe's form.
 * `RESTRICTED`  — details are submitted but Stripe still blocks charges or payouts
 *                 (more information needed, or under review).
 * `ACTIVE`      — charges and payouts are both enabled.
 */
export const PAYMENT_ACCOUNT_STATUSES = [
  'NOT_STARTED',
  'ONBOARDING',
  'RESTRICTED',
  'ACTIVE',
] as const
export type PaymentAccountStatus = (typeof PAYMENT_ACCOUNT_STATUSES)[number]

/** The capability flags Stripe reports on a connected account. */
export interface PaymentAccountFlags {
  readonly chargesEnabled: boolean
  readonly payoutsEnabled: boolean
  readonly detailsSubmitted: boolean
}

/**
 * Derives the tenant-facing status from Stripe's flags. Outstanding
 * requirements alone don't change it: Stripe lists future requirements on
 * fully working accounts, and the flags already say whether they block.
 */
export function paymentAccountStatus(account: PaymentAccountFlags | null): PaymentAccountStatus {
  if (!account) return 'NOT_STARTED'
  if (account.chargesEnabled && account.payoutsEnabled) return 'ACTIVE'
  if (!account.detailsSubmitted) return 'ONBOARDING'
  return 'RESTRICTED'
}

// ---------------------------------------------------------------------------
// Platform fee
// ---------------------------------------------------------------------------

/** 10% — a guard against a typo (e.g. 1500 meaning 1.5%), not a pricing decision. */
export const MAX_PLATFORM_FEE_BPS = 1_000
/** $50.00 per charge — same purpose. */
export const MAX_PLATFORM_FEE_FLAT_CENTS = 5_000

/** Pegasus's share of each charge. Defaults to 0 + 0 (Steve, 2026-12-02). */
export interface PlatformFee {
  readonly feeBps: number
  readonly feeFlatCents: number
}

function isIntInRange(v: number, max: number): boolean {
  return Number.isInteger(v) && v >= 0 && v <= max
}

/** @throws DomainError `INVALID_PLATFORM_FEE` */
export function validatePlatformFee(fee: PlatformFee): void {
  if (
    !isIntInRange(fee.feeBps, MAX_PLATFORM_FEE_BPS) ||
    !isIntInRange(fee.feeFlatCents, MAX_PLATFORM_FEE_FLAT_CENTS)
  ) {
    throw new DomainError(
      `Platform fee must be whole numbers: 0-${MAX_PLATFORM_FEE_BPS} basis points and 0-${MAX_PLATFORM_FEE_FLAT_CENTS} cents`,
      'INVALID_PLATFORM_FEE',
    )
  }
}

/**
 * The application fee, in cents, for a charge of `amountCents`: the basis-point
 * share (rounded half-up) plus the flat fee, capped at the charge itself.
 *
 * @throws DomainError `INVALID_AMOUNT` | `INVALID_PLATFORM_FEE`
 */
export function applicationFeeCents(amountCents: number, fee: PlatformFee): number {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new DomainError(
      'Charge amount must be a positive whole number of cents',
      'INVALID_AMOUNT',
    )
  }
  validatePlatformFee(fee)
  // Integer math: amount * bps is exact; +5000 then floor-divide by 10000 rounds half-up.
  const share = Math.floor((amountCents * fee.feeBps + 5_000) / 10_000)
  return Math.min(share + fee.feeFlatCents, amountCents)
}

// ---------------------------------------------------------------------------
// Identifiers
// ---------------------------------------------------------------------------

const STRIPE_ACCOUNT_ID = /^acct_[A-Za-z0-9]+$/

/** A Stripe connected-account id (`acct_…`). */
export function isStripeAccountId(v: unknown): v is string {
  return typeof v === 'string' && STRIPE_ACCOUNT_ID.test(v)
}
