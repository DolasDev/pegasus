// ---------------------------------------------------------------------------
// Local Dispatch board — legacy rows → the board contract (types.ts). Pure.
//
// Rows arrive from the mssql executor as JSON: char columns keep their padding,
// a DATE/DATETIME is an ISO string with `Z`, and a TIME-of-day column is a
// 1900-01-01 datetime whose UTC fields ARE the wall clock (values.ts). Unset
// legacy values are 0, '' or 00:00 rather than NULL.
// ---------------------------------------------------------------------------

import { splitServices } from '../itinerary/local-job-tokens'
import { day, flag, realId, text, wallClock } from '../itinerary/values'
import { HELPER_SLOTS, PLANNED_DATE_SERVICES } from './board-sql'
import type {
  CrewPoolMember,
  LocalJob,
  LocalJobDriver,
  LocalJobEquipment,
  LocalJobHelper,
  LocalJobPlace,
  PoolVehicle,
  PoolVehicleKind,
  UnsavedLocalJob,
} from './types'

type Row = Record<string, unknown>

/** A positive count, or null — legacy writes 0 for "not set". */
function count(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.trunc(n) : null
}

/** A legacy time-of-day, null when it is the 00:00 "unset" placeholder. */
function timeOfDay(v: unknown): string | null {
  const t = wallClock(v)
  return t === null || t === '00:00' ? null : t
}

function equipment(code: unknown, description: unknown): LocalJobEquipment | null {
  const c = text(code)
  return c === null || c === '0' ? null : { code: c, description: text(description) }
}

function placeOf(city: unknown, state: unknown): LocalJobPlace | null {
  const p = { city: text(city), state: text(state) }
  return p.city === null && p.state === null ? null : p
}

function rawString(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

/** The people in a job's ten helper slots; 0 is an empty slot. */
export function helpersOf(row: Row): LocalJobHelper[] {
  const helpers: LocalJobHelper[] = []
  for (const slot of HELPER_SLOTS) {
    const employeeId = realId(row[`helper_id${slot}`])
    if (employeeId === null) continue
    helpers.push({ slot, employeeId, name: text(row[`helper_desc${slot}`]) })
  }
  return helpers
}

export function toLocalJob(row: Row): LocalJob {
  const drivers: LocalJobDriver[] = []
  for (const slot of [1, 2] as const) {
    const employeeId = realId(row[`driver_id${slot}`])
    if (employeeId === null) continue
    drivers.push({
      slot,
      employeeId,
      name: text(row[`driver_desc${slot}`]),
      truck: equipment(row[`truck_code${slot}`], row[`truck_desc${slot}`]),
      trailer: equipment(row[`trailer_code${slot}`], row[`trailer_desc${slot}`]),
    })
  }
  const helpers = helpersOf(row)
  const vendors: LocalJobEquipment[] = []
  for (let slot = 1; slot <= 5; slot++) {
    const v = equipment(row[`EquipmentVendor${slot}`], row[`EquipmentVendordesc${slot}`])
    if (v !== null) vendors.push(v)
  }
  const etaMin = timeOfDay(row['eta_minimum'])
  const etaMax = timeOfDay(row['eta_maximum'])
  return {
    id: Number(row['id']),
    orderNum: Number(row['order_num']),
    shipperName: text(row['sale_shipper_name']),
    services: splitServices(row['services']),
    // Legacy treats a NULL `active` as active (the Services board does too).
    active: text(row['active'])?.toUpperCase() !== 'N',
    whyNotActive: text(row['why_not_active']),
    confirmed: flag(row['is_confirmed']),
    final: flag(row['is_final']),
    eta: etaMin === null && etaMax === null ? null : { min: etaMin, max: etaMax },
    serviceBranchId: text(row['service_branch_id']),
    origin: placeOf(row['sale_origin_city'], row['sale_origin_state']),
    destination: placeOf(row['sale_destination_city'], row['sale_destination_state']),
    notes: text(row['notes']),
    needs: {
      trucks: count(row['trucks_req']),
      trailers: count(row['trailers_req']),
      drivers: count(row['drivers_req']),
      helpers: count(row['helpers_req']),
    },
    drivers,
    helpers,
    vendors,
    dateModified: rawString(row['date_modified']),
    arrivals: [],
  }
}

function fullName(first: unknown, last: unknown): string | null {
  const name = [text(first), text(last)].filter((p): p is string => p !== null).join(' ')
  return name.length > 0 ? name : null
}

/** Pool rows, one per employee (crews.employee_id is unique by convention only). */
export function toCrewPool(rows: Row[]): CrewPoolMember[] {
  const seen = new Set<number>()
  const out: CrewPoolMember[] = []
  for (const row of rows) {
    const employeeId = realId(row['employee_id'])
    if (employeeId === null || seen.has(employeeId)) continue
    seen.add(employeeId)
    out.push({
      employeeId,
      name: fullName(row['employee_first'], row['employee_last']) ?? `#${employeeId}`,
      crewClass: text(row['crew_class'])?.toUpperCase() ?? null,
      isLocalDriver: flag(row['is_local_drv']),
      defaultTruck: text(row['vehicle']),
      defaultTrailer: text(row['trailer']),
      cdlClass: text(row['cld_class']),
      branchId: text(row['branch_id']),
      lastWorked: day(row['last_worked']),
    })
  }
  return out
}

function vehicleKind(v: unknown): PoolVehicleKind {
  const c = text(v)
  return c === '1' ? 'truck' : c === '2' ? 'trailer' : 'unclassified'
}

export function toPoolVehicles(rows: Row[]): PoolVehicle[] {
  const seen = new Set<string>()
  const out: PoolVehicle[] = []
  for (const row of rows) {
    const code = text(row['rvs_num'])
    if (code === null || seen.has(code)) continue
    seen.add(code)
    const description =
      [text(row['caryear']), text(row['make']), text(row['vehicle_type'])]
        .filter((p): p is string => p !== null)
        .join(' ') || null
    out.push({
      id: Number(row['id']),
      code,
      kind: vehicleKind(row['vehicle_class']),
      description,
      plate: text(row['plate_num']),
      inUse: flag(row['inuse']),
      plateExpires: day(row['exp_date']),
      insuranceExpires: day(row['ins_date']),
      branchId: text(row['branch_id']),
    })
  }
  return out
}

export function toUnsavedJob(row: Row, date: string): UnsavedLocalJob {
  return {
    orderNum: Number(row['order_num']),
    shipperName: text(row['shipper_name']),
    services: PLANNED_DATE_SERVICES.filter(([column]) => day(row[column]) === date).map(
      ([, code]) => code,
    ),
    origin: placeOf(row['shipper_city'], row['shipper_state']),
    destination: placeOf(row['consignee_city'], row['consignee_state']),
    estimatedMen: count(row['est_men']),
    estimatedTrucks: count(row['trucks']),
  }
}
