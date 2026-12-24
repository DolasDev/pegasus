// Films the Driver availability video (view A).
import { film, shoot } from '../lib.mjs'
import { DRIVERS } from './longhaul.mjs'
import { office } from './office.mjs'

const iso = (d) => `2027-06-${String(d).padStart(2, '0')}`
let act = 500
/** Deliveries still to make: [day, "City, ST", confirmed?]; the last one sets the ready date. */
const driver = (i, stops, equipment, rating, home, notes = null) => {
  const [homeCity, homeState] = home.split(', ')
  const shipments = stops.map(([d, place, ok], n) => {
    const [city, state] = place.split(', ')
    return {
      orderNum: 261100 + i * 10 + n,
      activityId: ++act,
      plannedStart: iso(d),
      plannedEnd: iso(d),
      estimatedDate: ok ? iso(d) : null,
      actualDate: null,
      isCommitted: Boolean(ok),
      isConfirmed: Boolean(ok),
      city,
      state,
    }
  })
  return {
    ...{ driverId: DRIVERS[i].driver_id, driverName: DRIVERS[i].driver_name, agentCode: null },
    currentTripId: 3170 + i,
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
    homeCity,
    homeState,
    wgs: null,
    isLocal: false,
    isLongDistance: true,
    isShorthaul: false,
    deliveries: shipments,
    shipments,
  }
}
let rows = [
  driver(0, [[16, 'Dayton, OH', true]], 'Tractor Trailer', 4.8, 'Joliet, IL', 'Wants southeast'),
  driver(1, [[15, 'Memphis, TN', true]], 'Tractor Trailer', 4.5, 'Peoria, IL'),
  driver(
    2,
    [
      [17, 'Springfield, MO'],
      [19, 'Tulsa, OK'],
    ],
    'Tractor Trailer',
    4.6,
    'Gary, IN',
  ),
  driver(
    3,
    [
      [16, 'Toledo, OH', true],
      [17, 'Fort Wayne, IN', true],
    ],
    'Tractor Trailer',
    4.9,
    'Aurora, IL',
  ),
  driver(4, [[18, 'Milwaukee, WI', true]], 'Straight Truck', 4.5, 'Racine, WI'),
  driver(
    5,
    [
      [20, 'Denver, CO'],
      [23, 'Fort Collins, CO'],
    ],
    'Tractor Trailer',
    4.7,
    'Elgin, IL',
  ),
  driver(6, [[22, 'Albany, NY']], 'Straight Truck', 4.6, 'Akron, OH'),
  driver(
    7,
    [
      [24, 'Orlando, FL'],
      [26, 'Tampa, FL'],
    ],
    'Tractor Trailer',
    4.6,
    'Dayton, OH',
  ),
]

await film(
  {
    async availability() {
      const page = await office({
        now: '2027-06-15T13:30:00-05:00',
        path: '/driver-planning',
        api: {
          '/api/v1/availability-filters/default': null,
          '/api/v1/onprem/longhaul/driver-planning': () => rows,
          '/api/v1/onprem/longhaul/driver-planning/74': (_url, req) => {
            const b = req.postDataJSON()
            rows = rows.map((r) =>
              r.driverId === 74
                ? {
                    ...r,
                    confirmedAvailableDate: b.confirmedDate,
                    confirmedAvailableLocation: b.confirmedLocation,
                  }
                : r,
            )
            return { success: true }
          },
        },
      })
      const row = (id) => page.locator(`[data-testid="driver-row"][data-driver-id="${id}"]`)
      await row(78).waitFor()
      await page.waitForTimeout(400)
      const heads = page.getByRole('columnheader')
      await shoot(page, 'av-list', {
        table: page.getByTestId('driver-table'),
        head: heads.nth(1),
        first: row(72),
        date: row(72).getByTestId('ready-date-cell'),
        city: row(72).getByTestId('ready-city-cell'),
      })
      const zone = page.getByTestId('driver-zone-filter').getByRole('combobox')
      await zone.click()
      await page.getByRole('option', { name: 'Midwest' }).click()
      await page.keyboard.press('Escape')
      await page.getByTestId('ready-date-from').fill(iso(16))
      await page.getByTestId('ready-date-to').fill(iso(18))
      await row(72).waitFor({ state: 'detached' })
      await page.getByTestId('ready-date-to').blur()
      await page.waitForTimeout(400)
      await shoot(page, 'av-narrow', {
        zone: page.getByTestId('driver-zone-filter'),
        dates: page.getByTestId('ready-date-range-filter'),
        rows: row(74),
        deliveries: row(74).getByTestId('driver-deliveries'),
        equipment: row(74).getByTestId('driver-equipment'),
        rating: row(74).getByTestId('driver-rating'),
        cell: row(74).getByTestId('ready-date-cell'),
      })
      await row(74).getByTestId('ready-date-cell').click()
      await page.getByTestId('confirmed-date-input').fill(iso(18))
      await page.getByTestId('confirmed-state-input').fill('IL')
      await page.getByTestId('confirmed-city-input').fill('Joliet')
      await shoot(page, 'av-edit', {
        date: page.getByTestId('confirmed-date-input'),
        city: page.getByTestId('confirmed-city-input'),
      })
      await page.keyboard.press('Enter')
      await row(74).getByTestId('ready-city-cell').getByText('Joliet').waitFor()
      await page.waitForTimeout(500)
      await shoot(page, 'av-saved', {
        cell: row(74).getByTestId('ready-date-cell'),
        city: row(74).getByTestId('ready-city-cell'),
      })
    },
  },
  'availability.json',
)
