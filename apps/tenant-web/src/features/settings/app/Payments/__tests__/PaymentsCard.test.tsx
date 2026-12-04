import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError } from '@pegasus/api-http'
import { PaymentsCard, describeRequirement, type PaymentsCardProps } from '..'
import type { PaymentAccount } from '@/api/queries/payments'

const { mockApiFetch } = vi.hoisted(() => ({ mockApiFetch: vi.fn() }))

vi.mock('@/api/client', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/api/client')
  return { ...actual, apiFetch: mockApiFetch }
})

const NONE: PaymentAccount = {
  status: 'NOT_STARTED',
  stripeAccountId: null,
  livemode: null,
  chargesEnabled: false,
  payoutsEnabled: false,
  detailsSubmitted: false,
  requirementsDue: [],
  disabledReason: null,
  stripeSyncedAt: null,
  dashboardUrl: null,
}

const BASE: PaymentAccount = {
  ...NONE,
  stripeAccountId: 'acct_123',
  livemode: false,
  stripeSyncedAt: '2026-12-03T12:00:00.000Z',
  dashboardUrl: 'https://dashboard.stripe.com',
}

const RESTRICTED: PaymentAccount = {
  ...BASE,
  status: 'RESTRICTED',
  detailsSubmitted: true,
  requirementsDue: ['individual.verification.document', 'external_account'],
  disabledReason: 'requirements.past_due',
}

const ACTIVE: PaymentAccount = {
  ...BASE,
  status: 'ACTIVE',
  livemode: true,
  chargesEnabled: true,
  payoutsEnabled: true,
  detailsSubmitted: true,
}

const LINK = { url: 'https://connect.stripe.com/setup/s/abc', expiresAt: '2026-12-03T12:05:00Z' }

/** Routes the mocked apiFetch by path. */
function api(account: PaymentAccount, opts: { sync?: PaymentAccount; linkError?: Error } = {}) {
  mockApiFetch.mockImplementation(async (path: string) => {
    if (path === '/api/v1/payments/account') return account
    if (path === '/api/v1/payments/account/onboarding-link') {
      if (opts.linkError) throw opts.linkError
      return LINK
    }
    if (path === '/api/v1/payments/account/sync') return opts.sync ?? account
    throw new Error(`unexpected ${path}`)
  })
}

function renderCard(props: Partial<PaymentsCardProps> = {}) {
  const redirect = vi.fn()
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <PaymentsCard redirect={redirect} {...props} />
    </QueryClientProvider>,
  )
  return { redirect }
}

const calls = (path: string) => mockApiFetch.mock.calls.filter(([p]) => p === path)

beforeEach(() => {
  mockApiFetch.mockReset()
})

describe('PaymentsCard', () => {
  it('offers setup when the tenant has no account, and sends them to Stripe', async () => {
    api(NONE)
    const { redirect } = renderCard()
    const button = await screen.findByTestId('payments-setup')
    expect(button).toHaveTextContent('Set up online payments')
    expect(screen.getByTestId('payments-status')).toHaveTextContent('Not set up')
    expect(screen.queryByTestId('payments-dashboard')).toBeNull()
    expect(screen.queryByTestId('payments-sync')).toBeNull()

    fireEvent.click(button)
    await waitFor(() => expect(redirect).toHaveBeenCalledWith(LINK.url))
    expect(calls('/api/v1/payments/account/onboarding-link')[0]?.[1]).toEqual({ method: 'POST' })
  })

  it('shows what Stripe still needs on a restricted account', async () => {
    api(RESTRICTED)
    renderCard()
    expect(await screen.findByTestId('payments-status')).toHaveTextContent('Action needed')
    const reqs = screen.getByTestId('payments-requirements')
    expect(reqs).toHaveTextContent('Individual › verification › document')
    expect(reqs).toHaveTextContent('Bank account')
    expect(screen.getByTestId('payments-disabled-reason')).toHaveTextContent(
      'Requirements › past due',
    )
    expect(screen.getByTestId('payments-setup')).toHaveTextContent('Continue setup')
    expect(screen.getByTestId('payments-test-mode')).toBeInTheDocument()
    expect(screen.getByTestId('payments-dashboard')).toHaveAttribute(
      'href',
      'https://dashboard.stripe.com',
    )
  })

  it('shows an active live account without setup or test-mode badges', async () => {
    api(ACTIVE)
    renderCard()
    expect(await screen.findByTestId('payments-status')).toHaveTextContent('Active')
    expect(screen.queryByTestId('payments-setup')).toBeNull()
    expect(screen.queryByTestId('payments-test-mode')).toBeNull()
    expect(screen.queryByTestId('payments-requirements')).toBeNull()
    expect(screen.getByTestId('payments-dashboard')).toBeInTheDocument()
  })

  it('refreshes status from Stripe on demand', async () => {
    api(RESTRICTED, { sync: ACTIVE })
    renderCard()
    fireEvent.click(await screen.findByTestId('payments-sync'))
    await waitFor(() => expect(screen.getByTestId('payments-status')).toHaveTextContent('Active'))
    expect(calls('/api/v1/payments/account/sync')).toHaveLength(1)
  })

  it('re-reads the account once when Stripe sends the admin back (?stripe=return)', async () => {
    api({ ...BASE, status: 'ONBOARDING' }, { sync: ACTIVE })
    const onHandled = vi.fn()
    const { redirect } = renderCard({ stripeResult: 'return', onStripeResultHandled: onHandled })
    await waitFor(() => expect(screen.getByTestId('payments-status')).toHaveTextContent('Active'))
    expect(calls('/api/v1/payments/account/sync')).toHaveLength(1)
    expect(onHandled).toHaveBeenCalledTimes(1)
    expect(redirect).not.toHaveBeenCalled()
  })

  it('gets a fresh link and goes back to Stripe when the old one expired (?stripe=refresh)', async () => {
    api({ ...BASE, status: 'ONBOARDING' })
    const onHandled = vi.fn()
    const { redirect } = renderCard({ stripeResult: 'refresh', onStripeResultHandled: onHandled })
    await waitFor(() => expect(redirect).toHaveBeenCalledWith(LINK.url))
    expect(calls('/api/v1/payments/account/onboarding-link')).toHaveLength(1)
    expect(onHandled).toHaveBeenCalledTimes(1)
  })

  it('says so when Stripe is not configured yet', async () => {
    api(NONE, {
      linkError: new ApiError(
        'Online payments are not configured yet',
        'PAYMENTS_NOT_CONFIGURED',
        503,
      ),
    })
    const { redirect } = renderCard()
    fireEvent.click(await screen.findByTestId('payments-setup'))
    expect(await screen.findByTestId('payments-link-error')).toHaveTextContent(
      'Online payments are not configured yet',
    )
    expect(redirect).not.toHaveBeenCalled()
  })

  it('shows a load error', async () => {
    mockApiFetch.mockRejectedValue(new ApiError('Forbidden', 'FORBIDDEN', 403))
    renderCard()
    expect(await screen.findByTestId('payments-load-error')).toHaveTextContent('Forbidden')
  })
})

describe('describeRequirement', () => {
  it('turns Stripe requirement ids into readable text', () => {
    expect(describeRequirement('business_profile.url')).toBe('Business profile › url')
    expect(describeRequirement('tos_acceptance.date')).toBe('Tos acceptance › date')
    expect(describeRequirement('external_account')).toBe('Bank account')
  })
})
