// ---------------------------------------------------------------------------
// Local Dispatch board — the view model. Pure.
//
// Lanes are DERIVED: legacy has no crew or track entity, so a lane is the jobs
// whose first driver is the same person. What the prod data (2026-12-06/07)
// means for the rules here (plans/completed/92c5c48e-local-dispatch-board.md):
//
//   • Several jobs per driver per day is normal — never a conflict by itself.
//   • Needs are mostly unset (QMM never sets them) → "not set" is its own state,
//     never "short".
//   • Assignment fill is low (trucks on ~44% of NW jobs, ~13% of QMM), so "not on
//     a job in MoveManager" is NOT "free", and warnings come only from positive
//     duplicates, never from an empty slot.
//   • A driver's jobs can each carry a different truck, so the lane header shows
//     a truck only when every job in the lane agrees.
//   • Vehicle plate/insurance dates are stale in legacy, so they raise nothing.
// ---------------------------------------------------------------------------

import { formatClock } from '../itinerary/itinerary-view'
import type {
  CrewPoolMember,
  LocalDispatchBoard,
  LocalJob,
  LocalJobEquipment,
  PoolVehicle,
  UnsavedLocalJob,
} from '@/api/queries/local-dispatch'

export type LaneKind = 'unsaved' | 'unassigned' | 'driver'

export interface Lane {
  key: string
  kind: LaneKind
  title: string
  driverId: number | null
  /** Set only when every job in the lane has this same truck (or trailer). */
  truck: LocalJobEquipment | null
  trailer: LocalJobEquipment | null
  jobs: LocalJob[]
  unsaved: UnsavedLocalJob[]
  /** Distinct helper names across the lane's jobs, in first-seen order. */
  helperNames: string[]
}

const NO_ETA = '99:99'

function compareJobs(a: LocalJob, b: LocalJob): number {
  const ea = a.eta?.min ?? NO_ETA
  const eb = b.eta?.min ?? NO_ETA
  if (ea !== eb) return ea < eb ? -1 : 1
  return a.orderNum - b.orderNum
}

function laneKeyOf(job: LocalJob): string {
  const driver = job.drivers[0]
  return driver ? `driver:${driver.employeeId}` : 'unassigned'
}

/** The one piece of equipment every job agrees on, else null. */
function agreed(
  jobs: readonly LocalJob[],
  pick: (job: LocalJob) => LocalJobEquipment | null,
): LocalJobEquipment | null {
  let first: LocalJobEquipment | null = null
  for (const job of jobs) {
    const eq = pick(job)
    if (eq === null) return null
    if (first === null) first = eq
    else if (first.code !== eq.code) return null
  }
  return first
}

function distinctHelperNames(jobs: readonly LocalJob[]): string[] {
  const names: string[] = []
  for (const job of jobs) {
    for (const h of job.helpers) {
      const name = h.name ?? `#${h.employeeId}`
      if (!names.includes(name)) names.push(name)
    }
  }
  return names
}

/**
 * The board's lanes for the ACTIVE jobs: "Not yet dispatched" (orders with no
 * saved job, when an office is picked), "Unassigned" (saved, no driver), then
 * one lane per first driver, by their earliest ETA, then name.
 */
export function buildLanes(jobs: readonly LocalJob[], unsaved: readonly UnsavedLocalJob[]): Lane[] {
  const byKey = new Map<string, LocalJob[]>()
  for (const job of jobs.filter((j) => j.active)) {
    const key = laneKeyOf(job)
    byKey.set(key, [...(byKey.get(key) ?? []), job])
  }

  const lanes: Lane[] = []
  if (unsaved.length > 0) {
    lanes.push({
      key: 'unsaved',
      kind: 'unsaved',
      title: 'Not yet dispatched',
      driverId: null,
      truck: null,
      trailer: null,
      jobs: [],
      unsaved: [...unsaved].sort((a, b) => a.orderNum - b.orderNum),
      helperNames: [],
    })
  }
  const unassigned = byKey.get('unassigned')
  if (unassigned) {
    const sorted = [...unassigned].sort(compareJobs)
    lanes.push({
      key: 'unassigned',
      kind: 'unassigned',
      title: 'Unassigned',
      driverId: null,
      truck: null,
      trailer: null,
      jobs: sorted,
      unsaved: [],
      helperNames: distinctHelperNames(sorted),
    })
  }
  const driverLanes: Lane[] = []
  for (const [key, laneJobs] of byKey) {
    if (key === 'unassigned') continue
    const sorted = [...laneJobs].sort(compareJobs)
    const driver = sorted[0]!.drivers[0]!
    driverLanes.push({
      key,
      kind: 'driver',
      title: driver.name ?? `#${driver.employeeId}`,
      driverId: driver.employeeId,
      truck: agreed(sorted, (j) => j.drivers[0]?.truck ?? null),
      trailer: agreed(sorted, (j) => j.drivers[0]?.trailer ?? null),
      jobs: sorted,
      unsaved: [],
      helperNames: distinctHelperNames(sorted),
    })
  }
  driverLanes.sort((a, b) => {
    const ea = a.jobs[0]?.eta?.min ?? NO_ETA
    const eb = b.jobs[0]?.eta?.min ?? NO_ETA
    if (ea !== eb) return ea < eb ? -1 : 1
    return a.title.localeCompare(b.title)
  })
  return [...lanes, ...driverLanes]
}

