// The invented company in the video. Every name, address, phone number and order
// on screen comes from this file: review it to audit what ships. The phone and
// the office screens read the SAME job, so they cannot disagree on screen.
export const DAY = '2027-06-15' // a Tuesday
export const TZ = 'America/Chicago'
const at = (hm) => `${DAY}T${hm}:00-05:00`
export const NOW_BEFORE = at('07:52')
export const NOW_ARRIVED = at('08:04')
export const NOW_CHAT = at('08:31')
export const ORDER = 261140
export const DRIVER = { userId: 'u-driver', name: 'Joe Tanner', employeeId: 412 }
export const OFFICE = { userId: 'u-office', name: 'Dana Reyes' }
export const TENANT = 'Rivergate Moving & Storage'

const place = (street, unit, city, state, zip) => ({ street, unit, city, state, zip })
const item = (n, over) => ({
  key: `local-job-token:${n}`,
  source: { kind: 'local-job-token', jobId: n, token: over.actCode },
  known: true,
  kind: 'act',
  side: 'origin',
  placeNote: null,
  day: DAY,
  plannedStart: DAY,
  plannedEnd: DAY,
  estimated: null,
  actual: null,
  committed: true,
  confirmed: true,
  sequence: n,
  tripId: null,
  tripStatus: null,
  drivers: { longhaul: [], local: [DRIVER.employeeId] },
  assertion: null,
  ...over,
})
const win = (start, end) => ({ start, end, tz: null })
export const itinerary = (arrived) => [
  item(1, {
    orderNum: ORDER,
    shipperName: 'Alvarez, Rosa',
    actCode: 'LOAD',
    actName: 'Load',
    place: place('1420 Maple Grove Ave', 'Unit 3B', 'Evanston', 'IL', '60201'),
    arrivalWindow: win('08:00', '09:00'),
    confirmed: false,
    assertion: arrived
      ? {
          eta: null,
          done: null,
          arrived: { day: DAY, at: NOW_ARRIVED },
          assertedAt: NOW_ARRIVED,
          byUserId: DRIVER.userId,
        }
      : null,
  }),
  item(2, {
    orderNum: 261152,
    shipperName: 'Whitfield, Dean',
    actCode: 'PACK',
    actName: 'Pack',
    place: place('308 Larkspur Ln', null, 'Skokie', 'IL', '60076'),
    arrivalWindow: win('12:00', '14:00'),
  }),
  item(3, {
    orderNum: 261098,
    shipperName: 'Okafor, Nneka',
    actCode: 'RDEL',
    actName: 'Delivery',
    side: 'destination',
    place: place('77 Harbor View Dr', 'Apt 1204', 'Chicago', 'IL', '60611'),
    arrivalWindow: win('15:00', '17:00'),
  }),
]

export const shipment = {
  order_num: ORDER,
  shipper_name: 'Alvarez, Rosa',
  ba_name: TENANT,
  booker_name: TENANT,
  driver_name: DRIVER.name,
  move_desc: 'Local household goods',
  TripMaster_id: null,
  status_status: 'Booked',
  shipper_city: 'Evanston',
  shipper_state: 'IL',
  consignee_city: 'Oak Park',
  consignee_state: 'IL',
  origin_address1: '1420 Maple Grove Ave',
  origin_address2: 'Unit 3B',
  origin_zip: '60201',
  destination_address1: '642 Linden St',
  destination_address2: null,
  destination_zip: '60302',
  pack_date2: `${DAY}T00:00:00.000Z`,
  plan_pack: `${DAY}T00:00:00.000Z`,
  pack_actual: null,
  load_date2: `${DAY}T00:00:00.000Z`,
  plan_load: `${DAY}T00:00:00.000Z`,
  load_actual: null,
  sit_date: null,
  del_date2: '2027-06-16T00:00:00.000Z',
  plan_del: '2027-06-16T00:00:00.000Z',
  del_actual: null,
  total_est_wt: 6200,
  pegasus_shadow: null,
  disp_instructions: 'Gate code 4417. Elevator booked 8 to 11 am. Park on the north side.',
  survey_remarks: 'Upright piano in the living room. Two crated mirrors. Garage items stay.',
}

const MSGS = [
  [
    OFFICE,
    '08:22',
    'Morning Joe. Customer says the storage cage in the basement goes too. Room on the truck?',
  ],
  [DRIVER, '08:26', 'Yes, plenty of room. What number is the cage?'],
  [OFFICE, '08:28', 'Cage 12. Rosa has the key.'],
  [DRIVER, '08:30', 'Got it. We will load it last.'],
]
export const messages = (count, list = MSGS) =>
  list.slice(0, count).map(([who, hm, body], i) => ({
    id: `m-00${i + 1}`,
    clientMessageId: `story-msg-00${i + 1}`,
    body,
    author: { id: who.userId, name: who.name },
    mentionedUserIds: [],
    createdAt: new Date(at(hm)).toISOString(),
    deletedAt: null,
  }))
