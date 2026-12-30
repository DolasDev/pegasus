import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { TripService, isOfferedTrip } from '../services/tripService'
import type { LonghaulTrip } from '../types/longhaul'
import { logger } from '../utils/logger'
import { readSavedFeatures, saveFeatures } from '../auth/savedFeatures'
import type { FeatureAnswer } from '../auth/screenAccess'
import { useAuth } from './AuthContext'

// ---------------------------------------------------------------------------
// Shared driver-trips state. One fetch backs the My Trips list, the dashboard
// "Offered Trips" tile, and the drawer badge so they never drift or double-
// fetch. Mounted around the drawer navigator so both the drawer content and
// the screens can consume it.
// ---------------------------------------------------------------------------

interface TripsContextValue {
  /** True while the initial mapping + trips load is in flight. */
  loading: boolean
  /** True once the /me/driver mapping call has resolved (mapped or not). */
  mappingResolved: boolean
  /** True when that call FAILED — "unmapped" is then unknown, not a fact. */
  mappingFailed: boolean
  /**
   * The screens /me/driver granted, or the last saved answer when that call gave
   * none. Null until it settles, or with nothing saved. Read via useScreenAccess.
   */
  featureAnswer: FeatureAnswer | null
  /** The logged-in user's longhaul driver id, or null when unmapped. */
  driverId: number | null
  /** Their local crew id, or null. Not used for trips — a local job has none. */
  localDriverId: number | null
  /**
   * May the driver submit ETAs (tenant opt-in, from /me/driver)? False until
   * the mapping resolves, and when it fails — the API enforces it anyway.
   */
  driverEtaEnabled: boolean
  /**
   * Does the driver see shipment documents (tenant opt-out, from /me/driver)?
   * True until the mapping resolves, and when it fails.
   */
  driverDocumentsEnabled: boolean
  /**
   * May the driver open the lists behind their balances (tenant opt-in, from
   * /me/driver)? False until the mapping resolves, and when it fails.
   */
  driverPayDetailEnabled: boolean
  /** Visible trips (excludes pending + canceled), sorted by planned start desc. */
  trips: LonghaulTrip[]
  /** Count of trips currently in the Offered status. */
  offeredCount: number
  /** Non-fatal error message from the last load, if any. */
  error: string | null
  /** Re-run the mapping + trips load. */
  refresh: () => Promise<void>
}

const TripsContext = createContext<TripsContextValue | undefined>(undefined)

export function TripsProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true)
  const [mappingResolved, setMappingResolved] = useState(false)
  const [mappingFailed, setMappingFailed] = useState(false)
  const [featureAnswer, setFeatureAnswer] = useState<FeatureAnswer | null>(null)
  const [driverId, setDriverId] = useState<number | null>(null)
  const [localDriverId, setLocalDriverId] = useState<number | null>(null)
  const [driverEtaEnabled, setDriverEtaEnabled] = useState(false)
  const [driverDocumentsEnabled, setDriverDocumentsEnabled] = useState(true)
  const [driverPayDetailEnabled, setDriverPayDetailEnabled] = useState(false)
  const [trips, setTrips] = useState<LonghaulTrip[]>([])
  const [error, setError] = useState<string | null>(null)

  // This provider lives inside one sign-in, so the user can't change under it; a
  // ref keeps `refresh` stable when a token renewal replaces the session object.
  const { session } = useAuth()
  const sessionRef = useRef(session)
  sessionRef.current = session
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const settleFeatures = useCallback(async (features: string[] | undefined) => {
    const user = sessionRef.current
    // Signed out while the call was in flight: don't save it back.
    if (!mounted.current || !user) return
    if (features) {
      setFeatureAnswer({ features, fresh: true })
      void saveFeatures(user, features)
      return
    }
    const saved = await readSavedFeatures(user)
    setFeatureAnswer(saved && { features: saved, fresh: false })
  }, [])

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    let mapped = false
    try {
      const mapping = await TripService.getDriverMapping()
      const id = mapping.longhaulDriverId
      mapped = true
      // Before mappingResolved, so the drawer never draws without it.
      await settleFeatures(mapping.features)
      setDriverId(id)
      setLocalDriverId(mapping.localDriverEmployeeId)
      setDriverEtaEnabled(mapping.driverEtaEnabled)
      setDriverDocumentsEnabled(mapping.driverDocumentsEnabled !== false)
      setDriverPayDetailEnabled(mapping.driverPayDetailEnabled)
      setMappingResolved(true)
      setMappingFailed(false)
      if (id == null) {
        setTrips([])
        return
      }
      const data = await TripService.getMyTrips(id)
      setTrips(data)
    } catch (err) {
      logger.warn('Failed to load driver trips', err)
      setError(err instanceof Error ? err.message : 'Failed to load trips')
      if (!mapped) {
        await settleFeatures(undefined)
        setMappingFailed(true)
      }
      setMappingResolved(true)
    } finally {
      setLoading(false)
    }
  }, [settleFeatures])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const value = useMemo<TripsContextValue>(
    () => ({
      loading,
      mappingResolved,
      mappingFailed,
      featureAnswer,
      driverId,
      localDriverId,
      driverEtaEnabled,
      driverDocumentsEnabled,
      driverPayDetailEnabled,
      trips,
      offeredCount: trips.filter(isOfferedTrip).length,
      error,
      refresh,
    }),
    [
      loading,
      mappingResolved,
      mappingFailed,
      featureAnswer,
      driverId,
      localDriverId,
      driverEtaEnabled,
      driverDocumentsEnabled,
      driverPayDetailEnabled,
      trips,
      error,
      refresh,
    ],
  )

  return <TripsContext.Provider value={value}>{children}</TripsContext.Provider>
}

export function useTrips(): TripsContextValue {
  const ctx = useContext(TripsContext)
  if (!ctx) throw new Error('useTrips must be used within a TripsProvider')
  return ctx
}
