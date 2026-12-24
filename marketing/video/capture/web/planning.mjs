// Films the Trip planning video. The trip is really built in the page: shipments
// added, driver picked, saved. The save answer supplies the number.
import { film, shoot } from '../lib.mjs'
import { DRIVERS, ORDERS } from './longhaul.mjs'
import { office } from './office.mjs'

const TRIP = 3184
const SOUTHEAST = ['TN', 'GA', 'FL', 'NC']
const picked = ORDERS.filter((o) => [261204, 261219, 261233].includes(o.order_num))
const sum = (k) => picked.reduce((n, o) => n + o[k], 0)
const trip = {
  id: TRIP,
  trip_title: 'Midwest to Southeast',
  driver_id: 71,
  driver_name: DRIVERS[0].driver_name,
  driver: DRIVERS[0],
  planner: { code: 31, first_name: 'Dana', last_name: 'Reyes' },
  dispatcher: { code: 31, first_name: 'Dana', last_name: 'Reyes' },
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
const LH = '/api/v1/onprem/longhaul'

await film(
  {
    async plan() {
      const page = await office({
        now: '2027-06-15T14:15:00-05:00',
        path: '/driver-planning/planning',
        api: {
          [`${LH}/shipments`]: (url) =>
            /destination_zone[^}]*3/.test(decodeURIComponent(url.search))
              ? ORDERS.filter((o) => SOUTHEAST.includes(o.consignee_state))
              : ORDERS,
          [`${LH}/trips`]: { id: TRIP },
          [`${LH}/trips/${TRIP}`]: trip,
          [`${LH}/trips/${TRIP}/summary`]: { success: true },
          [`${LH}/trip-responses`]: [],
        },
      })
      const card = page.locator('[data-target="shipment-card"]')
      const of = (n) => card.filter({ hasText: String(n) })
      const panel = page.locator('[data-target="pending-trips"]')
      await of(261248).waitFor()
      await panel.waitFor()
      await shoot(page, 'tp-list', {
        list: page.locator('[data-target="search-dashboard"]'),
        toggle: page.locator('[data-target="toggle-filters"]'),
      })
      await page.locator('[data-target="toggle-filters"]').click()
      const zone = page.locator('[data-filter="destination_zone"]')
      await zone.getByRole('combobox').click()
      await page.getByRole('option', { name: 'South East' }).click()
      await of(261211).waitFor({ state: 'detached' })
      await page.keyboard.press('Escape')
      await page.waitForTimeout(500)
      await shoot(page, 'tp-filter', {
        zone,
        load: page.locator('[data-filter="load_date"]'),
        weight: page.locator('[data-filter="weight"]'),
        first: card.first(),
      })
      await page.locator('[data-target="toggle-filters"]').click()
      await page.waitForTimeout(600)
      const totals = {
        panel,
        weight: panel.getByText('Total Weight').locator('..'),
        linehaul: panel.getByText('Total Linehaul').locator('..'),
      }
      for (const [i, o] of picked.entries()) {
        const add = of(o.order_num).locator('[data-target="add-shipment-to-trip"]')
        await of(o.order_num).hover()
        await shoot(page, `tp-add-${i}`, { ...totals, add, card: of(o.order_num) })
        await add.click()
        await panel.locator(`[data-order-num="${o.order_num}"]`).waitFor()
        await page.mouse.move(700, 700)
        await page.waitForTimeout(300)
      }
      await shoot(page, 'tp-added', { ...totals })
      const name = panel.locator('input').first()
      await name.fill('Midwest to Southeast')
      await page.locator('h5', { hasText: 'Shipments (' }).click()
      const who = panel.locator('input').nth(1)
      await who.click()
      await who.fill('hollo')
      await panel.getByRole('option', { name: /Holloway/ }).click()
      await page.waitForTimeout(400)
      const save = panel.locator('[data-target="save-trip"]')
      await shoot(page, 'tp-driver', { who, save, panel })
      await save.click()
      const link = panel.locator('[data-target="view-itinerary"]')
      await link.waitFor()
      // The app's own notice is misspelled; film after it clears.
      await page.getByText('Succesfully saved trip').waitFor({ state: 'hidden' })
      await page.mouse.move(700, 700)
      await shoot(page, 'tp-saved', { link, panel })
      await link.click()
      const gantt = page.locator('[data-target="activity-gantt"]')
      await gantt.waitFor()
      await page.waitForTimeout(700)
      await shoot(page, 'tp-trip', { gantt, title: page.locator('[data-target="trip-driver"]') })
      await page.getByText('Trip Itinerary').evaluate((n) => n.scrollIntoView())
      await shoot(page, 'tp-days', { gantt })
    },
  },
  'planning.json',
)
