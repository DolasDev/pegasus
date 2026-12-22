// ---------------------------------------------------------------------------
// Pan, zoom and arrow-key movement for the floor plan, as pure functions on an SVG viewBox.
// The view never zooms out past the whole plan or pans off it.
// ---------------------------------------------------------------------------

export interface Box {
  x: number
  y: number
  width: number
  height: number
}
export interface XY {
  x: number
  y: number
}

export const MAX_ZOOM = 20
export const ZOOM_STEP = 1.4

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)

function within(view: Box, home: Box): Box {
  return {
    ...view,
    x: clamp(view.x, home.x, home.x + home.width - view.width),
    y: clamp(view.y, home.y, home.y + home.height - view.height),
  }
}

/** Zooms by `factor` (> 1 is closer), keeping `about` (map coordinates) still. */
export function zoom(view: Box, home: Box, factor: number, about?: XY): Box {
  const scale = clamp((home.width / view.width) * factor, 1, MAX_ZOOM)
  const width = home.width / scale
  const height = home.height / scale
  const at = about ?? { x: view.x + view.width / 2, y: view.y + view.height / 2 }
  const k = width / view.width
  return within(
    { x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k, width, height },
    home,
  )
}

export function pan(view: Box, home: Box, dx: number, dy: number): Box {
  return within({ ...view, x: view.x + dx, y: view.y + dy }, home)
}

/** Moves the view only as far as needed to show `target`. */
export function reveal(view: Box, home: Box, target: Box): Box {
  const shift = (from: number, size: number, tFrom: number, tSize: number) => {
    if (tFrom < from) return tFrom - from
    const over = tFrom + tSize - (from + size)
    return over > 0 ? over : 0
  }
  const dx = shift(view.x, view.width, target.x, target.width)
  const dy = shift(view.y, view.height, target.y, target.height)
  return dx === 0 && dy === 0 ? view : pan(view, home, dx, dy)
}

/** Map units per screen pixel, for an SVG drawn with preserveAspectRatio "xMidYMid meet". */
export function unitsPerPixel(view: Box, screen: Box): number {
  if (screen.width === 0 || screen.height === 0) return 0
  return Math.max(view.width / screen.width, view.height / screen.height)
}

/** A screen point in map coordinates. */
export function toMap(view: Box, screen: Box, client: XY): XY {
  const k = unitsPerPixel(view, screen)
  return {
    x: view.x + view.width / 2 + (client.x - screen.x - screen.width / 2) * k,
    y: view.y + view.height / 2 + (client.y - screen.y - screen.height / 2) * k,
  }
}

export type Direction = 'left' | 'right' | 'up' | 'down'

/** The nearest box in a direction, preferring ones straight ahead; null at the edge. */
export function nearest<T extends { id: string; rect: Box }>(
  items: readonly T[],
  fromId: string,
  direction: Direction,
): T | null {
  const from = items.find((i) => i.id === fromId)
  if (!from) return null
  const centre = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })
  const a = centre(from.rect)
  let best: T | null = null
  let bestScore = Infinity
  for (const item of items) {
    if (item === from) continue
    const b = centre(item.rect)
    const dx = b.x - a.x
    const dy = b.y - a.y
    const [ahead, aside] = {
      right: [dx, dy],
      left: [-dx, dy],
      down: [dy, dx],
      up: [-dy, dx],
    }[direction] as [number, number]
    if (ahead <= 0) continue
    const score = ahead + 2 * Math.abs(aside)
    if (score < bestScore) {
      best = item
      bestScore = score
    }
  }
  return best
}
