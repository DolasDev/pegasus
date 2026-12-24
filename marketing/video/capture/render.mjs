/* global console, process, URL */
// Full renders:  node capture/render.mjs            (every video)
//                node capture/render.mjs Labor …    (just these)
import { bundle } from '@remotion/bundler'
import { getCompositions, renderMedia } from '@remotion/renderer'
const serveUrl = await bundle({ entryPoint: new URL('../src/index.ts', import.meta.url).pathname })
const want = process.argv.slice(2)
const all = await getCompositions(serveUrl)
const unknown = want.filter((id) => !all.some((c) => c.id === id))
if (unknown.length) throw new Error(`No such video: ${unknown.join(', ')}`)
const slug = (id) => id.replace(/(?<!^)([A-Z])/g, '-$1').toLowerCase()
for (const composition of all.filter((c) => !want.length || want.includes(c.id))) {
  const outputLocation = `out/${slug(composition.id)}-silent.mp4`
  await renderMedia({
    serveUrl,
    composition,
    codec: 'h264',
    crf: 18,
    muted: true,
    concurrency: 4,
    outputLocation,
  })
  console.log(`✔ ${outputLocation}  ${composition.durationInFrames / composition.fps} s`)
}
