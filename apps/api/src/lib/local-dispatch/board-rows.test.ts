// Legacy rows → the Local Dispatch board contract. Row shapes copied from the
// executor's output on prod (2026-12-07): padded chars, 1900-01-01 times, 0 = unset.

import { describe, it, expect } from 'vitest'
import { toCrewPool, toLocalJob, toPoolVehicles, toUnsavedJob } from './board-rows'

const jobRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 70001,
  order_num: 500003,
  service_date: '2026-12-07T00:00:00.000Z',
  services: 'PACK LOAD PACK ',
  active: 'Y',
  why_not_active: '',
  is_confirmed: 'Y',
  is_final: 'N',
  eta_minimum: '1900-01-01T08:00:00.000Z',
  eta_maximum: '1900-01-01T10:00:00.000Z',
  service_branch_id: '03 ',
  notes: '',
  date_modified: '2026-12-01T00:00:00.000Z',
  trucks_req: 1,
  trailers_req: 0,
  drivers_req: 1,
  helpers_req: 3,
  driver_id1: 3097,
  driver_desc1: 'Alex Rivera  ',
  truck_code1: '24859',
  truck_desc1: 'Straight Truck',
  trailer_code1: '',
  trailer_desc1: '',
  driver_id2: 0,
  driver_desc2: '',
  truck_code2: null,
  truck_desc2: null,
  trailer_code2: null,
  trailer_desc2: null,
  helper_id1: 4001,
  helper_desc1: 'Sam Ortiz',
  helper_id2: 0,
  helper_desc2: '',
  helper_id3: 4003,
  helper_desc3: 'Jo T',
  EquipmentVendor1: 'PODS',
  EquipmentVendordesc1: 'Pods Inc',
  EquipmentVendor2: '',
  sale_shipper_name: 'DOE, JANE',
  sale_origin_city: 'SPRINGFIELD',
  sale_origin_state: 'NY',
  sale_destination_city: '',
  sale_destination_state: null,
  ...over,
})

describe('toLocalJob', () => {
  it('maps a full row', () => {
    expect(toLocalJob(jobRow())).toEqual({
      id: 70001,
      orderNum: 500003,
      shipperName: 'DOE, JANE',
      services: ['PACK', 'LOAD'],
      active: true,
      whyNotActive: null,
      confirmed: true,
      final: false,
      eta: { min: '08:00', max: '10:00' },
      serviceBranchId: '03',
      origin: { city: 'SPRINGFIELD', state: 'NY' },
      destination: null,
      notes: null,
      needs: { trucks: 1, trailers: null, drivers: 1, helpers: 3 },
      drivers: [
        {
          slot: 1,
          employeeId: 3097,
          name: 'Alex Rivera',
          truck: { code: '24859', description: 'Straight Truck' },
          trailer: null,
        },
      ],
      helpers: [
        { slot: 1, employeeId: 4001, name: 'Sam Ortiz' },
        { slot: 3, employeeId: 4003, name: 'Jo T' },
      ],
      vendors: [{ code: 'PODS', description: 'Pods Inc' }],
      dateModified: '2026-12-01T00:00:00.000Z',
      arrivals: [],
    })
  })

  it('treats 0 needs as "not set", never as a need of zero', () => {
    const job = toLocalJob(jobRow({ trucks_req: 0, helpers_req: 0, drivers_req: null }))
    expect(job.needs).toEqual({ trucks: null, trailers: null, drivers: null, helpers: null })
  })

  it('drops the 00:00 placeholder ETA', () => {
    expect(
      toLocalJob(
        jobRow({
          eta_minimum: '1900-01-01T00:00:00.000Z',
          eta_maximum: '1900-01-01T00:00:00.000Z',
        }),
      ).eta,
    ).toBeNull()
    expect(toLocalJob(jobRow({ eta_maximum: null })).eta).toEqual({ min: '08:00', max: null })
  })

  it('reads an inactive job and its reason; NULL active is active', () => {
    const job = toLocalJob(jobRow({ active: 'N', why_not_active: 'C' }))
    expect(job.active).toBe(false)
    expect(job.whyNotActive).toBe('C')
    expect(toLocalJob(jobRow({ active: null })).active).toBe(true)
  })

  it('keeps the second driver with their own truck and trailer', () => {
    const job = toLocalJob(
      jobRow({
        driver_id2: 3100,
        driver_desc2: 'Chris Moe',
        truck_code2: '24682',
        truck_desc2: 'Van',
        trailer_code2: 'T9',
        trailer_desc2: '',
      }),
    )
    expect(job.drivers[1]).toEqual({
      slot: 2,
      employeeId: 3100,
      name: 'Chris Moe',
      truck: { code: '24682', description: 'Van' },
      trailer: { code: 'T9', description: null },
    })
  })

  it('has no drivers or helpers when every slot is 0', () => {
    const job = toLocalJob(jobRow({ driver_id1: 0, helper_id1: 0, helper_id3: '0' }))
    expect(job.drivers).toEqual([])
    expect(job.helpers).toEqual([])
  })
})

