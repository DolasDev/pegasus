// ---------------------------------------------------------------------------
// The site's warehouse replies (movemanager WarehouseContracts: LocationListRowDto,
// LocationUnitRowDto, WorkspaceSummaryDto). snake_case on the wire. Parsed, not cast, and
// mapped to camelCase here. eticket and piece_type are optional: a site without
// pegii.warehouse.map.v1 doesn't send them.
// ---------------------------------------------------------------------------

import { z } from 'zod'
import type { WarehouseLocation, WarehouseUnit } from '../warehouse.gateway'

export const PegiiLocationListSchema = z.array(
  z
    .object({
      id: z.number(),
      tracking_code: z.string(),
      name: z.string(),
      on_hand_units: z.number(),
    })
    .transform((r): WarehouseLocation => ({
      id: r.id,
      code: r.tracking_code,
      name: r.name,
      onHandUnits: r.on_hand_units,
    })),
)

export const PegiiUnitListSchema = z.array(
  z
    .object({
      hu_code: z.string(),
      status: z.string(),
      piece_count: z.number(),
      location_code: z.string().nullable(),
      lot_code: z.string().nullable(),
      project_id: z.number().nullable(),
      project_code: z.string().nullable(),
      project_name: z.string().nullable(),
      eticket: z.number().nullable().optional(),
      piece_type: z.string().nullable().optional(),
    })
    .transform((r): WarehouseUnit => ({
      huCode: r.hu_code,
      status: r.status,
      pieceCount: r.piece_count,
      locationCode: r.location_code,
      lotCode: r.lot_code,
      projectId: r.project_id,
      projectCode: r.project_code,
      projectName: r.project_name,
      eticket: r.eticket ?? null,
      pieceType: r.piece_type ?? null,
    })),
)

export const PegiiWorkspaceSummarySchema = z.object({ unlocated_units: z.number().nullable() })
