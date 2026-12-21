// ---------------------------------------------------------------------------
// WarehouseGateway — a company's warehouse locations and the units in them, which live only on
// the tenant's pegII site (movemanager WarehouseEndpoints / WarehouseMapEndpoints). Read-only.
// See pegii-warehouse.gateway.ts and warehouse-gateway.factory.ts.
// ---------------------------------------------------------------------------

export interface WarehouseLocation {
  id: number
  /** The `LOC-` tracking code. Stable across renames. */
  code: string
  name: string
  onHandUnits: number
}

export interface WarehouseUnit {
  huCode: string
  /** Received | InStorage | Staged (search only). */
  status: string
  pieceCount: number
  /** Null when the unit has no location. */
  locationCode: string | null
  lotCode: string | null
  projectId: number | null
  projectCode: string | null
  projectName: string | null
  eticket: number | null
  pieceType: string | null
}

export type WarehouseUnitQuery = { eticket: number } | { code: string }

export interface WarehouseGateway {
  /** Every location with its on-hand unit count. Needs the site's Locations build, not a capability. */
  listLocations(): Promise<WarehouseLocation[]>
  /** On-hand units with no location; null when the site doesn't count them. */
  unlocatedCount(): Promise<number | null>
  /** Units at a location; null when the site has no such location. Needs `pegii.warehouse.map.v1`. */
  unitsAt(locationId: number): Promise<WarehouseUnit[] | null>
  /** Units still in the building, by e-ticket or HU-/LOT- code. Needs `pegii.warehouse.map.v1`. */
  find(query: WarehouseUnitQuery): Promise<WarehouseUnit[]>
}
