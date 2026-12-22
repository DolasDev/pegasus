import { describe, it, expect } from 'vitest'
import {
  expandLayout,
  normalizeLocationName,
  WAREHOUSE_LAYOUT_LIMITS,
  type WarehouseLayout,
} from '../index'

// An invented warehouse: two racks, one zone. Not RVS's (their chart names other
// businesses, and the SDK docs are public).
function layout(over: Partial<WarehouseLayout> = {}): WarehouseLayout {
  return {
    formatVersion: 1,
    title: 'Test warehouse',
    racks: [
      {
        id: 'A',
        runs: [{ start: [0, 0], dir: 'right', bay: [100, 40], levels: [2, 3] }],
      },
      {
        id: 'B',
        name: 'B{bay:2}-{level}',
        access: 'left',
        runs: [{ start: [0, 100], dir: 'down', bay: [50, 40], levels: [1] }],
      },
    ],
    zones: [{ location: 'Open floor', rect: [300, 0, 80, 60] }],
    ...over,
  }
}

const names = (l: WarehouseLayout) => expandLayout(l).positions.map((p) => p.name)

describe('expandLayout — naming', () => {
  it('counts {n} from the ground up within a bay, then on to the next bay', () => {
    const r = expandLayout(layout())
    expect(r.errors).toEqual([])
    expect(r.positions.filter((p) => p.rack === 'A').map((p) => [p.name, p.bay, p.level])).toEqual([
      ['A-1', 1, 1],
      ['A-2', 1, 2],
      ['A-3', 2, 1],
      ['A-4', 2, 2],
      ['A-5', 2, 3],
    ])
  })

  it('continues {n} and {bay} across a rack\u2019s runs', () => {
    const l = layout({
      racks: [
        {
          id: 'C',
          name: '{rack}{bay}.{level}#{n}',
          runs: [
            { start: [0, 0], dir: 'right', bay: [10, 10], levels: [1] },
            { start: [0, 50], dir: 'right', bay: [10, 10], levels: [2] },
          ],
        },
      ],
      zones: [],
    })
    expect(names(l)).toEqual(['C1.1#1', 'C2.1#2', 'C2.2#3'])
  })

  it('pads with zeros for {token:width}', () => {
    expect(names(layout()).filter((n) => n.startsWith('B'))).toEqual(['B01-1'])
  })

  it('takes a zone\u2019s location as its name, trimmed', () => {
    const r = expandLayout(layout({ zones: [{ location: '  Bin 8 ', rect: [300, 0, 10, 10] }] }))
    expect(r.zones.map((z) => z.name)).toEqual(['Bin 8'])
  })

  it('refuses an unknown template token', () => {
    const r = expandLayout(
      layout({ racks: [{ id: 'A', name: '{aisle}-{n}', runs: layout().racks[0]!.runs }] }),
    )
    expect(r.errors).toEqual([
      expect.objectContaining({
        code: 'UNKNOWN_NAME_TOKEN',
        rack: 'A',
        message: expect.stringContaining('{aisle}'),
      }),
    ])
    expect(r.positions.filter((p) => p.rack === 'A')).toEqual([])
  })

  it('refuses padding wider than the limit instead of building a huge name', () => {
    const r = expandLayout(
      layout({ racks: [{ id: 'A', name: '{rack}-{n:300000000}', runs: layout().racks[0]!.runs }] }),
    )
    expect(r.errors).toEqual([
      expect.objectContaining({
        code: 'UNKNOWN_NAME_TOKEN',
        rack: 'A',
        message: expect.stringContaining('{n:300000000}'),
      }),
    ])
    expect(r.positions.filter((p) => p.rack === 'A')).toEqual([])
  })

  it('refuses a name longer than the limit', () => {
    const long = 'x'.repeat(WAREHOUSE_LAYOUT_LIMITS.nameLength)
    const r = expandLayout(
      layout({ racks: [{ id: 'A', name: `${long}{n}`, runs: layout().racks[0]!.runs }] }),
    )
    expect(r.errors).toEqual([expect.objectContaining({ code: 'NAME_TOO_LONG', rack: 'A' })])
  })

  it('refuses a template with nothing unique per position', () => {
    const r = expandLayout(
      layout({ racks: [{ id: 'A', name: 'Rack A', runs: layout().racks[0]!.runs }], zones: [] }),
    )
    expect(r.errors.map((e) => e.code)).toContain('DUPLICATE_POSITION_NAME')
  })
})

