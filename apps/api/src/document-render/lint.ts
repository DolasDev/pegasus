// ---------------------------------------------------------------------------
// Template lint — friendly, early errors before a compile is attempted.
//
// NOT the security boundary. A computed import (`"@pre" + "view/..."`) slips
// past any text scan (spike, plans/in-progress/typst-render.md); what actually
// stops a package download is the render Lambda having no network, plus the
// child process's blackholed proxy env (child.ts). This lint exists so a
// template author gets "packages are not available" instead of a network
// error from inside the compiler.
// ---------------------------------------------------------------------------

import path from 'node:path'
import type { RenderDiagnostic, RenderRequest } from './contract'

export const STDLIB_DIR = 'pegasus'
// No .svg yet: an SVG can reference external resources, and that path is
// untested. Revisit with tenant authoring (Phase 3).
const ALLOWED_EXTENSIONS = ['.typ', '.png', '.jpg', '.jpeg']
/** Any string literal that starts with a Typst package namespace. */
const PACKAGE_REF = /"@[a-z][a-z0-9-]*\//i

export function lintTemplate(req: RenderRequest): RenderDiagnostic[] {
  const out: RenderDiagnostic[] = []
  const error = (message: string, extra: Partial<RenderDiagnostic> = {}) =>
    out.push({ severity: 'error', message, ...extra })

  if (!(req.entry in req.files)) {
    error(`entry file "${req.entry}" is not among the template files`)
  }

  for (const [p, file] of Object.entries(req.files)) {
    if (path.posix.normalize(p) !== p || p.startsWith('./') || p.split('/').includes('..')) {
      error(`path "${p}" must be a normalised relative path`)
      continue
    }
    if (p === STDLIB_DIR || p.startsWith(`${STDLIB_DIR}/`)) {
      error(`path "${p}" is reserved for the Pegasus stdlib`)
      continue
    }
    const ext = path.posix.extname(p).toLowerCase()
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      error(`file "${p}" has an unsupported extension (allowed: ${ALLOWED_EXTENSIONS.join(', ')})`)
      continue
    }
    if (ext !== '.typ') continue
    if (!('text' in file)) {
      error(`file "${p}" must be sent as text`)
      continue
    }
    file.text.split('\n').forEach((line, i) => {
      if (PACKAGE_REF.test(line)) {
        error(
          'Typst packages are not available to Pegasus templates; import relative files or "pegasus/esign.typ"',
          { path: p, line: i + 1 },
        )
      }
    })
  }
  return out
}
