import React from 'react'
import { render, act } from '@testing-library/react-native'
import { TripsProvider, useTrips } from './TripsContext'
import { TripService } from '../services/tripService'
import type { LonghaulTrip } from '../types/longhaul'
import { readSavedFeatures, saveFeatures } from '../auth/savedFeatures'

jest.mock('../services/tripService', () => ({
  ...jest.requireActual('../services/tripService'),
  TripService: { getDriverMapping: jest.fn(), getMyTrips: jest.fn() },
}))

jest.mock('./AuthContext', () => ({
  useAuth: () => ({ session: { sub: 'u1', tenantId: 't1', roleNames: [] } }),
}))
jest.mock('../auth/savedFeatures', () => ({
  readSavedFeatures: jest.fn(),
  saveFeatures: jest.fn(),
}))
const mockReadSaved = readSavedFeatures as jest.MockedFunction<typeof readSavedFeatures>
const mockSave = saveFeatures as jest.MockedFunction<typeof saveFeatures>

const mockGetDriverMapping = TripService.getDriverMapping as jest.MockedFunction<
  typeof TripService.getDriverMapping
>
/** /me/driver's answer with only a longhaul id (or none). */
const ids = (longhaulDriverId: number | null) => ({
  longhaulDriverId,
  localDriverEmployeeId: null,
  driverEtaEnabled: true,
  driverWeightEnabled: false,
  driverPaperworkEnabled: false,
  driverMemosEnabled: false,
  driverApprovalsEnabled: false,
  driverPayDetailEnabled: false,
  driverDocumentsEnabled: true,
  driverTripAcceptEnabled: false,
})
const mockGetMyTrips = TripService.getMyTrips as jest.MockedFunction<typeof TripService.getMyTrips>

function TestConsumer({
  ctxRef,
}: {
  ctxRef: React.MutableRefObject<ReturnType<typeof useTrips> | null>
}) {
  ctxRef.current = useTrips()
  return null
}

function renderProvider() {
  const ctxRef: React.MutableRefObject<ReturnType<typeof useTrips> | null> = { current: null }
  render(
    <TripsProvider>
      <TestConsumer ctxRef={ctxRef} />
    </TripsProvider>,
  )
  return ctxRef
}

const trip = { id: 1, status_status: 'Offered' } as LonghaulTrip

