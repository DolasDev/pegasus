import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { TenantPaymentsSection } from '../components/TenantPaymentsSection'
import { ApiError } from '../api/client'
import type { AdminPaymentAccount } from '../api/payments'

vi.mock('@/api/payments', async (importOriginal) => {
  const actual = (await importOriginal()) as object
  return { ...actual, getTenantPayments: vi.fn(), setPlatformFee: vi.fn() }
})
vi.mock('@/auth/cognito', () => ({ getAccessToken: () => 'tok-123' }))
vi.mock('@/config', () => ({ getConfig: () => ({ apiUrl: 'https://api.test' }) }))

import { getTenantPayments, setPlatformFee, formatBps } from '@/api/payments'

const ACCOUNT: AdminPaymentAccount = {
  status: 'RESTRICTED',
  stripeAccountId: 'acct_123',
  livemode: false,
  chargesEnabled: false,
  payoutsEnabled: false,
  detailsSubmitted: true,
  requirementsDue: ['external_account'],
  disabledReason: 'requirements.past_due',
  feeBps: 0,
  feeFlatCents: 0,
  stripeSyncedAt: '2026-12-03T12:00:00.000Z',
  createdAt: '2026-12-03T11:00:00.000Z',
  updatedAt: '2026-12-03T12:00:00.000Z',
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <TenantPaymentsSection tenantId="tenant-1" />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.mocked(getTenantPayments).mockReset()
  vi.mocked(setPlatformFee).mockReset()
})

describe('TenantPaymentsSection', () => {
  it('says payments are off in this environment', async () => {
    vi.mocked(getTenantPayments).mockResolvedValue({ configured: false, account: null })
    renderSection()
    expect(await screen.findByTestId('payments-off')).toBeInTheDocument()
  })

  it('says the tenant has not started setup', async () => {
    vi.mocked(getTenantPayments).mockResolvedValue({ configured: true, account: null })
    renderSection()
    expect(await screen.findByTestId('payments-none')).toBeInTheDocument()
    expect(screen.queryByTestId('payments-fee-save')).toBeNull()
  })

  it('shows the account and its current fee', async () => {
    vi.mocked(getTenantPayments).mockResolvedValue({ configured: true, account: ACCOUNT })
    renderSection()
    expect(await screen.findByTestId('payments-status')).toHaveTextContent('Restricted (test mode)')
    expect(screen.getByTestId('payments-current-fee')).toHaveTextContent('0.00% + $0.00')
    expect(screen.getByTestId('payments-fee-save')).toBeDisabled()
  })

  it('saves a new fee and shows it', async () => {
    vi.mocked(getTenantPayments).mockResolvedValue({ configured: true, account: ACCOUNT })
    vi.mocked(setPlatformFee).mockResolvedValue({
      ...ACCOUNT,
      feeBps: 50,
      feeFlatCents: 25,
      updatedAt: '2026-12-03T13:00:00.000Z',
    })
    renderSection()
    fireEvent.change(await screen.findByTestId('payments-fee-bps'), { target: { value: '50' } })
    fireEvent.change(screen.getByTestId('payments-fee-flat'), { target: { value: '25' } })
    fireEvent.click(screen.getByTestId('payments-fee-save'))
    await waitFor(() =>
      expect(setPlatformFee).toHaveBeenCalledWith('tenant-1', { feeBps: 50, feeFlatCents: 25 }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('payments-current-fee')).toHaveTextContent('0.50% + $0.25'),
    )
  })

  it('blocks non-integer input before it reaches the API', async () => {
    vi.mocked(getTenantPayments).mockResolvedValue({ configured: true, account: ACCOUNT })
    renderSection()
    fireEvent.change(await screen.findByTestId('payments-fee-bps'), { target: { value: '1.5' } })
    expect(screen.getByTestId('payments-fee-save')).toBeDisabled()
  })

  it('shows the API’s rejection', async () => {
    vi.mocked(getTenantPayments).mockResolvedValue({ configured: true, account: ACCOUNT })
    vi.mocked(setPlatformFee).mockRejectedValue(
      new ApiError('Platform fee must be whole numbers', 'INVALID_PLATFORM_FEE', 400),
    )
    renderSection()
    fireEvent.change(await screen.findByTestId('payments-fee-bps'), { target: { value: '2000' } })
    fireEvent.click(screen.getByTestId('payments-fee-save'))
    expect(await screen.findByTestId('payments-fee-error')).toHaveTextContent(
      'Platform fee must be whole numbers',
    )
  })
})

describe('formatBps', () => {
  it('formats basis points as a percentage', () => {
    expect(formatBps(0)).toBe('0.00%')
    expect(formatBps(250)).toBe('2.50%')
    expect(formatBps(1000)).toBe('10.00%')
  })
})
