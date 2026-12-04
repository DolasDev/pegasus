// ---------------------------------------------------------------------------
// The disposable render child. render.ts spawns one per render, writes
// `{ workspace, request }` to its stdin, and reads one CompileResult (JSON)
// from its stdout. The parent owns the workspace directory and deletes it,
// including when it has to SIGKILL this process on timeout.
//
// The compiler (a native module) is loaded lazily, here and only here, so the
// long-lived parent Lambda never maps it.
// ---------------------------------------------------------------------------

import { failure, type CompileResult, type RenderRequest } from './contract'
import { defaultAssets } from './assets'

export interface ChildInput {
  workspace: string
  request: RenderRequest
}

export interface ChildIo {
  readInput(): Promise<string>
  writeOutput(json: string): Promise<void>
}

const processIo: ChildIo = {
  async readInput() {
    const chunks: Buffer[] = []
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
    return Buffer.concat(chunks).toString('utf8')
  },
  writeOutput(json) {
    return new Promise((resolve, reject) =>
      process.stdout.write(json, (err) => (err ? reject(err) : resolve())),
    )
  },
}

export async function runChild(io: ChildIo = processIo): Promise<void> {
  let result: CompileResult
  try {
    const { workspace, request } = JSON.parse(await io.readInput()) as ChildInput
    const { compileInWorkspace, writeWorkspace } = await import('./compile')
    const assets = defaultAssets()
    writeWorkspace(workspace, request, assets)
    result = compileInWorkspace(workspace, request, assets)
  } catch (err) {
    result = failure('RENDERER_CRASHED', err instanceof Error ? err.message : String(err))
  }
  await io.writeOutput(JSON.stringify(result))
}