export const summaries = [
  {
    orderNum: ORDER,
    shipperName: 'ALVAREZ, ROSA',
    origin: 'Evanston, IL',
    destination: 'Oak Park, IL',
    packDate: null,
    loadDate: DAY,
    deliveryDate: '2027-06-16',
  },
]

const job = (n, orderNum, shipperName, services, eta, from, to, driver, truck, helpers) => ({
  id: n,
  orderNum,
  shipperName,
  services,
  active: true,
  whyNotActive: null,
  confirmed: true,
  final: false,
  eta: { min: eta[0], max: eta[1] },
  serviceBranchId: '01',
  origin: { city: from, state: 'IL' },
  destination: { city: to, state: 'IL' },
  notes: null,
  needs: { trucks: 1, trailers: null, drivers: 1, helpers: helpers.length },
  drivers: [
    {
      slot: 1,
      employeeId: driver[0],
      name: driver[1],
      truck: { code: truck, description: '26 ft Straight Truck' },
      trailer: null,
    },
  ],
  helpers: helpers.map((h, i) => ({ slot: i + 1, employeeId: n * 10 + 600 + i, name: h })),
  vendors: [],
  dateModified: null,
  arrivals: [],
})
const JOE = [DRIVER.employeeId, DRIVER.name]
export const board = (arrived) => {
  const jobs = [
    job(
      1,
      ORDER,
      'Alvarez, Rosa',
      ['LOAD'],
      ['08:00', '09:00'],
      'Evanston',
      'Oak Park',
      JOE,
      'T-14',
      ['M. Ortiz', 'S. Bell'],
    ),
    job(
      2,
      261152,
      'Whitfield, Dean',
      ['PACK'],
      ['12:00', '14:00'],
      'Skokie',
      'Naperville',
      JOE,
      'T-14',
      ['M. Ortiz'],
    ),
    job(
      3,
      261098,
      'Okafor, Nneka',
      ['RDEL'],
      ['15:00', '17:00'],
      'Aurora',
      'Chicago',
      JOE,
      'T-14',
      ['M. Ortiz', 'S. Bell'],
    ),
    job(
      4,
      261131,
      'Lindqvist, Erik',
      ['PACK', 'LOAD'],
      ['08:00', '10:00'],
      'Wilmette',
      'Joliet',
      [418, 'Marcus Webb'],
      'T-09',
      ['L. Tran', 'P. Dunn'],
    ),
    job(
      5,
      261147,
      'Haddad, Samir',
      ['RDEL'],
      ['13:00', '15:00'],
      'Elgin',
      'Cicero',
      [418, 'Marcus Webb'],
      'T-09',
      ['L. Tran'],
    ),
    job(
      6,
      261126,
      'Prescott, Gail',
      ['LOAD'],
      ['09:00', '11:00'],
      'Berwyn',
      'Wheaton',
      [425, 'Tina Kowalski'],
      'T-22',
      ['R. Costa', 'J. Moss'],
    ),
    job(
      7,
      261160,
      'Nakamura, Ken',
      ['PACK'],
      ['13:00', '16:00'],
      'Lombard',
      'Evanston',
      [425, 'Tina Kowalski'],
      'T-22',
      ['R. Costa'],
    ),
  ]
  jobs[0].confirmed = false // same on the phone; keeps the name on one line beside the Arrived badge
  if (arrived) jobs[0].arrivals = [{ token: 'LOAD', at: new Date(NOW_ARRIVED).toISOString() }]
  const crew = [
    ['A. Fields', 'D'],
    ['C. Romano', 'D'],
    ['B. Singh', 'H'],
    ['T. Nguyen', 'H'],
    ['K. Doyle', 'H'],
  ].map(([name, c], i) => ({
    employeeId: 900 + i,
    name,
    crewClass: c,
    isLocalDriver: c === 'D',
    defaultTruck: null,
    defaultTrailer: null,
    cdlClass: null,
    branchId: '01',
    lastWorked: '2027-06-14',
  }))
  const vehicles = [
    ['T-03', 'truck', '26 ft Straight Truck'],
    ['T-17', 'truck', '24 ft Straight Truck'],
    ['V-41', 'trailer', '53 ft Van'],
  ].map(([code, kind, description], i) => ({
    id: i + 1,
    code,
    kind,
    description,
    plate: null,
    inUse: false,
    plateExpires: null,
    insuranceExpires: null,
    branchId: '01',
  }))
  return { date: DAY, branchId: null, jobs, crew, vehicles, meta: { truncated: false } }
}
