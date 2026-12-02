// ---------------------------------------------------------------------------
// Event catalog — GET /api/v1/event-catalog[/:name]. PUBLIC (no auth).
//
// Lists every built-in event an EVENT trigger can subscribe to, with its
// description and payload schema (lib/event-catalog.ts). Public like
// GET /integrations/floors: it describes the platform, not tenant data, and the
// SDK's MCP server reads it without credentials. Tenant custom events stay on
// the authenticated, feature-gated /event-types surface.
//
// Mounted on m2mV1 right after /internal, ahead of the root-mounted handlers
// whose `use('*', dualAuthMiddleware)` would otherwise demand a token. Not under
// /events: that prefix's GET /:eventType would read "catalog" as an event type.
// ---------------------------------------------------------------------------

import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { EVENT_CATALOG, getEventCatalogEntry } from '../lib/event-catalog'

export const eventCatalogHandler = new Hono<AppEnv>()

eventCatalogHandler.get('/', (c) => {
  c.header('Cache-Control', 'public, max-age=3600')
  return c.json({ data: EVENT_CATALOG })
})

eventCatalogHandler.get('/:name', (c) => {
  const entry = getEventCatalogEntry(c.req.param('name'))
  if (!entry) {
    return c.json({ error: 'Unknown event type', code: 'NOT_FOUND' }, 404)
  }
  c.header('Cache-Control', 'public, max-age=3600')
  return c.json({ data: entry })
})
