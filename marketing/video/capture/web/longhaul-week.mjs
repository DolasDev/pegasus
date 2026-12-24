/* global structuredClone */
// Invented data for the Operations video: one job, June 15 to 22, 2027.
// Colleen Barrett's order 261204 is packed Thursday by Joe Tanner's local crew,
// loaded Friday by Grant Holloway on trip 3184, and delivered the next Tuesday.
// Every screen reads from here, so no two screens can disagree.
import * as S from '../story.mjs'
import { day, DRIVERS, order, ORDERS } from './longhaul.mjs'

export const JOB = 261204
export const TRIP = 3184
const iso = (d) => `2027-06-${String(d).padStart(2, '0')}`
const split = (place) => place.split(', ')

// ── Driver availability ─────────────────────────────────────────────────────
const MORE = [
  [79, 'Okonkwo, Daniel'],
  [80, 'Sorensen, Erik'],
  [81, 'Baptiste, Rene'],
  [82, 'Whitaker, June'],
  [83, 'Castillo, Ramon'],
  [84, 'Novak, Peter'],
].map(([driver_id, driver_name]) => ({ driver_id, driver_name }))
const PEOPLE = [...DRIVERS, ...MORE]
/** id, deliveries left ([day, place, confirmed]), equipment, rating, home, notes */
const ready = (id, stops, equipment, rating, home, notes = null) => {
  const shipments = stops.map(([d, place, ok], n) => ({
    orderNum: 261000 + (id - 70) * 10 + n,
    activityId: id * 10 + n,
    plannedStart: iso(d),
    plannedEnd: iso(d),
    estimatedDate: ok ? iso(d) : null,
    actualDate: null,
    isCommitted: Boolean(ok),
    isConfirmed: Boolean(ok),
    city: split(place)[0],
    state: split(place)[1],
  }))
  return {
    driverId: id,
    driverName: PEOPLE.find((p) => p.driver_id === id).driver_name,
    agentCode: null,
    currentTripId: 3090 + id,
    currentTripTitle: null,
    estimatedAvailableDate: null,
    estimatedAvailableLocation: null,
    confirmedAvailableDate: null,
    confirmedAvailableLocation: null,
    confirmedNotes: notes,
    canada: false,
    california: false,
    rating,
    equipment,
    homeCity: split(home)[0],
    homeState: split(home)[1],
    wgs: null,
    isLocal: false,
    isLongDistance: true,
    isShorthaul: false,
    deliveries: shipments,
    shipments,
  }
}
const TT = 'Tractor Trailer'
const ST = 'Straight Truck'
export const availability = [
  ready(72, [[15, 'Memphis, TN', true]], TT, 4.5, 'Peoria, IL'),
  ready(71, [[16, 'Dayton, OH', true]], TT, 4.8, 'Joliet, IL', 'Wants southeast'),
  ready(79, [[16, 'Columbia, MO', true]], TT, 4.7, 'St. Louis, MO'),
  ready(
    74,
    [
      [16, 'Toledo, OH', true],
      [17, 'Fort Wayne, IN', true],
    ],
    TT,
    4.9,
    'Aurora, IL',
  ),
  ready(80, [[17, 'Springfield, IL', true]], ST, 4.6, 'Madison, WI', 'Home by the 24th'),
  ready(82, [[17, 'Charlotte, NC', true]], TT, 4.8, 'Lexington, KY'),
  ready(75, [[18, 'Milwaukee, WI', true]], ST, 4.5, 'Racine, WI'),
  ready(
    81,
    [
      [16, 'Akron, OH', true],
      [18, 'Cincinnati, OH', true],
    ],
    TT,
    4.7,
    'Gary, IN',
  ),
  ready(73, [[19, 'Tulsa, OK']], TT, 4.6, 'Gary, IN'),
  ready(83, [[20, 'San Antonio, TX']], TT, 4.6, 'Dallas, TX'),
  ready(77, [[22, 'Albany, NY']], ST, 4.6, 'Akron, OH'),
  ready(
    76,
    [
      [20, 'Denver, CO'],
      [23, 'Fort Collins, CO'],
    ],
    TT,
    4.7,
    'Elgin, IL',
  ),
  ready(84, [[24, 'Buffalo, NY']], ST, 4.5, 'Toledo, OH'),
  ready(78, [[26, 'Tampa, FL']], TT, 4.6, 'Dayton, OH'),
]

