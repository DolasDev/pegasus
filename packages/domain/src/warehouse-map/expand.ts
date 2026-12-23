import type {
  ExpandedLayout,
  LayoutBay,
  LayoutIssue,
  LayoutPosition,
  LayoutZone,
  PositionHold,
  RackDefinition,
  RackRun,
  Rect,
  WarehouseLayout,
} from './types'
import { WAREHOUSE_LAYOUT_LIMITS } from './types'

const DEFAULT_NAME = '{rack}-{n}'
const TOKEN = /\{(\w+)(?::(\d+))?\}/g
const KNOWN_TOKENS = new Set(['rack', 'n', 'bay', 'level'])

/** How names are compared, here and when publish matches them to MoveManager locations. */
export function normalizeLocationName(name: string): string {
  return name.trim().toLowerCase()
}

/** The bay's rectangle: `i` bays along the run from its start, `depth` across it. */
function bayRect(run: RackRun, i: number): Rect {
  const [x, y] = run.start
  const [length, depth] = run.bay
  switch (run.dir) {
    case 'right':
      return [x + i * length, y, length, depth]
    case 'left':
      return [x - (i + 1) * length, y, length, depth]
    case 'down':
      return [x, y + i * length, depth, length]
    case 'up':
      return [x, y - (i + 1) * length, depth, length]
  }
}

function renderName(template: string, values: Record<string, string | number>): string {
  return template.replace(TOKEN, (_, token: string, width?: string) =>
    String(values[token]).padStart(width ? Number(width) : 0, '0'),
  )
}

/** Tokens that aren't known, or pad wider than the limit. */
function badTokens(template: string): string[] {
  return [...template.matchAll(TOKEN)]
    .filter((m) => !KNOWN_TOKENS.has(m[1]!) || Number(m[2] ?? 0) > WAREHOUSE_LAYOUT_LIMITS.padWidth)
    .map((m) => m[0])
}

/** The first `issuesPerCode` issues of each code, plus one issue counting the rest. */
function capIssues(issues: LayoutIssue[]): LayoutIssue[] {
  const kept: LayoutIssue[] = []
  const dropped = new Map<LayoutIssue['code'], number>()
  const seen = new Map<LayoutIssue['code'], number>()
  for (const issue of issues) {
    const n = (seen.get(issue.code) ?? 0) + 1
    seen.set(issue.code, n)
    if (n <= WAREHOUSE_LAYOUT_LIMITS.issuesPerCode) kept.push(issue)
    else dropped.set(issue.code, (dropped.get(issue.code) ?? 0) + 1)
  }
  for (const [code, count] of dropped) kept.push({ code, message: `...and ${count} more ${code}.` })
  return kept
}

/**
 * Coordinates closer than this are the same place, in any unit. Layouts in feet or metres have
 * decimals, and adding those up leaves neighbouring bays a rounding error apart.
 */
export const TOUCHING = 1e-6

function overlaps(a: Rect, b: Rect): boolean {
  const crosses = (i: 0 | 1) =>
    Math.min(a[i] + a[i + 2]!, b[i] + b[i + 2]!) - Math.max(a[i], b[i]) > TOUCHING
  return crosses(0) && crosses(1)
}

function boundsOf(rects: readonly Rect[]): Rect {
  if (rects.length === 0) return [0, 0, 0, 0]
  const minX = Math.min(...rects.map((r) => r[0]))
  const minY = Math.min(...rects.map((r) => r[1]))
  const maxX = Math.max(...rects.map((r) => r[0] + r[2]))
  const maxY = Math.max(...rects.map((r) => r[1] + r[3]))
  return [minX, minY, maxX - minX, maxY - minY]
}

function expandRack(rack: RackDefinition, errors: LayoutIssue[]) {
  const template = rack.name ?? DEFAULT_NAME
  const bad = badTokens(template)
  if (bad.length > 0) {
    errors.push({
      code: 'UNKNOWN_NAME_TOKEN',
      rack: rack.id,
      message: `Rack ${rack.id}: bad name token ${bad.join(', ')}. Use {rack}, {n}, {bay} or {level}, padded at most {n:${WAREHOUSE_LAYOUT_LIMITS.padWidth}}.`,
    })
    return { positions: [], bays: [] }
  }

  const positions: LayoutPosition[] = []
  const bays: LayoutBay[] = []
  let bay = 0
  let n = 0
  let tooLong: string | undefined
  for (const run of rack.runs) {
    run.levels.forEach((levels, i) => {
      bay += 1
      const bayId = `${rack.id}:${bay}`
      const names: string[] = []
      for (let level = 1; level <= levels; level++) {
        n += 1
        const name = renderName(template, { rack: rack.id, n, bay, level })
        if (name.length > WAREHOUSE_LAYOUT_LIMITS.nameLength) {
          tooLong ??= name
          continue
        }
        names.push(name)
        positions.push({ name, rack: rack.id, bay, level, n, bayId })
      }
      bays.push({
        id: bayId,
        rack: rack.id,
        bay,
        rect: bayRect(run, i),
        dir: run.dir,
        ...(rack.access ? { access: rack.access } : {}),
        positions: names,
      })
    })
  }
  if (tooLong !== undefined) {
    errors.push({
      code: 'NAME_TOO_LONG',
      rack: rack.id,
      message: `Rack ${rack.id}: ${tooLong.slice(0, 40)}... is over ${WAREHOUSE_LAYOUT_LIMITS.nameLength} characters.`,
    })
    return { positions: [], bays: [] }
  }
  return { positions, bays }
}

