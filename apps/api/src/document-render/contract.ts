// ---------------------------------------------------------------------------
// Document render contract — what the render Lambda accepts and returns.
//
// The render Lambda is PURE COMPUTE: template files + data in, PDF bytes +
// e-sign field metadata out. It holds no DB secret, no S3 grant and has no
// network (plans/completed/typst-render.md K3). Callers (the Phase 2
// generation API) store the bytes; a stored record is never re-rendered, so
// `typstVersion` and `rendererPackageVersion` travel with every result.
// ---------------------------------------------------------------------------

import { z } from 'zod'

/**
 * Hard caps. The response must fit a synchronous Lambda invoke payload (6 MB
 * per the Lambda quotas page — re-check if this is raised), and the PDF is
 * base64 in JSON (4/3 inflation), so the PDF cap sits well under 6/(4/3).
 */
export const RENDER_LIMITS = {
  /** Sum of all template file bytes plus the JSON-encoded data. */
  maxInputBytes: 2 * 1024 * 1024,
  maxFiles: 64,
  maxPages: 200,
  maxPdfBytes: 4 * 1024 * 1024,
  /** Wall-clock budget for one compile; the child process is SIGKILLed after. */
  timeoutMs: 10_000,
  /**
   * Resident memory cap for the render child (the function has 1024 MB). A
   * runaway template can otherwise grow until the kernel OOM-kills it — and on
   * Lambda an overrun can take the whole sandbox down, so the caller would get
   * a function error instead of a RenderResult. The parent's /proc watchdog
   * kills the child first and answers MEMORY_LIMIT.
   */
  maxChildRssBytes: 512 * 1024 * 1024,
} as const

/** Template-relative path, e.g. `main.typ`, `img/logo.png`. */
const TemplatePath = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/, 'path may contain letters, digits, _ . / - only')

export const TemplateFile = z.union([
  z.object({ text: z.string() }).strict(),
  z.object({ base64: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/, 'invalid base64') }).strict(),
])
export type TemplateFile = z.infer<typeof TemplateFile>

export const RenderRequest = z
  .object({
    /** Entry file within `files`. */
    entry: TemplatePath.default('main.typ'),
    files: z.record(TemplatePath, TemplateFile),
    /** Any JSON value; the template reads it as `json(bytes(sys.inputs.data))`. */
    data: z.unknown(),
    /**
     * PDF creation time, unix SECONDS. Required so the same request always
     * yields the same bytes (and hash): the caller decides the timestamp.
     */
    creationTimestamp: z.number().int().nonnegative(),
  })
  .strict()
export type RenderRequest = z.infer<typeof RenderRequest>

/** The platform template kinds the renderer ships (assets/templates/<kind>/). */
export const PLATFORM_TEMPLATE_KINDS = ['rights-receipt', 'estimate', 'bill-of-lading'] as const
export type PlatformTemplateKind = (typeof PLATFORM_TEMPLATE_KINDS)[number]

/**
 * Render a PLATFORM template by kind. Only the render Lambda's bundle carries
 * the platform templates, so the API names the kind instead of sending files
 * (plans/completed/document-generation-api.md K3). The renderer expands it
 * into a RenderRequest with entry `main.typ`.
 */
export const PlatformRenderRequest = z
  .object({
    platform: z.object({ kind: z.enum(PLATFORM_TEMPLATE_KINDS) }).strict(),
    data: z.unknown(),
    creationTimestamp: z.number().int().nonnegative(),
  })
  .strict()
export type PlatformRenderRequest = z.infer<typeof PlatformRenderRequest>

/**
 * One e-sign field as the stdlib `field()` records it
 * (`assets/stdlib/pegasus/esign.typ`). Coordinates: PostScript points, origin
 * at the page's TOP-LEFT, y grows down, page 1-based; (x, y) is the box's
 * top-left corner. PDF user space is bottom-left: `yPdf = pageHeight - y - h`.
 */
