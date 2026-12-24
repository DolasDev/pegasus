// Films the Messages video: the gate code, on the order, on both screens.
import { film, shoot } from '../lib.mjs'
import { phoneChatPage } from '../phone.mjs'
import * as S from '../story.mjs'
import { office } from './office.mjs'

const NOW = '2027-06-15T07:40:00-05:00'
const PEOPLE = [
  { userId: S.DRIVER.userId, name: S.DRIVER.name, kind: 'driver' },
  { userId: 'u-3', name: 'Jordan Blake', kind: 'employee' },
  { userId: 'u-4', name: 'Owen Park', kind: 'employee' },
]
const chat = S.messages(4, [
  [S.OFFICE, '07:31', 'Joe, the gate code changed. It is 4417 now, not 2280.'],
  [S.DRIVER, '07:33', 'Got it, 4417. Is the elevator still booked?'],
  [S.OFFICE, '07:34', 'Yes, 8 to 11. Park on the north side.'],
  [S.DRIVER, '07:36', 'Thanks. We are on the way.'],
])
const others = [
  [
    261152,
    'WHITFIELD, DEAN',
    'Skokie, IL',
    'Naperville, IL',
    'Joe Tanner',
    'Do they need wardrobe boxes?',
    '07:22',
    1,
  ],
  [
    261131,
    'LINDQVIST, ERIK',
    'Wilmette, IL',
    'Joliet, IL',
    'Marcus Webb',
    'Second truck is loaded.',
    '07:15',
    0,
  ],
  [
    261204,
    'BARRETT, COLLEEN',
    'Naperville, IL',
    'Nashville, TN',
    'Owen Park',
    'Customer confirmed Friday.',
    '07:02',
    0,
  ],
  [
    261160,
    'NAKAMURA, KEN',
    'Lombard, IL',
    'Evanston, IL',
    'Tina Kowalski',
    'Piano board is on the truck.',
    '06:48',
    0,
  ],
]
const at = (hm) => new Date(`2027-06-15T${hm}:00-05:00`).toISOString()
const entry = (id, name, preview, when, unread) => ({
  room: { id: `room-${id}`, entityType: 'shipment', entityId: String(id), lastMessageAt: when },
  lastMessage: { id: `l-${id}`, authorName: name, preview, createdAt: when },
  unreadCount: unread,
  unreadMentionCount: 0,
  following: true,
  muted: false,
})
const room = `/api/v1/chat/rooms/shipment/${S.ORDER}`
const read = new Date(NOW).toISOString()
const api = {
  '/api/v1/chat/inbox': [
    entry(S.ORDER, S.DRIVER.name, chat.at(-1).body, chat.at(-1).createdAt, 0),
    ...others.map(([id, , , , who, text, hm, n]) => entry(id, who, text, at(hm), n)),
  ],
  '/api/v1/chat/summaries': [
    ...S.summaries,
    ...others.map(([orderNum, shipperName, origin, destination]) => ({
      orderNum,
      shipperName,
      origin,
      destination,
      packDate: null,
      loadDate: '2027-06-15',
      deliveryDate: '2027-06-16',
    })),
  ],
  [room]: {
    room: { id: 'room-1', entityType: 'shipment', entityId: String(S.ORDER), lastMessageAt: read },
    membership: { following: true, muted: false, lastReadAt: read },
    unreadCount: 0,
  },
  [`${room}/mentionable`]: PEOPLE,
  [`${room}/read`]: { lastReadAt: read },
  [`${room}/messages`]: (url) => (url.searchParams.get('after') ? [] : chat),
}

await film(
  {
    async office() {
      const page = await office({ now: NOW, path: `/messages/shipment/${S.ORDER}`, api })
      const thread = page.getByRole('region', { name: `Chat for order ${S.ORDER}` })
      await thread.getByText(chat.at(-1).body).waitFor()
      const search = page.getByRole('searchbox', { name: 'Search conversations' })
      const row = page.getByRole('button', { name: /Alvarez/i }).first()
      await shoot(page, 'ms-thread', { thread, row, code: thread.getByText(/Got it, 4417/) })
      await page.getByRole('textbox', { name: 'Message' }).pressSequentially('@Jo')
      const list = page.getByRole('listbox', { name: 'Mention someone' })
      await list.waitFor()
      await shoot(page, 'ms-mention', { list })
      await page.getByRole('textbox', { name: 'Message' }).fill('')
      await search.pressSequentially('whit')
      await page.waitForTimeout(400)
      await shoot(page, 'ms-search', {
        search,
        found: page.getByRole('button', { name: /Whitfield/i }).first(),
      })
    },
    async phone() {
      const page = await phoneChatPage(chat, NOW)
      await shoot(page, 'ms-phone', { code: page.getByText(/Got it, 4417/) })
    },
  },
  'messages.json',
)
