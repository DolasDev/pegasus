import { getApiClient } from '../api/client'
import type { PayDetail } from '../types'

/**
 * The settlements and deductions behind the signed-in driver's balances, read
 * live from MoveManager. Every failure throws; nothing is cached, so the app
 * never shows old figures.
 */
export async function getPayDetail(): Promise<PayDetail> {
  return getApiClient().fetch<PayDetail>('/api/v1/me/driver/pay-detail')
}
