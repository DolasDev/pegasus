/* global structuredClone, URL */
// Films the Local Dispatch video: the driver video's board, plus gaps to spot.
import { readFile } from 'node:fs/promises'
import { film, shoot } from '../lib.mjs'
import * as S from '../story.mjs'
import { office } from './office.mjs'

const day = S.board(true)
// Marcus's first job needs one more helper; two jobs have no driver or truck yet.
const short = day.jobs.find((j) => j.orderNum === 261131)
short.helpers.pop()
short.confirmed = false
const open = (id, orderNum, shipperName, services, min, max, from, to, helpers) => ({
  ...structuredClone(short),
  id,
  orderNum,
  shipperName,
  services,
  confirmed: false,
  eta: { min, max },
  origin: { city: from, state: 'IL' },
  destination: { city: to, state: 'IL' },
  needs: { trucks: 1, trailers: null, drivers: 1, helpers },
  drivers: [],
  helpers: [],
})
day.jobs.push(
  open(8, 261163, 'Brandt, Olivia', ['PACK'], '10:00', '12:00', 'Evanston', 'Glenview', 1),
  open(9, 261158, 'Castellano, Vic', ['LOAD'], '13:00', '15:00', 'Oak Lawn', 'Skokie', 2),
)

await film(
  {
    async board() {
      const page = await office({
        now: '2027-06-15T08:20:00-05:00',
        path: '/driver-planning/local-dispatch',
        api: { '/api/v1/onprem/longhaul/local-dispatch/board': day },
      })
      await page.getByTestId('local-job-arrived').waitFor()
      const card = (n) => page.getByTestId('local-job-card').filter({ hasText: String(n) })
      await shoot(page, 'ld-board', {
        unassigned: page.getByRole('region', { name: 'Unassigned' }),
        shortCard: card(261131),
        short: card(261131).getByText(/^Helpers 1\/2$/),
        arrivedCard: card(S.ORDER),
        arrived: page.getByTestId('local-job-arrived'),
      })
      // The panel scrolls inside itself: go to its trucks.
      const pool = page.getByRole('complementary', { name: 'Crew and equipment' })
      await pool.evaluate((el) => (el.scrollTop = el.scrollHeight))
      await shoot(page, 'ld-pool', { pool })
    },
  },
  'local-dispatch.json',
  // The phone shot comes from the driver video's capture; run that first.
  JSON.parse(await readFile(new URL('../../public/shots/boxes.json', import.meta.url), 'utf8')),
)