export type NeedKind = 'drivers' | 'helpers' | 'trucks' | 'trailers'

export interface NeedLine {
  kind: NeedKind
  label: string
  assigned: number
  /** null = the job has no need set (legacy 0). */
  need: number | null
  short: boolean
}

const NEED_LABELS: Record<NeedKind, string> = {
  drivers: 'Drivers',
  helpers: 'Helpers',
  trucks: 'Trucks',
  trailers: 'Trailers',
}

export function assignedCounts(job: LocalJob): Record<NeedKind, number> {
  const distinct = (codes: Array<string | undefined>) =>
    new Set(codes.filter((c): c is string => !!c)).size
  return {
    drivers: job.drivers.length,
    helpers: job.helpers.length,
    trucks: distinct(job.drivers.map((d) => d.truck?.code)),
    trailers: distinct(job.drivers.map((d) => d.trailer?.code)),
  }
}

/**
 * Needed vs. assigned, for each kind that has a need or an assignment. A kind
 * with no need set is shown with `need: null` and is never short.
 */
export function needLines(job: LocalJob): NeedLine[] {
  const assigned = assignedCounts(job)
  const kinds: NeedKind[] = ['drivers', 'helpers', 'trucks', 'trailers']
  return kinds
    .filter((k) => job.needs[k] !== null || assigned[k] > 0)
    .map((k) => {
      const need = job.needs[k]
      return {
        kind: k,
        label: NEED_LABELS[k],
        assigned: assigned[k],
        need,
        short: need !== null && assigned[k] < need,
      }
    })
}

/** True when the job carries no crew-size or equipment need beyond its driver. */
export function needsNotSet(job: LocalJob): boolean {
  return job.needs.helpers === null && job.needs.trucks === null && job.needs.trailers === null
}

export interface DaySummary {
  jobs: number
  unassigned: number
  short: number
  needsNotSet: number
  unsaved: number
  inactive: number
}

export function daySummary(
  jobs: readonly LocalJob[],
  unsaved: readonly UnsavedLocalJob[],
): DaySummary {
  const active = jobs.filter((j) => j.active)
  return {
    jobs: active.length,
    unassigned: active.filter((j) => j.drivers.length === 0).length,
    short: active.filter((j) => needLines(j).some((l) => l.short)).length,
    needsNotSet: active.filter(needsNotSet).length,
    unsaved: unsaved.length,
    inactive: jobs.length - active.length,
  }
}

export interface PoolView {
  drivers: CrewPoolMember[]
  helpers: CrewPoolMember[]
  unclassified: CrewPoolMember[]
  trucks: PoolVehicle[]
  trailers: PoolVehicle[]
  otherVehicles: PoolVehicle[]
}

const HELPER_CLASSES = new Set(['H', 'L', 'W', 'C', 'O'])

/**
 * The crew and vehicles NOT on any of the day's active jobs in MoveManager.
 * Low assignment fill means this is not availability — label it as such.
 * People are grouped by what legacy says they are (unreliable, often blank).
 */
export function poolView(board: Pick<LocalDispatchBoard, 'jobs' | 'crew' | 'vehicles'>): PoolView {
  const onJobs = new Set<number>()
  const equipmentOnJobs = new Set<string>()
  for (const job of board.jobs.filter((j) => j.active)) {
    for (const d of job.drivers) {
      onJobs.add(d.employeeId)
      if (d.truck) equipmentOnJobs.add(d.truck.code)
      if (d.trailer) equipmentOnJobs.add(d.trailer.code)
    }
    for (const h of job.helpers) onJobs.add(h.employeeId)
  }
  const crew = board.crew.filter((c) => !onJobs.has(c.employeeId))
  const vehicles = board.vehicles.filter((v) => !equipmentOnJobs.has(v.code))
  return {
    drivers: crew.filter((c) => c.crewClass === 'D' || c.isLocalDriver),
    helpers: crew.filter(
      (c) => c.crewClass !== 'D' && !c.isLocalDriver && HELPER_CLASSES.has(c.crewClass ?? ''),
    ),
    unclassified: crew.filter(
      (c) => c.crewClass !== 'D' && !c.isLocalDriver && !HELPER_CLASSES.has(c.crewClass ?? ''),
    ),
    trucks: vehicles.filter((v) => v.kind === 'truck'),
    trailers: vehicles.filter((v) => v.kind === 'trailer'),
    otherVehicles: vehicles.filter((v) => v.kind === 'unclassified'),
  }
}

