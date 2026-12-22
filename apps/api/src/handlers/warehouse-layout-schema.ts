// ---------------------------------------------------------------------------
// GET /api/v1/warehouse-layouts/schema. PUBLIC (no auth).
//
// The warehouse layout format as JSON Schema, generated from the validator publish uses
// (lib/warehouse-layout-schema.ts), so the SDK's MCP server and docs read the real contract
// without credentials. Public like /event-catalog: it describes the platform, not tenant data.
//
// Mounted on m2mV1 beside /event-catalog, ahead of the root handlers whose
// `use('*', dualAuthMiddleware)` would demand a token, and ahead of /warehouse-layouts, whose
// GET /:key would otherwise read "schema" as a key (`schema` is a reserved key there too).
// ---------------------------------------------------------------------------

import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { WAREHOUSE_LAYOUT_LIMITS } from '@pegasus/domain'
import { warehouseLayoutJsonSchema } from '../lib/warehouse-layout-schema'

export const warehouseLayoutSchemaHandler = new Hono<AppEnv>()

warehouseLayoutSchemaHandler.get('/', (c) => {
  c.header('Cache-Control', 'public, max-age=3600')
  return c.json({ data: { schema: warehouseLayoutJsonSchema(), limits: WAREHOUSE_LAYOUT_LIMITS } })
})
