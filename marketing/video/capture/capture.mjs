// Films the driver app video. See lib.mjs for how.
import { appOrigin, film, open, shoot } from './lib.mjs'
import { answer, phoneChatPage, phoneItinerary } from './phone.mjs'
import * as S from './story.mjs'

const WEB = {
  origin: await appOrigin('web'),
  viewport: { width: 1440, height: 810 },
  mobile: false,
  answer,
  permissions: {
    roles: ['tenant_admin'],
    permissions: ['chat:read', 'chat:post'],
    capabilities: { longhaul: true, reporting: false },
    userId: S.OFFICE.userId,
  },
}

async function phoneFlow() {
  const page = await phoneItinerary(S.NOW_BEFORE, false)
  const row = page.getByLabel(`Load, order ${S.ORDER}`, { exact: true })
  await shoot(page, 'phone-itinerary', { row, arrived: page.getByLabel(/I've arrived: Load/) })
  await row.click()
  await page.getByText('Special instructions', { exact: true }).waitFor()
  await shoot(page, 'phone-shipment-top')
  await page.getByText(/Garage items stay/).scrollIntoViewIfNeeded()
  await shoot(page, 'phone-shipment-notes', {
    notes: page.getByText(/Gate code 4417/),
    survey: page.getByText(/Upright piano/),
  })
}
async function phoneArrived() {
  const page = await phoneItinerary(S.NOW_ARRIVED, true)
  await shoot(page, 'phone-arrived', { stamp: page.getByText(/^Arrived 8:04/) })
}
async function phoneChat(n) {
  await shoot(await phoneChatPage(S.messages(n)), `phone-chat-${n}`)
}
async function webBoard() {
  const page = await open({ ...WEB, now: S.NOW_ARRIVED, st: { arrived: true, msgs: 0 } })
  await page.goto(`${WEB.origin}/driver-planning/local-dispatch`)
  await page.getByTestId('local-job-arrived').waitFor()
  await page.getByRole('button', { name: 'Hide crew & equipment' }).click()
  await shoot(page, 'web-board', {
    badge: page.getByTestId('local-job-arrived'),
    card: page.getByTestId('local-job-card').filter({ hasText: String(S.ORDER) }),
  })
}
async function webChat(n) {
  const page = await open({ ...WEB, now: S.NOW_CHAT, st: { arrived: true, msgs: n } })
  await page.goto(`${WEB.origin}/messages/shipment/${S.ORDER}`)
  await page
    .getByRole('region', { name: `Chat for order ${S.ORDER}` })
    .getByText(S.messages(n).at(-1).body)
    .waitFor()
  await shoot(page, `web-chat-${n}`, {
    thread: page.getByRole('region', { name: `Chat for order ${S.ORDER}` }),
  })
}

const jobs = { phoneFlow, phoneArrived, webBoard }
for (const n of [1, 2, 3, 4]) {
  jobs[`phoneChat${n}`] = () => phoneChat(n)
  jobs[`webChat${n}`] = () => webChat(n)
}
await film(jobs, 'boxes.json')
