import { describe, it, expect } from 'vitest'
import type {
  CrewPoolMember,
  LocalJob,
  LocalJobDriver,
  PoolVehicle,
  UnsavedLocalJob,
} from '@/api/queries/local-dispatch'
import {
  arrivalBadge,
  buildLanes,
  daySummary,
  formatEta,
  inactiveLabel,
  jobWarnings,
  needLines,
  poolView,
} from './board-view'

function job(id: number, over: Partial<LocalJob> = {}): LocalJob {
  return {
    id,
    orderNum: 1000 + id,
    shipperName: `Shipper ${id}`,
    services: ['PACK'],
    active: true,
    whyNotActive: null,
    confirmed: false,
    final: false,
    eta: { min: '08:00', max: '10:00' },
    serviceBranchId: '03',
    origin: null,
    destination: null,
    notes: null,
    needs: { trucks: null, trailers: null, drivers: 1, helpers: null },
    drivers: [],
    helpers: [],
    vendors: [],
    dateModified: null,
    arrivals: [],
    ...over,
  }
}

function driver(
  employeeId: number,
  truck?: string,
  over: Partial<LocalJobDriver> = {},
): LocalJobDriver {
  return {
    slot: 1,
    employeeId,
    name: `Driver ${employeeId}`,
    truck: truck ? { code: truck, description: null } : null,
    trailer: null,
    ...over,
  }
}

const unsaved = (orderNum: number): UnsavedLocalJob => ({
  orderNum,
  shipperName: null,
  services: ['PACK'],
  origin: null,
  destination: null,
  estimatedMen: null,
  estimatedTrucks: null,
})

describe('buildLanes', () => {
  it('orders lanes: not yet dispatched, unassigned, then drivers by earliest ETA', () => {
    const lanes = buildLanes(
      [
        job(1, { drivers: [driver(20)], eta: { min: '10:00', max: null } }),
        job(2, { drivers: [] }),
        job(3, { drivers: [driver(10)], eta: { min: '08:00', max: null } }),
        job(4, { drivers: [driver(20)], eta: { min: '07:00', max: null } }),
      ],
      [unsaved(9), unsaved(5)],
    )
    expect(lanes.map((l) => l.key)).toEqual(['unsaved', 'unassigned', 'driver:20', 'driver:10'])
    expect(lanes[0]!.unsaved.map((u) => u.orderNum)).toEqual([5, 9])
    // Within a lane, by ETA then order number.
    expect(lanes[2]!.jobs.map((j) => j.id)).toEqual([4, 1])
  })

  it('leaves inactive jobs out of the lanes', () => {
    const lanes = buildLanes([job(1, { active: false, drivers: [driver(10)] })], [])
    expect(lanes).toEqual([])
  })

  it('shows a truck in the lane header only when every job agrees', () => {
    const same = buildLanes(
      [job(1, { drivers: [driver(10, 'T1')] }), job(2, { drivers: [driver(10, 'T1')] })],
      [],
    )
    expect(same[0]!.truck).toEqual({ code: 'T1', description: null })

    const mixed = buildLanes(
      [job(1, { drivers: [driver(10, 'T1')] }), job(2, { drivers: [driver(10, 'T2')] })],
      [],
    )
    expect(mixed[0]!.truck).toBeNull()

    const partly = buildLanes(
      [job(1, { drivers: [driver(10, 'T1')] }), job(2, { drivers: [driver(10)] })],
      [],
    )
    expect(partly[0]!.truck).toBeNull()
  })

  it('collects distinct helper names', () => {
    const [lane] = buildLanes(
      [
        job(1, {
          drivers: [driver(10)],
          helpers: [
            { slot: 1, employeeId: 40, name: 'Ann' },
            { slot: 2, employeeId: 41, name: null },
          ],
        }),
        job(2, { drivers: [driver(10)], helpers: [{ slot: 1, employeeId: 40, name: 'Ann' }] }),
      ],
      [],
    )
    expect(lane!.helperNames).toEqual(['Ann', '#41'])
  })
})

