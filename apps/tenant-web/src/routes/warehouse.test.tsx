import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const navigate = vi.fn()
let search: { map?: string } = {}
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useSearch: () => search,
}))

const apiFetch = vi.fn<(path: string) => Promise<unknown>>()
vi.mock('@/api/client', async (original) => ({
  ...(await original<object>()),
  apiFetch: (path: string) => apiFetch(path),
}))

import { ApiError } from '@/api/client'
import { foundUnit, TEST_UNITS, testLayout } from '@/features/warehouse-map/test-layout'
import { WarehousePage } from './warehouse'

const BASE = '/api/v1/warehouse-layouts'
const summary = (key: string, title: string) => ({ key, title, version: 1, companyId: 'co-1' })
const down = new ApiError('unreachable', 'PEGII_SOURCE_UNREACHABLE', 502)
const tooOld = new ApiError('too old', 'PEGII_CAPABILITY_MISSING', 503)

let answers: Record<string, unknown>

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <WarehousePage />
    </QueryClientProvider>,
  )
}
const spot = (name: RegExp) => screen.findByRole('button', { name })
const calls = (path: string) => apiFetch.mock.calls.filter(([p]) => p === path).length

async function searchFor(text: string) {
  await userEvent.type(await screen.findByLabelText('Search the warehouse'), `${text}{Enter}`)
  return screen.findByRole('region', { name: 'Search results' })
}

beforeEach(() => {
  navigate.mockReset()
  apiFetch.mockReset()
  search = {}
  answers = {
    [BASE]: [summary('main', 'Test warehouse')],
    [`${BASE}/main`]: testLayout(),
    [`${BASE}/main/stock`]: { version: 1, units: TEST_UNITS, unlocated: 9500 },
    [`${BASE}/main/stock/LOC-A-1`]: [foundUnit()],
  }
  apiFetch.mockImplementation((path) => {
    const answer = answers[path]
    if (answer === undefined) return Promise.reject(new Error(`unexpected call ${path}`))
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
  })
})

describe('/warehouse', () => {
  it('shades the plan from live stock and always says how much freight has no location', async () => {
    renderPage()
    expect(await screen.findByText(/9,500 units have no location/)).toBeInTheDocument()
    expect(screen.getByText('5 free')).toBeInTheDocument()
    expect(await spot(/Rack A, bay 1, 1 of 2/)).toHaveAttribute('data-shade', 'most')
    expect(await spot(/Rack A, bay 2/)).toHaveAttribute('data-shade', 'none')
    expect(await spot(/Rack A, bay 3, not in MoveManager/)).toHaveAttribute('data-shade', 'unknown')
  })

  it('does not report an uncounted number of unlocated units as zero', async () => {
    answers[`${BASE}/main/stock`] = { version: 1, units: TEST_UNITS, unlocated: null }
    renderPage()
    expect(await screen.findByText(/didn’t say how many units/)).toBeInTheDocument()
  })

  it('opens a bay with its units, asking only for positions that hold some', async () => {
    renderPage()
    await userEvent.click(await spot(/Rack A, bay 1, 1 of 2/))
    const panel = screen.getByRole('region', { name: 'Rack A, bay 1' })
    expect(await within(panel).findByText('E-ticket 555')).toBeInTheDocument()
    expect(within(panel).getByText(/P100 Harbor Hotel · 3 pieces/)).toBeInTheDocument()
    expect(within(panel).getByText('Empty')).toBeInTheDocument()
    expect(calls(`${BASE}/main/stock/LOC-A-2`)).toBe(0)
  })

  it('explains missing unit details when the site’s MoveManager is too old', async () => {
    answers[`${BASE}/main/stock/LOC-A-1`] = tooOld
    renderPage()
    await userEvent.click(await spot(/Rack A, bay 1, 1 of 2/))
    expect(await screen.findByText(/newer version of MoveManager/)).toBeInTheDocument()
    expect(screen.getByText('2 units')).toBeInTheDocument()
  })

  it('still draws the plan and searches names when the site is down', async () => {
    answers[`${BASE}/main/stock`] = down
    answers[`${BASE}/main/find?q=8`] = down
    renderPage()
    expect(await screen.findByText('Live stock is unavailable.')).toBeInTheDocument()
    expect(await spot(/Rack A, bay 1, live stock is unavailable/)).toBeInTheDocument()
    expect(screen.queryByText(/free/)).not.toBeInTheDocument()

    const results = await searchFor('8')
    expect(await within(results).findByText(/Freight search is unavailable/)).toBeInTheDocument()
    expect(within(results).getByRole('button', { name: 'Bin 8' })).toBeInTheDocument()
  })

  it('highlights an e-ticket’s bay and opens it from the result', async () => {
    answers[`${BASE}/main/find?q=555`] = { units: [foundUnit()] }
    renderPage()
    const results = await searchFor('555')
    await userEvent.click(await within(results).findByRole('button', { name: 'A-1' }))
    expect(await spot(/Rack A, bay 1, 1 of 2/)).toHaveAttribute('data-hit', 'true')
    expect(await spot(/Rack A, bay 2/)).not.toHaveAttribute('data-hit')
    expect(screen.getByRole('region', { name: 'Rack A, bay 1' })).toBeInTheDocument()
  })

  it('says when an e-ticket is in the building with no location, or off this map', async () => {
    answers[`${BASE}/main/find?q=555`] = {
      units: [
        foundUnit({ position: null, locationCode: null, status: 'Staged' }),
        foundUnit({ huCode: 'HU-2', position: null, locationCode: 'LOC-77' }),
      ],
    }
    renderPage()
    const results = await searchFor('555')
    expect(await within(results).findByText(/it has no location/)).toBeInTheDocument()
    expect(within(results).getByText('Staged')).toBeInTheDocument()
    expect(within(results).getByText(/At LOC-77, which isn’t on this map/)).toBeInTheDocument()
  })

  it('reloads the layout when a newer version was published', async () => {
    answers[`${BASE}/main/stock`] = { version: 2, units: TEST_UNITS, unlocated: 0 }
    renderPage()
    await spot(/Rack A, bay 1/)
    answers[`${BASE}/main`] = testLayout(2)
    await waitFor(() => expect(calls(`${BASE}/main`)).toBe(2))
  })

  it('moves between bays with the arrow keys and opens one with Enter', async () => {
    renderPage()
    const first = await spot(/Rack A, bay 1/)
    first.focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(await spot(/Rack A, bay 2/)).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    expect(screen.getByRole('region', { name: 'Rack A, bay 2' })).toBeInTheDocument()
  })

  it('offers a picker only when there is more than one warehouse', async () => {
    const { unmount } = renderPage()
    await screen.findByText('5 free')
    expect(screen.queryByLabelText('Warehouse')).not.toBeInTheDocument()
    unmount()

    answers[BASE] = [summary('main', 'Test warehouse'), summary('north', 'North')]
    search = { map: 'gone' }
    renderPage()
    const picker = await screen.findByLabelText('Warehouse')
    expect(picker).toHaveValue('main')
    await userEvent.selectOptions(picker, 'north')
    expect(navigate).toHaveBeenCalledWith({ to: '/warehouse', search: { map: 'north' } })
  })

  it('explains having no map, and having no access', async () => {
    answers[BASE] = []
    const { unmount } = renderPage()
    expect(await screen.findByText('No warehouse map yet')).toBeInTheDocument()
    unmount()
    answers[BASE] = new ApiError('no', 'FORBIDDEN', 403)
    renderPage()
    expect(await screen.findByText(/don’t have access/)).toBeInTheDocument()
  })
})