describe('expandLayout — geometry', () => {
  it('lays bays along the run, across by depth', () => {
    const r = expandLayout(layout())
    expect(r.bays.filter((b) => b.rack === 'A').map((b) => b.rect)).toEqual([
      [0, 0, 100, 40],
      [100, 0, 100, 40],
    ])
    expect(r.bays.find((b) => b.rack === 'B')!.rect).toEqual([0, 100, 40, 50])
  })

  it.each([
    [
      'left',
      [
        [-10, 0, 10, 4],
        [-20, 0, 10, 4],
      ],
    ],
    [
      'up',
      [
        [0, -10, 4, 10],
        [0, -20, 4, 10],
      ],
    ],
  ] as const)('lays a %s run backwards from its start', (dir, rects) => {
    const r = expandLayout(
      layout({
        racks: [{ id: 'A', runs: [{ start: [0, 0], dir, bay: [10, 4], levels: [1, 1] }] }],
        zones: [],
      }),
    )
    expect(r.bays.map((b) => b.rect)).toEqual(rects)
  })

  it('gives each bay a stable id and lists its positions bottom up', () => {
    const bay = expandLayout(layout()).bays.find((b) => b.id === 'A:2')!
    expect(bay.positions).toEqual(['A-3', 'A-4', 'A-5'])
    expect(bay.access).toBeUndefined()
    expect(expandLayout(layout()).bays.find((b) => b.id === 'B:1')!.access).toBe('left')
  })

  it('reports overlapping shapes as a warning, not an error', () => {
    const r = expandLayout(layout({ zones: [{ location: 'Dock', rect: [50, 10, 20, 20] }] }))
    expect(r.errors).toEqual([])
    expect(r.warnings).toEqual([
      expect.objectContaining({
        code: 'OVERLAPPING_SHAPES',
        message: expect.stringContaining('A:1'),
      }),
    ])
  })

  it('does not count shapes that only touch as overlapping', () => {
    expect(expandLayout(layout()).warnings).toEqual([])
  })

  it('computes the drawing bounds over bays, zones and features', () => {
    const r = expandLayout(
      layout({ features: [{ kind: 'door', at: [-30, 500], label: 'Dock 1' }] }),
    )
    expect(r.bounds).toEqual([-30, 0, 410, 500])
  })

  it('treats a layout with no zones key as having none', () => {
    const { zones: _unused, ...noZones } = layout()
    expect(expandLayout(noZones).zones).toEqual([])
  })

  it('has empty bounds for an empty layout', () => {
    expect(expandLayout(layout({ racks: [], zones: [] })).bounds).toEqual([0, 0, 0, 0])
  })
})

describe('expandLayout — duplicates and limits', () => {
  it('refuses two positions whose names differ only by case or outer spaces', () => {
    const r = expandLayout(layout({ zones: [{ location: ' a-1 ', rect: [900, 0, 5, 5] }] }))
    expect(r.errors).toEqual([
      expect.objectContaining({
        code: 'DUPLICATE_POSITION_NAME',
        message: expect.stringContaining('a-1'),
      }),
    ])
  })

  it('refuses a duplicate rack id', () => {
    const l = layout()
    const r = expandLayout({ ...l, racks: [l.racks[0]!, l.racks[0]!] })
    expect(r.errors.map((e) => e.code)).toContain('DUPLICATE_RACK_ID')
  })

  it('refuses a bay with more levels than the limit', () => {
    const r = expandLayout(
      layout({
        racks: [
          {
            id: 'A',
            runs: [
              {
                start: [0, 0],
                dir: 'right',
                bay: [1, 1],
                levels: [WAREHOUSE_LAYOUT_LIMITS.levelsPerBay + 1],
              },
            ],
          },
        ],
      }),
    )
    expect(r.errors).toEqual([expect.objectContaining({ code: 'TOO_MANY_LEVELS', rack: 'A' })])
  })

  it('refuses a bay with no levels', () => {
    const r = expandLayout(
      layout({
        racks: [{ id: 'A', runs: [{ start: [0, 0], dir: 'right', bay: [1, 1], levels: [0] }] }],
      }),
    )
    expect(r.errors).toEqual([expect.objectContaining({ code: 'NO_LEVELS', rack: 'A' })])
  })

  it('refuses too many positions before expanding any of them', () => {
    const levels = Array.from({ length: 300 }, () => 20) // 6,000 positions
    const r = expandLayout(
      layout({
        racks: [{ id: 'A', runs: [{ start: [0, 0], dir: 'right', bay: [1, 1], levels }] }],
        zones: [],
      }),
    )
    expect(r.errors).toEqual([expect.objectContaining({ code: 'TOO_MANY_POSITIONS' })])
    expect(r.positions).toEqual([])
  })

  it('normalizes a name by trimming and ignoring case', () => {
    expect(normalizeLocationName('  Bin 8 ')).toBe('bin 8')
  })
})

