// ---------------------------------------------------------------------------
// Warehouse map — the layout file a tenant publishes through the SDK
// (plans/in-progress/warehouse-map.md). Data only: no HTML, CSS or script.
//
// These types describe a layout that has already passed the API's structural
// validator (apps/api/src/lib/warehouse-layout-schema.ts, Zod); a compile-time
// check there keeps the two in step. expandLayout adds the rules a schema can't
// express: unique names, limits, holds that point at something.
//
// Coordinates are in `units` (inches by default) with y growing downwards, as
// in SVG. Rack, bay and level exist only here: MoveManager's locations stay a
// flat list of names (its decision M16).
// ---------------------------------------------------------------------------

export type Point = readonly [x: number, y: number]
/** x, y, width, height. */
export type Rect = readonly [x: number, y: number, width: number, height: number]

/** The direction a run of bays goes from its start. */
export type RunDirection = 'up' | 'down' | 'left' | 'right'

/** Which long side of a rack is worked from, relative to its runs' direction of travel. */
export type AccessSide = 'left' | 'right' | 'both'

export interface RackRun {
  /** The corner the first bay starts from. */
  start: Point
  dir: RunDirection
  /** [length along the run, depth across it]. */
  bay: readonly [length: number, depth: number]
  /** One entry per bay: how many levels it has. */
  levels: readonly number[]
}

export interface RackDefinition {
  /** Unique within the layout. Fills `{rack}`. */
  id: string
  /**
   * Position name template. Tokens: `{rack}`, `{n}` (counts from the ground up in a bay, then
   * on through the rack's bays and runs), `{bay}`, `{level}`; `{n:2}` pads with zeros.
   * Default `{rack}-{n}`.
   */
  name?: string | undefined
  access?: AccessSide | undefined
  runs: readonly RackRun[]
}

export interface ZoneDefinition {
  /** The MoveManager location name this floor area is. */
  location: string
  rect: Rect
}

export type HoldKind = 'leased' | 'off-limits' | 'other'

/** A label on positions: leased or off-limits space. Labels only in Phase 1; nothing is blocked. */
export type HoldDefinition =
  | { rack: string; level?: number | undefined; label: string; kind: HoldKind }
  | { positions: readonly string[]; label: string; kind: HoldKind }

export type FeatureKind = 'door' | 'label' | 'wall' | 'column'

export interface FeatureDefinition {
  kind: FeatureKind
  at: Point
  /** A wall's other end. */
  to?: Point | undefined
  label?: string | undefined
}

export interface WarehouseLayout {
  formatVersion: 1
  title: string
  units?: 'in' | 'ft' | 'cm' | 'm' | undefined
  racks: readonly RackDefinition[]
  zones?: readonly ZoneDefinition[] | undefined
  holds?: readonly HoldDefinition[] | undefined
  features?: readonly FeatureDefinition[] | undefined
}

export const WAREHOUSE_LAYOUT_LIMITS = {
  positions: 5000,
  levelsPerBay: 20,
  /** Longest position name. */
  nameLength: 100,
  /** Widest `{token:width}` padding. */
  padWidth: 6,
  /** Issues of one code kept in a result; the rest are counted in one summary issue. */
  issuesPerCode: 50,
  /** Enforced by the API on the request body. */
  bytes: 512 * 1024,
} as const

export type LayoutIssueCode =
  | 'UNKNOWN_NAME_TOKEN'
  | 'DUPLICATE_POSITION_NAME'
  | 'DUPLICATE_RACK_ID'
  | 'TOO_MANY_POSITIONS'
  | 'TOO_MANY_LEVELS'
  | 'NO_LEVELS'
  | 'NAME_TOO_LONG'
  | 'UNKNOWN_HOLD_RACK'
  | 'UNKNOWN_HOLD_POSITION'
  | 'HOLD_MATCHES_NOTHING'
  | 'OVERLAPPING_SHAPES'

export interface LayoutIssue {
  code: LayoutIssueCode
  message: string
  rack?: string
}

export interface PositionHold {
  label: string
  kind: HoldKind
}

/** One named storage position: a level of a bay. */
export interface LayoutPosition {
  name: string
  rack: string
  /** 1-based, counted across the rack's runs. */
  bay: number
  /** 1 = ground. */
  level: number
  /** The `{n}` value. */
  n: number
  /** The bay's id, `${rack}:${bay}`. */
  bayId: string
  hold?: PositionHold
}

export interface LayoutBay {
  id: string
  rack: string
  bay: number
  rect: Rect
  dir: RunDirection
  access?: AccessSide
  /** Position names, ground level first. */
  positions: string[]
}

export interface LayoutZone {
  name: string
  rect: Rect
  hold?: PositionHold
}

export interface ExpandedLayout {
  layout: WarehouseLayout
  positions: LayoutPosition[]
  bays: LayoutBay[]
  zones: LayoutZone[]
  /** Everything drawn, as x, y, width, height. */
  bounds: Rect
  /** Block publish. */
  errors: LayoutIssue[]
  /** Don't block. */
  warnings: LayoutIssue[]
}
