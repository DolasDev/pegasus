import { describe, it, expect } from 'vitest'
import { expandLayout, layoutToShapes, type WarehouseLayout } from '@pegasus/domain'
import { parseWarehouseLayout, warehouseLayoutJsonSchema } from './warehouse-layout-schema'
import { bindLocations } from './warehouse-layout-bindings'
import { renderPreviewSvg } from './warehouse-layout-svg'

const layout: WarehouseLayout = {
  formatVersion: 1,
  title: 'Main warehouse',
  racks: [{ id: 'A', runs: [{ start: [0, 0], dir: 'right', bay: [100, 40], levels: [2, 1] }] }],
  zones: [{ location: 'Bin 8', rect: [300, 0, 50, 50] }],
}

describe('parseWarehouseLayout', () => {
  it('accepts a valid layout', () => {
    expect(parseWarehouseLayout(layout)).toEqual({ ok: true, layout })
  })

  it.each([
    ['a missing formatVersion', { ...layout, formatVersion: undefined }],
    ['a future formatVersion', { ...layout, formatVersion: 2 }],
    ['an unknown key', { ...layout, script: '<script>' }],
    ['an unknown key in a rack', { ...layout, racks: [{ ...layout.racks[0], html: 'x' }] }],
    [
      'a bad direction',
      { ...layout, racks: [{ id: 'A', runs: [{ ...layout.racks[0]!.runs[0], dir: 'north' }] }] },
    ],
    [
      'a fractional level count',
      { ...layout, racks: [{ id: 'A', runs: [{ ...layout.racks[0]!.runs[0], levels: [1.5] }] }] },
    ],
    [
      'a zero-length bay',
      { ...layout, racks: [{ id: 'A', runs: [{ ...layout.racks[0]!.runs[0], bay: [0, 40] }] }] },
    ],
    [
      'an infinite coordinate',
      { ...layout, zones: [{ location: 'X', rect: [Infinity, 0, 1, 1] }] },
    ],
    ['a blank zone name', { ...layout, zones: [{ location: '  ', rect: [0, 0, 1, 1] }] }],
    ['a rack id with markup', { ...layout, racks: [{ ...layout.racks[0], id: '<b>' }] }],
  ])('refuses %s, saying where', (_, bad) => {
    const r = parseWarehouseLayout(bad)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors[0]).toEqual({ code: 'INVALID_FORMAT', message: expect.any(String) })
  })
})

describe('warehouseLayoutJsonSchema', () => {
  it('is JSON Schema generated from the validator, so docs cannot drift from it', () => {
    const s = warehouseLayoutJsonSchema() as {
      $schema: string
      properties: Record<string, unknown>
      required: string[]
      additionalProperties: boolean
    }
    expect(s.$schema).toContain('json-schema.org')
    expect(Object.keys(s.properties)).toEqual(
      expect.arrayContaining(['formatVersion', 'title', 'racks', 'zones', 'holds', 'features']),
    )
    expect(s.required).toEqual(expect.arrayContaining(['formatVersion', 'title', 'racks']))
    expect(s.additionalProperties).toBe(false)
  })
})

describe('bindLocations', () => {
  const expanded = expandLayout(layout)

  it('links positions to locations by name, ignoring case and outer spaces', () => {
    const r = bindLocations(expanded, [
      { id: 1, code: 'LOC-1', name: 'a-1', onHandUnits: 0 },
      { id: 2, code: 'LOC-2', name: ' A-2 ', onHandUnits: 3 },
      { id: 3, code: 'LOC-3', name: 'Bin 8', onHandUnits: 1 },
      { id: 4, code: 'LOC-4', name: 'Dock overflow', onHandUnits: 2 },
    ])
    expect(r.bindings).toEqual({
      'A-1': { code: 'LOC-1', locationId: 1 },
      'A-2': { code: 'LOC-2', locationId: 2 },
      'Bin 8': { code: 'LOC-3', locationId: 3 },
    })
    expect(r.unmatched).toEqual(['A-3'])
    expect(r.notOnMap).toEqual([{ code: 'LOC-4', name: 'Dock overflow', onHandUnits: 2 }])
    expect(r.ambiguous).toEqual([])
    expect(r.warnings.map((w) => w.code)).toEqual([
      'POSITIONS_WITHOUT_LOCATION',
      'LOCATIONS_NOT_ON_MAP',
    ])
  })

  it('leaves a name that matches two locations unlinked, with a warning', () => {
    const r = bindLocations(expanded, [
      { id: 1, code: 'LOC-1', name: 'A-1', onHandUnits: 0 },
      { id: 9, code: 'LOC-9', name: 'a-1 ', onHandUnits: 0 },
    ])
    expect(r.bindings['A-1']).toBeUndefined()
    expect(r.ambiguous).toEqual([{ name: 'A-1', codes: ['LOC-1', 'LOC-9'] }])
    expect(r.warnings.map((w) => w.code)).toContain('AMBIGUOUS_LOCATION_NAMES')
  })

  it('has no warnings when every position and location matches', () => {
    const r = bindLocations(
      expandLayout({ ...layout, racks: [], zones: [{ location: 'Bin 8', rect: [0, 0, 1, 1] }] }),
      [{ id: 3, code: 'LOC-3', name: 'Bin 8', onHandUnits: 1 }],
    )
    expect(r.warnings).toEqual([])
  })
})

describe('renderPreviewSvg', () => {
  it('draws the layout as an SVG document', () => {
    const svg = renderPreviewSvg(layoutToShapes(expandLayout(layout)), 'Main warehouse')
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
    expect(svg).toContain('viewBox="-11.667 -11.667 373.333 73.333"')
    expect(svg).toContain('<title>Main warehouse</title>')
    expect(svg).toContain('data-id="A:1"')
    expect(svg).toContain('>Bin 8</text>')
  })

  it('sizes text to the map and keeps line widths in pixels, whatever the units', () => {
    const svg = (width: number) => renderPreviewSvg({ viewBox: [0, 0, width, 10], shapes: [] }, 't')
    expect(svg(1200)).toContain('font:20px sans-serif')
    expect(svg(30)).toContain('font:0.5px sans-serif')
    expect(svg(30)).toContain('rect,line{vector-effect:non-scaling-stroke}')
  })

  it('escapes text and attribute values, so a layout cannot inject markup', () => {
    const evil = '"><script>alert(1)</script>&'
    const l: WarehouseLayout = {
      formatVersion: 1,
      title: evil,
      racks: [],
      zones: [{ location: evil, rect: [0, 0, 10, 10] }],
      features: [{ kind: 'label', at: [0, 0], label: `it's ${evil}` }],
    }
    const svg = renderPreviewSvg(layoutToShapes(expandLayout(l)), evil)
    expect(svg).not.toContain('<script>')
    expect(svg).not.toContain('"><')
    expect(svg).toContain('&lt;script&gt;')
    expect(svg).toContain('data-id="zone:&quot;&gt;&lt;script&gt;')
    expect(svg).toContain('it&#39;s')
    expect(svg).toContain('&amp;')
  })

  it('draws lines and formats numbers without float noise', () => {
    const svg = renderPreviewSvg(
      {
        viewBox: [0, 0, 10, 10],
        shapes: [{ type: 'line', role: 'access', x1: 0.1 + 0.2, y1: 0, x2: 10, y2: 0 }],
      },
      't',
    )
    expect(svg).toContain('<line class="access" x1="0.3" y1="0" x2="10" y2="0"/>')
  })
})
