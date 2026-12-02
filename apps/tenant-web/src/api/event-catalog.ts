import { apiFetch } from './client'

// ---------------------------------------------------------------------------
// Built-in event catalog — mirror apps/api/src/lib/event-catalog.ts.
//
// Every built-in event an EVENT trigger can subscribe to, read live from
// GET /api/v1/event-catalog (public). This replaces the hand-kept copies of the
// API's event lists tenant-web used to carry; the API is the only source.
// ---------------------------------------------------------------------------

export type EventCatalogSource = 'domain' | 'integration'

export interface EventCatalogEntry {
  name: string
  /** domain = emitted by Pegasus; integration = arrives from on-prem pegII. */
  source: EventCatalogSource
  description: string
  payloadSchema: Record<string, unknown>
  /** A tenant setting that must be on before the event can fire. */
  requires?: string
  notes?: string[]
}

export async function listEventCatalog(): Promise<EventCatalogEntry[]> {
  return apiFetch<EventCatalogEntry[]>('/api/v1/event-catalog')
}
