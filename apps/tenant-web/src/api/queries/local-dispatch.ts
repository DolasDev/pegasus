import { queryOptions } from '@tanstack/react-query'
import { apiFetch } from '@/api/client'

// ---------------------------------------------------------------------------
// Local Dispatch board (Operations → Local Dispatch).
//
// `GET /onprem/longhaul/local-dispatch/board` — one service day of legacy
// local dispatch jobs, the crew pool and the vehicles, Operations roles only.
// `GET /onprem/longhaul/local-dispatch/unsaved` — orders with local work that
// day and no saved job yet, for ONE office (the legacy proc is slow per agency).
//
// The contract is copied from apps/api/src/lib/local-dispatch/types.ts.
// ---------------------------------------------------------------------------

/** A legacy job's needs; null = "not set" (legacy writes 0), never a need of zero. */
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
  slot: 1 | 2
  employeeId: number
  name: string | null
  truck: LocalJobEquipment | null
  trailer: LocalJobEquipment | null
}

export interface LocalJobHelper {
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
  services: string[]
  active: boolean
  /** C canceled, P postponed, O other. */
  whyNotActive: string | null
  confirmed: boolean
  final: boolean
  /** `HH:mm` wall-clock times. */
  eta: { min: string | null; max: string | null } | null
  serviceBranchId: string | null
  origin: LocalJobPlace | null
  destination: LocalJobPlace | null
  notes: string | null
  needs: LocalJobNeeds
  drivers: LocalJobDriver[]
  helpers: LocalJobHelper[]
  vendors: LocalJobEquipment[]
  dateModified: string | null
  /**
   * The drivers' "I've arrived" taps from the mobile app, per service token
   * (null for a job with no services), oldest first. Pegasus-only, never legacy.
   */
  arrivals: Array<{ token: string | null; at: string }>
}

export interface CrewPoolMember {
  employeeId: number
  name: string
  crewClass: string | null
  isLocalDriver: boolean
  defaultTruck: string | null
  defaultTrailer: string | null
  cdlClass: string | null
  branchId: string | null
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

export interface UnsavedLocalJob {
  orderNum: number
  shipperName: string | null
  services: string[]
  origin: LocalJobPlace | null
  destination: LocalJobPlace | null
  estimatedMen: number | null
  estimatedTrucks: number | null
}

export interface UnsavedLocalJobs {
  date: string
  branchId: string
  data: UnsavedLocalJob[] | null
  unavailable: boolean
  meta: { truncated: boolean }
}

export const localDispatchKeys = {
  all: ['local-dispatch'] as const,
  board: (date: string, branchId: string | null) =>
    [...localDispatchKeys.all, 'board', date, branchId] as const,
  unsaved: (date: string, branchId: string | null) =>
    [...localDispatchKeys.all, 'unsaved', date, branchId] as const,
}

export function localDispatchBoardPath(date: string, branchId: string | null): string {
  const params = new URLSearchParams({ date })
  if (branchId) params.set('branchId', branchId)
  return `/api/v1/onprem/longhaul/local-dispatch/board?${params.toString()}`
}

export function localDispatchUnsavedPath(date: string, branchId: string): string {
  const params = new URLSearchParams({ date, branchId })
  return `/api/v1/onprem/longhaul/local-dispatch/unsaved?${params.toString()}`
}

export const localDispatchBoardQueryOptions = (date: string, branchId: string | null) =>
  queryOptions({
    queryKey: localDispatchKeys.board(date, branchId),
    queryFn: () => apiFetch<LocalDispatchBoard>(localDispatchBoardPath(date, branchId)),
    // One legacy batch per load; dispatchers refresh by changing day or office.
    staleTime: 60 * 1000,
    // 422 MSSQL_NOT_CONFIGURED is tenant config, not a transient failure.
    retry: false,
  })

export const localDispatchUnsavedQueryOptions = (date: string, branchId: string | null) =>
  queryOptions({
    queryKey: localDispatchKeys.unsaved(date, branchId),
    // Per office only — the legacy proc is slow per agency, so never "all offices".
    queryFn: () => apiFetch<UnsavedLocalJobs>(localDispatchUnsavedPath(date, branchId ?? '')),
    enabled: branchId != null && branchId !== '',
    staleTime: 60 * 1000,
    retry: false,
  })
