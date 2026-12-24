// Films the Labor crews video.
import { film, shoot } from '../lib.mjs'
import { office } from './office.mjs'

const area = (s) => {
  const [city, region] = s.split(', ')
  return { id: s, city, region, country: 'US', geocoded: true }
}
const crew = (last4, area3, name, areas, mine, company, all, miles) => ({
  phone: `+1${area3}555${last4}`,
  phoneDisplay: `(${area3}) 555-${last4}`,
  name,
  displayName: name,
  nickname: null,
  companyNickname: null,
  email: null,
  serviceAreas: areas.map(area),
  packerCount: 3,
  myRating: mine ? { stars: mine, comment: null, updatedAt: '2027-05-02T00:00:00Z' } : null,
  companyAverageRating: company && { average: company[0], count: company[1] },
  averageRating: all && { average: all[0], count: all[1] },
  addedAt: '2027-01-11T00:00:00Z',
  inMyList: false,
  inCompanyList: true,
  canRemoveFromCompany: false,
  distanceMiles: miles,
})
const crews = [
  crew(
    '0117',
    '405',
    'Bricktown Labor',
    ['Oklahoma City, OK', 'Norman, OK'],
    null,
    [4.2, 5],
    [4.3, 19],
    98,
  ),
  crew(
    '0128',
    '417',
    'Four Corners Crew',
    ['Joplin, MO', 'Springfield, MO'],
    4,
    [4.4, 7],
    [4.5, 22],
    101,
  ),
  crew('0133', '901', 'Bluff City Packers', ['Memphis, TN'], null, [4.6, 9], [4.4, 41], 338),
  crew(
    '0142',
    '918',
    'Green Country Packers',
    ['Tulsa, OK', 'Broken Arrow, OK'],
    5,
    [4.8, 12],
    [4.7, 36],
    3,
  ),
  crew(
    '0156',
    '918',
    'Red Fork Moving Help',
    ['Sapulpa, OK', 'Tulsa, OK'],
    null,
    [4.1, 4],
    [4.0, 11],
    12,
  ),
  crew('0161', '214', 'Trinity Labor', ['Dallas, TX', 'Plano, TX'], null, [4.5, 8], [4.6, 57], 237),
]
const packer = (id, firstName, lastName, n) => ({
  id,
  firstName,
  lastName,
  email: null,
  cidNumber: null,
  cidIssuedOn: null,
  phone: `+1918555${n}`,
  phoneDisplay: `(918) 555-${n}`,
  updatedAt: '2027-05-02T00:00:00Z',
})
const top = crews.find((c) => c.name === 'Green Country Packers')
const nearest = [...crews].sort((a, b) => a.distanceMiles - b.distanceMiles)

await film(
  {
    async labor() {
      const page = await office({
        now: '2027-06-15T10:05:00-05:00',
        path: '/driver-planning/labor',
        api: {
          '/api/v1/labor/company/crews': (url) =>
            url.searchParams.get('q')
              ? { $data: nearest, $meta: { location: { label: 'Tulsa, OK' } } }
              : crews.map(({ distanceMiles: _, ...c }) => c),
          [`/api/v1/labor/crews/${encodeURIComponent(top.phone)}`]: {
            ...top,
            packers: [
              packer('p1', 'Renee', 'Cobb', '0171'),
              packer('p2', 'Luis', 'Herrera', '0172'),
              packer('p3', 'Andre', 'Mills', '0173'),
            ],
          },
        },
      })
      const row = page.getByTestId('labor-crew-row')
      await row.first().waitFor()
      await shoot(page, 'lb-list', { table: page.getByRole('table') })
      const search = page.getByTestId('labor-search')
      await search.fill('Tulsa, OK')
      await page.getByText('Nearest first from Tulsa, OK.').waitFor()
      const heads = page.getByRole('columnheader')
      await shoot(page, 'lb-near', {
        search,
        first: row.first(),
        miles: page.getByText('3 mi', { exact: true }),
        company: row.first().getByText(/4\.8/),
        all: row.first().getByText(/4\.7/),
        companyHead: heads.filter({ hasText: /company/i }),
      })
      await row.first().click()
      const drawer = page.getByTestId('labor-detail-drawer')
      await drawer.getByText('Renee Cobb').waitFor()
      await shoot(page, 'lb-crew', { drawer })
      await drawer.getByText('Andre Mills').scrollIntoViewIfNeeded()
      await shoot(page, 'lb-packers', {
        drawer,
        first: drawer.getByText('Renee Cobb'),
        last: drawer.getByText('Andre Mills'),
      })
    },
  },
  'labor.json',
)
