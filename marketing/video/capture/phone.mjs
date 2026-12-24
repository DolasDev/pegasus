/* global URL */
// The driver's phone, shared by the driver video and any web video that shows it.
import { appOrigin, open } from './lib.mjs'
import * as S from './story.mjs'

const chatRoom = { id: 'room-1', entityType: 'shipment', entityId: String(S.ORDER) }

/** Answers shared by both apps. `st` is the story state: { arrived, msgs, me }. */
export function answer(method, path, st) {
  const msgs = S.messages(st.msgs)
  const last = msgs.at(-1)
  const room = `/api/v1/chat/rooms/shipment/${S.ORDER}`
  switch (path) {
    case '/api/v1/chat/inbox':
      return last
        ? [
            {
              room: { ...chatRoom, lastMessageAt: last.createdAt },
              lastMessage: {
                id: last.id,
                authorName: last.author.name,
                preview: last.body,
                createdAt: last.createdAt,
              },
              unreadCount: 0,
              unreadMentionCount: 0,
              following: true,
              muted: false,
            },
          ]
        : []
    case '/api/v1/chat/summaries':
      return S.summaries
    case room:
      return {
        room: { ...chatRoom, lastMessageAt: last?.createdAt ?? null },
        membership: {
          following: true,
          muted: false,
          lastReadAt: new Date(S.NOW_CHAT).toISOString(),
        },
        unreadCount: 0,
      }
    case `${room}/mentionable`:
      return [S.DRIVER, S.OFFICE].map((p) => ({ userId: p.userId, name: p.name, kind: 'employee' }))
    case `${room}/read`:
      return { lastReadAt: new Date(S.NOW_CHAT).toISOString() }
    case `${room}/messages`:
      return st.after ? [] : msgs
    case '/api/v1/onprem/longhaul/me/itinerary':
      return S.itinerary(st.arrived)
    case '/api/v1/onprem/longhaul/shipments':
      return [S.shipment]
    case '/api/v1/onprem/longhaul/local-dispatch/board':
      return S.board(st.arrived)
    case '/api/v1/onprem/longhaul/trips':
      return []
    case '/api/v1/onprem/longhaul/users/me':
      return { windows_user: 'demo', driver_name: S.OFFICE.name }
    case '/api/v1/onprem/longhaul/version':
      return { version: 'demo' }
    // Every opt-in driver feature is left OFF, as on a new tenant.
    case '/api/v1/me/driver':
      return {
        userId: S.DRIVER.userId,
        longhaulDriverId: null,
        localDriverEmployeeId: S.DRIVER.employeeId,
        driverEtaEnabled: false,
        driverDocumentsEnabled: true,
      }
  }
  if (
    path.startsWith('/api/v1/onprem/longhaul/') ||
    path.startsWith('/api/v1/me/') ||
    path.startsWith('/api/v1/support')
  )
    return st.lenient(method, path)
  return undefined
}

export const PHONE = {
  origin: await appOrigin('phone'),
  viewport: { width: 432, height: 936 },
  mobile: true,
  answer,
  permissions: {
    roles: ['driver'],
    permissions: ['chat:read', 'chat:post'],
    capabilities: { longhaul: true },
    userId: S.DRIVER.userId,
  },
}
export async function phoneItinerary(now, arrived) {
  const page = await open({ ...PHONE, now, st: { arrived, msgs: 0 } })
  await page.goto(PHONE.origin, { waitUntil: 'networkidle' })
  // Screens are reached by tapping: a cold deep link bounces to the dashboard.
  await page
    .getByRole('button', { name: /menu|navigation/i })
    .first()
    .click()
  await page.getByText('My Itinerary', { exact: true }).last().click()
  await page.getByText('1420 Maple Grove Ave, Unit 3B').waitFor()
  await page.waitForTimeout(600)
  return page
}
/** Joe's chat on the Alvarez order, showing `msgs`. */
export async function phoneChatPage(msgs, now = S.NOW_CHAT) {
  const page = await phoneItinerary(now, true)
  await page.context().route(/\/chat\/rooms\/shipment\/\d+\/messages/, (r) =>
    r.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { data: new URL(r.request().url()).searchParams.get('after') ? [] : msgs },
    }),
  )
  await page.getByLabel(`Load, order ${S.ORDER}`, { exact: true }).click()
  await page.getByText('Chat', { exact: true }).last().click()
  await page.getByText(msgs.at(-1).body).waitFor()
  return page
}