// ── Trip planning ───────────────────────────────────────────────────────────
const PICKED = [JOB, 261219, 261233]
/** On the trip these three are a load and a delivery; local crews pack them. */
const onTrip = (o) =>
  PICKED.includes(o.order_num)
    ? { ...o, activities: o.activities.filter((a) => a.activityType.name !== 'Pack') }
    : o
export const shipments = [
  ...ORDERS,
  order(
    261207,
    'Marchetti, Lou',
    'Rockford, IL',
    'Tampa, FL',
    13900,
    11240,
    1230,
    17,
    18,
    [24, 25],
  ),
  order(261215, 'Yoder, Hannah', 'Dayton, OH', 'Raleigh, NC', 6700, 4890, 470, 18, 19, [22, 23]),
  order(
    261222,
    'Bianchi, Tess',
    'Green Bay, WI',
    'Orlando, FL',
    11800,
    10450,
    1310,
    18,
    19,
    [25, 26],
    true,
  ),
  order(
    261236,
    'Pacheco, Luis',
    'Springfield, IL',
    'Savannah, GA',
    9100,
    7020,
    850,
    21,
    22,
    [26, 28],
  ),
  order(
    261241,
    'Trent, Olive',
    'Kansas City, MO',
    'Knoxville, TN',
    7800,
    5960,
    730,
    21,
    22,
    [25, 25],
  ),
  order(261252, 'Ferris, Alan', 'Toledo, OH', 'Macon, GA', 8600, 6480, 720, 22, 23, [28, 29]),
]
  .map(onTrip)
  .sort((a, b) => a.load_date2.localeCompare(b.load_date2) || a.order_num - b.order_num)
export const picked = PICKED.map((n) => shipments.find((o) => o.order_num === n))
const sum = (k) => picked.reduce((n, o) => n + o[k], 0)
const DANA = { code: 31, first_name: 'Dana', last_name: 'Reyes' }
export const trip = {
  id: TRIP,
  trip_title: 'Midwest to Southeast',
  driver_id: 71,
  driver_name: DRIVERS[0].driver_name,
  driver: DRIVERS[0],
  planner: DANA,
  dispatcher: DANA,
  status: { id: 1, status_id: 1, status: 'Pending' },
  status_id: 1,
  notes: [],
  total_estimated_lbs: sum('total_est_wt'),
  total_actual_lbs: null,
  total_estimated_linehaul_usd: sum('line_haul'),
  shipments: picked,
  activities: picked.flatMap((o) =>
    o.activities.map((a) => ({
      ...a,
      TripMaster_id: TRIP,
      shipment: { ...o, activities: undefined },
    })),
  ),
}

