// ---------------------------------------------------------------------------
// Document render Lambda (DocumentsStack `DocumentRenderFunction`).
//
// Pure compute, invoked synchronously by the API: a RenderRequest in, a
// RenderResult out (apps/api/src/document-render/contract.ts). No DB, no S3,
// no network — see plans/in-progress/typst-render.md K3.
//
// One bundle, two roles. The Lambda runtime loads this file and calls
// `handler`; `handler` re-executes THIS SAME bundled file as a child process
// with CHILD_FLAG, and that child runs the compile (render.ts explains why a
// process). esbuild emits CJS, so `__filename` is `/var/task/index.js`.
// ---------------------------------------------------------------------------

import { CHILD_FLAG, renderDocument, type ChildCommand } from './document-render/render'
import { runChild } from './document-render/child'
import type { RenderResult } from './document-render/contract'

if (process.argv.includes(CHILD_FLAG)) {
  void runChild()
}

export function createHandler(child: ChildCommand) {
  return (event: unknown): Promise<RenderResult> => renderDocument(event, { child })
}

export const handler = createHandler({
  command: process.execPath,
  args: [__filename, CHILD_FLAG],
})
