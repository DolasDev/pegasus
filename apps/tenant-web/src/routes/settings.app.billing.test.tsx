import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type * as ReactQuery from '@tanstack/react-query'
import { AppSettingsBillingPage } from './settings.app.billing'

const { mockApiFetch, mockNavigate, search, me } = vi.hoisted(() => ({
  mockApiFetch: vi.fn(),
  mockNavigate: vi.fn(),
  search: { current: {} as Record<string, string> },
  me: {
    current: {
      roles: [] as string[],
      permissions: [] as string[],
      capabilities: {} as Record<string, boolean>,
    },
  },
}))

vi.mock('@/api/client', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/api/client')
  return { ...actual, apiFetch: mockApiFetch }
})

vi.mock('@tanstack/react-router', () => ({
  useSearch: () => search.current,
  useNavigate: () => mockNavigate,
}))

vi.mock('@/auth/permissions', async () => {
  const { queryOptions } = await vi.importActual<typeof ReactQuery>('@tanstack/react-query')
  const mePermissionsQueryOptions = queryOptions({
    queryKey: ['me', 'permissions'] as const,
    queryFn: async () => me.current,
  })
  return {
    mePermissionsQueryOptions,
    usePermissions: () => ({
      has: (p: string) => me.current.permissions.includes(p),
    }),
  }
})

const ACCOUNT = {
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

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <AppSettingsBillingPage />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  mockApiFetch.mockReset()
  mockNavigate.mockReset()
  mockApiFetch.mockResolvedValue(ACCOUNT)
  search.current = {}
  me.current = {
    roles: [],
    permissions: ['payment_account:manage'],
    capabilities: { payments: true },
  }
})

describe('AppSettingsBillingPage', () => {
  it('shows the Payments card to a tenant admin when payments are on', async () => {
    renderPage()
    expect(await screen.findByTestId('payments-card')).toBeInTheDocument()
  })

  it('hides it when the deployment has payments off', async () => {
    me.current.capabilities = { payments: false }
    renderPage()
    expect(await screen.findByTestId('app-settings-empty-billing')).toBeInTheDocument()
    expect(mockApiFetch).not.toHaveBeenCalled()
  })

  it('hides it when an older API sends no payments capability (no fail-open)', async () => {
    me.current.capabilities = {}
    renderPage()
    expect(await screen.findByTestId('app-settings-empty-billing')).toBeInTheDocument()
  })

  it('hides it from users who cannot manage the payment account', async () => {
    me.current.permissions = []
    renderPage()
    expect(await screen.findByTestId('app-settings-empty-billing')).toBeInTheDocument()
    expect(mockApiFetch).not.toHaveBeenCalled()
  })

  it('handles ?stripe=return, then drops the param', async () => {
    search.current = { stripe: 'return' }
    renderPage()
    await waitFor(() =>
      expect(mockApiFetch).toHaveBeenCalledWith('/api/v1/payments/account/sync', {
        method: 'POST',
      }),
    )
    expect(mockNavigate).toHaveBeenCalledWith({ to: '.', search: {}, replace: true })
  })
})