// ── Services, with local jobs included ──────────────────────────────────────
let id = 0
const line = (d, type, order_num, who, shipper_name, from, to, wt, over = {}) => {
  const [oc, os] = split(from)
  const [dc, ds] = split(to)
  const atEnd = type === 'Delivery'
  return {
    id: ++id,
    row_key: `row:${id}`,
    source: 'longhaul',
    order_num,
    TripMaster_id: null,
    ActivityType_code: type.toUpperCase(),
    estimated_date: null,
    scheduled_date: day(d),
    actual_date: null,
    status: 'Scheduled',
    street: null,
    city: atEnd ? dc : oc,
    state: atEnd ? ds : os,
    activity_type_name: type,
    activity_type_abbreviation: type,
    driver_name: who,
    shipper_name,
    origin_city: oc,
    origin_state: os,
    destination_city: dc,
    destination_state: ds,
    haul_mode: 'N',
    dispatcher_last_name: 'Reyes',
    total_est_wt: wt,
    driver_arrived_at: null,
    ...over,
  }
}
const LOCAL = { source: 'local', TripMaster_id: null }
const on = (n, over) => ({ TripMaster_id: n, ...over })
const PARK = { dispatcher_last_name: 'Park' }
const barrett = ['Barrett, Colleen', 'Naperville, IL', 'Nashville, TN', 9800]
const nowak = ['Nowak, Irena', 'Madison, WI', 'Tulsa, OK', 9400]
export const services = [
  line(
    15,
    'Load',
    261188,
    'Holloway, Grant',
    'Sutter, Amy',
    'Rockford, IL',
    'Dayton, OH',
    7200,
    on(3161, {
      actual_date: day(15),
      status: 'Complete',
      driver_arrived_at: '2027-06-15T13:10:00Z',
    }),
  ),
  line(
    15,
    'Delivery',
    261179,
    'Pruitt, Lena',
    'Kaplan, Joel',
    'Chicago, IL',
    'Memphis, TN',
    8900,
    on(3162, { status: 'Confirmed', driver_arrived_at: '2027-06-15T14:42:00Z' }),
  ),
  line(
    16,
    'Delivery',
    261188,
    'Holloway, Grant',
    'Sutter, Amy',
    'Rockford, IL',
    'Dayton, OH',
    7200,
    on(3161, { status: 'Confirmed' }),
  ),
  line(16, 'Pack', 261196, 'Marcus Webb', ...nowak, { ...LOCAL, ...PARK }),
  line(17, 'Load', 261196, 'Vasquez, Hector', ...nowak, on(3163, PARK)),
  line(
    17,
    'Delivery',
    261183,
    'Lindgren, Paul',
    'Hollis, Greta',
    'Joliet, IL',
    'Fort Wayne, IN',
    6800,
    on(3164, { status: 'Confirmed' }),
  ),
  line(17, 'Pack', JOB, 'Joe Tanner', ...barrett, { ...LOCAL, status: 'Confirmed' }),
  line(18, 'Load', JOB, 'Holloway, Grant', ...barrett, on(TRIP)),
  line(
    18,
    'Delivery',
    261185,
    'Achebe, Tobias',
    'Quinn, Stella',
    'Peoria, IL',
    'Milwaukee, WI',
    5900,
    on(3165, PARK),
  ),
  line(
    19,
    'Load',
    261219,
    'Holloway, Grant',
    'Ishikawa, Mei',
    'Indianapolis, IN',
    'Atlanta, GA',
    7400,
    on(TRIP),
  ),
  line(19, 'Delivery', 261196, 'Vasquez, Hector', ...nowak, on(3163, PARK)),
  line(
    20,
    'Load',
    261233,
    'Holloway, Grant',
    'Duarte, Paulo',
    'Louisville, KY',
    'Jacksonville, FL',
    8200,
    on(TRIP),
  ),
  line(22, 'Delivery', JOB, 'Holloway, Grant', ...barrett, on(TRIP)),
]
/** The Barrett order as the office and the driver's phone read it. */
export const detail = {
  ...shipments.find((o) => o.order_num === JOB),
  TripMaster_id: TRIP,
  driver_name: 'Holloway, Grant',
  move_desc: 'Interstate household goods',
  status_status: 'Booked',
  coordinator: 'Owen Park',
  shipper_add1: '218 Prairie Ct',
  shipper_zip: '60540',
  consignee_name1: '904 Belmont Ln',
  consignee_zip: '37212',
  origin_address1: '218 Prairie Ct',
  origin_address2: null,
  origin_zip: '60540',
  destination_address1: '904 Belmont Ln',
  destination_address2: null,
  destination_zip: '37212',
  survey_date: day(2),
  booker_name: S.TENANT,
  haul_name: S.TENANT,
  last_name: 'Reyes',
  disp_instructions: 'Use the rear drive. Crew meets you at 8 am.',
  survey_remarks: 'Piano in the front room. Two crated mirrors.',
}

