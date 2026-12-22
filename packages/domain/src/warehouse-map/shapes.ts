import { TOUCHING } from './expand'
import type { ExpandedLayout, LayoutBay, Rect } from './types'

// Plain drawing data. tenant-web turns it into React SVG elements and the API's preview turns it
// into an escaped SVG string, so the two can't draw a layout differently. No colours here: stock
// shading and hold styling are the viewer's.

export type ShapeRole =
  | 'bay'
  | 'zone'
  | 'rack-label'
  | 'zone-label'
  | 'access'
  | 'feature-door'
  | 'feature-column'
  | 'feature-wall'
  | 'feature-label'

export interface RectShape {
  type: 'rect'
  role: ShapeRole
  x: number
  y: number
  width: number
  height: number
  /** Bays and zones: the id stock and search results are keyed by. */
  id?: string
  /** Bays and zones: the position names drawn by this shape. */
  positions?: string[]
}

export interface LineShape {
  type: 'line'
  role: ShapeRole
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface TextShape {
  type: 'text'
  role: ShapeRole
  x: number
  y: number
  text: string
}

export type Shape = RectShape | LineShape | TextShape

export interface LayoutDrawing {
  /** x, y, width, height, with a margin. */
  viewBox: Rect
  shapes: Shape[]
}

// Sizes are fractions of the map's longest side, never drawing units, so a layout looks the same in
// inches, feet or metres. A marker is about as tall as a label (the renderers' text size).
const MARKER_FRACTION = 1 / 60
const MARGIN_FRACTION = 1 / 30

const centre = (r: Rect) => ({ x: r[0] + r[2] / 2, y: r[1] + r[3] / 2 })

/**
 * The edge of a run worked from. "Left" is to the left of the direction of travel, with y growing
 * downwards: going right, left is the top edge; going down, it is the right-hand edge.
 */
function accessLines(bays: LayoutBay[]): LineShape[] {
  const first = bays[0]!
  if (!first.access) return []
  const minX = Math.min(...bays.map((b) => b.rect[0]))
  const minY = Math.min(...bays.map((b) => b.rect[1]))
  const maxX = Math.max(...bays.map((b) => b.rect[0] + b.rect[2]))
  const maxY = Math.max(...bays.map((b) => b.rect[1] + b.rect[3]))
  const top = { x1: minX, y1: minY, x2: maxX, y2: minY }
  const bottom = { x1: minX, y1: maxY, x2: maxX, y2: maxY }
  const leftEdge = { x1: minX, y1: minY, x2: minX, y2: maxY }
  const rightEdge = { x1: maxX, y1: minY, x2: maxX, y2: maxY }
  const sides = {
    right: { left: top, right: bottom },
    left: { left: bottom, right: top },
    down: { left: rightEdge, right: leftEdge },
    up: { left: leftEdge, right: rightEdge },
  }[first.dir]
  const wanted = first.access === 'both' ? [sides.left, sides.right] : [sides[first.access]]
  return wanted.map((l) => ({ type: 'line', role: 'access', ...l }))
}

const same = (a: number, b: number) => Math.abs(a - b) <= TOUCHING

/** Groups a rack's bays into its runs: consecutive bays going the same way. */
function runsOf(bays: LayoutBay[]): LayoutBay[][] {
  const runs: LayoutBay[][] = []
  for (const bay of bays) {
    const last = runs.at(-1)
    const prev = last?.at(-1)
    const continues =
      prev !== undefined &&
      prev.rack === bay.rack &&
      prev.dir === bay.dir &&
      ((bay.dir === 'right' &&
        same(bay.rect[0], prev.rect[0] + prev.rect[2]) &&
        same(bay.rect[1], prev.rect[1])) ||
        (bay.dir === 'left' &&
          same(bay.rect[0] + bay.rect[2], prev.rect[0]) &&
          same(bay.rect[1], prev.rect[1])) ||
        (bay.dir === 'down' &&
          same(bay.rect[1], prev.rect[1] + prev.rect[3]) &&
          same(bay.rect[0], prev.rect[0])) ||
        (bay.dir === 'up' &&
          same(bay.rect[1] + bay.rect[3], prev.rect[1]) &&
          same(bay.rect[0], prev.rect[0])))
    if (continues) last!.push(bay)
    else runs.push([bay])
  }
  return runs
}

export function layoutToShapes(expanded: ExpandedLayout): LayoutDrawing {
  const shapes: Shape[] = []
  const [bx, by, bw, bh] = expanded.bounds
  const span = Math.max(bw, bh) || 1
  const marker = span * MARKER_FRACTION
  const margin = span * MARGIN_FRACTION

  for (const b of expanded.bays) {
    shapes.push({
      type: 'rect',
      role: 'bay',
      id: b.id,
      x: b.rect[0],
      y: b.rect[1],
      width: b.rect[2],
      height: b.rect[3],
      positions: b.positions,
    })
  }
  for (const run of runsOf(expanded.bays)) shapes.push(...accessLines(run))
  const labelled = new Set<string>()
  for (const b of expanded.bays) {
    if (labelled.has(b.rack)) continue
    labelled.add(b.rack)
    shapes.push({ type: 'text', role: 'rack-label', ...centre(b.rect), text: b.rack })
  }

  for (const z of expanded.zones) {
    shapes.push({
      type: 'rect',
      role: 'zone',
      id: `zone:${z.name}`,
      x: z.rect[0],
      y: z.rect[1],
      width: z.rect[2],
      height: z.rect[3],
      positions: [z.name],
    })
    shapes.push({ type: 'text', role: 'zone-label', ...centre(z.rect), text: z.name })
  }

  for (const f of expanded.layout.features ?? []) {
    const [x, y] = f.at
    const square = {
      type: 'rect' as const,
      x: x - marker / 2,
      y: y - marker / 2,
      width: marker,
      height: marker,
    }
    if (f.kind === 'door') {
      shapes.push({ ...square, role: 'feature-door' })
      if (f.label)
        shapes.push({ type: 'text', role: 'feature-label', x, y: y - marker * 1.25, text: f.label })
    } else if (f.kind === 'column') {
      shapes.push({ ...square, role: 'feature-column' })
    } else if (f.kind === 'wall') {
      if (f.to)
        shapes.push({ type: 'line', role: 'feature-wall', x1: x, y1: y, x2: f.to[0], y2: f.to[1] })
    } else if (f.label) {
      shapes.push({ type: 'text', role: 'feature-label', x, y, text: f.label })
    }
  }

  return { viewBox: [bx - margin, by - margin, bw + 2 * margin, bh + 2 * margin], shapes }
}
