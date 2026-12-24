/* global process, URL */
// Puts review frames on one sheet:  node capture/sheet.mjs <framesDir> <out.png> [columns]
import { createRequire } from 'node:module'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
const { chromium } = createRequire(new URL('../../../apps/e2e/package.json', import.meta.url))(
  '@playwright/test',
)
const [dir, out, cols = '2'] = process.argv.slice(2)
const names = (await readdir(dir))
  .filter((f) => f.endsWith('.png'))
  .sort((a, b) => parseFloat(a) - parseFloat(b))
const imgs = await Promise.all(
  names.map(
    async (n) =>
      `<figure><img src="data:image/png;base64,${(await readFile(join(dir, n))).toString('base64')}"><figcaption>${n}</figcaption></figure>`,
  ),
)
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 960 * cols, height: 600 } })
await page.setContent(
  `<style>body{margin:0;display:grid;grid-template-columns:repeat(${cols},1fr);gap:6px;font:16px sans-serif}figure{margin:0}img{width:100%}</style>${imgs.join('')}`,
)
await page.screenshot({ path: out, fullPage: true })
await browser.close()