// ── Labor crews near Nashville ──────────────────────────────────────────────
const crew = (area, last4, name, areas, mine, company, all, miles, packerCount) => ({
  phone: `+1${area}555${last4}`,
  phoneDisplay: `(${area}) 555-${last4}`,
  name,
  displayName: name,
  nickname: null,
  companyNickname: null,
  email: null,
  serviceAreas: areas.map((s) => ({
    id: s,
    city: split(s)[0],
    region: split(s)[1],
    country: 'US',
    geocoded: true,
  })),
  packerCount,
  myRating: mine ? { stars: mine, comment: null, updatedAt: '2027-05-02T00:00:00Z' } : null,
  companyAverageRating: { average: company[0], count: company[1] },
  averageRating: { average: all[0], count: all[1] },
  addedAt: '2027-01-11T00:00:00Z',
  inMyList: false,
  inCompanyList: true,
  canRemoveFromCompany: false,
  distanceMiles: miles,
})
export const nearest = [
  crew(
    '615',
    '0142',
    'Cumberland Packers',
    ['Nashville, TN', 'Hendersonville, TN'],
    5,
    [4.8, 12],
    [4.7, 36],
    3,
    6,
  ),
  crew(
    '615',
    '0156',
    'Harpeth Moving Help',
    ['Franklin, TN', 'Nashville, TN'],
    null,
    [4.3, 6],
    [4.4, 18],
    18,
    4,
  ),
  crew('615', '0163', 'Stones River Labor', ['Murfreesboro, TN'], 4, [4.5, 8], [4.4, 23], 32, 5),
  crew('931', '0119', 'Red River Crew', ['Clarksville, TN'], null, [4.2, 5], [4.3, 14], 40, 3),
  crew(
    '270',
    '0127',
    'Barren River Packers',
    ['Bowling Green, KY'],
    null,
    [4.6, 7],
    [4.5, 20],
    59,
    4,
  ),
  crew('423', '0133', 'Scenic City Labor', ['Chattanooga, TN'], 4, [4.4, 9], [4.5, 31], 113, 6),
  crew(
    '502',
    '0148',
    'Derby City Loaders',
    ['Louisville, KY', 'Jeffersonville, IN'],
    null,
    [4.7, 11],
    [4.6, 44],
    154,
    7,
  ),
  crew(
    '865',
    '0171',
    'Marble City Movers Aid',
    ['Knoxville, TN'],
    null,
    [4.1, 4],
    [4.2, 12],
    160,
    3,
  ),
  crew('901', '0184', 'Bluff City Packers', ['Memphis, TN'], null, [4.6, 9], [4.4, 41], 197, 5),
  crew(
    '404',
    '0195',
    'Peachtree Labor',
    ['Atlanta, GA', 'Marietta, GA'],
    5,
    [4.7, 15],
    [4.6, 63],
    214,
    8,
  ),
]

// ── Local dispatch, Thursday June 17 ────────────────────────────────────────
export const THURSDAY = '2027-06-17'
const ARRIVED = '2027-06-17T08:04:00-05:00'
const JOE = [S.DRIVER.employeeId, S.DRIVER.name, 'T-14']
const MARCUS = [418, 'Marcus Webb', 'T-09']
const TINA = [425, 'Tina Kowalski', 'T-22']
const RAY = [431, 'Ray Dominguez', 'T-05']
/** `need` helpers; fewer names than that makes the job short. */
const local = (
  n,
  orderNum,
  shipperName,
  services,
  eta,
  from,
  to,
  who,
  need,
  helpers,
  confirmed = true,
) => {
  const place = (p) => ({ city: split(p)[0], state: split(p)[1] })
  return {
    ...structuredClone(S.board(false).jobs[1]),
    id: n,
    orderNum,
    shipperName,
    services,
    confirmed,
    eta: { min: eta[0], max: eta[1] },
    origin: place(from),
    destination: place(to),
    needs: { trucks: 1, trailers: null, drivers: 1, helpers: need },
    drivers: who
      ? [
          {
            slot: 1,
            employeeId: who[0],
            name: who[1],
            truck: { code: who[2], description: '26 ft Straight Truck' },
            trailer: null,
          },
        ]
      : [],
    helpers: helpers.map((name, i) => ({ slot: i + 1, employeeId: n * 10 + 600 + i, name })),
    arrivals: [],
  }
}
const jobs = [
  local(
    21,
    261227,
    'Brandt, Olivia',
    ['PACK'],
    ['10:00', '12:00'],
    'Evanston, IL',
    'Glenview, IL',
    null,
    1,
    [],
    false,
  ),
  local(
    22,
    261230,
    'Castellano, Vic',
    ['LOAD'],
    ['13:00', '15:00'],
    'Oak Lawn, IL',
    'Skokie, IL',
    null,
    2,
    [],
    false,
  ),
  local(
    1,
    JOB,
    'Barrett, Colleen',
    ['PACK'],
    ['08:00', '09:00'],
    'Naperville, IL',
    'Nashville, TN',
    JOE,
    2,
    ['M. Ortiz', 'S. Bell'],
    false,
  ),
  local(
    2,
    261209,
    'Whitfield, Dean',
    ['PACK'],
    ['13:00', '14:00'],
    'Lisle, IL',
    'Aurora, IL',
    JOE,
    1,
    ['M. Ortiz'],
  ),
  local(
    3,
    261213,
    'Okafor, Nneka',
    ['RDEL'],
    ['15:30', '17:00'],
    'Aurora, IL',
    'Wheaton, IL',
    JOE,
    2,
    ['M. Ortiz', 'S. Bell'],
  ),
  local(
    4,
    261221,
    'Lindqvist, Erik',
    ['PACK', 'LOAD'],
    ['08:00', '10:00'],
    'Wilmette, IL',
    'Joliet, IL',
    MARCUS,
    2,
    ['L. Tran'],
    false,
  ),
  local(
    5,
    261224,
    'Haddad, Samir',
    ['RDEL'],
    ['13:00', '15:00'],
    'Elgin, IL',
    'Cicero, IL',
    MARCUS,
    1,
    ['L. Tran'],
  ),
  local(
    6,
    261216,
    'Prescott, Gail',
    ['LOAD'],
    ['09:00', '11:00'],
    'Berwyn, IL',
    'Lombard, IL',
    TINA,
    2,
    ['R. Costa', 'J. Moss'],
  ),
  local(
    7,
    261228,
    'Nakamura, Ken',
    ['PACK'],
    ['13:00', '16:00'],
    'Lombard, IL',
    'Evanston, IL',
    TINA,
    1,
    ['R. Costa'],
  ),
  local(
    8,
    261218,
    'Delgado, Ines',
    ['LOAD'],
    ['08:30', '10:00'],
    'Schaumburg, IL',
    'Palatine, IL',
    RAY,
    2,
    ['K. Doyle', 'B. Singh'],
  ),
  local(
    9,
    261225,
    'Rourke, Tim',
    ['RDEL'],
    ['14:00', '16:00'],
    'Palatine, IL',
    'Des Plaines, IL',
    RAY,
    1,
    ['K. Doyle'],
  ),
]
jobs.find((j) => j.orderNum === JOB).arrivals = [
  { token: 'PACK', at: new Date(ARRIVED).toISOString() },
]
export const board = { ...S.board(false), date: THURSDAY, jobs }