describe('TripsProvider', () => {
  beforeEach(() => {
    mockGetDriverMapping.mockReset()
    mockGetMyTrips.mockReset()
    mockReadSaved.mockReset().mockResolvedValue(null)
    mockSave.mockReset().mockResolvedValue(undefined)
  })

  it("exposes the API's features as fresh and saves them for this user", async () => {
    mockGetDriverMapping.mockResolvedValue({ ...ids(null), features: ['driver.trips'] })
    const ctxRef = renderProvider()
    expect(ctxRef.current!.featureAnswer).toBeNull()
    await act(async () => {})

    expect(ctxRef.current!.featureAnswer).toEqual({ features: ['driver.trips'], fresh: true })
    expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({ sub: 'u1', tenantId: 't1' }), [
      'driver.trips',
    ])
    expect(mockReadSaved).not.toHaveBeenCalled()
  })

  it.each([
    ['the call fails', () => mockGetDriverMapping.mockRejectedValue(new Error('offline'))],
    ['the API sends none', () => mockGetDriverMapping.mockResolvedValue(ids(null))],
  ])('uses the saved features, not as fresh, when %s', async (_, arrange) => {
    arrange()
    mockReadSaved.mockResolvedValue(['labor.mine'])
    const ctxRef = renderProvider()
    await act(async () => {})

    expect(ctxRef.current!.featureAnswer).toEqual({ features: ['labor.mine'], fresh: false })
    expect(ctxRef.current!.mappingResolved).toBe(true)
    expect(mockSave).not.toHaveBeenCalled()
  })

  it('stops trusting an earlier answer as fresh when a refresh fails', async () => {
    mockGetDriverMapping.mockResolvedValueOnce({ ...ids(null), features: ['labor.company'] })
    const ctxRef = renderProvider()
    await act(async () => {})
    mockGetDriverMapping.mockRejectedValueOnce(new Error('offline'))
    mockReadSaved.mockResolvedValue(['labor.company'])
    await act(async () => {
      await ctxRef.current!.refresh()
    })
    expect(ctxRef.current!.featureAnswer).toEqual({ features: ['labor.company'], fresh: false })
  })

  it('keeps the answer fresh when only the trips fail to load', async () => {
    mockGetDriverMapping.mockResolvedValue({ ...ids(42), features: ['driver.trips'] })
    mockGetMyTrips.mockRejectedValue(new Error('offline'))
    const ctxRef = renderProvider()
    await act(async () => {})
    expect(ctxRef.current!.error).toBe('offline')
    expect(ctxRef.current!.featureAnswer).toEqual({ features: ['driver.trips'], fresh: true })
  })

  it('does not save an answer that arrives after sign-out', async () => {
    let answer: (m: Awaited<ReturnType<typeof TripService.getDriverMapping>>) => void = () => {}
    mockGetDriverMapping.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const { unmount } = render(
      <TripsProvider>
        <></>
      </TripsProvider>,
    )
    unmount()
    await act(async () => answer({ ...ids(null), features: ['driver.trips'] }))
    expect(mockSave).not.toHaveBeenCalled()
  })

  it('loads the driver mapping then the trips', async () => {
    mockGetDriverMapping.mockResolvedValue(ids(42))
    mockGetMyTrips.mockResolvedValue([trip])

    const ctxRef = renderProvider()
    await act(async () => {})

    expect(mockGetMyTrips).toHaveBeenCalledWith(42)
    expect(ctxRef.current!.driverId).toBe(42)
    expect(ctxRef.current!.trips).toEqual([trip])
    expect(ctxRef.current!.offeredCount).toBe(1)
    expect(ctxRef.current!.error).toBeNull()
    expect(ctxRef.current!.loading).toBe(false)
  })

  it('exposes a local-only crew id without fetching trips (a local job has none)', async () => {
    mockGetDriverMapping.mockResolvedValue({
      longhaulDriverId: null,
      localDriverEmployeeId: 3097,
      driverEtaEnabled: true,
      driverWeightEnabled: false,
      driverPaperworkEnabled: false,
      driverMemosEnabled: false,
      driverApprovalsEnabled: false,
      driverPayDetailEnabled: false,
      driverDocumentsEnabled: true,
      driverTripAcceptEnabled: false,
    })

    const ctxRef = renderProvider()
    await act(async () => {})

    expect(ctxRef.current!.driverId).toBeNull()
    expect(ctxRef.current!.localDriverId).toBe(3097)
    expect(mockGetMyTrips).not.toHaveBeenCalled()
    expect(ctxRef.current!.trips).toEqual([])
  })

  it("exposes the tenant's driver ETA opt-in from the mapping", async () => {
    mockGetDriverMapping.mockResolvedValue({ ...ids(42), driverEtaEnabled: false })
    mockGetMyTrips.mockResolvedValue([])

    const ctxRef = renderProvider()
    expect(ctxRef.current!.driverEtaEnabled).toBe(false)
    await act(async () => {})
    expect(ctxRef.current!.driverEtaEnabled).toBe(false)

    mockGetDriverMapping.mockResolvedValue(ids(42))
    await act(async () => {
      await ctxRef.current!.refresh()
    })
    expect(ctxRef.current!.driverEtaEnabled).toBe(true)
  })

  it('keeps driver ETAs off when the mapping lookup fails', async () => {
    mockGetDriverMapping.mockRejectedValue(new Error('Unauthorized'))
    const ctxRef = renderProvider()
    await act(async () => {})
    expect(ctxRef.current!.driverEtaEnabled).toBe(false)
  })

  it("exposes the tenant's pay detail opt-in, off until told otherwise", async () => {
    mockGetDriverMapping.mockResolvedValue({ ...ids(42), driverPayDetailEnabled: true })
    mockGetMyTrips.mockResolvedValue([])

    const ctxRef = renderProvider()
    expect(ctxRef.current!.driverPayDetailEnabled).toBe(false)
    await act(async () => {})
    expect(ctxRef.current!.driverPayDetailEnabled).toBe(true)
  })

  it('keeps pay detail off when the mapping lookup fails', async () => {
    mockGetDriverMapping.mockRejectedValue(new Error('Unauthorized'))
    const ctxRef = renderProvider()
    await act(async () => {})
    expect(ctxRef.current!.driverPayDetailEnabled).toBe(false)
  })

  it("exposes the tenant's driver documents opt-out, on until told otherwise", async () => {
    mockGetDriverMapping.mockResolvedValue({ ...ids(42), driverDocumentsEnabled: false })
    mockGetMyTrips.mockResolvedValue([])

    const ctxRef = renderProvider()
    expect(ctxRef.current!.driverDocumentsEnabled).toBe(true)
    await act(async () => {})
    expect(ctxRef.current!.driverDocumentsEnabled).toBe(false)
  })

  it('keeps driver documents on when the mapping lookup fails', async () => {
    mockGetDriverMapping.mockRejectedValue(new Error('Unauthorized'))
    const ctxRef = renderProvider()
    await act(async () => {})
    expect(ctxRef.current!.driverDocumentsEnabled).toBe(true)
  })

  it('reports a failed mapping lookup as an error, not as "no driver"', async () => {
    // driverId stays null AND error is set — the pair the trips screen uses to
    // tell a broken request apart from an unmapped account.
    mockGetDriverMapping.mockRejectedValue(new Error('Unauthorized'))

    const ctxRef = renderProvider()
    await act(async () => {})

    expect(ctxRef.current!.driverId).toBeNull()
    expect(ctxRef.current!.error).toBe('Unauthorized')
    expect(mockGetMyTrips).not.toHaveBeenCalled()
  })

  it('resolves with no driver and no error when the account is genuinely unmapped', async () => {
    mockGetDriverMapping.mockResolvedValue(ids(null))

    const ctxRef = renderProvider()
    await act(async () => {})

    expect(ctxRef.current!.driverId).toBeNull()
    expect(ctxRef.current!.mappingResolved).toBe(true)
    expect(ctxRef.current!.error).toBeNull()
    expect(mockGetMyTrips).not.toHaveBeenCalled()
  })

  it('refresh() clears a prior error and recovers', async () => {
    mockGetDriverMapping.mockRejectedValueOnce(new Error('Network request failed'))

    const ctxRef = renderProvider()
    await act(async () => {})
    expect(ctxRef.current!.error).toBe('Network request failed')

    mockGetDriverMapping.mockResolvedValueOnce(ids(7))
    mockGetMyTrips.mockResolvedValueOnce([trip])
    await act(async () => {
      await ctxRef.current!.refresh()
    })

    expect(ctxRef.current!.error).toBeNull()
    expect(ctxRef.current!.driverId).toBe(7)
    expect(ctxRef.current!.trips).toEqual([trip])
  })
})
