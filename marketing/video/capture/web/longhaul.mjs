// Invented long-haul data shared by the Services, Availability and Planning
// videos, so a driver, order or trip is the same wherever it appears.
export const TODAY = '2027-06-15'
const day = (d) => (d ? `2027-06-${String(d).padStart(2, '0')}T00:00:00.000Z` : null)
export { day }

const STATES = {
  IL: ['Illinois', '2'],
  IN: ['Indiana', '2'],
  OH: ['Ohio', '2'],
  WI: ['Wisconsin', '2'],
  MO: ['Missouri', '2'],
  KY: ['Kentucky', '3'],
  TN: ['Tennessee', '3'],
  GA: ['Georgia', '3'],
  FL: ['Florida', '3'],
  NC: ['North Carolina', '3'],
  TX: ['Texas', '4'],
  OK: ['Oklahoma', '4'],
  CO: ['Colorado', '5'],
  NY: ['New York', '1'],
  PA: ['Pennsylvania', '1'],
}
export const DRIVERS = [
  [71, 'Holloway, Grant'],
  [72, 'Pruitt, Lena'],
  [73, 'Vasquez, Hector'],
  [74, 'Lindgren, Paul'],
  [75, 'Achebe, Tobias'],
  [76, 'Moreau, Celeste'],
  [77, 'Dunleavy, Sean'],
  [78, 'Kimura, Aiko'],
].map(([driver_id, driver_name]) => ({ driver_id, driver_name, agent_code: null }))
const DISPATCHERS = [
  { code: 31, first_name: 'Dana', last_name: 'Reyes' },
  { code: 32, first_name: 'Owen', last_name: 'Park' },
]
export const REFS = {
  drivers: DRIVERS,
  tripStatuses: ['Pending', 'Offered', 'Accepted', 'In-Progress', 'Finalized'].map((status, i) => ({
    status_id: i + 1,
    status,
  })),
  states: Object.entries(STATES).map(([geo_code, [geo_name, zone]], i) => ({
    state_id: i + 1,
    geo_code,
    geo_name,
    zone,
  })),
  zones: [
    ['1', 'North East'],
    ['2', 'Midwest'],
    ['3', 'South East'],
    ['4', 'South Central'],
    ['5', 'Mountain'],
  ].map(([zone_code, zone_description]) => ({ zone_code, zone_description })),
  planners: DISPATCHERS,
  dispatchers: DISPATCHERS,
  filterOptions: {
    moveType: [],
    activityType: ['PACK', 'LOAD', 'DEL'].map((v) => ({ label: v, value: v })),
    office: [
      { label: 'Evanston', value: '01' },
      { label: 'Joliet', value: '02' },
    ],
  },
}

const TYPES = { Pack: ['PACK', 1], Load: ['LOAD', 2], Delivery: ['RDEL', 9] }
/** One order: pack, load and delivery days in June 2027. */
export const order = (order_num, name, from, to, wt, haul, miles, pack, load, del, vip) => {
  const [oc, os] = from.split(', ')
  const [dc, ds] = to.split(', ')
  const act = (type, a, b, city, state) => ({
    activityId: order_num * 10 + TYPES[type][1],
    order_num,
    city,
    state,
    planned_start: day(a),
    planned_end: day(b),
    estimated_date: null,
    actual_date: null,
    is_committed: false,
    is_confirmed: false,
    activityType: {
      code: TYPES[type][0],
      name: type,
      abbreviation: type,
      sequencePriority: TYPES[type][1],
      isCanEditDates: true,
      isHasETA: type === 'Delivery',
    },
  })
  return {
    order_num,
    shipper_name: name,
    avl_reg: `RG-${String(order_num).slice(-4)}`,
    shipper_city: oc,
    shipper_state: os,
    consignee_city: dc,
    consignee_state: ds,
    total_est_wt: wt,
    line_haul: haul,
    mileage: miles,
    vip: vip ? 'Y' : 'N',
    idc_break: 'N',
    type_packing: 'N',
    import_export: 'H',
    shaul: 'Y',
    haul_mode: 'N',
    company: 'Rivergate',
    ba_name: 'Rivergate Moving & Storage',
    driver_name: null,
    pack_date2: day(pack),
    plan_pack: day(pack),
    load_date2: day(load),
    plan_load: day(load),
    del_date2: day(del[0]),
    plan_del: day(del[1]),
    TripMaster_id: null,
    TripStatus_id: 0,
    latest_activity_abbr: null,
    latest_activity_date: null,
    sit_date: null,
    pegasus_shadow: null,
    activities: [
      act('Pack', pack, pack, oc, os),
      act('Load', load, load, oc, os),
      act('Delivery', del[0], del[1], dc, ds),
    ],
    extraActivities: [],
  }
}
export const ORDERS = [
  order(
    261204,
    'Barrett, Colleen',
    'Naperville, IL',
    'Nashville, TN',
    9800,
    6850,
    480,
    17,
    18,
    [22, 23],
  ),
  order(
    261211,
    'Fontaine, Marc',
    'Milwaukee, WI',
    'Denver, CO',
    12600,
    9940,
    1050,
    17,
    18,
    [23, 25],
    true,
  ),
  order(
    261219,
    'Ishikawa, Mei',
    'Indianapolis, IN',
    'Atlanta, GA',
    7400,
    5420,
    530,
    18,
    19,
    [23, 24],
  ),
  order(
    261226,
    'Whitlock, Sara',
    'Columbus, OH',
    'Pittsburgh, PA',
    6100,
    3380,
    185,
    18,
    19,
    [21, 21],
  ),
  order(
    261233,
    'Duarte, Paulo',
    'Louisville, KY',
    'Jacksonville, FL',
    8200,
    7310,
    690,
    19,
    20,
    [25, 26],
  ),
  order(261240, 'Engel, Ruth', 'St. Louis, MO', 'Tulsa, OK', 5300, 3150, 395, 20, 21, [23, 23]),
  order(261248, 'Osei, Kwame', 'Peoria, IL', 'Charlotte, NC', 10900, 8020, 780, 21, 22, [26, 27]),
]