// ── The two drivers' phones ─────────────────────────────────────────────────
const act = (d, over) => ({
  ...S.itinerary(false)[1],
  day: iso(d),
  plannedStart: iso(d),
  plannedEnd: iso(d),
  ...over,
})
const at = (street, city, state, zip) => ({ street, unit: null, city, state, zip })
const win = (start, end) => ({ start, end, tz: null })
/** Joe's Thursday: the same three jobs as his column on the board. */
export const joesDay = [
  act(17, {
    key: 'local-job-token:1',
    source: { kind: 'local-job-token', jobId: 1, token: 'PACK' },
    orderNum: JOB,
    shipperName: 'Barrett, Colleen',
    place: at('218 Prairie Ct', 'Naperville', 'IL', '60540'),
    arrivalWindow: win('08:00', '09:00'),
    confirmed: false,
    sequence: 1,
    assertion: {
      eta: null,
      done: null,
      arrived: { day: THURSDAY, at: ARRIVED },
      assertedAt: ARRIVED,
      byUserId: S.DRIVER.userId,
    },
  }),
  act(17, {
    key: 'local-job-token:2',
    orderNum: 261209,
    shipperName: 'Whitfield, Dean',
    place: at('31 Yackley Ave', 'Lisle', 'IL', '60532'),
    arrivalWindow: win('13:00', '14:00'),
    sequence: 2,
  }),
  act(17, {
    key: 'local-job-token:3',
    source: { kind: 'local-job-token', jobId: 3, token: 'RDEL' },
    orderNum: 261213,
    shipperName: 'Okafor, Nneka',
    actCode: 'RDEL',
    actName: 'Delivery',
    side: 'destination',
    place: at('1502 Main St', 'Wheaton', 'IL', '60187'),
    arrivalWindow: win('15:30', '17:00'),
    sequence: 3,
  }),
]
export const GRANT = { userId: 'u-grant', name: 'Grant Holloway' }
const haul = (d, activityId, orderNum, shipperName, place) =>
  act(d, {
    key: `longhaul-activity:${activityId}`,
    source: { kind: 'longhaul-activity', activityId },
    orderNum,
    shipperName,
    actCode: 'RDEL',
    actName: 'Delivery',
    side: 'destination',
    place,
    arrivalWindow: win('08:00', '10:00'),
    tripId: TRIP,
    tripStatus: 'In-Progress',
    drivers: { longhaul: [71], local: [] },
  })
