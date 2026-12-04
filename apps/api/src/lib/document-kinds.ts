// ---------------------------------------------------------------------------
// Document kinds: the data contract of each platform template
// (plans/in-progress/document-generation-api.md K4/K5).
//
// A workflow posts the contract JSON for a kind (G2: Pegasus reads no legacy
// data for documents). The Zod schema here validates it BEFORE rendering, so a
// caller gets field-level errors instead of a Typst compile error, and
// `z.toJSONSchema` publishes the same contract on GET /api/v1/document-kinds
// (live introspection, CLAUDE.md "SDK is the external product boundary").
//
// Each schema mirrors what the template reads
// (apps/api/src/document-render/assets/templates/<kind>/main.typ); the
// template's sample.json must validate (document-kinds.test.ts).
//
// bill-of-lading is listed but NOT generatable in 2a: its legal guards (the
// 3-day rule, 375.505(h); the valuation choice, 375.505(b)(12)) arrive with
// e-sign in 2b (K5).
// ---------------------------------------------------------------------------

import { z } from 'zod'
import { PLATFORM_TEMPLATE_KINDS, type PlatformTemplateKind } from '../document-render/contract'
// Imported (not read from disk) so esbuild inlines them into the API bundle:
// only the RENDER Lambda's bundle carries the template assets.
import rightsReceiptSample from '../document-render/assets/templates/rights-receipt/sample.json'
import estimateSample from '../document-render/assets/templates/estimate/sample.json'

const text = (description: string) => z.string().trim().min(1).max(500).describe(description)
const isoDate = (description: string) =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD')
    .describe(description)
const cents = (description: string) => z.number().int().nonnegative().describe(description)

const Carrier = z
  .object({
    name: text('The carrier’s legal name.'),
    usdot: z
      .string()
      .regex(/^\d{1,8}$/, 'USDOT number: digits only')
      .describe('USDOT number.'),
    mc: z
      .string()
      .regex(/^\d{1,8}$/, 'MC number: digits only')
      .optional()
      .describe('MC number, when the carrier has one.'),
  })
  .strict()

const RightsReceipt = z
  .object({
    carrier: Carrier.pick({ name: true, usdot: true }).strict(),
    shipper: z.object({ name: text('The individual shipper’s name.') }).strict(),
    order: z.object({ number: text('The order number.') }).strict(),
    publications: z
      .object({
        readyToMove: z.boolean().describe('“Ready to Move?” was provided.'),
        yourRights: z.boolean().describe('“Your Rights and Responsibilities” was provided.'),
      })
      .strict()
      .describe('Which FMCSA publications (49 CFR 375.213(a)) the receipt covers.'),
    links: z
      .object({
        readyToMove: z.url().describe('Where the shipper reads “Ready to Move?”.'),
        yourRights: z.url().describe('Where the shipper reads “Your Rights and Responsibilities”.'),
      })
      .strict(),
  })
  .strict()
  .refine((d) => d.publications.readyToMove || d.publications.yourRights, {
    message: 'the receipt must cover at least one publication',
    path: ['publications'],
  })

const EstimateLine = z
  .object({
    description: text('What the charge is for.'),
    amountCents: cents('The charge, in integer cents.'),
  })
  .strict()

