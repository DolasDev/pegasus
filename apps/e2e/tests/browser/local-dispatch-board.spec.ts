import { test, expect, type Page } from '@playwright/test'

// ---------------------------------------------------------------------------
// Operations → Local Dispatch: the day board lays out as lanes that scroll
// sideways inside the page (not the page itself), beside a crew & equipment
// panel, and a card opens the Shipment Detail drawer inside the pinned root.
//
// jsdom lays nothing out, and this screen is new layout inside the legacy
// height-pinned `.driver-planning-root`, so the geometry is pinned here. The
// fixture is INVENTED but sized like NW "All offices" on a busy day (22 jobs,
// ~180 crew, ~400 vehicles; prod probe 2026-12-07).
//
// DETERMINISTIC BY DESIGN: every /onprem/longhaul/* call is stubbed via
// page.route, mirroring services-shipment-detail.spec.ts. Tagged `@local-only`:
// it needs the SKIP_AUTH e2e-mode tenant-web build served at WEB_URL.
// ---------------------------------------------------------------------------

const WEB_URL = process.env['WEB_URL']
const DRIVERS = 12

test.skip(!WEB_URL, 'WEB_URL not set — needs a served e2e-mode tenant-web build')

function board(date: string) {
  const jobs = Array.from({ length: 22 }, (_, i) => {
    const driver = i % DRIVERS
    const unassigned = i >= 20
    return {
      id: 9000 + i,
      orderNum: 800000 + i,
      shipperName: `SAMPLE, SHIPPER ${i}`,
      services: i % 3 === 0 ? ['PACK', 'LOAD'] : ['RDEL'],
      active: true,
      whyNotActive: null,
      confirmed: i % 2 === 0,
      final: false,
      eta: { min: i % 4 === 0 ? '08:00' : '10:00', max: i % 4 === 0 ? '10:00' : '12:00' },
      serviceBranchId: '03',
      origin: { city: 'SPRINGFIELD', state: 'IL' },
      destination: { city: 'RIVERTON', state: 'WY' },
      notes: null,
      needs: { trucks: 1, trailers: null, drivers: 1, helpers: i % 5 === 0 ? 3 : null },
      drivers: unassigned
        ? []
        : [
            {
              slot: 1,
              employeeId: 100 + driver,
              name: `Driver ${driver}`,
              truck: { code: `T${200 + driver}`, description: 'Straight Truck' },
              trailer: null,
            },
          ],
      helpers: unassigned ? [] : [{ slot: 1, employeeId: 500 + i, name: `Helper ${i}` }],
      vendors: [],
      dateModified: null,
      arrivals: [],
    }
  })
  const crew = Array.from({ length: 180 }, (_, i) => ({
    employeeId: 1000 + i,
    name: `Crew Member ${i}`,
    crewClass: i % 3 === 0 ? 'D' : i % 3 === 1 ? 'H' : null,
    isLocalDriver: i % 3 === 0,
    defaultTruck: null,
    defaultTrailer: null,
    cdlClass: null,
    branchId: '03',
    lastWorked: date,
  }))
  const vehicles = Array.from({ length: 400 }, (_, i) => ({
    id: i + 1,
    code: `V${3000 + i}`,
    kind: i % 3 === 0 ? 'truck' : i % 3 === 1 ? 'trailer' : 'unclassified',
    description: '2019 Sample Van',
    plate: null,
    inUse: false,
    plateExpires: null,
    insuranceExpires: null,
    branchId: '03',
  }))
  return { date, branchId: null, jobs, crew, vehicles, meta: { truncated: false } }
}

async function stubLonghaul(page: Page): Promise<void> {
  await page.route('**/api/v1/onprem/longhaul/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.split('/api/v1/onprem/longhaul')[1] ?? ''
    const json = (data: unknown) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data }),
      })

    if (path === '/local-dispatch/board') return json(board(url.searchParams.get('date') ?? ''))
    if (path === '/shipments') return json([{ order_num: 800001, shipper_name: 'SAMPLE' }])
    if (path === '/users/me') return json({ windows_user: 'e2e', driver_name: 'E2E' })
    if (path === '/version') return json({ version: 'e2e' })
    return json([])
  })
}

test.describe('Local Dispatch day board @local-only', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await stubLonghaul(page)
    await page.goto(`${WEB_URL}/driver-planning/local-dispatch`, {
      waitUntil: 'domcontentloaded',
    })
    await expect(page.getByTestId('local-dispatch-lane').first()).toBeVisible({ timeout: 30_000 })
  })

  test('lanes scroll sideways inside the board, not the page', async ({ page }, testInfo) => {
    await expect(page.getByTestId('local-dispatch-lane')).toHaveCount(DRIVERS + 1)
    await expect(page.getByRole('region', { name: 'Unassigned' })).toBeVisible()

    const geometry = await page.evaluate(() => {
      const lanes = document.querySelector('[data-testid="local-dispatch-lane"]')!.parentElement!
      const doc = document.scrollingElement!
      return {
        lanesScroll: lanes.scrollWidth > lanes.clientWidth,
        pageOverflowX: doc.scrollWidth - doc.clientWidth,
      }
    })
    expect(geometry.lanesScroll).toBe(true)
    expect(geometry.pageOverflowX).toBeLessThanOrEqual(1)

    const pool = page.getByRole('complementary', { name: 'Crew and equipment' })
    await expect(pool).toBeVisible()
    const poolBox = (await pool.boundingBox())!
    expect(poolBox.x + poolBox.width).toBeLessThanOrEqual(1440)

    await page.screenshot({ path: testInfo.outputPath('local-dispatch-board.png') })
  })

  test('a card opens the shipment detail drawer inside the pinned root', async ({ page }) => {
    await page.getByTestId('local-job-card').first().click()
    const drawer = page.locator('[data-target="shipment-detail"]')
    await expect(drawer).toBeVisible()
    const root = (await page.locator('.driver-planning-root').boundingBox())!
    const box = (await drawer.boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(root.y + root.height + 1)
  })
})