export const grantsWeek = [
  haul(22, 2612049, JOB, 'Barrett, Colleen', at('904 Belmont Ln', 'Nashville', 'TN', '37212')),
  haul(23, 2612199, 261219, 'Ishikawa, Mei', at('66 Peach Orchard Rd', 'Atlanta', 'GA', '30309')),
  haul(
    25,
    2612339,
    261233,
    'Duarte, Paulo',
    at('1218 Marsh Hen Dr', 'Jacksonville', 'FL', '32218'),
  ),
]

// ── Messages, Tuesday June 22 ───────────────────────────────────────────────
export const TUESDAY = '2027-06-22T07:52:00-05:00'
export const CODE = /the code is 4417/
const OWEN = { userId: 'u-4', name: 'Owen Park' }
export const chat = [
  [GRANT, '2027-06-18T14:20', 'Barrett is loaded. Heading to Indianapolis next.'],
  [
    S.OFFICE,
    '2027-06-18T14:26',
    'Great. Cumberland Packers will meet you in Nashville Tuesday at 8.',
  ],
  [GRANT, '2027-06-22T07:41', 'Morning. I am at the Barrett place and the gate is locked.'],
  [OWEN, '2027-06-22T07:44', 'Colleen says the code is 4417. Use the rear drive.'],
  [GRANT, '2027-06-22T07:46', 'That worked, thanks. Crew just pulled in.'],
].map(([who, when, body], i) => ({
  id: `w-${i}`,
  clientMessageId: `w-client-${i}`,
  body,
  author: { id: who.userId, name: who.name },
  mentionedUserIds: [],
  createdAt: new Date(`${when}:00-05:00`).toISOString(),
  deletedAt: null,
}))
const thread = (orderNum, shipperName, origin, destination, who, preview, hm, unread = 0) => ({
  summary: {
    orderNum,
    shipperName: shipperName.toUpperCase(),
    origin,
    destination,
    packDate: null,
    loadDate: '2027-06-18',
    deliveryDate: '2027-06-22',
  },
  entry: {
    room: {
      id: `room-${orderNum}`,
      entityType: 'shipment',
      entityId: String(orderNum),
      lastMessageAt: new Date(`2027-06-22T${hm}:00-05:00`).toISOString(),
    },
    lastMessage: {
      id: `l-${orderNum}`,
      authorName: who,
      preview,
      createdAt: new Date(`2027-06-22T${hm}:00-05:00`).toISOString(),
    },
    unreadCount: unread,
    unreadMentionCount: 0,
    following: true,
    muted: false,
  },
})
export const threads = [
  thread(
    JOB,
    'Barrett, Colleen',
    'Naperville, IL',
    'Nashville, TN',
    GRANT.name,
    chat.at(-1).body,
    '07:46',
  ),
  thread(
    261246,
    'Whitlock, Sara',
    'Columbus, OH',
    'Pittsburgh, PA',
    'Tina Kowalski',
    'Do they need wardrobe boxes?',
    '07:38',
    1,
  ),
  thread(
    261211,
    'Fontaine, Marc',
    'Milwaukee, WI',
    'Denver, CO',
    'Celeste Moreau',
    'Two hours out from Denver.',
    '07:30',
    2,
  ),
  thread(
    261215,
    'Yoder, Hannah',
    'Dayton, OH',
    'Raleigh, NC',
    'Paul Lindgren',
    'Delivery is confirmed for today.',
    '07:21',
  ),
  thread(
    261253,
    'Lindqvist, Erik',
    'Wilmette, IL',
    'Joliet, IL',
    'Marcus Webb',
    'Second truck is loaded.',
    '07:15',
  ),
  thread(
    261240,
    'Engel, Ruth',
    'St. Louis, MO',
    'Tulsa, OK',
    'Owen Park',
    'Customer moved it to Wednesday.',
    '07:02',
  ),
  thread(
    261258,
    'Nakamura, Ken',
    'Lombard, IL',
    'Evanston, IL',
    'Tina Kowalski',
    'Piano board is on the truck.',
    '06:48',
  ),
  thread(
    261233,
    'Duarte, Paulo',
    'Louisville, KY',
    'Jacksonville, FL',
    GRANT.name,
    'On track for Friday.',
    '06:31',
  ),
]
