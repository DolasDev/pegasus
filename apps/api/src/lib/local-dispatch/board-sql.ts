// ---------------------------------------------------------------------------
// Local Dispatch board — the legacy SQL. Read-only: SELECTs, plus one
// `INSERT @table EXEC` of a SELECT-only proc into a table variable.
//
// What the 2026-12-07 prod probe (NW, QMM, RVS) established, and this encodes
// (plan: plans/completed/92c5c48e-local-dispatch-board.md, step 0):
//
//   • `LocalDispatchJobs` is the live table — one row per order per service day.
//     Slot names come from the row's own `*_desc` columns, which are filled
//     whenever the id/code is, so no `crews` join is needed for the jobs.
//   • `crews.branch_id`, `vehicles.branch_id` and `LocalDispatchJobs.service_branch_id`
//     share one code space (`branches.branch_id`), so one `@branchId` filters all
//     three. Codes are char-padded on some tenants — always trim.
//   • The crew pool is everyone active who was on a local job in the 60 days up
//     to the board date (NW 181, QMM 57, RVS 25), NOT a `crew_class` /
//     `is_local_drv` filter: both are unreliable (QMM has 35 people driving jobs
//     who are not flagged local drivers).
//   • Unsaved jobs come from `sp_GetLocalDispatchJobsDateRange`, which is
//     SELECT-only on all three databases but costs ~2–3 s per agency code on
//     QMM — so it runs in its own request, for one office at a time.
// ---------------------------------------------------------------------------

import type { SqlParam } from '../mssql-executor-client'

/** One over the most rows the board shows (the busiest day measured is 37 jobs). */
export const JOB_ROW_CAP = 500
export const UNSAVED_ROW_CAP = 500
/** How far back "worked recently" reaches for the crew pool. */
export const CREW_POOL_DAYS = 60

const DRIVER_SLOTS = [1, 2] as const
export const HELPER_SLOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const

/** The helper columns `helpersOf` (board-rows.ts) reads. */
export const HELPER_COLUMNS = HELPER_SLOTS.flatMap((n) => [`j.helper_id${n}`, `j.helper_desc${n}`])
const VENDOR_SLOTS = [1, 2, 3, 4, 5] as const

const branchMatch = (column: string) => `(@branchId IS NULL OR LTRIM(RTRIM(${column})) = @branchId)`

const JOB_COLUMNS = [
  'j.id',
  'j.order_num',
  'j.service_date',
  'j.services',
  'j.active',
  'j.why_not_active',
  'j.is_confirmed',
  'j.is_final',
  'j.eta_minimum',
  'j.eta_maximum',
  'j.service_branch_id',
  'j.notes',
  'j.date_modified',
  'j.trucks_req',
  'j.trailers_req',
  'j.drivers_req',
  'j.helpers_req',
  ...DRIVER_SLOTS.flatMap((n) => [
    `j.driver_id${n}`,
    `j.driver_desc${n}`,
    `j.truck_code${n}`,
    `j.truck_desc${n}`,
    `j.trailer_code${n}`,
    `j.trailer_desc${n}`,
  ]),
  ...HELPER_COLUMNS,
  ...VENDOR_SLOTS.flatMap((n) => [`j.EquipmentVendor${n}`, `j.EquipmentVendordesc${n}`]),
  'so.shipper_name AS sale_shipper_name',
  'so.shipper_city AS sale_origin_city',
  'so.shipper_state AS sale_origin_state',
  'so.consignee_city AS sale_destination_city',
  'so.consignee_state AS sale_destination_state',
]

/** Every person slot on a job, for the crew pool's "worked recently" set. */
const PERSON_SLOT_VALUES = [
  ...DRIVER_SLOTS.map((n) => `(j.driver_id${n})`),
  ...HELPER_SLOTS.map((n) => `(j.helper_id${n})`),
].join(', ')

/**
 * The board batch: recordsets[0] jobs, [1] crew pool, [2] vehicles.
 * Params: `@date` (YYYY-MM-DD), `@branchId` (trimmed code or NULL for every office).
 */
