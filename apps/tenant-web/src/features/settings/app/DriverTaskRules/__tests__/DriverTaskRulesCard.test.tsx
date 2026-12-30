import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { DriverTaskRulesCard } from '..'

const { mockApiFetch } = vi.hoisted(() => ({ mockApiFetch: vi.fn() }))

vi.mock('@/api/client', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/api/client')
  return { ...actual, apiFetch: mockApiFetch }
})

function settings(operations: Record<string, unknown> = {}) {
  return {
    dashboard: {},
    moves: {},
    quotes: {},
    customers: {},
    dispatch: {},
    billing: {},
    operations,
  }
}

function renderCard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <DriverTaskRulesCard />
    </QueryClientProvider>,
  )
}

/** The bodies of every PATCH sent. */
const patched = () =>
  mockApiFetch.mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')
    .map(([, init]) => JSON.parse((init as RequestInit).body as string) as unknown)

beforeEach(() => mockApiFetch.mockReset())

describe('DriverTaskRulesCard — submit-eta', () => {
  it('cannot be turned on while Driver ETAs is off, and says why', async () => {
    mockApiFetch.mockResolvedValue(settings())
    renderCard()
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByTestId('driver-task-rule-submit-eta')).toBeDisabled())
    expect(screen.getByTestId('driver-task-rule-hint-submit-eta')).toBeInTheDocument()
    expect(screen.queryByTestId('driver-eta-reminder-days')).not.toBeInTheDocument()
  })

  it('stays switchable off when already on while Driver ETAs is off', async () => {
    mockApiFetch.mockResolvedValue(settings({ driverTaskRules: ['submit-eta'] }))
    renderCard()
    await waitFor(() => expect(screen.getByTestId('driver-task-rule-submit-eta')).toBeChecked())
    expect(screen.getByTestId('driver-task-rule-submit-eta')).not.toBeDisabled()
  })

  it('turns on with the default 2 days and saves only the rules', async () => {
    mockApiFetch.mockImplementation(async (_p: string, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? settings({ driverEtaSubmission: true, driverTaskRules: ['submit-eta'] })
        : settings({ driverEtaSubmission: true }),
    )
    renderCard()
    await waitFor(() =>
      expect(screen.getByTestId('driver-task-rule-submit-eta')).not.toBeDisabled(),
    )
    fireEvent.click(screen.getByTestId('driver-task-rule-submit-eta'))
    expect(screen.getByTestId('driver-eta-reminder-days')).toHaveValue(2)
    fireEvent.click(screen.getByTestId('driver-task-rules-save'))
    await waitFor(() =>
      expect(patched()).toEqual([{ operations: { driverTaskRules: ['submit-eta'] } }]),
    )
  })

  it('saves a changed lead time, and refuses one out of range', async () => {
    mockApiFetch.mockResolvedValue(
      settings({
        driverEtaSubmission: true,
        driverTaskRules: ['submit-eta'],
        driverEtaReminderDays: 3,
      }),
    )
    renderCard()
    await waitFor(() => expect(screen.getByTestId('driver-eta-reminder-days')).toHaveValue(3))
    const input = screen.getByTestId('driver-eta-reminder-days')
    const save = screen.getByTestId('driver-task-rules-save')
    fireEvent.change(input, { target: { value: '15' } })
    expect(save).toBeDisabled()
    fireEvent.change(input, { target: { value: '5' } })
    expect(save).not.toBeDisabled()
    fireEvent.click(save)
    await waitFor(() =>
      expect(patched()).toEqual([
        { operations: { driverTaskRules: ['submit-eta'], driverEtaReminderDays: 5 } },
      ]),
    )
  })
})

describe('DriverTaskRulesCard: rules that need a driver setting', () => {
  it.each([
    ['respond-to-trip', { driverTripAccept: true }, /Driver trip accept \/ decline/],
    ['submit-weight', { driverWeightEntry: true }, /Driver weights/],
    ['submit-paperwork', { driverPaperworkSubmit: true }, /Driver paperwork/],
  ])('%s is locked, and says why, until its setting is on', async (rule, on, hint) => {
    mockApiFetch.mockResolvedValue(settings())
    const { unmount } = renderCard()
    await waitFor(() =>
      expect(screen.getByTestId(`driver-task-rule-hint-${rule}`)).toHaveTextContent(hint),
    )
    expect(screen.getByTestId(`driver-task-rule-${rule}`)).toBeDisabled()
    unmount()

    mockApiFetch.mockResolvedValue(settings(on))
    renderCard()
    await waitFor(() => expect(screen.getByTestId(`driver-task-rule-${rule}`)).not.toBeDisabled())
    expect(screen.queryByTestId(`driver-task-rule-hint-${rule}`)).not.toBeInTheDocument()
  })

  it.each(['submit-bol', 'submit-weight-ticket'])(
    '%s is locked only when Driver documents was turned off',
    async (rule) => {
      mockApiFetch.mockResolvedValue(settings({ driverDocuments: false }))
      const { unmount } = renderCard()
      await waitFor(() => expect(screen.getByTestId(`driver-task-rule-${rule}`)).toBeDisabled())
      expect(screen.getByTestId(`driver-task-rule-hint-${rule}`)).toHaveTextContent(
        /Driver documents/,
      )
      unmount()

      mockApiFetch.mockResolvedValue(settings())
      renderCard()
      await waitFor(() =>
        expect(screen.getByTestId(`driver-task-rule-hint-submit-eta`)).toBeInTheDocument(),
      )
      expect(screen.getByTestId(`driver-task-rule-${rule}`)).not.toBeDisabled()
    },
  )
})
