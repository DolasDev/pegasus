import AsyncStorage from '@react-native-async-storage/async-storage'
import { logger } from '../utils/logger'

// ---------------------------------------------------------------------------
// The last `features` answer from GET /me/driver, for a launch where the call
// fails. One record, stamped with who it is for, so another login on the same
// phone never reads it. Nothing here throws: losing it only costs the fallback.
// Not a secret, so AsyncStorage rather than storage.ts (SecureStore).
// ---------------------------------------------------------------------------

const KEY = 'pegasus_features'

export type FeatureOwner = { sub: string; tenantId: string }

export async function saveFeatures(user: FeatureOwner, features: readonly string[]): Promise<void> {
  try {
    const { sub, tenantId } = user
    await AsyncStorage.setItem(KEY, JSON.stringify({ sub, tenantId, features }))
  } catch (error) {
    logger.warn('Could not save the feature list', error)
  }
}

export async function readSavedFeatures(user: FeatureOwner): Promise<string[] | null> {
  try {
    const saved = JSON.parse((await AsyncStorage.getItem(KEY)) ?? 'null') as
      (Partial<FeatureOwner> & { features?: unknown }) | null
    if (saved?.sub !== user.sub || saved.tenantId !== user.tenantId) return null
    return Array.isArray(saved.features) ? (saved.features as string[]) : null
  } catch (error) {
    logger.warn('Could not read the saved feature list', error)
    return null
  }
}

export async function clearSavedFeatures(): Promise<void> {
  try {
    await AsyncStorage.removeItem(KEY)
  } catch (error) {
    logger.warn('Could not clear the saved feature list', error)
  }
}
