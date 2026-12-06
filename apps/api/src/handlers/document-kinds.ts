// ---------------------------------------------------------------------------
// Document kinds — GET /api/v1/document-kinds[/:kind]. PUBLIC (no auth).
//
// The data contract of each platform template: JSON Schema, a sample payload
// and whether it can be generated yet (lib/document-kinds.ts). Public like the
// event catalog: it describes the platform, not tenant data, and the SDK's MCP
// resource pegasus://reference/document-kinds reads it without credentials (as
// does `pegasus-workflows documents kinds|kind`). Generating is the authenticated,
// feature-gated /generated-documents surface.
//
// Mounted on m2mV1 next to /event-catalog, ahead of the root handlers whose
// `use('*', dualAuthMiddleware)` would otherwise demand a token.
// ---------------------------------------------------------------------------

import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { PLATFORM_TEMPLATE_KINDS, type PlatformTemplateKind } from '../document-render/contract'
import { DOCUMENT_KINDS, isPlatformKind, kindJsonSchema } from '../lib/document-kinds'

/** Field kinds a template can declare (assets/stdlib/pegasus/esign.typ). */
const FIELD_KINDS = ['signature', 'initials', 'date', 'text', 'choice:<group>']

function summary(kind: PlatformTemplateKind) {
  const k = DOCUMENT_KINDS[kind]
  return {
    kind,
    title: k.title,
    description: k.description,
    generatable: k.generatable,
    ...(k.unavailableReason ? { unavailableReason: k.unavailableReason } : {}),
  }
}

export const documentKindsHandler = new Hono<AppEnv>()

documentKindsHandler.get('/', (c) =>
  c.json({ data: PLATFORM_TEMPLATE_KINDS.map(summary), fieldKinds: FIELD_KINDS }),
)

documentKindsHandler.get('/:kind', (c) => {
  const kind = c.req.param('kind')
  if (!isPlatformKind(kind)) {
    return c.json({ error: `Unknown document kind: ${kind}`, code: 'NOT_FOUND' }, 404)
  }
  const k = DOCUMENT_KINDS[kind]
  return c.json({
    data: {
      ...summary(kind),
      schema: kindJsonSchema(kind),
      // The platform template's own sample: it validates and renders (tested).
      sample: k.sample,
      fieldKinds: FIELD_KINDS,
    },
  })
})