export function buildBoardSql(): string {
  const jobs =
    `SELECT TOP (${JOB_ROW_CAP + 1}) ${JOB_COLUMNS.join(', ')}` +
    ' FROM LocalDispatchJobs j' +
    // `sales.order_num` is the order key; TOP 1 keeps a duplicate from multiplying the job.
    ' OUTER APPLY (SELECT TOP 1 x.shipper_name, x.shipper_city, x.shipper_state,' +
    ' x.consignee_city, x.consignee_state FROM sales x WHERE x.order_num = j.order_num) so' +
    ` WHERE j.service_date = @date AND ${branchMatch('j.service_branch_id')}` +
    ' ORDER BY j.id'

  const crew =
    'WITH worked AS (' +
    ' SELECT s.id AS employee_id, MAX(j.service_date) AS last_worked' +
    ' FROM LocalDispatchJobs j' +
    ` CROSS APPLY (VALUES ${PERSON_SLOT_VALUES}) s(id)` +
    ` WHERE j.service_date >= DATEADD(day, -${CREW_POOL_DAYS}, CAST(@date AS date))` +
    ' AND j.service_date <= CAST(@date AS date) AND ISNULL(s.id, 0) <> 0' +
    ' GROUP BY s.id)' +
    ' SELECT c.employee_id, c.employee_first, c.employee_last, c.crew_class, c.is_local_drv,' +
    ' c.vehicle, c.trailer, c.cld_class, c.branch_id, w.last_worked' +
    ' FROM crews c JOIN worked w ON w.employee_id = c.employee_id' +
    " WHERE c.active = 'Y'" +
    // A blank branch is shown under every office rather than hidden from all of them.
    ` AND (ISNULL(LTRIM(RTRIM(c.branch_id)), '') = '' OR ${branchMatch('c.branch_id')})` +
    ' ORDER BY w.last_worked DESC, c.employee_id'

  const vehicles =
    'SELECT v.id, v.rvs_num, v.vehicle_class, v.vehicle_type, v.make, v.caryear, v.plate_num,' +
    ' v.inuse, v.exp_date, v.ins_date, v.branch_id' +
    ' FROM vehicles v' +
    " WHERE v.active = 'Y' AND LTRIM(RTRIM(ISNULL(v.rvs_num, ''))) <> ''" +
    // Class 3 is an auto (a customer's car on a carrier), never crew equipment.
    " AND ISNULL(LTRIM(RTRIM(v.vehicle_class)), '') <> '3'" +
    ` AND (ISNULL(LTRIM(RTRIM(v.branch_id)), '') = '' OR ${branchMatch('v.branch_id')})` +
    ' ORDER BY v.vehicle_class, v.rvs_num'

  return [jobs, crew, vehicles].join(';\n')
}

export function boardParams(date: string, branchId: string | null): SqlParam[] {
  return [
    { name: 'date', value: date },
    { name: 'branchId', value: branchId },
  ]
}

/** `sales` planned-date column → the service code it shows as. */
export const PLANNED_DATE_SERVICES: ReadonlyArray<readonly [column: string, code: string]> = [
  ['carton_plan', 'CTN'],
  ['pack_date', 'PACK'],
  ['wrap_date', 'WP'],
  ['load_date', 'LOAD'],
  ['auto_load_date', 'ALD'],
  ['extra_date', 'EXTRA'],
  ['del_date', 'RDEL'],
  ['auto_del_date', 'ADEL'],
]

/**
 * The unsaved-jobs batch for one office: recordsets[0] is one row
 * `{ agency_code, proc_present }`; recordsets[1] (only when both are set) the
 * sales rows the proc names that have no `LocalDispatchJobs` row on `@date`.
 * Params: `@date`, `@branchId` (required).
 */
export function buildUnsavedSql(): string {
  const plannedColumns = PLANNED_DATE_SERVICES.map(([col]) => `s.${col}`).join(', ')
  return (
    'SET NOCOUNT ON;\n' +
    'DECLARE @agency nvarchar(9) = (SELECT TOP 1 LTRIM(RTRIM(b.agency_code)) FROM branches b' +
    ' WHERE LTRIM(RTRIM(b.branch_id)) = @branchId);\n' +
    "DECLARE @proc bit = CASE WHEN OBJECT_ID('sp_GetLocalDispatchJobsDateRange') IS NULL THEN 0 ELSE 1 END;\n" +
    'SELECT @agency AS agency_code, @proc AS proc_present;\n' +
    "IF @agency IS NOT NULL AND @agency <> '' AND @proc = 1\n" +
    'BEGIN\n' +
    '  DECLARE @day date = CAST(@date AS date);\n' +
    '  DECLARE @ids TABLE (Id int);\n' +
    // A table variable, not a table: the proc only SELECTs, and nothing is written to the database.
    '  INSERT @ids EXEC sp_GetLocalDispatchJobsDateRange @day, @day, @agency;\n' +
    `  SELECT TOP (${UNSAVED_ROW_CAP + 1}) s.order_num, s.shipper_name, s.shipper_city, s.shipper_state,` +
    ` s.consignee_city, s.consignee_state, s.est_men, s.trucks, ${plannedColumns}` +
    '  FROM sales s WHERE s.order_num IN (SELECT DISTINCT i.Id FROM @ids i)' +
    '  AND NOT EXISTS (SELECT 1 FROM LocalDispatchJobs j WHERE j.order_num = s.order_num AND j.service_date = @day)' +
    '  ORDER BY s.order_num;\n' +
    'END'
  )
}

export function unsavedParams(date: string, branchId: string): SqlParam[] {
  return [
    { name: 'date', value: date },
    { name: 'branchId', value: branchId },
  ]
}