/** Rack-level checks that stop a rack, or the whole layout, from expanding. */
function checkRacks(layout: WarehouseLayout, errors: LayoutIssue[]): boolean {
  const seen = new Set<string>()
  for (const rack of layout.racks) {
    if (seen.has(rack.id)) {
      errors.push({
        code: 'DUPLICATE_RACK_ID',
        rack: rack.id,
        message: `Rack id ${rack.id} is used twice.`,
      })
    }
    seen.add(rack.id)
    for (const levels of rack.runs.flatMap((r) => r.levels)) {
      if (levels > WAREHOUSE_LAYOUT_LIMITS.levelsPerBay) {
        errors.push({
          code: 'TOO_MANY_LEVELS',
          rack: rack.id,
          message: `Rack ${rack.id} has a bay with ${levels} levels; the limit is ${WAREHOUSE_LAYOUT_LIMITS.levelsPerBay}.`,
        })
      } else if (levels < 1) {
        errors.push({
          code: 'NO_LEVELS',
          rack: rack.id,
          message: `Rack ${rack.id} has a bay with no levels.`,
        })
      }
    }
  }
  const total = layout.racks
    .flatMap((r) => r.runs.flatMap((run) => run.levels))
    .reduce((a, b) => a + b, 0)
  if (total > WAREHOUSE_LAYOUT_LIMITS.positions) {
    errors.push({
      code: 'TOO_MANY_POSITIONS',
      message: `The layout has ${total} rack positions; the limit is ${WAREHOUSE_LAYOUT_LIMITS.positions}.`,
    })
  }
  return errors.length === 0
}

function applyHolds(
  layout: WarehouseLayout,
  positions: LayoutPosition[],
  zones: LayoutZone[],
  errors: LayoutIssue[],
  warnings: LayoutIssue[],
): void {
  const racks = new Set(layout.racks.map((r) => r.id))
  const byName = new Map<string, { hold?: PositionHold }>()
  for (const p of positions) byName.set(normalizeLocationName(p.name), p)
  for (const z of zones) byName.set(normalizeLocationName(z.name), z)

  const label = (target: { hold?: PositionHold }, hold: PositionHold) => {
    target.hold ??= hold
  }

  for (const h of layout.holds ?? []) {
    const hold = { label: h.label, kind: h.kind }
    if ('rack' in h) {
      if (!racks.has(h.rack)) {
        errors.push({
          code: 'UNKNOWN_HOLD_RACK',
          rack: h.rack,
          message: `Hold "${h.label}" names rack ${h.rack}, which isn't in the layout.`,
        })
        continue
      }
      const hits = positions.filter(
        (p) => p.rack === h.rack && (h.level === undefined || p.level === h.level),
      )
      if (hits.length === 0) {
        warnings.push({
          code: 'HOLD_MATCHES_NOTHING',
          rack: h.rack,
          message: `Hold "${h.label}" on rack ${h.rack} level ${h.level} matches no position.`,
        })
      }
      hits.forEach((p) => label(p, hold))
      continue
    }
    for (const name of h.positions) {
      const target = byName.get(normalizeLocationName(name))
      if (!target) {
        errors.push({
          code: 'UNKNOWN_HOLD_POSITION',
          message: `Hold "${h.label}" names ${name}, which isn't in the layout.`,
        })
        continue
      }
      label(target, hold)
    }
  }
}

/**
 * A layout's named positions, bays and zones, plus the errors that block publishing it and the
 * warnings that don't. Pure: the API, tenant-web and the preview all call this.
 */
export function expandLayout(layout: WarehouseLayout): ExpandedLayout {
  const errors: LayoutIssue[] = []
  const warnings: LayoutIssue[] = []
  const zones: LayoutZone[] = (layout.zones ?? []).map((z) => ({
    name: z.location.trim(),
    rect: z.rect,
  }))
  const positions: LayoutPosition[] = []
  const bays: LayoutBay[] = []

  if (checkRacks(layout, errors)) {
    for (const rack of layout.racks) {
      const r = expandRack(rack, errors)
      positions.push(...r.positions)
      bays.push(...r.bays)
    }
  }

  const seen = new Map<string, string>()
  for (const name of [...positions.map((p) => p.name), ...zones.map((z) => z.name)]) {
    const key = normalizeLocationName(name)
    const first = seen.get(key)
    if (first !== undefined) {
      errors.push({
        code: 'DUPLICATE_POSITION_NAME',
        message: `${name} and ${first} are the same name.`,
      })
    } else {
      seen.set(key, name)
    }
  }

  applyHolds(layout, positions, zones, errors, warnings)

  const shapes = [
    ...bays.map((b) => ({ id: b.id, rect: b.rect })),
    ...zones.map((z) => ({ id: `zone:${z.name}`, rect: z.rect })),
  ]
  for (let i = 0; i < shapes.length; i++) {
    for (let j = i + 1; j < shapes.length; j++) {
      if (overlaps(shapes[i]!.rect, shapes[j]!.rect)) {
        warnings.push({
          code: 'OVERLAPPING_SHAPES',
          message: `${shapes[i]!.id} overlaps ${shapes[j]!.id}.`,
        })
      }
    }
  }

  const featureRects = (layout.features ?? []).flatMap((f): Rect[] =>
    f.to
      ? [
          [f.at[0], f.at[1], 0, 0],
          [f.to[0], f.to[1], 0, 0],
        ]
      : [[f.at[0], f.at[1], 0, 0]],
  )
  const bounds = boundsOf([...shapes.map((s) => s.rect), ...featureRects])

  return {
    layout,
    positions,
    bays,
    zones,
    bounds,
    errors: capIssues(errors),
    warnings: capIssues(warnings),
  }
}
