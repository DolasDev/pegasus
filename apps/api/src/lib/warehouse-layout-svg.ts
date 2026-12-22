// ---------------------------------------------------------------------------
// The preview SVG for POST /warehouse-layouts/preview: the same drawing tenant-web renders
// (layoutToShapes), as a standalone file the CLI writes and opens. Every text node and
// attribute value is escaped, because layout text is tenant-authored.
// ---------------------------------------------------------------------------

import type { LayoutDrawing, Shape } from '@pegasus/domain'

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]!)
const num = (n: number) => String(Math.round(n * 1000) / 1000)

// Line widths are screen pixels and text is a fraction of the map, as in tenant-web's FloorPlan, so
// the units a layout is written in don't change how it looks.
const style = (textSize: number) =>
  [
    'rect,line{vector-effect:non-scaling-stroke}',
    '.bay{fill:#f4f4f5;stroke:#52525b;stroke-width:1}',
    '.zone{fill:#eff6ff;stroke:#2563eb;stroke-width:1;stroke-dasharray:4 2}',
    '.access{stroke:#16a34a;stroke-width:3}',
    '.feature-wall{stroke:#18181b;stroke-width:4}',
    '.feature-door{fill:#f59e0b}',
    '.feature-column{fill:#71717a}',
    `text{font:${num(textSize)}px sans-serif;text-anchor:middle;dominant-baseline:middle;fill:#18181b}`,
  ].join('')

function element(s: Shape): string {
  switch (s.type) {
    case 'rect': {
      const id = s.id === undefined ? '' : ` data-id="${esc(s.id)}"`
      return `<rect class="${s.role}"${id} x="${num(s.x)}" y="${num(s.y)}" width="${num(s.width)}" height="${num(s.height)}"/>`
    }
    case 'line':
      return `<line class="${s.role}" x1="${num(s.x1)}" y1="${num(s.y1)}" x2="${num(s.x2)}" y2="${num(s.y2)}"/>`
    case 'text':
      return `<text class="${s.role}" x="${num(s.x)}" y="${num(s.y)}">${esc(s.text)}</text>`
  }
}

export function renderPreviewSvg(drawing: LayoutDrawing, title: string): string {
  const [, , width, height] = drawing.viewBox
  const viewBox = drawing.viewBox.map(num).join(' ')
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">`,
    `<title>${esc(title)}</title>`,
    `<style>${style(Math.max(width, height) / 60)}</style>`,
    ...drawing.shapes.map(element),
    '</svg>',
  ].join('\n')
}
