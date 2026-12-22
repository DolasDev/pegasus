import { queryOptions } from '@tanstack/react-query'
import type { LayoutDrawing, LayoutPosition, LayoutZone } from '@pegasus/domain'
import { apiFetch } from '@/api/client'

// ---------------------------------------------------------------------------
// Warehouse map: /api/v1/warehouse-layouts (apps/api/src/handlers/warehouse-layouts.ts).
//
// The list and the layout come from our own database. Stock, units and find are live calls to the
// company's MoveManager site, so they never retry (a site that is down should say so at once) and
// never poll: each stock read lists every location at the site. The page has a Refresh button.
// ---------------------------------------------------------------------------

const BASE = '/api/v1/warehouse-layouts'
const SITE_STALE_MS = 60_000

export type WarehouseSummary = {
  key: string
  version: number
  title: string
  companyId: string
}

/**
 * The published layout, expanded and drawn by the server. The domain types hold no dates or
 * branded ids, so they are already their wire shape (Serialized<T> would lose viewBox's tuple).
 */
export type WarehouseLayoutDetail = WarehouseSummary & {
  /** Position or zone name -> its MoveManager location. A name that isn't here isn't linked. */
  bindings: Record<string, { code: string; locationId: number }>
  positions: LayoutPosition[]
  zones: LayoutZone[]
  drawing: LayoutDrawing
}

export type WarehouseStock = {
  /** The layout version these names belong to. */
  version: number
  /** Unit count per linked name. */
  units: Record<string, number>
  /** On-hand units with no location; null when the site doesn't count them. */
  unlocated: number | null
}

export type WarehouseUnit = {
  huCode: string
  /** Received | InStorage | Staged (Staged only in search results). */
  status: string
  pieceCount: number
  locationCode: string | null
  lotCode: string | null
  projectId: number | null
  projectCode: string | null
  projectName: string | null
  eticket: number | null
  pieceType: string | null
}

/** A search hit. `position` is null when its location isn't on this map. */
export type FoundUnit = WarehouseUnit & { position: string | null }

export const warehouseMapKeys = {
  all: ['warehouse-map'] as const,
  list: () => [...warehouseMapKeys.all, 'list'] as const,
  layout: (key: string) => [...warehouseMapKeys.all, 'layout', key] as const,
  stock: (key: string) => [...warehouseMapKeys.all, 'stock', key] as const,
  units: (key: string, code: string) => [...warehouseMapKeys.all, 'units', key, code] as const,
  find: (key: string, q: string) => [...warehouseMapKeys.all, 'find', key, q] as const,
}

const path = (key: string) => `${BASE}/${encodeURIComponent(key)}`

export const warehousesQueryOptions = () =>
  queryOptions({
    queryKey: warehouseMapKeys.list(),
    queryFn: () => apiFetch<WarehouseSummary[]>(BASE),
  })

export const warehouseLayoutQueryOptions = (key: string) =>
  queryOptions({
    queryKey: warehouseMapKeys.layout(key),
    queryFn: () => apiFetch<WarehouseLayoutDetail>(path(key)),
  })

export const warehouseStockQueryOptions = (key: string) =>
  queryOptions({
    queryKey: warehouseMapKeys.stock(key),
    queryFn: () => apiFetch<WarehouseStock>(`${path(key)}/stock`),
    staleTime: SITE_STALE_MS,
    retry: false,
  })

export const warehouseUnitsQueryOptions = (key: string, code: string) =>
  queryOptions({
    queryKey: warehouseMapKeys.units(key, code),
    queryFn: () => apiFetch<WarehouseUnit[]>(`${path(key)}/stock/${encodeURIComponent(code)}`),
    staleTime: SITE_STALE_MS,
    retry: false,
  })

export const warehouseFindQueryOptions = (key: string, q: string) =>
  queryOptions({
    queryKey: warehouseMapKeys.find(key, q),
    queryFn: () => apiFetch<{ units: FoundUnit[] }>(`${path(key)}/find?q=${encodeURIComponent(q)}`),
    staleTime: SITE_STALE_MS,
    retry: false,
  })
