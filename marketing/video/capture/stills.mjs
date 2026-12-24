/* global console, process, URL */
// Review frames without a full render:  node capture/stills.mjs <VideoId> <outDir> 3 14.5 40
import { bundle } from '@remotion/bundler'
import { openBrowser, renderStill, selectComposition } from '@remotion/renderer'
import { mkdir } from 'node:fs/promises'
const [id, out, ...secs] = process.argv.slice(2)
await mkdir(out, { recursive: true })
const serveUrl = await bundle({ entryPoint: new URL('../src/index.ts', import.meta.url).pathname })
const puppeteerInstance = await openBrowser('chrome')
const composition = await selectComposition({ serveUrl, id, puppeteerInstance })
console.log(`${composition.durationInFrames / composition.fps} s`)
let failed = false
const queue = [...secs]
await Promise.all(
  [1, 2, 3, 4].map(async () => {
    for (let t; (t = queue.shift());)
      await renderStill({
        serveUrl,
        composition,
        puppeteerInstance,
        frame: Math.round(t * composition.fps),
        output: `${out}/${t.padStart(5, '0')}.png`,
        scale: 0.5,
      }).catch((e) => {
        failed = true
        console.error(`✘ ${t}s: ${e.message.slice(0, 300)}`)
      })
  }),
)
await puppeteerInstance.close({ silent: true })
process.exit(failed ? 1 : 0)
