// ---------------------------------------------------------------------------
// In-process Typst compile. Runs INSIDE the disposable child process
// (child.ts) in production — never call it from a long-lived process on an
// untrusted template: the compile is a native call with no time limit that
// `worker.terminate()` cannot interrupt, so only killing the process bounds it
// (render.ts). Tests call it directly with trusted templates.
// ---------------------------------------------------------------------------

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { NodeCompiler, type NodeError } from '@myriaddreamin/typst-ts-node-compiler'
import {
  EsignField,
  RENDER_LIMITS,
  failure,
  type RenderDiagnostic,
  type RenderRequest,
  type CompileResult,
} from './contract'
import { STDLIB_DIR } from './lint'

/**
 * Fonts a rendered PDF may embed: the vendored DejaVu Sans set and Great Vibes
 * (the script font typed signatures are shown in, also open to templates), plus the fonts
 * the Typst binding itself embeds (Libertinus Serif, New Computer Modern,
 * DejaVu Sans Mono). Pinning the set keeps a developer machine (which also
 * exposes its system fonts) from rendering something the Lambda cannot.
 */
const ALLOWED_FONT_PREFIXES = ['DejaVuSans', 'LibertinusSerif', 'NewCM', 'GreatVibes']

export interface CompileAssets {
  /** Directory holding the vendored .ttf files. */
  fontsDir: string
  /** Directory holding `pegasus/esign.typ` (copied into each workspace). */
  stdlibDir: string
}

/** The binding's exact npm version, recorded with every render. */
const PACKAGE_VERSION: string = (
  JSON.parse(
    fs.readFileSync(require.resolve('@myriaddreamin/typst-ts-node-compiler/package.json'), 'utf8'),
  ) as { version: string }
).version

/** Writes the template and the stdlib into an EMPTY workspace directory. */
export function writeWorkspace(workspace: string, req: RenderRequest, assets: CompileAssets): void {
  for (const [rel, file] of Object.entries(req.files)) {
    const abs = path.join(workspace, rel)
    if (!abs.startsWith(workspace + path.sep)) throw new Error(`path escapes workspace: ${rel}`)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, 'text' in file ? file.text : Buffer.from(file.base64, 'base64'))
  }
  fs.cpSync(path.join(assets.stdlibDir, STDLIB_DIR), path.join(workspace, STDLIB_DIR), {
    recursive: true,
  })
}

function toDiagnostics(raw: unknown, workspace: string): RenderDiagnostic[] {
  if (!Array.isArray(raw)) return []
  return raw.map((d: Record<string, unknown>) => {
    const range = d['range'] as { start?: { line?: number; character?: number } } | null
    const abs = typeof d['path'] === 'string' ? d['path'] : ''
    const rel = abs.startsWith(workspace + path.sep) ? abs.slice(workspace.length + 1) : undefined
    return {
      severity: d['severity'] === 1 ? 'error' : 'warning',
      message: String(d['message'] ?? 'unknown error'),
      ...(rel ? { path: rel } : {}),
      ...(range?.start?.line !== undefined
        ? { line: range.start.line + 1, column: (range.start.character ?? 0) + 1 }
        : {}),
    }
  })
}

/** Font names embedded in a PDF (`/BaseFont /ABCDEF+Name-Style`), subset tag stripped. */
export function embeddedFonts(pdf: Buffer): string[] {
  const names = [...pdf.toString('latin1').matchAll(/\/BaseFont\s*\/([^\s/<>[\]()]+)/g)].map((m) =>
    m[1]!.replace(/^[A-Z]{6}\+/, ''),
  )
  return [...new Set(names)]
}

/** Fonts in `fonts` that the renderer does not ship (see ALLOWED_FONT_PREFIXES). */
export function disallowedFonts(fonts: string[]): string[] {
  return fonts.filter((f) => !ALLOWED_FONT_PREFIXES.some((p) => f.startsWith(p)))
}

/**
 * Compiles `req` in `workspace` (which must already hold the template — see
 * writeWorkspace) and returns the PDF plus its e-sign fields.
 */
