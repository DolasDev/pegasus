import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { DriverDocumentsCard } from '..'

const { mockApiFetch } = vi.hoisted(() => ({ mockApiFetch: vi.fn() }))

vi.mock('@/api/client', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/api/client')
  return { ...actual, apiFetch: mockApiFetch }
})

function settings(driverDocuments?: boolean | null) {
  return {
    dashboard: {},
    moves: {},
    quotes: {},
    customers: {},
    dispatch: {},
    billing: {},
    operations: driverDocuments === undefined ? {} : { driverDocuments },
  }
}

function renderCard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <DriverDocumentsCard />
    </QueryClientProvider>,
  )
}

beforeEach(() => mockApiFetch.mockReset())

describe('DriverDocumentsCard', () => {
  it('shows checked when the tenant has never set it (opt-out)', async () => {
    mockApiFetch.mockResolvedValue(settings())
    renderCard()
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalled())
    expect(screen.getByTestId('driver-documents-enabled')).toBeChecked()
    expect(screen.getByTestId('driver-documents-save')).toBeDisabled()
  })

  it('shows checked when null', async () => {
    mockApiFetch.mockResolvedValue(settings(null))
    renderCard()
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalled())
    expect(screen.getByTestId('driver-documents-enabled')).toBeChecked()
  })

  it('shows unchecked when the tenant turned it off', async () => {
    mockApiFetch.mockResolvedValue(settings(false))
    renderCard()
    await waitFor(() => expect(screen.getByTestId('driver-documents-enabled')).not.toBeChecked())
  })

  it('PATCHes operations.driverDocuments=false on save', async () => {
    mockApiFetch.mockImplementation(async (_path: string, init?: RequestInit) =>
      init?.method === 'PATCH' ? settings(false) : settings(),
    )
    renderCard()
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalled())
    fireEvent.click(screen.getByTestId('driver-documents-enabled'))
    fireEvent.click(screen.getByTestId('driver-documents-save'))
    await waitFor(() =>
      expect(mockApiFetch).toHaveBeenCalledWith('/api/v1/settings/app', {
        method: 'PATCH',
        body: JSON.stringify({ operations: { driverDocuments: false } }),
      }),
    )
    await waitFor(() => expect(screen.getByTestId('driver-documents-save')).toBeDisabled())
    expect(screen.getByTestId('driver-documents-enabled')).not.toBeChecked()
  })
})
