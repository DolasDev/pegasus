import { describe, it, expect } from 'vitest'
import { DomainError } from '../../shared/errors'
import {
  PAYMENT_ACCOUNT_STATUSES,
  MAX_PLATFORM_FEE_BPS,
  MAX_PLATFORM_FEE_FLAT_CENTS,
  paymentAccountStatus,
  validatePlatformFee,
  applicationFeeCents,
  isStripeAccountId,
} from '../index'

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (err) {
    return err instanceof DomainError ? err.code : 'NOT_DOMAIN_ERROR'
  }
  return undefined
}

describe('paymentAccountStatus', () => {
  it('is NOT_STARTED when there is no account', () => {
    expect(paymentAccountStatus(null)).toBe('NOT_STARTED')
  })

  it('is ONBOARDING until the tenant has submitted their details', () => {
    expect(
      paymentAccountStatus({
        chargesEnabled: false,
        payoutsEnabled: false,
        detailsSubmitted: false,
      }),
    ).toBe('ONBOARDING')
  })

  it('is RESTRICTED when details are in but Stripe still blocks charges or payouts', () => {
    expect(
      paymentAccountStatus({ chargesEnabled: true, payoutsEnabled: false, detailsSubmitted: true }),
    ).toBe('RESTRICTED')
    expect(
      paymentAccountStatus({ chargesEnabled: false, payoutsEnabled: true, detailsSubmitted: true }),
    ).toBe('RESTRICTED')
  })

  it('is ACTIVE only when charges and payouts are both enabled', () => {
    expect(
      paymentAccountStatus({ chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true }),
    ).toBe('ACTIVE')
  })

  it('lists exactly the four statuses', () => {
    expect(PAYMENT_ACCOUNT_STATUSES).toEqual(['NOT_STARTED', 'ONBOARDING', 'RESTRICTED', 'ACTIVE'])
  })
})

describe('validatePlatformFee', () => {
  it('accepts zero (the default) and in-range integers', () => {
    expect(() => validatePlatformFee({ feeBps: 0, feeFlatCents: 0 })).not.toThrow()
    expect(() => validatePlatformFee({ feeBps: 150, feeFlatCents: 30 })).not.toThrow()
    expect(() =>
      validatePlatformFee({
        feeBps: MAX_PLATFORM_FEE_BPS,
        feeFlatCents: MAX_PLATFORM_FEE_FLAT_CENTS,
      }),
    ).not.toThrow()
  })

  it('refuses negatives, fractions and values over the caps', () => {
    const bad = [
      { feeBps: -1, feeFlatCents: 0 },
      { feeBps: 1.5, feeFlatCents: 0 },
      { feeBps: 0, feeFlatCents: 2.5 },
      { feeBps: 0, feeFlatCents: -1 },
      { feeBps: MAX_PLATFORM_FEE_BPS + 1, feeFlatCents: 0 },
      { feeBps: 0, feeFlatCents: MAX_PLATFORM_FEE_FLAT_CENTS + 1 },
      { feeBps: Number.NaN, feeFlatCents: 0 },
    ]
    for (const fee of bad) {
      expect(codeOf(() => validatePlatformFee(fee))).toBe('INVALID_PLATFORM_FEE')
    }
  })
})

describe('applicationFeeCents', () => {
  it('is 0 with the default (no) fee', () => {
    expect(applicationFeeCents(500_000, { feeBps: 0, feeFlatCents: 0 })).toBe(0)
  })

  it('adds basis points of the amount and the flat fee', () => {
    // 1.5% of $5,000.00 = $75.00, + $0.30
    expect(applicationFeeCents(500_000, { feeBps: 150, feeFlatCents: 30 })).toBe(7_530)
  })

  it('rounds the percentage half-up to whole cents', () => {
    // 1% of 1,050 cents = 10.5 -> 11
    expect(applicationFeeCents(1_050, { feeBps: 100, feeFlatCents: 0 })).toBe(11)
    // 1% of 1,049 cents = 10.49 -> 10
    expect(applicationFeeCents(1_049, { feeBps: 100, feeFlatCents: 0 })).toBe(10)
  })

  it('never exceeds the charge amount', () => {
    expect(applicationFeeCents(20, { feeBps: 0, feeFlatCents: 30 })).toBe(20)
  })

  it('refuses a non-positive or fractional amount', () => {
    const fee = { feeBps: 100, feeFlatCents: 0 }
    expect(codeOf(() => applicationFeeCents(0, fee))).toBe('INVALID_AMOUNT')
    expect(codeOf(() => applicationFeeCents(-5, fee))).toBe('INVALID_AMOUNT')
    expect(codeOf(() => applicationFeeCents(10.5, fee))).toBe('INVALID_AMOUNT')
  })

  it('refuses an invalid fee', () => {
    expect(codeOf(() => applicationFeeCents(1_000, { feeBps: -1, feeFlatCents: 0 }))).toBe(
      'INVALID_PLATFORM_FEE',
    )
  })
})

describe('isStripeAccountId', () => {
  it('accepts acct_ ids', () => {
    expect(isStripeAccountId('acct_1Nv0FGQ9RKHgCVdK')).toBe(true)
  })

  it('refuses anything else', () => {
    expect(isStripeAccountId('cus_123')).toBe(false)
    expect(isStripeAccountId('acct_')).toBe(false)
    expect(isStripeAccountId('acct_abc def')).toBe(false)
    expect(isStripeAccountId(42)).toBe(false)
    expect(isStripeAccountId(undefined)).toBe(false)
  })
})