export const EsignField = z
  .object({
    id: z.string().min(1).max(120),
    kind: z.union([
      z.enum(['signature', 'initials', 'date', 'text']),
      z.string().regex(/^choice:[A-Za-z0-9_.-]+$/),
    ]),
    label: z.string(),
    required: z.boolean(),
    /** Who completes it; the customer portal shows only `shipper` fields. */
    signer: z.enum(['shipper', 'carrier']),
    /**
     * When it is completed. `pre-move` fields are signed remotely in the
     * customer portal; `origin` / `destination` fields are signed in person
     * (on paper until the driver-app phase). Absent on documents rendered
     * before 2b: read it with `fieldStage()`, which defaults to `pre-move`.
     */
    stage: z.enum(['pre-move', 'origin', 'destination']).optional(),
    page: z.number().int().positive(),
    x: z.number().nonnegative(),
    y: z.number().nonnegative(),
    w: z.number().positive(),
    h: z.number().positive(),
    pageWidth: z.number().positive(),
    pageHeight: z.number().positive(),
  })
  .strict()
export type EsignField = z.infer<typeof EsignField>

export interface RenderDiagnostic {
  severity: 'error' | 'warning'
  message: string
  /** Template-relative path, when the compiler attributes one. */
  path?: string
  /** 1-based, when the compiler has a source span. */
  line?: number
  column?: number
}

export type RenderErrorCode =
  | 'INVALID_REQUEST'
  | 'LINT_FAILED'
  | 'INPUT_TOO_LARGE'
  | 'COMPILE_FAILED'
  | 'FONT_NOT_AVAILABLE'
  | 'FIELDS_INVALID'
  | 'TOO_MANY_PAGES'
  | 'PDF_TOO_LARGE'
  | 'TIMEOUT'
  | 'MEMORY_LIMIT'
  | 'RENDERER_CRASHED'
  /** Stamp: the original's bytes don't hash to the pdfSha256 sent with them. */
  | 'ORIGINAL_MISMATCH'
  /** Stamp: a placement doesn't fit the original (page missing or a different size). */
  | 'PLACEMENT_INVALID'

/** What one compile produces (child process → parent). */
export interface CompileSuccess {
  ok: true
  pdfBase64: string
  /** Hex SHA-256 of the PDF bytes. */
  sha256: string
  pageCount: number
  fields: EsignField[]
  /** `sys.version` as Typst reports it, e.g. "0.14.0". */
  typstVersion: string
  /** The exact npm version of the compiler binding. */
  rendererPackageVersion: string
  warnings: RenderDiagnostic[]
}

export interface RenderFailure {
  ok: false
  code: RenderErrorCode
  message: string
  diagnostics: RenderDiagnostic[]
}

export type CompileResult = CompileSuccess | RenderFailure

/** What the render Lambda returns: a compile result plus the template identity. */
export interface RenderSuccess extends CompileSuccess {
  /**
   * Hex SHA-256 over the template files used, canonical: for each file in
   * path order, `path NUL bytes NUL`. The identity of the template that made
   * this PDF, stored with every generated document.
   */
  templateSha256: string
}

export type RenderResult = RenderSuccess | RenderFailure

export type FieldStage = NonNullable<EsignField['stage']>

/** A field's stage; documents rendered before 2b carry none and are all pre-move. */
export function fieldStage(f: Pick<EsignField, 'stage'>): FieldStage {
  return f.stage ?? 'pre-move'
}

// ── Stamping (customer portal Phase 2b, plans/completed/esign.md E8) ────────
//
// The API sends the ORIGINAL PDF, the fields to fill with their values, the
// adopted signature and the completion-certificate data. The renderer compiles
// a "stamp sheet" (one page per value, sized to its box, plus the certificate
// pages) with Typst, then overlays each sheet page onto the original at its
// box with pdf-lib and appends the certificate. Drawn signatures arrive as
// vector strokes, never image bytes, so nothing here decodes a customer image.

export const STAMP_LIMITS = {
  maxStrokes: 60,
  maxPoints: 2000,
  maxNameLength: 100,
  maxTextLength: 500,
  maxAuditEvents: 200,
} as const

const Unit = z.number().min(0).max(1)

