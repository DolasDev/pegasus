// Platform templates shipped with the renderer (assets/templates/<kind>/).
// Each is a directory with `main.typ` (plus optional parts/images) and a
// `sample.json` that documents its data contract and drives its tests.
// Phase 2 publishes these as the platform defaults tenants may fork.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { PLATFORM_TEMPLATE_KINDS, type PlatformTemplateKind, type RenderRequest } from './contract'
import { templatesDir } from './assets'

export { PLATFORM_TEMPLATE_KINDS, type PlatformTemplateKind }

const TEXT_EXT = new Set(['.typ'])

export interface PlatformTemplate {
  files: RenderRequest['files']
  sample: unknown
}

export function loadPlatformTemplate(
  kind: PlatformTemplateKind,
  root: string = templatesDir(),
): PlatformTemplate {
  const dir = path.join(root, kind)
  const files: RenderRequest['files'] = {}
  const walk = (rel: string) => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        walk(relPath)
        continue
      }
      if (relPath === 'sample.json') continue
      const abs = path.join(dir, relPath)
      files[relPath] = TEXT_EXT.has(path.extname(entry.name))
        ? { text: fs.readFileSync(abs, 'utf8') }
        : { base64: fs.readFileSync(abs).toString('base64') }
    }
  }
  walk('')
  const sample: unknown = JSON.parse(fs.readFileSync(path.join(dir, 'sample.json'), 'utf8'))
  return { files, sample }
}

/**
 * Canonical SHA-256 of a template's files: for each file in path order,
 * `path NUL bytes NUL`. Text files hash their UTF-8 bytes, binary files their
 * decoded bytes, so the same template hashes the same whichever form it came in.
 */
export function templateSha256(files: RenderRequest['files']): string {
  const h = createHash('sha256')
  for (const p of Object.keys(files).sort()) {
    const f = files[p]!
    h.update(p)
    h.update('\0')
    h.update('text' in f ? Buffer.from(f.text, 'utf8') : Buffer.from(f.base64, 'base64'))
    h.update('\0')
  }
  return h.digest('hex')
}
