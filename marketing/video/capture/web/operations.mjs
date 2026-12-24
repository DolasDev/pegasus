/* global structuredClone */
// Films the Operations video: one job through every operations screen.
import { film, open, shoot } from '../lib.mjs'
import { PHONE } from '../phone.mjs'
import * as S from '../story.mjs'
import * as W from './longhaul-week.mjs'
import { office } from './office.mjs'

const LH = '/api/v1/onprem/longhaul'
const SOUTHEAST = ['TN', 'GA', 'FL', 'NC', 'KY']

/** A driver's phone, opened from the menu to `screen`, with that driver's own work. */
async function phone({ now, user, items, driver, screen, msgs = [] }) {
  const room = { id: 'room-1', entityType: 'shipment', entityId: String(W.JOB) }
  const at = `/api/v1/chat/rooms/shipment/${W.JOB}`
  const own = {
    [`${LH}/me/itinerary`]: items,
    [`${LH}/shipments`]: [W.detail],
    '/api/v1/chat/inbox': W.threads
      .filter((t) => t.entry.lastMessage.authorName === user.name)
      .map((t) => t.entry),
    '/api/v1/chat/summaries': W.threads.map((t) => t.summary),
    [at]: {
      room: { ...room, lastMessageAt: msgs.at(-1)?.createdAt ?? null },
      membership: { following: true, muted: false, lastReadAt: new Date(now).toISOString() },
      unreadCount: 0,
    },
    [`${at}/read`]: { lastReadAt: new Date(now).toISOString() },
    [`${at}/mentionable`]: [
      { userId: user.userId, name: user.name, kind: 'driver' },
      { userId: S.OFFICE.userId, name: S.OFFICE.name, kind: 'employee' },
    ],
    '/api/v1/me/driver': {
      userId: user.userId,
      longhaulDriverId: null,
      localDriverEmployeeId: null,
      driverEtaEnabled: false,
      driverDocumentsEnabled: true,
      ...driver,
    },
  }
  const page = await open({
    ...PHONE,
    now,
    st: {},
    permissions: { ...PHONE.permissions, userId: user.userId },
    answer: (method, path, st, url) =>
      path === `${at}/messages`
        ? url.searchParams.get('after')
          ? []
          : msgs
        : (own[path] ?? PHONE.answer(method, path, { ...st, arrived: false, msgs: 0 })),
  })
  await page.goto(PHONE.origin, { waitUntil: 'networkidle' })
  await page
    .getByRole('button', { name: /menu|navigation/i })
    .first()
    .click()
  await page.getByText(screen, { exact: true }).last().click()
  return page
}

