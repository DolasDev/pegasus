import { expandLayout, layoutToShapes, type WarehouseLayout } from '@pegasus/domain'
import type { FoundUnit, WarehouseLayoutDetail } from '@/api/queries/warehouse-map'

/** An invented warehouse, answered the way GET /warehouse-layouts/:key does. Tests only. */
const definition: WarehouseLayout = {
  formatVersion: 1,
  title: 'Test warehouse',
  racks: [
    { id: 'A', runs: [{ start: [0, 0], dir: 'right', bay: [100, 40], levels: [2, 2, 1] }] },
    { id: 'B', runs: [{ start: [0, 200], dir: 'right', bay: [100, 40], levels: [3] }] },
  ],
  zones: [{ location: 'Bin 8', rect: [400, 0, 50, 50] }],
  holds: [{ rack: 'B', level: 1, label: 'Leased to Acme', kind: 'leased' }],
}

/** Everything is linked except A-5 (bay A:3). */
export function testLayout(version = 1): WarehouseLayoutDetail {
  const expanded = expandLayout(definition)
  const names = [...expanded.positions.map((p) => p.name), ...expanded.zones.map((z) => z.name)]
  return {
    key: 'main',
    version,
    title: definition.title,
    companyId: 'co-1',
    bindings: Object.fromEntries(
      names
        .filter((n) => n !== 'A-5')
        .map((n) => [n, { code: `LOC-${n.replace(' ', '')}`, locationId: 1 }]),
    ),
    positions: expanded.positions,
    zones: expanded.zones,
    drawing: layoutToShapes(expanded),
  }
}

/** A:1 is half full, A:2 empty, B:1 empty with its ground level held, Bin 8 in use. */
export const TEST_UNITS = {
  'A-1': 2,
  'A-2': 0,
  'A-3': 0,
  'A-4': 0,
  'B-1': 0,
  'B-2': 0,
  'B-3': 0,
  'Bin 8': 7,
}

export function foundUnit(over: Partial<FoundUnit> = {}): FoundUnit {
  return {
    huCode: 'HU-1',
    status: 'InStorage',
    pieceCount: 3,
    locationCode: 'LOC-A-1',
    lotCode: null,
    projectId: 1,
    projectCode: 'P100',
    projectName: 'Harbor Hotel',
    eticket: 555,
    pieceType: 'Crate',
    position: 'A-1',
    ...over,
  }
}
