// ---------------------------------------------------------------------------
// Local Dispatch board — the response contract (Operations → Local Dispatch).
//
// One service day of legacy `LocalDispatchJobs`, the crew who could work it and
// the vehicles. tenant-web keeps a copy of these types
// (apps/tenant-web/src/api/queries/local-dispatch.ts); change both together.
// Plan: plans/completed/92c5c48e-local-dispatch-board.md.
// ---------------------------------------------------------------------------

/** A legacy job's needs. A 0 in the database means "not set", so it is `null` here, never 0. */
export interface LocalJobNeeds {
  trucks: number | null
  trailers: number | null
  drivers: number | null
  helpers: number | null
}

export interface LocalJobEquipment {
  code: string
  description: string | null
}

export interface LocalJobDriver {
  /** 1 or 2 — the legacy slot. */
  slot: 1 | 2
  employeeId: number
  name: string | null
  truck: LocalJobEquipment | null
  trailer: LocalJobEquipment | null
}

export interface LocalJobHelper {
  /** 1..10 — the legacy slot. */
  slot: number
  employeeId: number
  name: string | null
}

export interface LocalJobPlace {
  city: string | null
  state: string | null
}

export interface LocalJob {
  id: number
  orderNum: number
  shipperName: string | null
  /** Distinct `services` tokens in typed order (e.g. PACK, LOAD). */
  services: string[]
  active: boolean
  /** Legacy `why_not_active`: C canceled, P postponed, O other. */
  whyNotActive: string | null
  confirmed: boolean
  final: boolean
  /** `HH:mm` wall-clock, or null when unset (legacy stores 00:00). */
  eta: { min: string | null; max: string | null } | null
  serviceBranchId: string | null
  origin: LocalJobPlace | null
  destination: LocalJobPlace | null
  notes: string | null
  needs: LocalJobNeeds
  drivers: LocalJobDriver[]
  helpers: LocalJobHelper[]
  vendors: LocalJobEquipment[]
  /** Legacy `date_modified` as stored — the Phase 2 write's concurrency token. */
  dateModified: string | null
  /**
   * A driver's "I've arrived" taps from the mobile app (Pegasus act facts, never
   * legacy), one per service token, oldest first. `token` is null for a job with
   * no services. Empty when none, or when the fact read failed.
   */
  arrivals: Array<{ token: string | null; at: string }>
}

export interface CrewPoolMember {
  employeeId: number
  name: string
  /** Legacy `crew_class` (H, D, W, L, C, O) — unreliable, often blank. */
  crewClass: string | null
  isLocalDriver: boolean
  defaultTruck: string | null
  defaultTrailer: string | null
  cdlClass: string | null
  branchId: string | null
  /** Most recent service day (≤ the board date) they were on a local job. */
  lastWorked: string | null
}

export type PoolVehicleKind = 'truck' | 'trailer' | 'unclassified'

export interface PoolVehicle {
  id: number
  code: string
  kind: PoolVehicleKind
  description: string | null
  plate: string | null
  inUse: boolean
  plateExpires: string | null
  insuranceExpires: string | null
  branchId: string | null
}

export interface LocalDispatchBoard {
  date: string
  branchId: string | null
  jobs: LocalJob[]
  crew: CrewPoolMember[]
  vehicles: PoolVehicle[]
  meta: { truncated: boolean }
}

/** An order the legacy proc says has local work on the day, with no saved job row yet. */
export interface UnsavedLocalJob {
  orderNum: number
  shipperName: string | null
  /** Which planned dates fall on the day, as service codes (PACK, LOAD, RDEL…). */
  services: string[]
  origin: LocalJobPlace | null
  destination: LocalJobPlace | null
  /** The sale's survey estimates; 0 → null. */
  estimatedMen: number | null
  estimatedTrucks: number | null
}

export interface UnsavedLocalJobs {
  date: string
  branchId: string
  /** null when the tenant database has no `sp_GetLocalDispatchJobsDateRange`. */
  data: UnsavedLocalJob[] | null
  unavailable: boolean
  meta: { truncated: boolean }
}