await film(
  {
    async availability() {
      const page = await office({
        now: '2027-06-15T13:30:00-05:00',
        path: '/driver-planning',
        api: {
          '/api/v1/availability-filters/default': null,
          [`${LH}/driver-planning`]: W.availability,
        },
      })
      const row = (id) => page.locator(`[data-testid="driver-row"][data-driver-id="${id}"]`)
      await row(78).waitFor()
      await page.waitForTimeout(400)
      await shoot(page, 'op-av-list', { table: page.getByTestId('driver-table') })
      await page.getByTestId('driver-zone-filter').getByRole('combobox').click()
      await page.getByRole('option', { name: 'Midwest' }).click()
      await page.keyboard.press('Escape')
      await page.getByTestId('ready-date-to').fill('2027-06-18')
      await row(72).waitFor({ state: 'detached' })
      await page.getByTestId('ready-date-to').blur()
      await page.waitForTimeout(400)
      const cell = (n) => row(71).getByTestId(n)
      await shoot(page, 'op-av-narrow', {
        zone: page.getByTestId('driver-zone-filter'),
        dates: page.getByTestId('ready-date-range-filter'),
        who: row(71),
        city: cell('ready-city-cell'),
        deliveries: cell('driver-deliveries'),
        equipment: cell('driver-equipment'),
        rating: cell('driver-rating'),
      })
    },
    async planning() {
      const page = await office({
        now: '2027-06-15T14:15:00-05:00',
        path: '/driver-planning/planning',
        api: {
          [`${LH}/shipments`]: (url) =>
            /destination_zone[^}]*3/.test(decodeURIComponent(url.search))
              ? W.shipments.filter((o) => SOUTHEAST.includes(o.consignee_state))
              : W.shipments,
          [`${LH}/trips`]: { id: W.TRIP },
          [`${LH}/trips/${W.TRIP}`]: W.trip,
          [`${LH}/trips/${W.TRIP}/summary`]: { success: true },
          [`${LH}/trip-responses`]: [],
        },
      })
      const card = page.locator('[data-target="shipment-card"]')
      const of = (n) => card.filter({ hasText: String(n) })
      const panel = page.locator('[data-target="pending-trips"]')
      await of(261248).waitFor()
      await panel.waitFor()
      const filters = page.locator('[data-target="toggle-filters"]')
      await filters.click()
      await page.locator('[data-filter="destination_zone"]').getByRole('combobox').click()
      await page.getByRole('option', { name: 'South East' }).click()
      await of(261211).waitFor({ state: 'detached' })
      await page.keyboard.press('Escape')
      await filters.click()
      await page.waitForTimeout(600)
      const totals = {
        panel,
        weight: panel.getByText('Total Weight').locator('..'),
        linehaul: panel.getByText('Total Linehaul').locator('..'),
      }
      for (const [i, o] of W.picked.entries()) {
        const add = of(o.order_num).locator('[data-target="add-shipment-to-trip"]')
        await of(o.order_num).hover()
        await shoot(page, `op-tp-add-${i}`, { ...totals, add })
        await add.click()
        await panel.locator(`[data-order-num="${o.order_num}"]`).waitFor()
        await page.mouse.move(700, 780)
        await page.waitForTimeout(300)
      }
      await shoot(page, 'op-tp-added', totals)
      await panel.locator('input').first().fill(W.trip.trip_title)
      await page.locator('h5', { hasText: 'Shipments (' }).click()
      const who = panel.locator('input').nth(1)
      await who.click()
      await who.fill('hollo')
      await panel.getByRole('option', { name: /Holloway/ }).click()
      await page.waitForTimeout(400)
      const save = panel.locator('[data-target="save-trip"]')
      await shoot(page, 'op-tp-driver', { who, save })
      await save.click()
      const link = panel.locator('[data-target="view-itinerary"]')
      await link.waitFor()
      // This build may predate the spelling fix (#1091); film after the notice clears.
      await page.getByText(/^Suc+es+fully saved trip$/).waitFor({ state: 'hidden' })
      await page.mouse.move(700, 780)
      await shoot(page, 'op-tp-saved', { link })
    },
    async services() {
      const page = await office({
        now: '2027-06-15T15:05:00-05:00',
        path: '/driver-planning/activities',
        api: {
          '/api/v1/services-filters/default': null,
          [`${LH}/activities`]: (url) =>
            url.searchParams.get('include') === 'local'
              ? W.services
              : W.services.filter((r) => r.source !== 'local'),
          [`${LH}/shipments`]: [W.detail],
        },
      })
      const card = page.locator('[data-target="activity-card"]')
      await card.first().waitFor()
      await page.getByTestId('activities-include-local').check()
      await page.locator('[data-target="activity-local-badge"]').first().waitFor()
      const ours = card.and(page.locator(`[data-order-num="${W.JOB}"]`))
      await shoot(page, 'op-sv-board', {
        done: card.first(),
        pack: ours.nth(0),
        load: ours.nth(1),
      })
      await ours.nth(1).click()
      const drawer = page.locator('[data-target="shipment-detail"][data-open="true"]')
      await drawer.getByText('Barrett, Colleen').waitFor()
      await page.waitForTimeout(700)
      await shoot(page, 'op-sv-order', { drawer })
    },
    async labor() {
      const page = await office({
        now: '2027-06-15T15:20:00-05:00',
        path: '/driver-planning/labor',
        api: {
          '/api/v1/labor/company/crews': (url) =>
            url.searchParams.get('q')
              ? { $data: W.nearest, $meta: { location: { label: 'Nashville, TN' } } }
              : [...W.nearest]
                  .sort((a, b) => a.name.localeCompare(b.name))
                  .map(({ distanceMiles: _, ...c }) => c),
        },
      })
      const row = page.getByTestId('labor-crew-row')
      await row.first().waitFor()
      await shoot(page, 'op-lb-list')
      const search = page.getByTestId('labor-search')
      await search.fill('Nashville, TN')
      await page.getByText('Nearest first from Nashville, TN.').waitFor()
      await shoot(page, 'op-lb-near', {
        search,
        first: row.first(),
        company: row.first().getByText(/4\.8/),
        all: row.first().getByText(/4\.7/),
      })
    },
    async dispatch() {
      const page = await office({
        now: '2027-06-17T08:20:00-05:00',
        path: '/driver-planning/local-dispatch',
        api: { [`${LH}/local-dispatch/board`]: structuredClone(W.board) },
      })
      await page.getByTestId('local-job-arrived').waitFor()
      await page.getByRole('button', { name: 'Hide crew & equipment' }).click()
      const card = (n) => page.getByTestId('local-job-card').filter({ hasText: String(n) })
      await shoot(page, 'op-ld-board', {
        unassigned: page.getByRole('region', { name: 'Unassigned' }),
        shortCard: card(261221),
        short: card(261221).getByText(/^Helpers 1\/2$/),
        arrivedCard: card(W.JOB),
        arrived: page.getByTestId('local-job-arrived'),
      })
    },
    async messages() {
      const at = `/api/v1/chat/rooms/shipment/${W.JOB}`
      const read = new Date(W.TUESDAY).toISOString()
      const page = await office({
        now: W.TUESDAY,
        path: `/messages/shipment/${W.JOB}`,
        api: {
          '/api/v1/chat/inbox': W.threads.map((t) => t.entry),
          '/api/v1/chat/summaries': W.threads.map((t) => t.summary),
          [at]: {
            room: {
              id: `room-${W.JOB}`,
              entityType: 'shipment',
              entityId: String(W.JOB),
              lastMessageAt: read,
            },
            membership: { following: true, muted: false, lastReadAt: read },
            unreadCount: 0,
          },
          [`${at}/mentionable`]: [
            { ...W.GRANT, kind: 'driver' },
            { userId: 'u-4', name: 'Owen Park', kind: 'employee' },
          ],
          [`${at}/read`]: { lastReadAt: read },
          [`${at}/messages`]: (url) => (url.searchParams.get('after') ? [] : W.chat),
        },
      })
      const thread = page.getByRole('region', { name: `Chat for order ${W.JOB}` })
      await thread.getByText(W.chat.at(-1).body).waitFor()
      await shoot(page, 'op-ms-thread', { code: thread.getByText(W.CODE) })
    },
    async joe() {
      const page = await phone({
        now: '2027-06-17T08:04:00-05:00',
        user: S.DRIVER,
        items: W.joesDay,
        driver: { localDriverEmployeeId: S.DRIVER.employeeId },
        screen: 'My Itinerary',
      })
      const stamp = page.getByText(/^Arrived 8:04/)
      await stamp.waitFor()
      await shoot(page, 'op-phone-arrived', { stamp })
    },
    async grant() {
      const page = await phone({
        now: W.TUESDAY,
        user: W.GRANT,
        items: W.grantsWeek,
        driver: { longhaulDriverId: 71 },
        screen: 'Messages',
        msgs: W.chat,
      })
      await page.getByLabel(`Order ${W.JOB}`, { exact: true }).click()
      await page.getByText(W.chat.at(-1).body, { exact: true }).waitFor()
      await shoot(page, 'op-phone-chat', { code: page.getByText(W.CODE) })
    },
  },
  'operations.json',
)
