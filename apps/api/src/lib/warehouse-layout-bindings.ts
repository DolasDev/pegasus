// ---------------------------------------------------------------------------
// Matching a layout's position names to a company's MoveManager locations, at publish
// (plans/in-progress/warehouse-map.md). Names are compared the way expandLayout compares them
// (trimmed, case ignored). Publish never creates or renames a location: an unmatched position is
// drawn as "not in MoveManager" and linked at the next publish.
// ---------------------------------------------------------------------------

import { normalizeLocationName, type ExpandedLayout, type LayoutIssue } from '@pegasus/domain'
import type { WarehouseLocation } from '../gateways/warehouse.gateway'

export interface LocationBinding {
  code: string
  locationId: number
}

export interface BindingIssue {
  code: 'POSITIONS_WITHOUT_LOCATION' | 'LOCATIONS_NOT_ON_MAP' | 'AMBIGUOUS_LOCATION_NAMES'
  message: string
}

export interface BindingResult {
  /** Position or zone name -> the location it matched. */
  bindings: Record<string, LocationBinding>
  /** Names on the map with no location. */
  unmatched: string[]
  /** Names that match more than one location: left unlinked. */
  ambiguous: { name: string; codes: string[] }[]
  /** Locations the map doesn't show. */
  notOnMap: { code: string; name: string; onHandUnits: number }[]
  warnings: BindingIssue[]
}

const sample = (names: string[]) =>
  names.slice(0, 10).join(', ') + (names.length > 10 ? ', ...' : '')

export function bindLocations(
  expanded: ExpandedLayout,
  locations: WarehouseLocation[],
): BindingResult {
  const byName = new Map<string, WarehouseLocation[]>()
  for (const l of locations) {
    const key = normalizeLocationName(l.name)
    byName.set(key, [...(byName.get(key) ?? []), l])
  }

  const names = [...expanded.positions.map((p) => p.name), ...expanded.zones.map((z) => z.name)]
  const bindings: Record<string, LocationBinding> = {}
  const unmatched: string[] = []
  const ambiguous: BindingResult['ambiguous'] = []
  const used = new Set<string>()
  for (const name of names) {
    const key = normalizeLocationName(name)
    const hits = byName.get(key) ?? []
    used.add(key)
    if (hits.length === 1) bindings[name] = { code: hits[0]!.code, locationId: hits[0]!.id }
    else if (hits.length === 0) unmatched.push(name)
    else ambiguous.push({ name, codes: hits.map((h) => h.code) })
  }
  const notOnMap = locations
    .filter((l) => !used.has(normalizeLocationName(l.name)))
    .map((l) => ({ code: l.code, name: l.name, onHandUnits: l.onHandUnits }))

  const warnings: BindingIssue[] = []
  if (unmatched.length) {
    warnings.push({
      code: 'POSITIONS_WITHOUT_LOCATION',
      message: `${unmatched.length} position(s) have no MoveManager location yet: ${sample(unmatched)}`,
    })
  }
  if (notOnMap.length) {
    warnings.push({
      code: 'LOCATIONS_NOT_ON_MAP',
      message: `${notOnMap.length} MoveManager location(s) aren't on the map: ${sample(notOnMap.map((l) => l.name))}`,
    })
  }
  if (ambiguous.length) {
    warnings.push({
      code: 'AMBIGUOUS_LOCATION_NAMES',
      message: `${ambiguous.length} name(s) match more than one location and were left unlinked: ${sample(ambiguous.map((a) => a.name))}`,
    })
  }
  return { bindings, unmatched, ambiguous, notOnMap, warnings }
}

/** What a publish or validate reports: the layout's own issues plus the matching. */
export function layoutReport(expanded: ExpandedLayout, binding: BindingResult) {
  const warnings: (LayoutIssue | BindingIssue)[] = [...expanded.warnings, ...binding.warnings]
  return {
    positions: expanded.positions.length,
    zones: expanded.zones.length,
    linked: Object.keys(binding.bindings).length,
    unmatched: binding.unmatched,
    ambiguous: binding.ambiguous,
    locationsNotOnMap: binding.notOnMap.length,
    warnings,
  }
}
