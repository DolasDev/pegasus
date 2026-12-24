/* global localStorage */
// Opens the office web app as Dana, for every web feature video.
import { appOrigin, open } from '../lib.mjs'
import { OFFICE } from '../story.mjs'
import { REFS } from './longhaul.mjs'

/** Background calls no video is about, answered as "nothing yet". */
const QUIET = {
  '/api/v1/chat/inbox': [],
  '/api/v1/me/activity/unseen-count': 0,
  '/api/v1/support/threads': [],
  '/api/v1/onprem/longhaul/users/me': {
    windows_user: 'demo',
    driver_name: OFFICE.name,
    code: 31,
    first_name: 'Dana',
    last_name: 'Reyes',
  },
  '/api/v1/onprem/longhaul/version': { version: 'demo' },
  '/api/v1/onprem/longhaul/reference-data': REFS,
  '/api/v1/onprem/longhaul/shipment-filters/default': null,
}

/** `api`: path -> the `data` to answer, or a function of (URL, request). */
export async function office({ now, path, api, permissions = [], capabilities = {} }) {
  const origin = await appOrigin('web')
  const page = await open({
    origin,
    viewport: { width: 1440, height: 810 },
    mobile: false,
    now,
    st: {},
    permissions: {
      roles: ['tenant_admin'],
      permissions: ['chat:read', 'chat:post', ...permissions],
      capabilities: { longhaul: true, reporting: false, ...capabilities },
      userId: OFFICE.userId,
    },
    answer: (_method, p, _st, url, req) => {
      const a = { ...QUIET, ...api }[p]
      return typeof a === 'function' ? a(url, req) : a
    },
    // The icon-only menu leaves more room for the feature.
    init: () => localStorage.setItem('pegasus.sidebar.collapsed', '1'),
  })
  await page.goto(origin + path)
  return page
}