function windowsOverlap(a: LocalJob, b: LocalJob): boolean {
  const am = a.eta?.min
  const bm = b.eta?.min
  if (!am || !bm) return false
  const aMax = a.eta?.max ?? am
  const bMax = b.eta?.max ?? bm
  if (am === bm) return true
  return am < bMax && bm < aMax
}

/**
 * Soft warnings per job id — raised only from positive duplicates, never from
 * an empty slot. Each is a short sentence for the card.
 *
 * No plate/insurance expiry warning: on prod the legacy dates are stale (RVS's
 * active trucks show insurance expired in 2022), so it would sit on nearly every
 * card as noise (plan, real-data check 2026-12-07).
 */
export function jobWarnings(lanes: readonly Lane[]): Map<number, string[]> {
  const out = new Map<number, string[]>()
  const add = (jobId: number, msg: string) => {
    const list = out.get(jobId) ?? []
    if (!list.includes(msg)) list.push(msg)
    out.set(jobId, list)
  }

  // Where each truck and each person appears, by lane.
  const truckLanes = new Map<string, Set<string>>()
  const personLanes = new Map<number, Set<string>>()
  const drivers = new Set<number>()
  const helpers = new Set<number>()
  const laneByKey = new Map<string, Lane>()
  for (const lane of lanes) {
    laneByKey.set(lane.key, lane)
    for (const job of lane.jobs) {
      for (const d of job.drivers) {
        drivers.add(d.employeeId)
        personLanes.set(d.employeeId, (personLanes.get(d.employeeId) ?? new Set()).add(lane.key))
        if (d.truck)
          truckLanes.set(d.truck.code, (truckLanes.get(d.truck.code) ?? new Set()).add(lane.key))
      }
      for (const h of job.helpers) {
        helpers.add(h.employeeId)
        personLanes.set(h.employeeId, (personLanes.get(h.employeeId) ?? new Set()).add(lane.key))
      }
    }
  }
  /** The OTHER lanes in `keys`, named for a sentence; `personId`'s own lane is "their own lane". */
  const others = (keys: Set<string>, mine: string, personId?: number) =>
    [...keys]
      .filter((k) => k !== mine)
      .map((k) => {
        const other = laneByKey.get(k)
        if (!other || other.kind === 'unassigned') return 'the Unassigned lane'
        if (personId !== undefined && other.driverId === personId) return 'their own lane'
        return `${other.title}'s lane`
      })
      .join(', ')

  for (const lane of lanes) {
    lane.jobs.forEach((job, i) => {
      for (const d of job.drivers) {
        const truck = d.truck?.code
        if (truck) {
          const where = truckLanes.get(truck)!
          if (where.size > 1) add(job.id, `Truck ${truck} is also in ${others(where, lane.key)}`)
        }
      }
      for (const p of [...job.drivers, ...job.helpers]) {
        const where = personLanes.get(p.employeeId)!
        const name = p.name ?? `#${p.employeeId}`
        if (where.size > 1)
          add(job.id, `${name} is also in ${others(where, lane.key, p.employeeId)}`)
        if (drivers.has(p.employeeId) && helpers.has(p.employeeId))
          add(job.id, `${name} is a driver and a helper today`)
      }
      if (lane.kind === 'driver') {
        for (const other of lane.jobs.slice(i + 1)) {
          if (windowsOverlap(job, other)) {
            add(job.id, `Arrival window overlaps #${other.orderNum}`)
            add(other.id, `Arrival window overlaps #${job.orderNum}`)
          }
        }
      }
    })
  }
  return out
}

/** `08:00–10:00`, `08:00`, or null. */
/**
 * The job card's arrival badge: the first arrival's time, with every arrived
 * token in the tooltip. Null when no driver has said they arrived.
 */
export function arrivalBadge(
  job: Pick<LocalJob, 'arrivals'>,
): { label: string; title: string } | null {
  const first = job.arrivals?.[0]
  if (!first) return null
  return {
    label: `Arrived ${formatClock(first.at)}`,
    title: job.arrivals.map((a) => `${a.token ?? 'Job'} ${formatClock(a.at)}`).join(' · '),
  }
}

export function formatEta(job: Pick<LocalJob, 'eta'>): string | null {
  if (!job.eta?.min) return null
  return job.eta.max && job.eta.max !== job.eta.min ? `${job.eta.min}–${job.eta.max}` : job.eta.min
}

export function formatPlace(
  p: { city: string | null; state: string | null } | null,
): string | null {
  if (!p) return null
  return [p.city, p.state].filter(Boolean).join(', ') || null
}

const WHY_NOT_ACTIVE: Record<string, string> = { C: 'Canceled', P: 'Postponed', O: 'Inactive' }

export function inactiveLabel(job: Pick<LocalJob, 'whyNotActive'>): string {
  return WHY_NOT_ACTIVE[job.whyNotActive?.toUpperCase() ?? ''] ?? 'Inactive'
}
