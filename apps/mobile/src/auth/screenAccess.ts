import type { FeatureKey } from '@pegasus/auth'
import { useAuth } from '../context/AuthContext'
import { useTrips } from '../context/TripsContext'
import { laborAccessFor, type LaborAccess } from './laborAccess'

// ---------------------------------------------------------------------------
// Which screens this user gets. The API decides (apps/api/src/lib/features.ts)
// and sends feature keys with GET /me/driver; a screen asks `can(key)`.
//
// With no fresh answer (the call failed, or an API without `features`), a screen
// shows when EITHER the last saved answer OR the role logic in laborAccess.ts
// allows it. A saved "not a driver" must not hide trips from someone mapped
// since, and a flaky launch must never hide a driver's trips. This is UX only:
// each endpoint authorizes itself.
// ---------------------------------------------------------------------------

/** What /me/driver last granted. `fresh` = from a successful call this launch. */
export type FeatureAnswer = { features: readonly string[]; fresh: boolean }

export type MobileFeature = Extract<FeatureKey, `driver.${string}` | `labor.${string}`>

export interface ScreenAccess {
  can: (key: MobileFeature) => boolean
  /** Wait before drawing: the call may still turn this Operations user into a driver. */
  pending: boolean
  /** For actions inside a screen (creating a company crew), not for showing one. */
  isOperations: boolean
}

function roleAllows(key: MobileFeature, role: LaborAccess): boolean {
  if (key === 'labor.mine') return role.isDriver
  if (key === 'labor.company') return role.canSeeLabor
  return !role.operationsOnly
}

export function screenAccessFor(answer: FeatureAnswer | null, role: LaborAccess): ScreenAccess {
  return {
    can: (key) => {
      const granted = answer?.features.includes(key) ?? false
      return answer?.fresh ? granted : granted || roleAllows(key, role)
    },
    pending: role.isOperations && role.pending,
    isOperations: role.isOperations,
  }
}

export function useScreenAccess(): ScreenAccess {
  const { session } = useAuth()
  const { driverId, localDriverId, mappingResolved, mappingFailed, featureAnswer } = useTrips()
  return screenAccessFor(
    featureAnswer,
    laborAccessFor({
      roleNames: session?.roleNames,
      driverId,
      localDriverId,
      mappingResolved,
      mappingFailed,
    }),
  )
}
