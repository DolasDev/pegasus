// ---------------------------------------------------------------------------
// LocalDispatchModule (Operations → Local Dispatch): the lanes, the needs, the
// pool panel, day and office navigation, the unsaved lane, and opening an
// order in the shared drawer.
//
// `@/api/client` is mocked by URL; queries run for real. The drawer and the
// selectShipment thunk are mocked — selecting is asserted, not fetched.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { LocalDispatchBoard, LocalJob } from '@/api/queries/local-dispatch'

const { apiFetchMock, selectShipmentMock, session } = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
  selectShipmentMock: vi.fn((row: unknown) => ({ type: 'test/selectShipment', payload: row })),
  session: { roleNames: ['long_distance_dispatch'] as string[] },
}))

vi.mock('@/auth/session', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/auth/session')
  return { ...actual, getSession: () => ({ roleNames: session.roleNames }) }
})

vi.mock('@/api/client', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/api/client')
  return { ...actual, apiFetch: apiFetchMock }
})
vi.mock('../containers/ShipmentDetail', () => ({
  ShipmentDetail: () => <div data-testid="mock-shipment-detail" />,
}))
vi.mock('../redux/shipments', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../redux/shipments')
  return { ...actual, selectShipment: selectShipmentMock }
})

import { renderWithStore } from '../__test-utils__/render-with-store'
import { LocalDispatchModule } from './LocalDispatchModule'

function job(id: number, over: Partial<LocalJob> = {}): LocalJob {
  return {
    id,
    orderNum: 1000 + id,
    shipperName: `Shipper ${id}`,
    services: ['PACK'],
    active: true,
    whyNotActive: null,
    confirmed: false,
    final: false,
    eta: { min: '08:00', max: '10:00' },
    serviceBranchId: '03',
    origin: { city: 'Springfield', state: 'NY' },
    destination: null,
    notes: null,
    needs: { trucks: null, trailers: null, drivers: 1, helpers: null },
    drivers: [],
    helpers: [],
    vendors: [],
    dateModified: null,
    arrivals: [],
    ...over,
  }
}

const BOARD: LocalDispatchBoard = {
  date: '2026-12-07',
  branchId: null,
  jobs: [
    job(1, {
      drivers: [
        {
          slot: 1,
          employeeId: 10,
          name: 'Alex Rivera',
          truck: { code: '24859', description: 'Straight Truck' },
          trailer: null,
        },
      ],
      helpers: [{ slot: 1, employeeId: 40, name: 'Sam Ortiz' }],
      needs: { trucks: 1, trailers: null, drivers: 1, helpers: 3 },
      confirmed: true,
      arrivals: [{ token: 'PACK', at: new Date(2026, 11, 7, 8, 2).toISOString() }],
    }),
    job(2),
    job(3, { active: false, whyNotActive: 'C' }),
  ],
  crew: [
    {
      employeeId: 10,
      name: 'Alex Rivera',
      crewClass: 'D',
      isLocalDriver: true,
      defaultTruck: null,
      defaultTrailer: null,
      cdlClass: null,
      branchId: '03',
      lastWorked: '2026-12-07',
    },
    {
      employeeId: 11,
      name: 'Pat Lee',
      crewClass: 'D',
      isLocalDriver: true,
      defaultTruck: null,
      defaultTrailer: null,
      cdlClass: null,
      branchId: '03',
      lastWorked: '2026-12-05',
    },
  ],
  vehicles: [
    {
      id: 1,
      code: '24859',
      kind: 'truck',
      description: 'Straight Truck',
      plate: null,
      inUse: true,
      plateExpires: null,
      insuranceExpires: null,
      branchId: '03',
    },
    {
      id: 2,
      code: '24860',
      kind: 'truck',
      description: null,
      plate: null,
      inUse: false,
      plateExpires: null,
      insuranceExpires: null,
      branchId: '03',
    },
  ],
  meta: { truncated: false },
}

const OFFICES = [
  { value: '03', label: 'NORTH OFFICE' },
  { value: '05', label: 'SOUTH OFFICE' },
]

const renderModule = () =>
  renderWithStore(<LocalDispatchModule />, {
    common: { filterOptions: { office: OFFICES } } as never,
  })

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 7, 9, 0), toFake: ['Date'] })
  apiFetchMock.mockReset()
  selectShipmentMock.mockClear()
  session.roleNames = ['long_distance_dispatch']
  apiFetchMock.mockImplementation(async (path: string) => {
    if (path.startsWith('/api/v1/onprem/longhaul/local-dispatch/board')) return BOARD
    if (path.startsWith('/api/v1/onprem/longhaul/local-dispatch/unsaved'))
      return {
        date: '2026-12-07',
        branchId: '03',
        data: [
          {
            orderNum: 500230,
            shipperName: 'DOE',
            services: ['PACK', 'LOAD'],
            origin: null,
            destination: null,
            estimatedMen: null,
            estimatedTrucks: null,
          },
        ],
        unavailable: false,
        meta: { truncated: false },
      }
    throw new Error(`unexpected ${path}`)
  })
})

afterEach(() => vi.useRealTimers())