const Estimate = z
  .object({
    carrier: Carrier,
    shipper: z
      .object({ name: text('The shipper’s name.'), phone: text('The shipper’s phone.') })
      .strict(),
    order: z
      .object({
        number: text('The order number.'),
        origin: text('Origin address or city.'),
        destination: text('Destination address or city.'),
        pickupDate: isoDate('Requested pickup date.'),
      })
      .strict(),
    estimate: z
      .object({
        number: text('The estimate number.'),
        date: isoDate('The estimate date.'),
        type: z.enum(['binding', 'non-binding']),
        basis: z.enum(['weight', 'volume']),
        surveyWaived: z.boolean().describe('The shipper waived the physical survey in writing.'),
        surveyDate: isoDate(
          'When the physical survey happened (required unless waived).',
        ).optional(),
        estimatedWeightLbs: z.number().int().positive(),
        estimatedCubicFeet: z
          .number()
          .positive()
          .optional()
          .describe('Required when basis is volume.'),
        conversion: z
          .object({ lbsPerCubicFoot: z.number().positive() })
          .strict()
          .optional()
          .describe('Required when basis is volume.'),
        articles: z.array(text('An article.')).max(200).optional(),
        lines: z.array(EstimateLine).min(1).max(100),
        totalCents: cents('Total estimated charges; must equal the sum of lines.'),
        paymentForms: z.array(text('A form of payment.')).min(1).max(20),
      })
      .strict()
      .superRefine((e, ctx) => {
        if (!e.surveyWaived && !e.surveyDate) {
          ctx.addIssue({
            code: 'custom',
            path: ['surveyDate'],
            message: 'surveyDate is required unless surveyWaived',
          })
        }
        if (e.basis === 'volume' && (e.estimatedCubicFeet === undefined || !e.conversion)) {
          ctx.addIssue({
            code: 'custom',
            path: ['basis'],
            message: 'a volume basis needs estimatedCubicFeet and conversion',
          })
        }
        const sum = e.lines.reduce((n, l) => n + l.amountCents, 0)
        if (sum !== e.totalCents) {
          ctx.addIssue({
            code: 'custom',
            path: ['totalCents'],
            message: `totalCents (${e.totalCents}) must equal the sum of lines (${sum})`,
          })
        }
      }),
  })
  .strict()

export interface DocumentKind {
  kind: PlatformTemplateKind
  title: string
  description: string
  /** False when the kind is listed but can't be generated yet. */
  generatable: boolean
  /** Why not, when `generatable` is false. */
  unavailableReason?: string
  schema: z.ZodType | null
  /** A payload that validates and renders (tested), or null when not generatable. */
  sample: unknown
}

export const DOCUMENT_KINDS: Record<PlatformTemplateKind, DocumentKind> = {
  'rights-receipt': {
    kind: 'rights-receipt',
    title: 'Receipt for consumer protection publications',
    description:
      'Signed, dated receipt for the FMCSA publications delivered by hyperlink (49 CFR 375.213(f)). Keep 1 year.',
    generatable: true,
    schema: RightsReceipt,
    sample: rightsReceiptSample,
  },
  estimate: {
    kind: 'estimate',
    title: 'Written estimate',
    description:
      'Binding or non-binding written estimate (49 CFR 375.401-403), signed by carrier and shipper.',
    generatable: true,
    schema: Estimate,
    sample: estimateSample,
  },
  'bill-of-lading': {
    kind: 'bill-of-lading',
    title: 'Bill of lading',
    description: 'Household-goods bill of lading (49 CFR 375.505).',
    generatable: false,
    unavailableReason:
      'Arrives with e-signing, which adds its legal guards: the 3-day rule (375.505(h)) and the valuation choice (375.505(b)(12)).',
    schema: null,
    sample: null,
  },
}

export function isPlatformKind(kind: string): kind is PlatformTemplateKind {
  return (PLATFORM_TEMPLATE_KINDS as readonly string[]).includes(kind)
}

/** The published JSON Schema of a kind's data, or null when it has none yet. */
export function kindJsonSchema(kind: PlatformTemplateKind): unknown {
  const s = DOCUMENT_KINDS[kind].schema
  return s ? z.toJSONSchema(s, { io: 'input' }) : null
}

export type ValidateResult =
  | { ok: true; data: unknown }
  | { ok: false; code: 'KIND_NOT_AVAILABLE'; message: string }
  | { ok: false; code: 'DATA_INVALID'; issues: { path: string; message: string }[] }

/** Validate a caller's data against a kind's contract. */
export function validateKindData(kind: PlatformTemplateKind, data: unknown): ValidateResult {
  const k = DOCUMENT_KINDS[kind]
  if (!k.generatable || !k.schema) {
    return {
      ok: false,
      code: 'KIND_NOT_AVAILABLE',
      message: k.unavailableReason ?? 'not available',
    }
  }
  const parsed = k.schema.safeParse(data)
  if (!parsed.success) {
    return {
      ok: false,
      code: 'DATA_INVALID',
      issues: parsed.error.issues.map((i) => ({
        path: i.path.join('.') || '(root)',
        message: i.message,
      })),
    }
  }
  return { ok: true, data: parsed.data }
}
