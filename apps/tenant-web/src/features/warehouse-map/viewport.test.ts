import { describe, expect, it } from 'vitest'
import { MAX_ZOOM, nearest, pan, reveal, toMap, zoom, type Box } from './viewport'

const home: Box = { x: 0, y: 0, width: 1000, height: 500 }

describe('zoom', () => {
  it('keeps the point under the cursor still', () => {
    const screen: Box = { x: 0, y: 0, width: 500, height: 250 }
    const client = { x: 100, y: 200 }
    const before = toMap(home, screen, client)
    const after = toMap(zoom(home, home, 2, before), screen, client)
    expect(after.x).toBeCloseTo(before.x)
    expect(after.y).toBeCloseTo(before.y)
  })

  it('stops at the whole plan and at the closest zoom', () => {
    expect(zoom(home, home, 0.1)).toEqual(home)
    expect(zoom(home, home, 1e6).width).toBe(home.width / MAX_ZOOM)
  })
})

describe('pan and reveal', () => {
  const close: Box = { x: 0, y: 0, width: 100, height: 50 }

  it('never leaves the plan', () => {
    expect(pan(close, home, -50, 9999)).toEqual({ ...close, x: 0, y: 450 })
  })

  it('moves only when the target is out of view', () => {
    expect(reveal(close, home, { x: 10, y: 10, width: 10, height: 10 })).toBe(close)
    expect(reveal(close, home, { x: 200, y: 0, width: 20, height: 10 }).x).toBe(120)
  })
})

describe('toMap', () => {
  it('allows for the letterbox around a plan that does not fill the screen', () => {
    // 1000x500 in 500x500: half scale, with 125px above and below.
    const screen: Box = { x: 0, y: 0, width: 500, height: 500 }
    expect(toMap(home, screen, { x: 0, y: 125 })).toEqual({ x: 0, y: 0 })
  })
})

describe('nearest', () => {
  const at = (id: string, x: number, y: number) => ({ id, rect: { x, y, width: 10, height: 10 } })
  const items = [at('a', 0, 0), at('b', 100, 0), at('c', 40, 60), at('d', 0, 100)]

  it('prefers the spot straight ahead, and stops at the edge', () => {
    expect(nearest(items, 'a', 'right')?.id).toBe('b')
    expect(nearest(items, 'a', 'down')?.id).toBe('d')
    expect(nearest(items, 'a', 'left')).toBeNull()
  })
})