describe('toCrewPool', () => {
  it('names, trims, and de-duplicates by employee', () => {
    const rows = [
      {
        employee_id: 4001,
        employee_first: 'Sam ',
        employee_last: 'Ortiz',
        crew_class: 'h',
        is_local_drv: 'N',
        vehicle: '',
        trailer: null,
        cld_class: '',
        branch_id: '03',
        last_worked: '2026-12-05T00:00:00.000Z',
      },
      { employee_id: 4001, employee_first: 'Dup', employee_last: 'Row' },
      { employee_id: 0, employee_first: 'Placeholder' },
      {
        employee_id: 4002,
        employee_first: '',
        employee_last: '',
        crew_class: '',
        is_local_drv: 'Y',
      },
    ]
    expect(toCrewPool(rows)).toEqual([
      {
        employeeId: 4001,
        name: 'Sam Ortiz',
        crewClass: 'H',
        isLocalDriver: false,
        defaultTruck: null,
        defaultTrailer: null,
        cdlClass: null,
        branchId: '03',
        lastWorked: '2026-12-05',
      },
      {
        employeeId: 4002,
        name: '#4002',
        crewClass: null,
        isLocalDriver: true,
        defaultTruck: null,
        defaultTrailer: null,
        cdlClass: null,
        branchId: null,
        lastWorked: null,
      },
    ])
  })
})

describe('toPoolVehicles', () => {
  it('classifies trucks and trailers, describes, and de-duplicates by code', () => {
    const rows = [
      {
        id: 7,
        rvs_num: '24859 ',
        vehicle_class: '1',
        vehicle_type: 'Straight Truck',
        make: 'Isuzu',
        caryear: '2019',
        plate_num: 'AB123',
        inuse: 'Y',
        exp_date: '2027-03-31T00:00:00.000Z',
        ins_date: null,
        branch_id: '01',
      },
      { id: 8, rvs_num: '24859', vehicle_class: '1' },
      { id: 9, rvs_num: 'T9', vehicle_class: '2', vehicle_type: '', make: null, caryear: '' },
      { id: 10, rvs_num: 'X1', vehicle_class: null },
      { id: 11, rvs_num: '  ', vehicle_class: '1' },
    ]
    expect(toPoolVehicles(rows)).toEqual([
      {
        id: 7,
        code: '24859',
        kind: 'truck',
        description: '2019 Isuzu Straight Truck',
        plate: 'AB123',
        inUse: true,
        plateExpires: '2027-03-31',
        insuranceExpires: null,
        branchId: '01',
      },
      {
        id: 9,
        code: 'T9',
        kind: 'trailer',
        description: null,
        plate: null,
        inUse: false,
        plateExpires: null,
        insuranceExpires: null,
        branchId: null,
      },
      {
        id: 10,
        code: 'X1',
        kind: 'unclassified',
        description: null,
        plate: null,
        inUse: false,
        plateExpires: null,
        insuranceExpires: null,
        branchId: null,
      },
    ])
  })
})

describe('toUnsavedJob', () => {
  it('turns the planned dates that fall on the day into service codes', () => {
    const row = {
      order_num: 500230,
      shipper_name: 'DOE, JANE',
      shipper_city: 'SPRINGFIELD',
      shipper_state: 'NY',
      consignee_city: 'RIVERTON',
      consignee_state: 'OH',
      est_men: 0,
      trucks: 2,
      carton_plan: '2026-12-01T00:00:00.000Z',
      pack_date: '2026-12-07T00:00:00.000Z',
      wrap_date: null,
      load_date: '2026-12-07T00:00:00.000Z',
      auto_load_date: null,
      extra_date: null,
      del_date: '2026-12-12T00:00:00.000Z',
      auto_del_date: null,
    }
    expect(toUnsavedJob(row, '2026-12-07')).toEqual({
      orderNum: 500230,
      shipperName: 'DOE, JANE',
      services: ['PACK', 'LOAD'],
      origin: { city: 'SPRINGFIELD', state: 'NY' },
      destination: { city: 'RIVERTON', state: 'OH' },
      estimatedMen: null,
      estimatedTrucks: 2,
    })
  })
})