export function compileInWorkspace(
  workspace: string,
  req: RenderRequest,
  assets: CompileAssets,
): CompileResult {
  const compiler = NodeCompiler.create({
    workspace,
    fontArgs: [{ fontPaths: [assets.fontsDir] }],
    inputs: { data: JSON.stringify(req.data ?? null) },
  })

  const compiled = compiler.compile({ mainFilePath: path.join(workspace, req.entry) })
  const warnings = toDiagnostics(compiled.takeWarnings()?.shortDiagnostics, workspace)
  if (!compiled.result) {
    const err = compiled.takeError() as NodeError | null
    const diagnostics = err ? toDiagnostics(compiler.fetchDiagnostics(err), workspace) : []
    return failure('COMPILE_FAILED', diagnostics[0]?.message ?? 'Typst compile failed', diagnostics)
  }
  const doc = compiled.result

  const missingFonts = warnings.filter((w) => w.message.startsWith('unknown font family'))
  if (missingFonts.length > 0) {
    return failure(
      'FONT_NOT_AVAILABLE',
      `${missingFonts[0]!.message}. Available: DejaVu Sans, Great Vibes, Libertinus Serif, New Computer Modern, DejaVu Sans Mono`,
      missingFonts.map((w) => ({ ...w, severity: 'error' })),
    )
  }

  if (doc.numOfPages > RENDER_LIMITS.maxPages) {
    return failure(
      'TOO_MANY_PAGES',
      `document has ${doc.numOfPages} pages; the limit is ${RENDER_LIMITS.maxPages}`,
    )
  }

  const rawFields: unknown = compiler.query(doc, { selector: '<esign>', field: 'value' })
  const fields: EsignField[] = []
  const fieldErrors: RenderDiagnostic[] = []
  const seen = new Set<string>()
  for (const raw of Array.isArray(rawFields) ? rawFields : []) {
    const parsed = EsignField.safeParse(roundCoordinates(raw))
    if (!parsed.success) {
      fieldErrors.push({
        severity: 'error',
        message: `invalid esign field: ${parsed.error.message}`,
      })
      continue
    }
    if (seen.has(parsed.data.id)) {
      fieldErrors.push({
        severity: 'error',
        message: `duplicate esign field id "${parsed.data.id}"`,
      })
      continue
    }
    seen.add(parsed.data.id)
    fields.push(parsed.data)
  }
  if (fieldErrors.length > 0) {
    return failure('FIELDS_INVALID', fieldErrors[0]!.message, fieldErrors)
  }

  const pdf = compiler.pdf(doc, {
    pdfStandard: 'a-2b',
    creationTimestamp: req.creationTimestamp,
  })
  if (pdf.length > RENDER_LIMITS.maxPdfBytes) {
    return failure(
      'PDF_TOO_LARGE',
      `PDF is ${pdf.length} bytes; the limit is ${RENDER_LIMITS.maxPdfBytes}`,
    )
  }

  const disallowed = disallowedFonts(embeddedFonts(pdf))
  if (disallowed.length > 0) {
    return failure(
      'FONT_NOT_AVAILABLE',
      `font "${disallowed[0]}" is not available in the renderer. Available: DejaVu Sans, Great Vibes, Libertinus Serif, New Computer Modern, DejaVu Sans Mono`,
    )
  }

  return {
    ok: true,
    pdfBase64: pdf.toString('base64'),
    sha256: createHash('sha256').update(pdf).digest('hex'),
    pageCount: doc.numOfPages,
    fields,
    typstVersion: typstVersion(compiler),
    rendererPackageVersion: PACKAGE_VERSION,
    warnings,
  }
}

const COORDINATE_KEYS = ['x', 'y', 'w', 'h', 'pageWidth', 'pageHeight']

/** Rounds coordinates to 0.001 pt: Typst's length maths leaves float noise (187.20000000000002). */
function roundCoordinates(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object') return raw
  const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) }
  for (const k of COORDINATE_KEYS) {
    const v = out[k]
    if (typeof v === 'number') out[k] = Math.round(v * 1000) / 1000
  }
  return out
}

function typstVersion(compiler: NodeCompiler): string {
  const probe = compiler.compile({ mainFileContent: '#metadata(str(sys.version)) <pegasus-v>' })
  const v: unknown = probe.result
    ? compiler.query(probe.result, { selector: '<pegasus-v>', field: 'value' })
    : null
  return Array.isArray(v) && typeof v[0] === 'string' ? v[0] : 'unknown'
}
