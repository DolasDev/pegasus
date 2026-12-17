import type { LonghaulActivity, LonghaulShipment } from '../types/longhaul'

// ---------------------------------------------------------------------------
// The trip screen's Pickups / Deliveries tabs list work shipment by shipment.
// ---------------------------------------------------------------------------

export interface ShipmentGroup {
  orderNum: string
  shipperName: string | null
  activities: LonghaulActivity[]
}

/**
 * The trip's shipments in order, each with its activities that `keep` picks.
 * An activity whose order isn't among the shipments gets a group of its own
 * after them, so nothing the driver must act on is hidden.
 */
export function groupByShipment(
  shipments: readonly LonghaulShipment[],
  activities: readonly LonghaulActivity[],
  keep: (a: LonghaulActivity) => boolean,
): ShipmentGroup[] {
  const groups = new Map<string, ShipmentGroup>()
  for (const s of shipments) {
    const orderNum = String(s.order_num)
    if (!groups.has(orderNum)) {
      groups.set(orderNum, { orderNum, shipperName: s.shipper_name ?? null, activities: [] })
    }
  }
  for (const a of activities) {
    if (!keep(a) || a.order_num == null) continue
    const orderNum = String(a.order_num)
    let g = groups.get(orderNum)
    if (!g) {
      g = { orderNum, shipperName: null, activities: [] }
      groups.set(orderNum, g)
    }
    g.activities.push(a)
  }
  return Array.from(groups.values())
}

/** The driver who owns an activity: its assigned driver, else the trip's (0 = unassigned). */
export function activityOwner(
  activity: Pick<LonghaulActivity, 'assigned_driver_id'>,
  tripDriverId: number | null | undefined,
): number | null {
  const assigned = Number(activity.assigned_driver_id)
  if (Number.isFinite(assigned) && assigned > 0) return assigned
  const trip = Number(tripDriverId)
  return Number.isFinite(trip) && trip > 0 ? trip : null
}
