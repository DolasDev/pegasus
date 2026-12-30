// The Dashboard only offers, and only loads, the areas in the user's own menu.

import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}))

const { apiFetch, apiFetchPaginated } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  apiFetchPaginated: vi.fn(),
}))
vi.mock('@/api/client', () => ({ apiFetch, apiFetchPaginated }))

import { mePermissionsQueryOptions } from '@/auth/permissions'
import { DashboardPage } from '@/routes/index'

function renderDashboard(features: string[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(mePermissionsQueryOptions.queryKey, { roles: [], permissions: [], features })
  render(
    <QueryClientProvider client={qc}>
      <DashboardPage />
    </QueryClientProvider>,
  )
}

const links = () => [...new Set(screen.queryAllByRole('link').map((a) => a.getAttribute('href')))]
const requested = () => apiFetchPaginated.mock.calls.map(([path]) => String(path))

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  apiFetchPaginated.mockImplementation(async (path: string) => ({
    data: path.includes('invoices') ? [{ status: 'ISSUED' }] : [],
    meta: { total: 0, count: 0, limit: 50, offset: 0 },
  }))
})

describe('Dashboard (cloud)', () => {
  it('shows every card to someone with all four areas', async () => {
    renderDashboard(['moves', 'quotes', 'customers', 'billing'])
    expect(links().sort()).toEqual(['/customers', '/invoices', '/moves', '/quotes'])
    await waitFor(() => expect(requested()).toHaveLength(3))
    expect(await screen.findByText('1')).toBeInTheDocument()
  })

  it('shows a driver only Moves, and asks the API for nothing else', async () => {
    renderDashboard(['moves', 'driver.trips'])
    expect(links()).toEqual(['/moves'])
    await waitFor(() => expect(requested()).toHaveLength(1))
    expect(requested()[0]).toContain('/moves')
  })

  it('shows no cards and makes no requests without any of the areas', () => {
    renderDashboard(['messages'])
    expect(links()).toEqual([])
    expect(apiFetchPaginated).not.toHaveBeenCalled()
  })

  it('shows a dash, not zero, when the numbers could not be loaded', async () => {
    apiFetchPaginated.mockRejectedValue(new Error('down'))
    renderDashboard(['moves', 'customers', 'billing'])
    await waitFor(() => expect(requested()).toHaveLength(3))
    expect(screen.queryByText('0')).toBeNull()
    expect(screen.getAllByText('—')).toHaveLength(4)
  })
})

describe('Dashboard (PegII)', () => {
  beforeEach(() => window.localStorage.setItem('dashboard:use-pegii', '1'))

  it('shows the invoice total when the API sends it', async () => {
    apiFetch.mockResolvedValue({ newOrders: [], inTransit: [], totalInvoicesYtd: 1234 })
    renderDashboard([])
    expect(await screen.findByText('$1,234')).toBeInTheDocument()
  })

  it('leaves the invoice tile out when the API does not', async () => {
    apiFetch.mockResolvedValue({ newOrders: [], inTransit: [] })
    renderDashboard([])
    expect((await screen.findAllByText('In Transit')).length).toBeGreaterThan(0)
    expect(screen.queryByText('Total Invoices YTD')).toBeNull()
  })
})
