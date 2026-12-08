// ---------------------------------------------------------------------------
// Document kinds: the data contract of each platform template
// (plans/completed/document-generation-api.md K4/K5).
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
// bill-of-lading became generatable with e-sign (2b, plans/completed/esign.md
// E3): its `bol.loadDate` is persisted with the document so the 3-day rule
// (375.505(h)) reads what was rendered, and an e-sign task requires its
// valuation choice group (375.505(b)(12)). Its template is still a layout
// fixture with pending legal text.
// ---------------------------------------------------------------------------

import { z } from 'zod'
import { PLATFORM_TEMPLATE_KINDS, type PlatformTemplateKind } from '../document-render/contract'
// Imported (not read from disk) so esbuild inlines them into the API bundle:
// only the RENDER Lambda's bundle carries the template assets.
import rightsReceiptSample from '../document-render/assets/templates/rights-receipt/sample.json'
import estimateSample from '../document-render/assets/templates/estimate/sample.json'
import billOfLadingSample from '../document-render/assets/templates/bill-of-lading/sample.json'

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

const BillOfLading = z
  .object({
    carrier: Carrier.pick({ name: true, usdot: true }).strict(),
    shipper: z.object({ name: text('The individual shipper’s name.') }).strict(),
    order: z
      .object({
        number: text('The order number.'),
        origin: text('Origin address.'),
        destination: text('Destination address.'),
      })
      .strict(),
    bol: z
      .object({
        number: text('The bill of lading number.'),
        loadDate: isoDate(
          'The agreed loading (pickup) date. The customer must sign at least 3 days before it (49 CFR 375.505(h)): an e-sign task is refused when fewer remain.',
        ),
        pickupWindow: text(
          'Optional time window on the load date, e.g. "8:00-10:00 a.m.".',
        ).optional(),
        deliveryWindow: text('The agreed delivery date or window.'),
      })
      .strict(),
    valuation: z
      .object({
        declaredValueCents: cents('Declared value under Full Value Protection, in integer cents.'),
        fvpChargeCents: cents('The Full Value Protection charge, in integer cents.'),
      })
      .strict(),
    charges: z
      .array(
        z
          .object({
            description: text('What the charge is for.'),
            amountCents: cents('The charge, in integer cents.'),
          })
          .strict(),
      )
      .min(1)
      .max(100),
    inventory: z
      .array(
        z
          .object({
            no: z.number().int().positive(),
            article: text('The article.'),
            room: text('The room.'),
            condition: text('Condition at origin (exception codes).'),
          })
          .strict(),
      )
      .max(2000)
      .optional()
      .describe(
        'The descriptive inventory, when it exists. Usually prepared at origin, so a pre-move bill of lading omits it.',
      ),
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
    description:
      'Household-goods bill of lading (49 CFR 375.505). The customer signs its pre-move fields remotely (the valuation choice and the signature before loading); origin and destination signatures stay in person. A layout fixture: its legal text is pending.',
    generatable: true,
    schema: BillOfLading,
    sample: billOfLadingSample,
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

/** The load date (YYYY-MM-DD) a kind's validated data carries, if any (the BOL's 3-day rule). */
export function loadDateOf(kind: PlatformTemplateKind, data: unknown): string | null {
  if (kind !== 'bill-of-lading') return null
  const d = (data as { bol?: { loadDate?: unknown } } | null)?.bol?.loadDate
  return typeof d === 'string' ? d : null
}

/** The shipper's name as the document prints it (every kind has `shipper.name`). */
export function shipperNameOf(data: unknown): string | null {
  const n = (data as { shipper?: { name?: unknown } } | null)?.shipper?.name
  return typeof n === 'string' && n.trim() !== '' ? n : null
}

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
