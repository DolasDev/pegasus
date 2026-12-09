import { ApiError } from '@pegasus/api-http'
import { getApiClient } from '../api/client'
import type { DriverReadyInput, DriverReadyView } from '../types'

const PATH = '/api/v1/me/driver/ready'

/**
 * The driver's ready date and place as dispatch's Availability board shows it.
 * Null when there is nothing to show: an API that predates the route (404) or
 * a login not linked to a driver. Every other failure throws.
 */
export async function getDriverReady(): Promise<DriverReadyView | null> {
  try {
    return await getApiClient().fetch<DriverReadyView>(PATH)
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.code === 'DRIVER_NOT_MAPPED')) {
      return null
    }
    throw err
  }
}

/** Send the driver's own ready date and place. Returns the refreshed view. */
export async function reportDriverReady(input: DriverReadyInput): Promise<DriverReadyView> {
  return getApiClient().fetch<DriverReadyView>(PATH, {
    method: 'PUT',
    body: JSON.stringify({
      date: input.date,
      city: input.city.trim(),
      state: input.state.trim().toUpperCase(),
    }),
  })
}

/** Withdraw the driver's update. Returns the refreshed view. */
export async function withdrawDriverReady(): Promise<DriverReadyView> {
  return getApiClient().fetch<DriverReadyView>(PATH, { method: 'DELETE' })
}
