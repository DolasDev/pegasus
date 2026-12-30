import { test, expect, type Page, type Route } from '@playwright/test'

// ---------------------------------------------------------------------------
// The warehouse map (/warehouse) in tenant-web — Playwright browser spec.
//
// Drives the real e2e-mode tenant-web build with the warehouse API mocked through
// `page.route`, like support.spec.ts: live stock needs a MoveManager site. Covers
// what jsdom can't: clicking versus dragging, zoom, and the layout at tablet width.
// The API itself is covered by tests/api/warehouse-layouts.spec.ts.
//
// Tagged @local-only: every call is mocked and the session is the e2e seam's.
// ---------------------------------------------------------------------------

test.skip(!!process.env['E2E_SKIP'], 'Postgres unavailable — skipping E2E tests')
test.skip(
  !process.env['WEB_URL'],
  'WEB_URL not set — skipping browser tests (serve the e2e-mode tenant-web build first)',
)

const WEB_URL = process.env['WEB_URL'] ?? 'http://localhost:4173'

const rackPos = (rack: string, bay: number, level: number, n: number) => ({
  name: `${rack}-${n}`,
  rack,
  bay,
  level,
  n,
  bayId: `${rack}:${bay}`,
})
const bayRect = (id: string, x: number, y: number, positions: string[]) => ({
  type: 'rect',
  role: 'bay',
  id,
  x,
  y,
  width: 100,
  height: 40,
  positions,
})
const LAYOUT = {
  key: 'main',
  version: 1,
  title: 'North warehouse',
  companyId: 'co-1',
  bindings: Object.fromEntries(
    ['A-1', 'A-2', 'A-3', 'B-1', 'B-2', 'Bin 8'].map((n, i) => [
      n,
      { code: `LOC-${i + 1}`, locationId: i + 1 },
    ]),
  ),
  positions: [
    rackPos('A', 1, 1, 1),
    rackPos('A', 1, 2, 2),
    rackPos('A', 2, 1, 3),
    rackPos('A', 3, 1, 4),
    { ...rackPos('B', 1, 1, 1), hold: { label: 'Leased', kind: 'leased' } },
    { ...rackPos('B', 1, 2, 2), hold: { label: 'Leased', kind: 'leased' } },
  ],
  zones: [{ name: 'Bin 8', rect: [420, 60, 120, 120] }],
  drawing: {
    viewBox: [-20, -20, 600, 280],
    shapes: [
      bayRect('A:1', 0, 0, ['A-1', 'A-2']),
      bayRect('A:2', 100, 0, ['A-3']),
      bayRect('A:3', 200, 0, ['A-4']),
      bayRect('B:1', 0, 200, ['B-1', 'B-2']),
      { type: 'line', role: 'access', x1: 0, y1: 40, x2: 300, y2: 40 },
      { type: 'text', role: 'rack-label', x: 50, y: 20, text: 'A' },
      { type: 'text', role: 'rack-label', x: 50, y: 220, text: 'B' },
      {
        type: 'rect',
        role: 'zone',
        id: 'zone:Bin 8',
        x: 420,
        y: 60,
        width: 120,
        height: 120,
        positions: ['Bin 8'],
      },
      { type: 'text', role: 'zone-label', x: 480, y: 120, text: 'Bin 8' },
      { type: 'line', role: 'feature-wall', x1: 0, y1: 255, x2: 560, y2: 255 },
      { type: 'rect', role: 'feature-door', x: 295, y: 250, width: 10, height: 10 },
      { type: 'text', role: 'feature-label', x: 300, y: 240, text: 'Dock 1' },
    ],
  },
}
const UNIT = {
  huCode: 'HU-1',
  status: 'InStorage',
  pieceCount: 3,
  locationCode: 'LOC-1',
  lotCode: null,
  projectId: 1,
  projectCode: 'P100',
  projectName: 'Harbor Hotel',
  eticket: 555,
  pieceType: 'Crate',
}