describe('expandLayout — issue lists are capped', () => {
  it('keeps a sample of each kind of issue and says how many there were', () => {
    // 100 bays drawn on one spot: 4,950 overlapping pairs.
    const r = expandLayout(
      layout({
        racks: Array.from({ length: 100 }, (_, i) => ({
          id: `R${i}`,
          runs: [
            { start: [0, 0] as const, dir: 'right' as const, bay: [10, 10] as const, levels: [1] },
          ],
        })),
        zones: [],
      }),
    )
    const overlaps = r.warnings.filter((w) => w.code === 'OVERLAPPING_SHAPES')
    expect(overlaps).toHaveLength(WAREHOUSE_LAYOUT_LIMITS.issuesPerCode + 1)
    expect(overlaps.at(-1)!.message).toContain(
      `${4950 - WAREHOUSE_LAYOUT_LIMITS.issuesPerCode} more`,
    )
  })
})

describe('expandLayout — holds', () => {
  it('labels a whole rack', () => {
    const r = expandLayout(layout({ holds: [{ rack: 'B', label: 'Leased', kind: 'leased' }] }))
    expect(r.positions.filter((p) => p.hold).map((p) => p.name)).toEqual(['B01-1'])
    expect(r.positions.find((p) => p.name === 'B01-1')!.hold).toEqual({
      label: 'Leased',
      kind: 'leased',
    })
  })

  it('labels one level of a rack', () => {
    const r = expandLayout(
      layout({ holds: [{ rack: 'A', level: 1, label: 'Ground', kind: 'off-limits' }] }),
    )
    expect(r.positions.filter((p) => p.hold).map((p) => p.name)).toEqual(['A-1', 'A-3'])
  })

  it('labels listed positions and zones, matching names like publish does', () => {
    const r = expandLayout(
      layout({
        holds: [{ positions: ['a-2', ' OPEN FLOOR '], label: 'Customer X', kind: 'other' }],
      }),
    )
    expect(r.positions.filter((p) => p.hold).map((p) => p.name)).toEqual(['A-2'])
    expect(r.zones[0]!.hold).toEqual({ label: 'Customer X', kind: 'other' })
  })

  it('refuses a hold naming an unknown rack or position', () => {
    const r = expandLayout(
      layout({
        holds: [
          { rack: 'Z', label: 'x', kind: 'leased' },
          { positions: ['A-99'], label: 'y', kind: 'leased' },
        ],
      }),
    )
    expect(r.errors.map((e) => e.code)).toEqual(['UNKNOWN_HOLD_RACK', 'UNKNOWN_HOLD_POSITION'])
  })

  it('warns when a level hold matches no position', () => {
    const r = expandLayout(
      layout({ holds: [{ rack: 'B', level: 5, label: 'Top', kind: 'leased' }] }),
    )
    expect(r.errors).toEqual([])
    expect(r.warnings).toEqual([expect.objectContaining({ code: 'HOLD_MATCHES_NOTHING' })])
  })

  it('keeps the first hold when two cover one position', () => {
    const r = expandLayout(
      layout({
        holds: [
          { rack: 'B', label: 'First', kind: 'leased' },
          { positions: ['B01-1'], label: 'Second', kind: 'off-limits' },
        ],
      }),
    )
    expect(r.positions.find((p) => p.name === 'B01-1')!.hold!.label).toBe('First')
  })
})
