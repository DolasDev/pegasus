import { describe, it, expect } from 'vitest'
import { expandLayout, layoutToShapes, type Rect, type WarehouseLayout } from '../index'

const base: WarehouseLayout = {
  formatVersion: 1,
  title: 'Test warehouse',
  racks: [
    {
      id: 'A',
      access: 'left',
      runs: [{ start: [0, 0], dir: 'right', bay: [100, 40], levels: [2, 1] }],
    },
  ],
  zones: [{ location: 'Bin 8', rect: [300, 0, 50, 50] }],
}

const shapesOf = (l: WarehouseLayout) => layoutToShapes(expandLayout(l))

describe('layoutToShapes', () => {
  it('draws one rect per bay, carrying the names of its positions', () => {
    const bays = shapesOf(base).shapes.filter((s) => s.role === 'bay')
    expect(bays).toEqual([
      {
        type: 'rect',
        role: 'bay',
        id: 'A:1',
        x: 0,
        y: 0,
        width: 100,
        height: 40,
        positions: ['A-1', 'A-2'],
      },
      {
        type: 'rect',
        role: 'bay',
        id: 'A:2',
        x: 100,
        y: 0,
        width: 100,
        height: 40,
        positions: ['A-3'],
      },
    ])
  })

  it('labels each rack once, at its first bay', () => {
    const labels = shapesOf(base).shapes.filter((s) => s.role === 'rack-label')
    expect(labels).toEqual([{ type: 'text', role: 'rack-label', x: 50, y: 20, text: 'A' }])
  })

  it('draws a zone as a rect with its location name', () => {
    const s = shapesOf(base).shapes
    expect(s).toContainEqual({
      type: 'rect',
      role: 'zone',
      id: 'zone:Bin 8',
      x: 300,
      y: 0,
      width: 50,
      height: 50,
      positions: ['Bin 8'],
    })
    expect(s).toContainEqual({ type: 'text', role: 'zone-label', x: 325, y: 25, text: 'Bin 8' })
  })

  it.each([
    ['right', 'left', [0, 0, 200, 0]],
    ['right', 'right', [0, 40, 200, 40]],
    ['down', 'left', [40, 0, 40, 200]],
    ['down', 'right', [0, 0, 0, 200]],
    ['left', 'left', [-200, 40, 0, 40]],
    ['up', 'left', [0, -200, 0, 0]],
  ] as const)('marks the access side of a %s run on its %s', (dir, access, line) => {
    const l: WarehouseLayout = {
      ...base,
      zones: [],
      racks: [{ id: 'A', access, runs: [{ start: [0, 0], dir, bay: [100, 40], levels: [1, 1] }] }],
    }
    const lines = shapesOf(l).shapes.filter((s) => s.role === 'access')
    expect(lines).toEqual([
      { type: 'line', role: 'access', x1: line[0], y1: line[1], x2: line[2], y2: line[3] },
    ])
  })

  it.each(['right', 'left', 'down', 'up'] as const)(
    'treats a %s run in metres as one run, with no false overlaps',
    (dir) => {
      const expanded = expandLayout({
        ...base,
        units: 'm',
        zones: [],
        racks: [
          {
            id: 'A',
            access: 'left',
            runs: [{ start: [28.1, 28.1], dir, bay: [0.41, 1.04], levels: Array(20).fill(1) }],
          },
        ],
      })
      expect(expanded.warnings).toEqual([])
      const lines = layoutToShapes(expanded).shapes.filter((s) => s.role === 'access')
      expect(lines).toHaveLength(1)
    },
  )

  it('marks both sides when access is both, and none when unset', () => {
    const both = shapesOf({ ...base, racks: [{ ...base.racks[0]!, access: 'both' }] })
    expect(both.shapes.filter((s) => s.role === 'access')).toHaveLength(2)
    const { access: _unused, ...noAccess } = base.racks[0]!
    const none = shapesOf({ ...base, racks: [noAccess] })
    expect(none.shapes.filter((s) => s.role === 'access')).toEqual([])
  })

  it('draws features: a door and a label as text, a wall as a line, a column as a small rect', () => {
    const s = shapesOf({
      ...base,
      features: [
        { kind: 'door', at: [10, 500], label: 'Dock 1' },
        { kind: 'label', at: [20, 600], label: 'Office' },
        { kind: 'wall', at: [0, 700], to: [100, 700] },
        { kind: 'column', at: [50, 800] },
        { kind: 'door', at: [10, 900] },
      ],
    }).shapes.filter((x) => x.role.startsWith('feature'))
    expect(s).toEqual([
      { type: 'rect', role: 'feature-door', x: 2.5, y: 492.5, width: 15, height: 15 },
      { type: 'text', role: 'feature-label', x: 10, y: 481.25, text: 'Dock 1' },
      { type: 'text', role: 'feature-label', x: 20, y: 600, text: 'Office' },
      { type: 'line', role: 'feature-wall', x1: 0, y1: 700, x2: 100, y2: 700 },
      { type: 'rect', role: 'feature-column', x: 42.5, y: 792.5, width: 15, height: 15 },
      { type: 'rect', role: 'feature-door', x: 2.5, y: 892.5, width: 15, height: 15 },
    ])
  })

  it('ignores a wall with no end point and a label with no text', () => {
    const s = shapesOf({
      ...base,
      features: [
        { kind: 'wall', at: [0, 0] },
        { kind: 'label', at: [5, 5] },
      ],
    })
    expect(s.shapes.filter((x) => x.role.startsWith('feature'))).toEqual([])
  })

  it('gives a viewBox around everything with a margin', () => {
    const wide = { ...base, zones: [{ location: 'Bin 8', rect: [550, 0, 50, 50] as Rect }] }
    expect(shapesOf(wide).viewBox).toEqual([-20, -20, 640, 90])
  })

  it.each([
    ['ft', 1 / 12],
    ['cm', 2.54],
    ['m', 0.0254],
  ] as const)('draws the same picture whether the layout is in inches or %s', (units, k) => {
    const scaled = (n: number) => n * k
    const inches: WarehouseLayout = {
      ...base,
      features: [
        { kind: 'door', at: [10, 500], label: 'Dock 1' },
        { kind: 'column', at: [50, 300] },
      ],
    }
    const other: WarehouseLayout = {
      ...inches,
      units,
      racks: [
        {
          id: 'A',
          access: 'left',
          runs: [{ start: [0, 0], dir: 'right', bay: [scaled(100), scaled(40)], levels: [2, 1] }],
        },
      ],
      zones: [{ location: 'Bin 8', rect: [scaled(300), 0, scaled(50), scaled(50)] }],
      features: [
        { kind: 'door', at: [scaled(10), scaled(500)], label: 'Dock 1' },
        { kind: 'column', at: [scaled(50), scaled(300)] },
      ],
    }
    const a = shapesOf(inches)
    const b = shapesOf(other)
    a.viewBox.forEach((n, i) => expect(b.viewBox[i]! / k).toBeCloseTo(n, 6))
    expect(b.shapes).toHaveLength(a.shapes.length)
    a.shapes.forEach((shape, i) => {
      for (const [key, value] of Object.entries(shape)) {
        const got = (b.shapes[i] as unknown as Record<string, unknown>)[key]
        if (typeof value === 'number') expect((got as number) / k).toBeCloseTo(value, 6)
        else expect(got).toEqual(value)
      }
    })
  })

  it('still gives a visible viewBox when everything is at one point', () => {
    const point: WarehouseLayout = {
      ...base,
      racks: [],
      zones: [],
      features: [{ kind: 'column', at: [5, 5] }],
    }
    const [, , width, height] = shapesOf(point).viewBox
    expect(width).toBeGreaterThan(0)
    expect(height).toBeGreaterThan(0)
  })
})
