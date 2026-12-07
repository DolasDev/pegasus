import path from 'node:path'
import type { CompileAssets } from './compile'

/**
 * Where the renderer finds its fonts, stdlib and platform templates.
 *
 * In source (tests, local dev) they live beside this file under `assets/`.
 * In the render Lambda, esbuild inlines this module into `index.js`, so
 * `__dirname` is `/var/task`; the CDK `afterBundling` hook copies `assets/` to
 * `/var/task/document-render-assets` and sets DOCUMENT_RENDER_ASSETS_DIR.
 */
export function assetsRoot(): string {
  return process.env['DOCUMENT_RENDER_ASSETS_DIR'] ?? path.join(__dirname, 'assets')
}

export function defaultAssets(root: string = assetsRoot()): CompileAssets {
  return { fontsDir: path.join(root, 'fonts'), stdlibDir: path.join(root, 'stdlib') }
}

export function templatesDir(root: string = assetsRoot()): string {
  return path.join(root, 'templates')
}

/** Renderer-owned templates that are not platform kinds (the stamp sheet). */
export function internalDir(root: string = assetsRoot()): string {
  return path.join(root, 'internal')
}