describe('needLines', () => {
  it('compares assigned to a set need', () => {
    const lines = needLines(
      job(1, {
        needs: { trucks: 1, trailers: null, drivers: 1, helpers: 3 },
        drivers: [driver(10, 'T1')],
        helpers: [{ slot: 1, employeeId: 40, name: 'Ann' }],
      }),
    )
    expect(lines).toEqual([
      { kind: 'drivers', label: 'Drivers', assigned: 1, need: 1, short: false },
      { kind: 'helpers', label: 'Helpers', assigned: 1, need: 3, short: true },
      { kind: 'trucks', label: 'Trucks', assigned: 1, need: 1, short: false },
    ])
  })

  it('never calls an unset need short', () => {
    const lines = needLines(
      job(1, {
        needs: { trucks: null, trailers: null, drivers: null, helpers: null },
        helpers: [{ slot: 1, employeeId: 40, name: 'Ann' }],
      }),
    )
    expect(lines).toEqual([
      { kind: 'helpers', label: 'Helpers', assigned: 1, need: null, short: false },
    ])
  })
})

describe('daySummary', () => {
  it('counts the day', () => {
    expect(
      daySummary(
        [
          job(1, {
            drivers: [driver(10)],
            needs: { trucks: null, trailers: null, drivers: 1, helpers: 2 },
          }),
          job(2),
          job(3, { active: false }),
        ],
        [unsaved(9)],
      ),
      // Job 2 needs its one driver and has none, so it is short too.
    ).toEqual({ jobs: 2, unassigned: 1, short: 2, needsNotSet: 1, unsaved: 1, inactive: 1 })
  })
})

describe('poolView', () => {
  const member = (employeeId: number, over: Partial<CrewPoolMember> = {}): CrewPoolMember => ({
    employeeId,
    name: `P${employeeId}`,
    crewClass: null,
    isLocalDriver: false,
    defaultTruck: null,
    defaultTrailer: null,
    cdlClass: null,
    branchId: null,
    lastWorked: null,
    ...over,
  })
  const vehicle = (code: string, kind: PoolVehicle['kind']): PoolVehicle => ({
    id: 1,
    code,
    kind,
    description: null,
    plate: null,
    inUse: false,
    plateExpires: null,
    insuranceExpires: null,
    branchId: null,
  })

  it('leaves out whoever and whatever is on an active job, and groups the rest', () => {
    const view = poolView({
      jobs: [
        job(1, {
          drivers: [driver(10, 'T1', { trailer: { code: 'TR1', description: null } })],
          helpers: [{ slot: 1, employeeId: 40, name: 'Ann' }],
        }),
        // An inactive job doesn't hold anyone.
        job(2, { active: false, drivers: [driver(11, 'T2')] }),
      ],
      crew: [
        member(10, { crewClass: 'D' }),
        member(11, { crewClass: 'D' }),
        member(12, { isLocalDriver: true }),
        member(40, { crewClass: 'H' }),
        member(41, { crewClass: 'L' }),
        member(42),
      ],
      vehicles: [
        vehicle('T1', 'truck'),
        vehicle('T2', 'truck'),
        vehicle('TR1', 'trailer'),
        vehicle('TR2', 'trailer'),
        vehicle('X', 'unclassified'),
      ],
    })
    expect(view.drivers.map((m) => m.employeeId)).toEqual([11, 12])
    expect(view.helpers.map((m) => m.employeeId)).toEqual([41])
    expect(view.unclassified.map((m) => m.employeeId)).toEqual([42])
    expect(view.trucks.map((v) => v.code)).toEqual(['T2'])
    expect(view.trailers.map((v) => v.code)).toEqual(['TR2'])
    expect(view.otherVehicles.map((v) => v.code)).toEqual(['X'])
  })
})

