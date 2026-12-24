// Films the Services board video, plus one driver's week.
import { film, shoot } from '../lib.mjs'
import * as S from '../story.mjs'
import { day, ORDERS } from './longhaul.mjs'
import { office } from './office.mjs'

const NOW = '2027-06-15T11:20:00-05:00'
let id = 0
const row = (d, type, order_num, city, driver_name, shipper_name, origin, dest, wt, over = {}) => {
  const [c, st] = city.split(', ')
  const [oc, os] = origin.split(', ')
  const [dc, ds] = dest.split(', ')
  return {
    id: ++id,
    order_num,
    TripMaster_id: null,
    ActivityType_code: type.toUpperCase(),
    estimated_date: null,
    scheduled_date: day(d),
    actual_date: null,
    status: 'Scheduled',
    street: null,
    city: c,
    state: st,
    activity_type_name: type,
    activity_type_abbreviation: type,
    driver_name,
    shipper_name,
    origin_city: oc,
    origin_state: os,
    destination_city: dc,
    destination_state: ds,
    haul_mode: 'N',
    dispatcher_last_name: 'Reyes',
    total_est_wt: wt,
    ...over,
  }
}
const done = (d) => ({ actual_date: day(d), status: 'Complete' })
const rows = [
  row(
    15,
    'Load',
    261188,
    'Rockford, IL',
    'Holloway, Grant',
    'Sutter, Amy',
    'Rockford, IL',
    'Dayton, OH',
    7200,
    { ...done(15), driver_arrived_at: '2027-06-15T13:10:00Z' },
  ),
  row(
    15,
    'Delivery',
    261179,
    'Memphis, TN',
    'Pruitt, Lena',
    'Kaplan, Joel',
    'Chicago, IL',
    'Memphis, TN',
    8900,
    { driver_arrived_at: '2027-06-15T14:42:00Z', status: 'Confirmed' },
  ),
  row(
    16,
    'Pack',
    261196,
    'Madison, WI',
    'Vasquez, Hector',
    'Nowak, Irena',
    'Madison, WI',
    'Tulsa, OK',
    9400,
    { dispatcher_last_name: 'Park' },
  ),
  row(
    16,
    'Delivery',
    261188,
    'Dayton, OH',
    'Holloway, Grant',
    'Sutter, Amy',
    'Rockford, IL',
    'Dayton, OH',
    7200,
    { status: 'Confirmed' },
  ),
  row(
    17,
    'Load',
    261196,
    'Madison, WI',
    'Vasquez, Hector',
    'Nowak, Irena',
    'Madison, WI',
    'Tulsa, OK',
    9400,
    { dispatcher_last_name: 'Park' },
  ),
  row(
    17,
    'Pack',
    261204,
    'Naperville, IL',
    'Holloway, Grant',
    'Barrett, Colleen',
    'Naperville, IL',
    'Nashville, TN',
    9800,
  ),
  row(
    18,
    'Load',
    261204,
    'Naperville, IL',
    'Holloway, Grant',
    'Barrett, Colleen',
    'Naperville, IL',
    'Nashville, TN',
    9800,
  ),
  row(
    18,
    'Pack',
    261219,
    'Indianapolis, IN',
    'Holloway, Grant',
    'Ishikawa, Mei',
    'Indianapolis, IN',
    'Atlanta, GA',
    7400,
  ),
  row(
    19,
    'Delivery',
    261196,
    'Tulsa, OK',
    'Vasquez, Hector',
    'Nowak, Irena',
    'Madison, WI',
    'Tulsa, OK',
    9400,
    { dispatcher_last_name: 'Park' },
  ),
]
const detail = {
  ...ORDERS[0],
  driver_name: 'Holloway, Grant',
  move_desc: 'Interstate household goods',
  coordinator: 'Owen Park',
  shipper_add1: '218 Prairie Ct',
  shipper_zip: '60540',
  consignee_name1: '904 Belmont Ln',
  consignee_zip: '37212',
  survey_date: day(2),
  booker_name: S.TENANT,
  haul_name: S.TENANT,
  last_name: 'Reyes',
  disp_instructions: 'Use the rear drive. Dock closes at 4 pm.',
}
const LATER = [
  [
    16,
    261171,
    'Brandt, Olivia',
    'PACK',
    'Pack',
    ['55 Birch Ct', null, 'Glenview', 'IL', '60025'],
    ['09:00', '11:00'],
  ],
  [
    17,
    261158,
    'Castellano, Vic',
    'LOAD',
    'Load',
    ['1206 Ridgeland Ave', null, 'Oak Lawn', 'IL', '60453'],
    ['08:00', '10:00'],
  ],
  [
    17,
    261158,
    'Castellano, Vic',
    'RDEL',
    'Delivery',
    ['4410 Keeler Ave', null, 'Skokie', 'IL', '60076'],
    ['14:00', '16:00'],
  ],
]
const week = [
  ...S.itinerary(true),
  ...LATER.map(([d, orderNum, shipperName, actCode, actName, p, w], i) => ({
    ...S.itinerary(false)[1],
    key: `later:${i}`,
    source: { kind: 'local-job-token', jobId: 40 + i, token: actCode },
    orderNum,
    shipperName,
    actCode,
    actName,
    sequence: i,
    side: actCode === 'RDEL' ? 'destination' : 'origin',
    place: { street: p[0], unit: p[1], city: p[2], state: p[3], zip: p[4] },
    arrivalWindow: { start: w[0], end: w[1], tz: null },
    day: `2027-06-${d}`,
    plannedStart: `2027-06-${d}`,
    plannedEnd: `2027-06-${d}`,
  })),
]

