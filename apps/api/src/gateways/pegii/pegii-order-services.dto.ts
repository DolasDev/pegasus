// ---------------------------------------------------------------------------
// GET /api/v1/pegii/orders/{n}/services — the site's reply (movemanager
// OrderServicesContracts). Parsed, not cast: unknown keys are dropped here, so a
// field a later site build adds can't reach a driver unreviewed.
// ---------------------------------------------------------------------------

import { z } from 'zod'
import type { OrderServicesSource } from '@pegasus/domain'

const Provider = z.object({ code: z.string(), label: z.string() }).nullable()
const Size = z
  .object({
    length: z.number().nullable(),
    width: z.number().nullable(),
    height: z.number().nullable(),
  })
  .nullable()

export const PegiiOrderServicesSchema: z.ZodType<OrderServicesSource> = z.object({
  orderNumber: z.number(),
  services: z.array(
    z.object({
      id: z.number(),
      description: z.string(),
      detail: z.string().nullable(),
      status: z.string(),
      statusLabel: z.string(),
      location: z.string().nullable(),
      originQuantity: z.number().nullable(),
      destinationQuantity: z.number().nullable(),
      originProvider: Provider,
      destinationProvider: Provider,
      thirdPartyOrderId: z.number().nullable(),
      crateId: z.number().nullable(),
    }),
  ),
  thirdPartyOrders: z.array(
    z.object({
      id: z.number(),
      vendorName: z.string().nullable(),
      isQuote: z.boolean(),
      isCod: z.boolean(),
      originDateFrom: z.string().nullable(),
      originDateTo: z.string().nullable(),
      destinationDateFrom: z.string().nullable(),
      destinationDateTo: z.string().nullable(),
    }),
  ),
  crates: z.array(
    z.object({
      id: z.number(),
      item: z.string().nullable(),
      quantity: z.number().nullable(),
      estimated: Size,
      actual: Size,
      room: z.string().nullable(),
      material: z.string().nullable(),
      built: z.boolean(),
      isCod: z.boolean(),
    }),
  ),
})
