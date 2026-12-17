// ---------------------------------------------------------------------------
// My Trips status filter — the chip keys and which one the list opens on.
// ---------------------------------------------------------------------------

/** The "All" chip's key. */
export const ALL_STATUSES = '__all__'

/** A trip status's chip key: trimmed, lower-cased (statuses are free-form legacy names). */
export function statusKey(status: string | null | undefined): string {
  return (status ?? '').trim().toLowerCase()
}

/** "In-Progress", "In Progress" and "inprogress" are one status for the default pick. */
function compact(key: string): string {
  return key.replace(/[^a-z0-9]/g, '')
}

/** The order My Trips looks for a status to open on; none present ⇒ All. */
export const DEFAULT_STATUS_ORDER = ['inprogress', 'accepted', 'offered', 'finalized'] as const

/**
 * The chip the list opens on: the first of In-Progress, Accepted, Offered,
 * Finalized that has a trip, else All. `keys` are the chip keys present.
 */
export function defaultStatusKey(keys: readonly string[]): string {
  for (const wanted of DEFAULT_STATUS_ORDER) {
    const hit = keys.find((k) => compact(k) === wanted)
    if (hit) return hit
  }
  return ALL_STATUSES
}
