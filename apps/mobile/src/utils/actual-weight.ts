import type { LonghaulShipment } from '../types/longhaul'

/** Pounds — the API's MAX_ACTUAL_WEIGHT (handlers/longhaul-cloud/driver-shipment-weight.ts). */
export const MAX_ACTUAL_WEIGHT = 99_999

export const weightEntryError = 'Enter a whole number of pounds, from 1 to 99,999.'

/** What the driver typed as whole pounds ("8,420" is fine), or null when it isn't a weight. */
export function parseActualWeight(text: string): number | null {
  const trimmed = text.trim()
  // Commas only as thousands separators: "8,42" is a typo, not 842.
  if (!/^(\d+|\d{1,3}(,\d{3})+)$/.test(trimmed)) return null
  const n = Number(trimmed.replace(/,/g, ''))
  return n >= 1 && n <= MAX_ACTUAL_WEIGHT ? n : null
}

/**
 * The recorded actual weight, or null. The API returns it flat as
 * `shadow_weight` (`pegasus_shadow` is built by tenant-web only); 0 means none.
 */
export function actualWeightOf(shipment: LonghaulShipment): number | null {
  const n = Number(shipment.shadow_weight)
  return Number.isFinite(n) && n > 0 ? n : null
}
