// ---------------------------------------------------------------------------
// Which orders belong to a driver — the SQL rule shared by the shipment screen's
// read scope (handlers/longhaul-cloud/shipments-list.ts) and the driver weight
// write (driver-shipment-weight.ts), so a driver can enter a weight on exactly
// the orders they can open.
//
// An order is the driver's when they own a longhaul activity on it
// (activity-based so a multi-leg / SIT shipment on their trip stays visible),
// OR it is assigned to them on the order itself with no activity rows (the
// itinerary's order-assigned rule — lib/itinerary/order-assigned), OR they are a
// driver on one of its active local dispatch jobs. Each id binds its own
// parameter: the longhaul and crew numbering spaces are never compared.
// ---------------------------------------------------------------------------

import type { SqlParam } from './mssql-executor-client'
import { orderAssignedTo } from './itinerary/order-assigned'

/** A restricted caller's ids; each null grants nothing in its numbering space. */
export interface DriverOrderScope {
  longhaulDriverId: number | null
  localDriverEmployeeId: number | null
}

/**
 * The rule as a WHERE condition on a `v_longhaul_shipments_v2` row aliased `v`
 * (a code constant, never input), plus the params it binds. Neither id ⇒ a
 * condition that matches nothing, never everything.
 */
export function driverOwnsOrder(
  v: string,
  scope: DriverOrderScope,
): { condition: string; params: SqlParam[] } {
  const owns: string[] = []
  const params: SqlParam[] = []
  if (scope.longhaulDriverId !== null) {
    params.push({ name: 'scopeDriverId', value: scope.longhaulDriverId })
    owns.push(
      `EXISTS (SELECT 1 FROM LongDistanceDispatchActivity a` +
        ` LEFT JOIN TripMaster t ON a.TripMaster_id = t.id` +
        ` WHERE a.order_num = ${v}.order_num` +
        ` AND (a.assigned_driver_id = @scopeDriverId OR t.driver_id = @scopeDriverId))`,
      orderAssignedTo(v, '@scopeDriverId'),
    )
  }
  if (scope.localDriverEmployeeId !== null) {
    params.push({ name: 'scopeLocalDriverId', value: scope.localDriverEmployeeId })
    owns.push(
      `EXISTS (SELECT 1 FROM LocalDispatchJobs j` +
        ` WHERE j.order_num = ${v}.order_num AND ISNULL(j.active, 'Y') <> 'N'` +
        ` AND (j.driver_id1 = @scopeLocalDriverId OR j.driver_id2 = @scopeLocalDriverId))`,
    )
  }
  return { condition: owns.length > 0 ? `(${owns.join(' OR ')})` : '1 = 0', params }
}
