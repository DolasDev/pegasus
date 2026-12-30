import { TripService, isVisibleTrip, isOfferedTrip, OFFERED_STATUS } from './tripService'
import type { LonghaulTrip } from '../types/longhaul'

const mockFetch = jest.fn()
jest.mock('../api/client', () => ({
  getApiClient: jest.fn(() => ({ fetch: mockFetch })),
}))

jest.mock('../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn() },
}))

function trip(partial: Partial<LonghaulTrip>): LonghaulTrip {
  return {
    id: 1,
    trip_title: null,
    driver_id: 42,
    driver_name: 'Pat Driver',
    status_status: 'Accepted',
    TripStatus_id: 3,
    internal_status: 'active',
    origin_geo_code: 'TX',
    destination_geo_code: 'CA',
    planned_first_day: '2026-06-01',
    planned_last_day: '2026-06-05',
    actual_first_day: null,
    actual_last_day: null,
    total_estimated_lbs: 1000,
    total_actual_lbs: null,
    total_estimated_linehaul_usd: 500,
    total_days: 4,
    ...partial,
  }
}

describe('trip visibility helpers', () => {
  it('hides pending and canceled trips, keeps the rest', () => {
    expect(isVisibleTrip(trip({ status_status: 'Pending' }))).toBe(false)
    expect(isVisibleTrip(trip({ status_status: 'PENDING' }))).toBe(false)
    expect(isVisibleTrip(trip({ internal_status: 'canceled' }))).toBe(false)
    expect(isVisibleTrip(trip({ status_status: 'Offered' }))).toBe(true)
    expect(isVisibleTrip(trip({ status_status: 'Finalized' }))).toBe(true)
  })

  it('flags offered trips case-insensitively', () => {
    expect(isOfferedTrip(trip({ status_status: 'Offered' }))).toBe(true)
    expect(isOfferedTrip(trip({ status_status: 'offered' }))).toBe(true)
    expect(isOfferedTrip(trip({ status_status: 'Accepted' }))).toBe(false)
    expect(OFFERED_STATUS).toBe('offered')
  })
})

describe('TripService', () => {
  beforeEach(() => jest.clearAllMocks())

  describe('getDriverMapping', () => {
    it('returns both mapped ids', async () => {
      mockFetch.mockResolvedValueOnce({
        longhaulDriverId: 4231,
        localDriverEmployeeId: 3097,
        driverEtaEnabled: false,
        driverWeightEnabled: true,
        driverPaperworkEnabled: true,
        driverMemosEnabled: true,
        driverApprovalsEnabled: true,
        driverPayDetailEnabled: true,
        driverDocumentsEnabled: false,
        driverTripAcceptEnabled: true,
      })
      await expect(TripService.getDriverMapping()).resolves.toEqual({
        longhaulDriverId: 4231,
        localDriverEmployeeId: 3097,
        driverEtaEnabled: false,
        driverWeightEnabled: true,
        driverPaperworkEnabled: true,
        driverMemosEnabled: true,
        driverApprovalsEnabled: true,
        driverPayDetailEnabled: true,
        driverDocumentsEnabled: false,
        driverTripAcceptEnabled: true,
      })
      expect(mockFetch).toHaveBeenCalledWith('/api/v1/me/driver')
    })

    it("passes on the API's features, and leaves them out when the API did", async () => {
      mockFetch.mockResolvedValueOnce({ longhaulDriverId: 1, features: ['driver.trips'] })
      expect((await TripService.getDriverMapping()).features).toEqual(['driver.trips'])
      mockFetch.mockResolvedValueOnce({ longhaulDriverId: 1 })
      expect((await TripService.getDriverMapping()).features).toBeUndefined()
    })

    it('returns nulls when unmapped, and from an older API with no local id', async () => {
      mockFetch.mockResolvedValueOnce({ longhaulDriverId: null })
      await expect(TripService.getDriverMapping()).resolves.toEqual({
        longhaulDriverId: null,
        localDriverEmployeeId: null,
        // An older API has no ETA setting and no enforcement.
        driverEtaEnabled: true,
        // ...and no weight route.
        driverWeightEnabled: false,
        // ...and no paperwork route.
        driverPaperworkEnabled: false,
        // ...and no memo route.
        driverMemosEnabled: false,
        driverApprovalsEnabled: false,
        // ...and no pay-detail route.
        driverPayDetailEnabled: false,
        // ...but documents are opt-out, so they stay on.
        driverDocumentsEnabled: true,
        // ...and no trip accept route.
        driverTripAcceptEnabled: false,
      })
    })
  })

  describe('getMyTrips', () => {
    it('filters by driver_id and excludes pending/canceled', async () => {
      mockFetch.mockResolvedValueOnce([
        trip({ id: 1, status_status: 'Offered' }),
        trip({ id: 2, status_status: 'Pending' }),
        trip({ id: 3, status_status: 'Accepted', internal_status: 'canceled' }),
        trip({ id: 4, status_status: 'Finalized' }),
      ])

      const result = await TripService.getMyTrips(42)

      expect(result.map((t) => t.id)).toEqual([1, 4])
      const calledPath = mockFetch.mock.calls[0][0] as string
      expect(calledPath).toContain('/api/v1/onprem/longhaul/trips?filters=')
      const query = JSON.parse(decodeURIComponent(calledPath.split('filters=')[1]))
      expect(query.filters.driver_id.value).toBe(42)
      expect(query.sortBy).toEqual({ value: 'planned_first_day', order: 'desc' })
    })
  })

  describe('getShipment', () => {
    it('returns the exact order_num match from search results', async () => {
      mockFetch.mockResolvedValueOnce([{ order_num: '999' }, { order_num: '12345' }])
      const result = await TripService.getShipment('12345')
      expect(result).toEqual({ order_num: '12345' })
    })

    it('returns null when no shipment matches', async () => {
      mockFetch.mockResolvedValueOnce([])
      await expect(TripService.getShipment('nope')).resolves.toBeNull()
    })
  })
  describe('saveActualWeight', () => {
    it('PATCHes the driver-scoped weight route with a number', async () => {
      const saved = { orderNum: 1234, weight: 8420, previousWeight: null }
      mockFetch.mockResolvedValueOnce(saved)
      await expect(TripService.saveActualWeight('1234', 8420)).resolves.toEqual(saved)
      const [path, init] = mockFetch.mock.calls[0]
      expect(path).toBe('/api/v1/onprem/longhaul/driver/shipments/1234/weight')
      expect(init.method).toBe('PATCH')
      expect(JSON.parse(init.body)).toEqual({ weight: 8420 })
    })
  })

  describe('updateActivityEta', () => {
    it('PATCHes the driver-scoped ETA route with the commitment', async () => {
      mockFetch.mockResolvedValueOnce({ id: 5, is_committed: true })
      const body = {
        estimated_date: '2026-11-02',
        arrival_window_start: '08:00',
        arrival_window_end: '10:00',
        arrival_window_tz: 'America/Chicago',
        committed: true,
      }
      const result = await TripService.updateActivityEta(5, body)
      expect(result).toEqual({ id: 5, is_committed: true })
      const [path, init] = mockFetch.mock.calls[0]
      expect(path).toBe('/api/v1/onprem/longhaul/driver/activities/5/eta')
      expect(init.method).toBe('PATCH')
      expect(JSON.parse(init.body)).toEqual(body)
    })
  })
})
