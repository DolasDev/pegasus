import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TaskRoutingCard } from '..'

const { mockApiFetch } = vi.hoisted(() => ({ mockApiFetch: vi.fn() }))

vi.mock('@/api/client', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/api/client')
  return { ...actual, apiFetch: mockApiFetch }
})

const ROLES = [
  { name: 'coordinator', label: 'Coordinator', description: 'Coordinates moves.' },
  { name: 'driver', label: 'Driver', description: 'Crew member login.' },
]

function settings(taskRouting?: Record<string, string> | null) {
  return {
    dashboard: {},
    moves: {},
    quotes: {},
    customers: {},
    dispatch: {},
    billing: {},
    operations: taskRouting === undefined ? {} : { taskRouting },
  }
}

/** Answers role-options, the settings GET, and (when given) the PATCH. */
function answer(get: unknown, patch?: unknown) {
  mockApiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/api/v1/users/role-options') return ROLES
    return init?.method === 'PATCH' ? patch : get
  })
}

function renderCard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <TaskRoutingCard />
    </QueryClientProvider>,
  )
}

const store = (role: string) => screen.getByTestId(`task-routing-${role}`) as HTMLSelectElement

beforeEach(() => mockApiFetch.mockReset())

describe('TaskRoutingCard', () => {
  it('shows every role, operations first, on MoveManager when nothing is routed', async () => {
    answer(settings())
    renderCard()
    await waitFor(() => expect(screen.getByTestId('task-routing-driver')).toBeInTheDocument())
    expect(store('operations').value).toBe('legacy')
    expect(store('coordinator').value).toBe('legacy')
    expect(store('driver').value).toBe('legacy')
    expect(screen.getByTestId('task-routing-save')).toBeDisabled()
  })

  it('shows a role the tenant routed to the cloud as Pegasus', async () => {
    answer(settings({ driver: 'cloud', coordinator: 'legacy' }))
    renderCard()
    await waitFor(() => expect(store('driver').value).toBe('cloud'))
    expect(store('coordinator').value).toBe('legacy')
  })

  it('PATCHes only the cloud-routed roles on save', async () => {
    answer(settings({ operations: 'cloud' }), settings({ operations: 'cloud', driver: 'cloud' }))
    renderCard()
    await waitFor(() => expect(store('operations').value).toBe('cloud'))
    fireEvent.change(store('driver'), { target: { value: 'cloud' } })
    fireEvent.click(screen.getByTestId('task-routing-save'))
    await waitFor(() =>
      expect(mockApiFetch).toHaveBeenCalledWith('/api/v1/settings/app', {
        method: 'PATCH',
        body: JSON.stringify({
          operations: { taskRouting: { operations: 'cloud', driver: 'cloud' } },
        }),
      }),
    )
    await waitFor(() => expect(screen.getByTestId('task-routing-save')).toBeDisabled())
    expect(store('driver').value).toBe('cloud')
  })

  it('switching a role back to MoveManager drops its entry', async () => {
    answer(settings({ driver: 'cloud' }), settings({}))
    renderCard()
    await waitFor(() => expect(store('driver').value).toBe('cloud'))
    fireEvent.change(store('driver'), { target: { value: 'legacy' } })
    fireEvent.click(screen.getByTestId('task-routing-save'))
    await waitFor(() =>
      expect(mockApiFetch).toHaveBeenCalledWith('/api/v1/settings/app', {
        method: 'PATCH',
        body: JSON.stringify({ operations: { taskRouting: {} } }),
      }),
    )
  })

  it('an edit that returns to the saved state is not dirty', async () => {
    answer(settings())
    renderCard()
    await waitFor(() => expect(screen.getByTestId('task-routing-driver')).toBeInTheDocument())
    fireEvent.change(store('driver'), { target: { value: 'cloud' } })
    expect(screen.getByTestId('task-routing-save')).toBeEnabled()
    fireEvent.change(store('driver'), { target: { value: 'legacy' } })
    expect(screen.getByTestId('task-routing-save')).toBeDisabled()
  })
})