describe('jobWarnings', () => {
  it('raises nothing for a normal day, including empty slots and several jobs per driver', () => {
    const lanes = buildLanes(
      [
        job(1, { drivers: [driver(10, 'T1')], eta: { min: '08:00', max: '09:00' } }),
        job(2, { drivers: [driver(10, 'T1')], eta: { min: '13:00', max: '14:00' } }),
        job(3, { drivers: [] }),
        job(4, { drivers: [driver(11)] }),
      ],
      [],
    )
    expect(jobWarnings(lanes).size).toBe(0)
  })

  it('flags a truck in two lanes', () => {
    const lanes = buildLanes(
      [
        job(1, { drivers: [driver(10, 'T1')], eta: null }),
        job(2, { drivers: [driver(11, 'T1')], eta: null }),
      ],
      [],
    )
    const w = jobWarnings(lanes)
    expect(w.get(1)).toEqual(["Truck T1 is also in Driver 11's lane"])
    expect(w.get(2)).toEqual(["Truck T1 is also in Driver 10's lane"])
  })

  it('flags a person in two lanes, and a driver who is also a helper', () => {
    const lanes = buildLanes(
      [
        job(1, { drivers: [driver(10)], eta: null }),
        job(2, {
          drivers: [driver(11)],
          helpers: [{ slot: 1, employeeId: 10, name: 'Driver 10' }],
          eta: null,
        }),
      ],
      [],
    )
    const w = jobWarnings(lanes)
    // On someone else's job, a driver helping out is "in their own lane" too.
    expect(w.get(2)).toContain('Driver 10 is also in their own lane')
    expect(w.get(2)).toContain('Driver 10 is a driver and a helper today')
    // On their own job, the other lane is named.
    expect(w.get(1)).toContain("Driver 10 is also in Driver 11's lane")
  })

  it('names the Unassigned lane as such', () => {
    const lanes = buildLanes(
      [
        job(1, {
          drivers: [driver(10)],
          helpers: [{ slot: 1, employeeId: 40, name: 'Ann' }],
          eta: null,
        }),
        job(2, { drivers: [], helpers: [{ slot: 1, employeeId: 40, name: 'Ann' }], eta: null }),
      ],
      [],
    )
    expect(jobWarnings(lanes).get(1)).toEqual(['Ann is also in the Unassigned lane'])
  })

  it('flags overlapping arrival windows within one driver lane only', () => {
    const lanes = buildLanes(
      [
        job(1, { drivers: [driver(10)], eta: { min: '08:00', max: '10:00' } }),
        job(2, { drivers: [driver(10)], eta: { min: '09:00', max: '11:00' } }),
        job(3, { drivers: [], eta: { min: '08:00', max: '10:00' } }),
        job(4, { drivers: [], eta: { min: '08:00', max: '10:00' } }),
      ],
      [],
    )
    const w = jobWarnings(lanes)
    expect(w.get(1)).toEqual(['Arrival window overlaps #1002'])
    expect(w.get(2)).toEqual(['Arrival window overlaps #1001'])
    expect(w.has(3)).toBe(false)
  })

  it('takes no vehicle input, so stale legacy plate/insurance dates cannot raise anything', () => {
    // RVS's active trucks show insurance expired in 2022 — noise, not a signal.
    const lanes = buildLanes([job(1, { drivers: [driver(10, 'T1')] })], [])
    expect(jobWarnings.length).toBe(1)
    expect(jobWarnings(lanes).size).toBe(0)
  })
})

describe('formatting', () => {
  it('formats the ETA window', () => {
    expect(formatEta({ eta: { min: '08:00', max: '10:00' } })).toBe('08:00–10:00')
    expect(formatEta({ eta: { min: '08:00', max: '08:00' } })).toBe('08:00')
    expect(formatEta({ eta: { min: '08:00', max: null } })).toBe('08:00')
    expect(formatEta({ eta: null })).toBeNull()
  })

  it('labels why a job is inactive', () => {
    expect(inactiveLabel({ whyNotActive: 'C' })).toBe('Canceled')
    expect(inactiveLabel({ whyNotActive: 'p' })).toBe('Postponed')
    expect(inactiveLabel({ whyNotActive: null })).toBe('Inactive')
  })
})

describe('arrivalBadge', () => {
  it('is null until a driver arrives', () => {
    expect(arrivalBadge(job(1))).toBeNull()
  })

  it('labels the first arrival and lists every arrived token in the tooltip', () => {
    const badge = arrivalBadge(
      job(1, {
        arrivals: [
          { token: 'PACK', at: new Date(2026, 11, 7, 8, 2).toISOString() },
          { token: null, at: new Date(2026, 11, 7, 10, 30).toISOString() },
        ],
      }),
    )
    expect(badge?.label).toMatch(/^Arrived 8:02/)
    expect(badge?.title).toMatch(/^PACK 8:02.* · Job 10:30/)
  })
})
