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
 * (plans/in-progress/document-generation-api.md K3). The renderer expands it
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

export function failure(
  code: RenderErrorCode,
  message: string,
  diagnostics: RenderDiagnostic[] = [],
): RenderFailure {
  return { ok: false, code, message, diagnostics }
}