export const Adoption = z.discriminatedUnion('method', [
  z
    .object({
      method: z.literal('typed'),
      /** Shown in the script font as the signature. */
      name: z.string().trim().min(1).max(STAMP_LIMITS.maxNameLength),
    })
    .strict(),
  z
    .object({
      method: z.literal('drawn'),
      /** Width / height of the canvas the strokes were drawn on. */
      aspect: z.number().min(0.5).max(12),
      /** Polylines; each point is [x, y] in 0..1 of the canvas, y down. */
      strokes: z
        .array(z.array(z.tuple([Unit, Unit])).min(1))
        .min(1)
        .max(STAMP_LIMITS.maxStrokes)
        .refine(
          (s) => s.reduce((n, stroke) => n + stroke.length, 0) <= STAMP_LIMITS.maxPoints,
          `at most ${STAMP_LIMITS.maxPoints} points in all`,
        ),
    })
    .strict(),
])
export type Adoption = z.infer<typeof Adoption>

/** The value stamped into one field box. */
export const StampValue = z.discriminatedUnion('kind', [
  /** The adopted signature. */
  z.object({ kind: z.literal('signature') }).strict(),
  z.object({ kind: z.literal('initials'), text: z.string().trim().min(1).max(8) }).strict(),
  z.object({ kind: z.literal('text'), text: z.string().max(STAMP_LIMITS.maxTextLength) }).strict(),
  /** A selected choice option: a tick. Unselected options are not stamped. */
  z.object({ kind: z.literal('tick') }).strict(),
])
export type StampValue = z.infer<typeof StampValue>

export const StampPlacement = z.object({ field: EsignField, value: StampValue }).strict()
export type StampPlacement = z.infer<typeof StampPlacement>

export const CertificateEvent = z
  .object({
    at: z.string().max(40),
    action: z.string().max(80),
    ip: z.string().max(64).nullable(),
    userAgent: z.string().max(512).nullable(),
  })
  .strict()

/** Everything the completion certificate prints. All strings are pre-formatted. */
export const CertificateData = z
  .object({
    company: z.string().max(200),
    documentTitle: z.string().max(200),
    documentId: z.string().max(64),
    signingRecordId: z.string().max(64),
    originalSha256: z.string().regex(/^[0-9a-f]{64}$/),
    signer: z
      .object({
        name: z.string().max(200),
        verifiedBy: z.string().max(80),
        verifiedTo: z.string().max(254),
      })
      .strict(),
    consent: z
      .object({
        version: z.string().max(80),
        textSha256: z.string().regex(/^[0-9a-f]{64}$/),
        acceptedAt: z.string().max(40),
      })
      .strict(),
    /** Set only when the shipper name printed on the document differs from the signer's. */
    printedName: z.string().max(200).optional(),
    adoptionMethod: z.enum(['typed', 'drawn']),
    signedAt: z.string().max(40),
    /** Which parties' fields this signing completed, e.g. ["shipper"]. */
    signers: z.array(z.string().max(40)).min(1).max(4),
    /** Fields NOT completed by this signing (e.g. carrier, origin), listed so no one reads it as fully executed. */
    notCompleted: z.array(z.string().max(200)).max(100),
    events: z.array(CertificateEvent).max(STAMP_LIMITS.maxAuditEvents),
  })
  .strict()
export type CertificateData = z.infer<typeof CertificateData>

export const StampRequest = z
  .object({
    stamp: z
      .object({
        pdfBase64: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/, 'invalid base64'),
        /** Hex SHA-256 the API read the original as; re-checked here. */
        pdfSha256: z.string().regex(/^[0-9a-f]{64}$/),
        placements: z.array(StampPlacement).min(1).max(100),
        adoption: Adoption,
        certificate: CertificateData,
        /** Unix seconds, written as the PDF modification date. */
        creationTimestamp: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict()
export type StampRequest = z.infer<typeof StampRequest>

export interface StampSuccess {
  ok: true
  pdfBase64: string
  /** Hex SHA-256 of the signed PDF. */
  sha256: string
  pageCount: number
  /** Pages appended for the completion certificate. */
  certificatePages: number
}

export type StampResult = StampSuccess | RenderFailure

export function failure(
  code: RenderErrorCode,
  message: string,
  diagnostics: RenderDiagnostic[] = [],
): RenderFailure {
  return { ok: false, code, message, diagnostics }
}