async function openMap(page: Page) {
  const json = (route: Route, data: unknown) =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data }) })
  await page.route('**/api/v1/me/permissions', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        roles: ['warehouse'],
        permissions: ['warehouse_map:read'],
        capabilities: { longhaul: false, support: false, warehouseMap: true },
        features: ['warehouse'],
        userId: 'me-user',
      }),
    }),
  )
  await page.route('**/api/v1/warehouse-layouts**', (route) =>
    json(route, [{ key: 'main', version: 1, title: 'North warehouse', companyId: 'co-1' }]),
  )
  await page.route('**/api/v1/warehouse-layouts/main**', (route) => json(route, LAYOUT))
  await page.route('**/api/v1/warehouse-layouts/main/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/find')) return json(route, { units: [{ ...UNIT, position: 'A-1' }] })
    if (path.endsWith('/stock/LOC-1')) return json(route, [UNIT])
    return json(route, {
      version: 1,
      units: { 'A-1': 1, 'A-2': 0, 'A-3': 0, 'B-1': 0, 'B-2': 0, 'Bin 8': 7 },
      unlocated: 12,
    })
  })
  await page.goto(`${WEB_URL}/dashboard`)
  await page.getByRole('link', { name: 'Warehouse' }).click()
  await expect(page.getByRole('heading', { name: 'North warehouse' })).toBeVisible()
  await expect(page.getByText('12 units have no location')).toBeVisible()
}

const plan = (page: Page) => page.getByRole('group', { name: 'Floor plan of North warehouse' })
const bay = (page: Page, name: RegExp) => page.getByRole('button', { name })

test.describe('warehouse map @local-only', () => {
  test('find an e-ticket, open its bay, and pan without opening anything', async ({ page }) => {
    await openMap(page)
    await page.getByLabel('Search the warehouse').fill('555')
    await page.keyboard.press('Enter')
    await expect(bay(page, /Rack A, bay 1/)).toHaveAttribute('data-hit', 'true')

    await bay(page, /Rack A, bay 1/).click()
    const panel = page.getByRole('region', { name: 'Rack A, bay 1' })
    await expect(panel.getByText('E-ticket 555')).toBeVisible()
    await panel.getByRole('button', { name: 'Close' }).click()

    // Zoomed in, a drag that starts on a bay moves the plan and opens nothing.
    await page.getByRole('button', { name: 'Zoom in' }).click()
    const before = await plan(page).getAttribute('viewBox')
    const box = (await bay(page, /Bin 8/).boundingBox())!
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x - 60, from.y - 30, { steps: 5 })
    await page.mouse.up()
    expect(await plan(page).getAttribute('viewBox')).not.toBe(before)
    await expect(page.getByRole('region', { name: 'Bin 8' })).toHaveCount(0)

    // The wheel zooms, and the third button brings the whole plan back.
    await page.mouse.wheel(0, -200)
    await page.getByRole('button', { name: 'Show the whole warehouse' }).click()
    await expect(plan(page)).toHaveAttribute('viewBox', LAYOUT.drawing.viewBox.join(' '))
  })

  test('works at tablet width, by keyboard, and in dark mode', async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1180 })
    await openMap(page)
    // Plan above, details below, and nothing wider than the screen.
    const box = (await plan(page).boundingBox())!
    expect(box.width).toBeGreaterThan(450)
    expect(box.height).toBeGreaterThan(250)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBe(0)

    await bay(page, /Rack A, bay 1/).focus()
    await page.keyboard.press('ArrowRight')
    await expect(bay(page, /Rack A, bay 2/)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('region', { name: 'Rack A, bay 2' })).toBeVisible()

    // Nothing sets the dark class yet; the map is drawn in theme tokens, so it must follow it.
    const face = plan(page).locator('[data-spot] rect').first()
    const light = await face.evaluate((el) => getComputedStyle(el).fill)
    await page.evaluate(() => document.documentElement.classList.add('dark'))
    expect(await face.evaluate((el) => getComputedStyle(el).fill)).not.toBe(light)
  })
})