describe('LocalDispatchModule', () => {
  it("reads today's board for every office and lays out the lanes", async () => {
    renderModule()
    expect(await screen.findByRole('region', { name: 'Alex Rivera' })).toBeInTheDocument()
    expect(apiFetchMock).toHaveBeenCalledWith(
      '/api/v1/onprem/longhaul/local-dispatch/board?date=2026-12-07',
    )
    // No office ⇒ no unsaved read (the legacy proc is per agency).
    expect(apiFetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/unsaved'))
    expect(screen.getByText('Pick an office to see orders not yet dispatched.')).toBeInTheDocument()

    const lanes = screen.getAllByTestId('local-dispatch-lane')
    expect(lanes.map((l) => l.getAttribute('aria-label'))).toEqual(['Unassigned', 'Alex Rivera'])
    const driverLane = within(lanes[1]!)
    // The lane header carries the truck every job agrees on.
    expect(driverLane.getAllByText(/24859/).length).toBeGreaterThan(0)
    expect(driverLane.getByText('Helpers: Sam Ortiz')).toBeInTheDocument()
    expect(driverLane.getByText('Confirmed')).toBeInTheDocument()
    expect(driverLane.getByText('Arrive 08:00–10:00')).toBeInTheDocument()
    expect(driverLane.getByText('Springfield, NY → —')).toBeInTheDocument()
    // Needs vs. assigned: helpers short.
    expect(driverLane.getByText('Helpers 1/3')).toHaveClass('text-destructive')
    expect(driverLane.getByText('Trucks 1/1')).not.toHaveClass('text-destructive')
  })

  it('summarises the day and keeps canceled jobs out of the lanes', async () => {
    renderModule()
    const summary = await screen.findByTestId('local-dispatch-summary')
    expect(summary).toHaveTextContent('2 jobs · 1 without a driver · 2 short of a set need')
    expect(summary).toHaveTextContent('1 canceled or postponed')
    expect(screen.getByText('Canceled or postponed (1)')).toBeInTheDocument()
  })

  it('lists crew and vehicles not on a job, and says that is not availability', async () => {
    renderModule()
    const pool = await screen.findByRole('complementary', { name: 'Crew and equipment' })
    expect(within(pool).getByText('Not on a job in MoveManager')).toBeInTheDocument()
    expect(within(pool).getByText(/Not the same as available/)).toBeInTheDocument()
    expect(within(pool).getByText(/Pat Lee/)).toBeInTheDocument()
    expect(within(pool).queryByText(/Alex Rivera/)).toBeNull()
    expect(within(pool).getByText('24860')).toBeInTheDocument()
    expect(within(pool).queryByText(/24859/)).toBeNull()

    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    await user.click(screen.getByRole('button', { name: 'Hide crew & equipment' }))
    expect(screen.queryByRole('complementary', { name: 'Crew and equipment' })).toBeNull()
  })

  it('pages days and filters by office, which brings in the unsaved lane', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderModule()
    await screen.findByRole('region', { name: 'Alex Rivera' })

    await user.click(screen.getByRole('button', { name: 'Next day' }))
    await waitFor(() =>
      expect(apiFetchMock).toHaveBeenCalledWith(
        '/api/v1/onprem/longhaul/local-dispatch/board?date=2026-12-08',
      ),
    )
    await user.click(screen.getByRole('button', { name: 'Today' }))

    await user.selectOptions(screen.getByLabelText('Office'), '03')
    await waitFor(() =>
      expect(apiFetchMock).toHaveBeenCalledWith(
        '/api/v1/onprem/longhaul/local-dispatch/unsaved?date=2026-12-07&branchId=03',
      ),
    )
    expect(apiFetchMock).toHaveBeenCalledWith(
      '/api/v1/onprem/longhaul/local-dispatch/board?date=2026-12-07&branchId=03',
    )
    const unsavedLane = await screen.findByRole('region', { name: 'Not yet dispatched' })
    expect(within(unsavedLane).getByText('#500230 · DOE')).toBeInTheDocument()
  })

  it('badges a job a driver has arrived at, and only that job', async () => {
    renderModule()
    await screen.findByRole('region', { name: 'Alex Rivera' })
    const badges = screen.getAllByTestId('local-job-arrived')
    expect(badges).toHaveLength(1)
    expect(badges[0]!.textContent).toMatch(/^Arrived 8:02/)
    expect(badges[0]!.getAttribute('title')).toMatch(/^Driver arrived \(mobile app\): PACK 8:02/)
  })

  it('opens the order in the shared drawer', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderModule()
    const cards = await screen.findAllByTestId('local-job-card')
    await user.click(cards[cards.length - 1]!)
    expect(selectShipmentMock).toHaveBeenCalledWith({ order_num: 1001 })
    expect(screen.getByTestId('mock-shipment-detail')).toBeInTheDocument()
  })

  it('shows a local_dispatch-only user the board, without the order drawer', async () => {
    session.roleNames = ['local_dispatch']
    renderModule()
    const cards = await screen.findAllByTestId('local-job-card')
    expect(cards[0]!.tagName).not.toBe('BUTTON')
    expect(screen.queryAllByRole('button', { name: /#100\d/ })).toEqual([])
    expect(screen.queryByTestId('mock-shipment-detail')).not.toBeInTheDocument()
    expect(selectShipmentMock).not.toHaveBeenCalled()
  })

  it('shows an empty state for a day with no jobs', async () => {
    apiFetchMock.mockImplementation(async () => ({ ...BOARD, jobs: [] }))
    renderModule()
    expect(await screen.findByText('No local jobs')).toBeInTheDocument()
  })

  it('shows the error when the board cannot be read', async () => {
    apiFetchMock.mockRejectedValue(new Error('The order database could not be read'))
    renderModule()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The order database could not be read',
    )
  })
})
