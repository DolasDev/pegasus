/* global console, process, URL, document, localStorage */
// Shared by every filming script. Films the REAL Pegasus screens: drives the exported driver app and the e2e-mode
// office build in Chromium, answering every API call from a story file. Writes PNGs
// plus boxes.json (or <video>.json) (where things are on screen, for the cursor and zooms).
// An API call the story does not cover fails the run instead of shipping a gap.
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TENANT, TZ } from './story.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const { chromium } = createRequire(join(REPO, 'apps/e2e/package.json'))('@playwright/test')
const OUT = resolve(HERE, '../public/shots')
await mkdir(OUT, { recursive: true })

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
}
const serve = (root) => {
  if (!existsSync(join(root, 'index.html'))) throw new Error(`No build at ${root}; see README`)
  return new Promise((ok) => {
    const s = createServer(async (req, res) => {
      let f = join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname))
      if (!extname(f) || !existsSync(f)) f = join(root, 'index.html')
      res
        .writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream' })
        .end(await readFile(f))
    }).listen(0, '127.0.0.1', () => ok(s))
  })
}

const gaps = new Set()
const boxes = {}
/** Never on screen: the test identity, internal words, and broken values. */
const NEVER = /e2e|legacy|pegii|undefined|\bNaN\b|Invalid Date/i

export async function open({ origin, viewport, mobile, now, st, permissions, answer, init }) {
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: 3,
    isMobile: mobile,
    hasTouch: mobile,
    colorScheme: 'light',
    locale: 'en-US',
    timezoneId: TZ,
  })
  st.lenient = (m, p) => {
    gaps.add(`(defaulted to empty) ${m} ${p}`)
    return []
  }
  await ctx.route('**/config.json', (r) =>
    r.fulfill({
      json: {
        apiUrl: origin,
        cognito: {
          region: 'us-east-1',
          userPoolId: 'x',
          clientId: 'x',
          domain: 'https://x.invalid',
          redirectUri: `${origin}/cb`,
        },
      },
    }),
  )
  await ctx.route(/\/api\//, (r) => {
    const u = new URL(r.request().url())
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': '*',
    }
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
    if (u.pathname === '/api/v1/me/permissions') return r.fulfill({ headers, json: permissions })
    const data = answer(
      r.request().method(),
      u.pathname,
      {
        ...st,
        after: u.searchParams.get('after'),
      },
      u,
      r.request(),
    )
    if (data === undefined) {
      gaps.add(`UNANSWERED ${r.request().method()} ${u.pathname}`)
      return r.fulfill({ status: 500, headers, json: {} })
    }
    const { $meta, $data } = data?.$meta ? data : { $data: data }
    return r.fulfill({
      headers,
      json: { data: $data, meta: { count: 1, limit: 50, failedSources: [], ...$meta } },
    })
  })
  // The e2e build signs in as "E2E Test Tenant"; show the invented company instead.
  if (!mobile)
    await ctx.route('**/assets/*.js', async (r) => {
      const res = await r.fetch()
      return r.fulfill({
        response: res,
        body: (await res.text())
          .replaceAll('E2E Test Tenant', TENANT)
          .replaceAll('e2e-admin@example.com', 'dana@rivergate.example'),
      })
    })
  const page = await ctx.newPage()
  if (init) await page.addInitScript(init)
  await page.clock.setFixedTime(new Date(now))
  if (mobile) {
    const session = {
      sub: 'demo',
      tenantId: 'demo',
      tenantName: TENANT,
      roleNames: ['driver'],
      role: 'driver',
      email: 'joe@rivergate.example',
      expiresAt: 4102444800,
      ssoProvider: null,
      token: 'demo-not-a-credential',
    }
    await page.addInitScript(
      (s) => localStorage.setItem('pegasus_session', JSON.stringify(s)),
      session,
    )
  }
  return page
}
// Linux Chromium falls back to DejaVu, which is wide enough to wrap labels that
// fit on a real phone. Roboto is what Android renders; emoji need their own font.
const b64 = async (f) =>
  (await readFile(resolve(HERE, '../node_modules/@fontsource', f))).toString('base64')
const roboto = await Promise.all(
  [400, 500, 700].map(async (w) =>
    [`latin`, `latin-ext`, `math`, `symbols`].reduce(async (acc, sub) => {
      const f = `roboto/files/roboto-${sub}-${w}-normal.woff2`
      if (!existsSync(resolve(HERE, '../node_modules/@fontsource', f))) return acc
      return (
        (await acc) +
        `@font-face{font-family:Roboto${sub === 'latin' ? '' : '-' + sub};font-weight:${w};src:url(data:font/woff2;base64,${await b64(f)})}`
      )
    }, Promise.resolve('')),
  ),
)
// The .woff files: Chromium draws blanks from this package's .woff2 ones.
const emojiCss = await readFile(
  resolve(HERE, '../node_modules/@fontsource/noto-color-emoji/400.css'),
  'utf8',
)
const emojiFaces = await Promise.all(
  [...emojiCss.matchAll(/@font-face\s*{[^}]*}/g)].map(async ([face]) => {
    const f = face.match(/files\/([^)]+\.woff)\)/)?.[1]
    return f
      ? face.replace(
          /src:[^;]+;/,
          `src:url(data:font/woff;base64,${await b64('noto-color-emoji/files/' + f)});`,
        )
      : ''
  }),
)
const FONTS =
  roboto.join('') +
  emojiFaces.join('') +
  `*:not(.fas):not(.far):not(.fab){font-family:Roboto,'Noto Color Emoji','Roboto-latin-ext','Roboto-math','Roboto-symbols',sans-serif!important}`
const still =
  '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}'
export async function shoot(page, name, marks = {}) {
  await page.addStyleTag({ content: still + FONTS })
  await page.evaluate(() => Promise.all([...document.fonts].map((f) => f.load())).then(() => {}))
  await page.waitForTimeout(700)
  const bad = (await page.locator('body').innerText()).match(NEVER)
  if (bad) throw new Error(`${name}: "${bad[0]}" is on screen`)
  await page.screenshot({ path: join(OUT, `${name}.png`) })
  boxes[name] = {}
  for (const [k, loc] of Object.entries(marks)) {
    const b = await loc.first().boundingBox()
    if (!b) throw new Error(`${name}: "${k}" is not on screen`)
    boxes[name][k] = b
  }
  console.log('✔', name)
}

const srv = {}
const browser = await chromium.launch()
/** Start the build an app needs; returns its origin. */
export async function appOrigin(app) {
  srv[app] ??= serve(join(REPO, app === 'phone' ? 'apps/mobile/dist-web' : 'apps/tenant-web/dist'))
  return `http://127.0.0.1:${(await srv[app]).address().port}`
}

/** Run every job at once, write the boxes, and fail on any gap. */
export async function film(jobs, boxesFile, also = {}) {
  Object.assign(boxes, also)
  const names = Object.keys(jobs)
  const results = await Promise.allSettled(names.map((n) => jobs[n]()))
  await browser.close()
  for (const p of Object.values(srv)) (await p).close()
  await writeFile(join(OUT, boxesFile), JSON.stringify(boxes, null, 2))
  if (gaps.size) console.log([...gaps].sort().join('\n'))
  results.forEach(
    (r, i) =>
      r.status === 'rejected' &&
      console.error(`✘ ${names[i]}: ${String(r.reason.message).slice(0, 500)}`),
  )
  if (
    results.some((r) => r.status === 'rejected') ||
    [...gaps].some((g) => g.startsWith('UNANSWERED'))
  )
    process.exit(1)
}
