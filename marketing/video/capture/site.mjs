/* global Buffer, console, process, URL */
// Website versions of rendered videos:  node capture/site.mjs [outDir] [name …]
// Smaller mp4s plus still images with a play button, for apps/company-web.
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
const { chromium } = createRequire(new URL('../../../apps/e2e/package.json', import.meta.url))(
  '@playwright/test',
)
const run = promisify(execFile)
const ffmpeg = (...args) => run('npx', ['remotion', 'ffmpeg', '-y', '-v', 'error', ...args])

// at: the second to use as the still. width/left enlarge it so the caption, which the
// browser's player bar would half cover, falls outside the picture.
const SITE = {
  operations: { at: 72, width: 1564, left: -284 },
  'driver-app': { at: 32, width: 1280, left: 0 },
  reporting: { at: 8, width: 1564, left: -142 },
  automation: { at: 8, width: 1564, left: -142 },
}
const [
  outDir = new URL('../../../apps/company-web/assets/videos', import.meta.url).pathname,
  ...want
] = process.argv.slice(2)
const names = want.length ? want : Object.keys(SITE)
const unknown = names.filter((n) => !SITE[n])
if (unknown.length) throw new Error(`Not a website video: ${unknown.join(', ')}`)

await mkdir(outDir, { recursive: true })
const tmp = await mkdtemp(join(tmpdir(), 'site-'))
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
try {
  for (const name of names) {
    const source = `out/${name}-silent.mp4`
    const { at, width, left } = SITE[name]
    // prettier-ignore
    await ffmpeg('-i', source, '-an', '-c:v', 'libx264', '-preset', 'slow', '-crf', '27',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(outDir, `${name}.mp4`))
    const frame = join(tmp, `${name}.png`)
    await ffmpeg('-ss', String(at), '-i', source, '-frames:v', '1', frame)
    const png = Buffer.from(await readFile(frame)).toString('base64')
    await page.setContent(`<body style="margin:0;background:#000">
      <div style="width:1280px;height:720px;overflow:hidden">
        <img src="data:image/png;base64,${png}" style="width:${width}px;margin-left:${left}px;display:block;opacity:.86">
      </div>
      <svg width="180" height="180" viewBox="0 0 180 180" style="position:absolute;left:550px;top:270px">
        <circle cx="90" cy="90" r="84" fill="#285785" stroke="#fff" stroke-width="7"/>
        <path d="M70 52 L130 90 L70 128 Z" fill="#fff" stroke="#fff" stroke-width="6" stroke-linejoin="round"/>
      </svg>`)
    await page.screenshot({ path: join(outDir, `${name}.jpg`), type: 'jpeg', quality: 78 })
    console.log(`✔ ${name}`)
  }
} finally {
  await browser.close()
  await rm(tmp, { recursive: true, force: true })
}