await film(
  {
    async board() {
      const page = await office({
        now: NOW,
        path: '/driver-planning/activities',
        api: {
          '/api/v1/services-filters/default': null,
          '/api/v1/onprem/longhaul/activities': rows,
          '/api/v1/onprem/longhaul/shipments': [detail],
        },
      })
      const card = (n) => page.locator('[data-target="activity-card"]').nth(n)
      await card(8).waitFor()
      await shoot(page, 'sv-board', {
        done: card(0),
        arrived: page.locator('[data-target="activity-arrived-badge"]').last(),
        list: page.locator('[data-target="activities-dashboard"]'),
        head: page.locator('[data-target="activity-sort-header"]').nth(3),
        row: card(6),
        save: page.getByTestId('save-services-filter'),
      })
      await page.getByTestId('save-services-filter').click()
      await page.getByTestId('services-filter-name').fill('My week')
      const dialog = page.getByTestId('save-services-filter-dialog')
      await dialog.getByRole('checkbox').first().check()
      await shoot(page, 'sv-save', { dialog })
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      await card(6).click()
      const drawer = page.locator('[data-target="shipment-detail"][data-open="true"]')
      await drawer.getByText('Barrett, Colleen').waitFor()
      await page.waitForTimeout(700)
      await shoot(page, 'sv-order', { drawer })
    },
    async week() {
      const page = await office({
        now: NOW,
        path: '/driver-planning/itinerary',
        api: {
          '/api/v1/onprem/longhaul/drivers': [],
          '/api/v1/onprem/longhaul/local-drivers': [
            { employeeId: S.DRIVER.employeeId, name: S.DRIVER.name },
          ],
          '/api/v1/onprem/longhaul/drivers/phone-status': {
            longhaul: null,
            local: { status: 'on', lastSeenAt: '2027-06-15T15:58:00Z', devices: [] },
          },
          '/api/v1/onprem/longhaul/drivers/itinerary': week,
        },
      })
      const pick = page.getByRole('combobox', { name: 'Local crew' })
      await pick.locator('option', { hasText: S.DRIVER.name }).waitFor({ state: 'attached' })
      await pick.selectOption({ label: S.DRIVER.name })
      const act = page.getByTestId('itinerary-act')
      await act.nth(5).waitFor()
      await shoot(page, 'sv-week', { pick, first: act.nth(0), third: act.nth(2) })
      await act.last().evaluate((n) => n.scrollIntoView({ block: 'end' }))
      await shoot(page, 'sv-later', { last: act.last() })
    },
  },
  'services.json',
)
