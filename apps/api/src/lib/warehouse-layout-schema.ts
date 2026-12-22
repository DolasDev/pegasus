// ---------------------------------------------------------------------------
// The warehouse layout file's structural validator (plans/in-progress/warehouse-map.md).
//
// One source for both the check and its documentation: GET /warehouse-layouts/schema serves
// warehouseLayoutJsonSchema(), generated from this Zod schema, so the SDK's docs can't drift
// from what publish accepts. Every object is strict: an unknown key is refused, so a layout
// carries data only. The rules a schema can't express (unique names, limits, holds that point
// at something) are expandLayout's, in @pegasus/domain.
// ---------------------------------------------------------------------------

import { z } from 'zod'
import type { WarehouseLayout } from '@pegasus/domain'

const coord = z.number()
const length = z.number().positive()
const label = z.string().trim().min(1).max(100)
const point = z.tuple([coord, coord])

const run = z.strictObject({
  start: point.describe('The corner the first bay starts from.'),
  dir: z.enum(['up', 'down', 'left', 'right']),
  bay: z.tuple([length, length]).describe('[length along the run, depth across it].'),
  levels: z
    .array(z.number().int().min(0))
    .min(1)
    .max(1000)
    .describe('One entry per bay: how many levels it has.'),
})

const rack = z.strictObject({
  id: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,31}$/, 'letters, digits, space, _ . or -; up to 32')
    .describe('Unique within the layout. Fills {rack}.'),
  name: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe('Name template: {rack}, {n}, {bay}, {level}; {n:2} pads. Default "{rack}-{n}".'),
  access: z.enum(['left', 'right', 'both']).optional(),
  runs: z.array(run).min(1).max(50),
})

const zone = z.strictObject({
  location: label.describe('The MoveManager location name this floor area is.'),
  rect: z
    .tuple([coord, coord, z.number().min(0), z.number().min(0)])
    .describe('[x, y, width, height].'),
})

const holdKind = z.enum(['leased', 'off-limits', 'other'])
const hold = z.union([
  z.strictObject({
    rack: z.string().min(1).max(32),
    level: z.number().int().min(1).optional(),
    label,
    kind: holdKind,
  }),
  z.strictObject({ positions: z.array(label).min(1).max(5000), label, kind: holdKind }),
])

const feature = z.strictObject({
  kind: z.enum(['door', 'label', 'wall', 'column']),
  at: point,
  to: point.optional().describe("A wall's other end."),
  label: label.optional(),
})

export const WarehouseLayoutSchema = z.strictObject({
  formatVersion: z.literal(1),
  title: label,
  units: z.enum(['in', 'ft', 'cm', 'm']).optional(),
  racks: z.array(rack).max(500),
  zones: z.array(zone).max(2000).optional(),
  holds: z.array(hold).max(500).optional(),
  features: z.array(feature).max(2000).optional(),
})

// Compile-time: what the validator accepts is a WarehouseLayout, and it has the same keys.
const _accepted: (x: z.output<typeof WarehouseLayoutSchema>) => WarehouseLayout = (x) => x
type SameKeys = [keyof z.output<typeof WarehouseLayoutSchema>] extends [keyof WarehouseLayout]
  ? [keyof WarehouseLayout] extends [keyof z.output<typeof WarehouseLayoutSchema>]
    ? true
    : never
  : never
const _sameKeys: SameKeys = true
void _accepted
void _sameKeys

export interface LayoutFormatError {
  code: 'INVALID_FORMAT'
  message: string
}

export type ParsedLayout =
  { ok: true; layout: WarehouseLayout } | { ok: false; errors: LayoutFormatError[] }

export function parseWarehouseLayout(raw: unknown): ParsedLayout {
  const parsed = WarehouseLayoutSchema.safeParse(raw)
  if (parsed.success) return { ok: true, layout: parsed.data }
  return {
    ok: false,
    errors: parsed.error.issues.slice(0, 20).map((i) => ({
      code: 'INVALID_FORMAT',
      message: `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`,
    })),
  }
}

let cached: unknown
/** The layout format as JSON Schema, for GET /warehouse-layouts/schema and the SDK. */
export function warehouseLayoutJsonSchema(): unknown {
  cached ??= z.toJSONSchema(WarehouseLayoutSchema)
  return cached
}
