import { normalizeLocationName, type PositionHold } from '@pegasus/domain'
import { ApiError } from '@/api/client'
import type { FoundUnit, WarehouseLayoutDetail, WarehouseStock } from '@/api/queries/warehouse-map'

// ---------------------------------------------------------------------------
// What the warehouse map shows, worked out from the layout and the live counts. Pure.
//
// A spot is a bay or a floor zone: one shape on the plan, with one or more named positions.
// "Not linked" and "count unknown" are never shown as empty: an empty-looking bay reads as space
// you can use.
// ---------------------------------------------------------------------------

export interface SpotPosition {
  name: string
  /** 1 = ground; null for a floor zone. */
  level: number | null
  /** The LOC- code; null when no MoveManager location is linked. */
  code: string | null
  /** On-hand units; null when unlinked or when live stock isn't available. */
  units: number | null
  hold: PositionHold | null
}

/** Share of a spot's counted positions that hold freight. */
export type Shade = 'none' | 'some' | 'most' | 'all'

export interface Spot {
  id: string
  kind: 'bay' | 'zone'
  label: string
  rect: { x: number; y: number; width: number; height: number }
  /** Ground level first. */
  positions: SpotPosition[]
  /** Null when no position has a known count. */
  shade: Shade | null
  /** How many positions are held, and how many have no MoveManager location. */
  held: number
  unlinked: number
}

export interface MapTotals {
  /** Linked positions that hold nothing and aren't held. */
  free: number
  occupied: number
  held: number
  unlinked: number
}

const holdsFreight = (p: SpotPosition) => p.units !== null && p.units > 0

function shadeOf(positions: SpotPosition[]): Shade | null {
  const counted = positions.filter((p) => p.units !== null)
  if (counted.length === 0) return null
  const share = counted.filter(holdsFreight).length / counted.length
  if (share === 0) return 'none'
  if (share === 1) return 'all'
  return share < 0.5 ? 'some' : 'most'
}

export function buildSpots(
  layout: WarehouseLayoutDetail,
  stock: WarehouseStock | undefined,
): Spot[] {
  const rackPositions = new Map(layout.positions.map((p) => [p.name, p]))
  const zones = new Map(layout.zones.map((z) => [z.name, z]))
  const spots: Spot[] = []

  for (const shape of layout.drawing.shapes) {
    if (shape.type !== 'rect' || shape.id === undefined) continue
    if (shape.role !== 'bay' && shape.role !== 'zone') continue
    const names = shape.positions ?? []
    const positions = names.map((name): SpotPosition => {
      const inRack = rackPositions.get(name)
      const code = layout.bindings[name]?.code ?? null
      return {
        name,
        level: inRack?.level ?? null,
        code,
        units: code === null ? null : (stock?.units[name] ?? null),
        hold: (inRack ?? zones.get(name))?.hold ?? null,
      }
    })
    const first = rackPositions.get(names[0] ?? '')
    spots.push({
      id: shape.id,
      kind: shape.role,
      label: first ? `Rack ${first.rack}, bay ${first.bay}` : (names[0] ?? shape.id),
      rect: { x: shape.x, y: shape.y, width: shape.width, height: shape.height },
      positions,
      shade: shadeOf(positions),
      held: positions.filter((p) => p.hold).length,
      unlinked: positions.filter((p) => p.code === null).length,
    })
  }
  return spots
}

export function totalsOf(spots: Spot[]): MapTotals {
  const all = spots.flatMap((s) => s.positions)
  return {
    free: all.filter((p) => p.units === 0 && !p.hold).length,
    occupied: all.filter(holdsFreight).length,
    held: all.filter((p) => p.hold).length,
    unlinked: all.filter((p) => p.code === null).length,
  }
}

/** Each hold label with how many positions carry it, in layout order. */
export function holdSummary(spots: Spot[]): { label: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const p of spots.flatMap((s) => s.positions)) {
    if (p.hold) counts.set(p.hold.label, (counts.get(p.hold.label) ?? 0) + 1)
  }
  return [...counts].map(([label, count]) => ({ label, count }))
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The spot in words: its tooltip and its accessible name. */
export function describeSpot(spot: Spot): string {
  const parts = [spot.label]
  const total = spot.positions.length
  if (spot.shade !== null) {
    const full = spot.positions.filter(holdsFreight).length
    const units = spot.positions.reduce((sum, p) => sum + (p.units ?? 0), 0)
    parts.push(
      total === 1
        ? plural(units, 'unit')
        : `${full} of ${total} positions hold freight, ${plural(units, 'unit')}`,
    )
  } else if (spot.unlinked < total) {
    parts.push('live stock is unavailable')
  }
  for (const { label, count } of holdSummary([spot])) {
    parts.push(count === total ? label : `${label} (${count} of ${total})`)
  }
  if (spot.unlinked > 0) {
    parts.push(
      spot.unlinked === total
        ? 'not in MoveManager'
        : `${plural(spot.unlinked, 'position')} not in MoveManager`,
    )
  }
  return parts.join(', ')
}

// ── Search ───────────────────────────────────────────────────────────────────

/** An e-ticket or an HU-/LOT- code: only the site can answer it. Mirrors GET /:key/find. */
export function needsSite(q: string): boolean {
  return /^\d{1,9}$/.test(q) || /^(HU|LOT)-/i.test(q)
}

/** Position names containing `q`. Local, so it works while the site is down. */
export function matchNames(spots: Spot[], q: string): string[] {
  const wanted = normalizeLocationName(q)
  if (!wanted) return []
  return spots
    .flatMap((s) => s.positions.map((p) => p.name))
    .filter((name) => normalizeLocationName(name).includes(wanted))
}

export type Placement = 'on-map' | 'not-on-map' | 'no-location'

export function placementOf(unit: FoundUnit): Placement {
  if (unit.position !== null) return 'on-map'
  return unit.locationCode !== null ? 'not-on-map' : 'no-location'
}

/**
 * The names to highlight. Units win over names: e-ticket 12 should point at its freight, not at
 * every position with a 12 in its name.
 */
export function highlightedNames(units: FoundUnit[], names: string[]): Set<string> {
  if (units.length === 0) return new Set(names)
  return new Set(units.flatMap((u) => (u.position === null ? [] : [u.position])))
}

// ── Site errors ──────────────────────────────────────────────────────────────

/** Why the site couldn't answer, in the user's words. */
export function siteProblem(error: unknown): string {
  if (error instanceof ApiError && error.code === 'PEGII_CAPABILITY_MISSING') {
    return 'This needs a newer version of MoveManager at your site.'
  }
  return 'MoveManager at your site didn’t answer. Try Refresh in a minute.'
}
