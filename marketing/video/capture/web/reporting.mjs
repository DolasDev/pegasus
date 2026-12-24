// Films the Reporting video. Shows only the three datasets every customer has,
// and never opens the dataset picker.
import { film, shoot } from '../lib.mjs'
import { office } from './office.mjs'

const byType = [
  { key: 'moveType', label: 'Move type', type: 'string' },
  { key: 'description', label: 'Description', type: 'string' },
]
const datasets = [
  [
    'longhaul-invoiced-ytd',
    'Invoiced YTD',
    [{ key: 'amount', label: 'Invoiced YTD', type: 'currency' }],
  ],
  [
    'longhaul-new-orders-ytd',
    'New orders YTD',
    [...byType, { key: 'count', label: 'Orders', type: 'number' }],
  ],
  [
    'longhaul-in-transit',
    'In transit',
    [...byType, { key: 'count', label: 'Shipments', type: 'number' }],
  ],
].map(([id, title, columns]) => ({
  id,
  version: 1,
  title,
  description: title,
  source: 'cloud',
  permission: null,
  columns,
  paramsSchema: {},
}))
const TYPES = [
  ['H', 'Interstate'],
  ['L', 'Local'],
  ['M', 'Military'],
  ['I', 'Import'],
  ['E', 'Export'],
]
const counts = (list) =>
  list.map((count, i) => ({ moveType: TYPES[i][0], description: TYPES[i][1], count }))
const ROWS = {
  'longhaul-invoiced-ytd': [{ amount: 4186240 }],
  'longhaul-new-orders-ytd': counts([412, 288, 164, 57, 43]),
  'longhaul-in-transit': counts([38, 9, 21, 6, 4]),
}
const widget = (datasetId, kind, title, x, y, w, h) => ({
  datasetId,
  datasetVersion: 1,
  widget: kind,
  title,
  span: 2,
  layout: { x, y, w, h },
})
const dash = {
  slug: 'company-numbers',
  version: 1,
  title: 'Company numbers',
  description: null,
  visibility: 'TENANT',
  updatedAt: '2027-06-01T00:00:00Z',
  owned: true,
  forkable: false,
  forkedFrom: null,
  definition: {
    schemaVersion: 2,
    widgets: [
      widget('longhaul-invoiced-ytd', 'scalar', 'Invoiced this year', 0, 0, 6, 2),
      widget('longhaul-in-transit', 'bar', 'In transit now', 6, 0, 6, 4),
      widget('longhaul-new-orders-ytd', 'table', 'New orders this year', 0, 4, 12, 5),
    ],
  },
}
let live = dash
let preferred = null

await film(
  {
    async reporting() {
      const page = await office({
        now: '2027-06-15T09:10:00-05:00',
        path: '/reporting',
        permissions: ['report:read', 'dashboard:manage'],
        capabilities: { reporting: true },
        api: {
          '/api/v1/reporting/datasets': { datasets },
          '/api/v1/reporting/dashboards': (_url, req) => {
            if (req.method() === 'POST')
              return (live = { ...live, ...req.postDataJSON(), version: 2 })
            return { dashboards: [live] }
          },
          '/api/v1/reporting/query': (_url, req) => ({
            results: (req.postDataJSON().requests ?? req.postDataJSON().queries).map(
              ({ datasetId }) => ({ datasetId, rows: ROWS[datasetId] }),
            ),
          }),
          '/api/v1/me/preferences': (_url, req) => {
            if (req.method() !== 'GET')
              preferred = req.postDataJSON().reporting.defaultDashboardSlug
            return { reporting: { defaultDashboardSlug: preferred } }
          },
        },
      })
      const card = (id) => page.getByTestId(`widget-longhaul-${id}`)
      const ready = async () => {
        await card('invoiced-ytd').getByText('$4,186,240').waitFor()
        await card('in-transit').locator('.recharts-bar-rectangle').first().waitFor()
        await page.waitForTimeout(1800)
      }
      await ready()
      await shoot(page, 'rp-view', {
        invoiced: card('invoiced-ytd'),
        transit: card('in-transit'),
        orders: card('new-orders-ytd'),
      })
      await page.getByRole('button', { name: 'Edit' }).click()
      const edit = (id) => page.getByTestId(`edit-widget-longhaul-${id}`)
      await edit('in-transit').waitFor()
      await page.waitForTimeout(500)
      await shoot(page, 'rp-edit', {
        card: edit('new-orders-ytd'),
        handle: edit('new-orders-ytd').locator('[data-grid-drag-handle]'),
      })
      // Move the wide card to the top, then size it to share the row.
      const drag = async (from, dx, dy) => {
        const b = await from.boundingBox()
        const [x, y] = [b.x + b.width / 2, b.y + b.height / 2]
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + dx, y + dy, { steps: 25 })
        await page.waitForTimeout(200)
        await page.mouse.up()
        await page.waitForTimeout(500)
      }
      await drag(edit('new-orders-ytd').locator('[data-grid-drag-handle]'), 0, -330)
      const corner = page
        .locator('.react-grid-item', { has: edit('new-orders-ytd') })
        .locator('.react-resizable-handle')
      await shoot(page, 'rp-moved', { card: edit('new-orders-ytd'), corner })
      await drag(corner, -660, 0)
      const publish = page.getByRole('button', { name: 'Publish' })
      await shoot(page, 'rp-sized', { card: edit('new-orders-ytd'), publish })
      await publish.click()
      await ready()
      const star = page.getByRole('button', { name: /my default/i })
      await shoot(page, 'rp-new', { star, orders: card('new-orders-ytd') })
      await star.click()
      await page.getByText('My default', { exact: true }).waitFor()
      await shoot(page, 'rp-default', { star })
    },
  },
  'reporting.json',
)
