// ---------------------------------------------------------------------------
// renderDocument — validate, lint, then compile in a disposable child process.
//
// Why a process and not a worker thread: a Typst compile is one native call
// with no time limit, and `worker.terminate()` does not return while it runs
// (spike: still blocked after 40 s). Only SIGKILL on a process bounds it.
//
// Sandbox layers (plans/completed/typst-render.md K3/K4):
//   1. The render Lambda has no network (isolated subnets, no egress rules) —
//      the control that actually stops `@preview` package downloads.
//   2. The child gets an EMPTY environment plus a blackholed proxy, so even
//      with network the compiler's package fetch fails (proven in the Lambda
//      image), and no credentials or secrets are inherited.
//   3. Typst confines reads to the workspace root; the workspace is a fresh
//      temp dir per render, deleted afterwards (a warm sandbox keeps /tmp).
//   4. lint.ts gives authors early, readable errors. Not a security control.
// ---------------------------------------------------------------------------

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  PlatformRenderRequest,
  RENDER_LIMITS,
  RenderRequest,
  StampRequest,
  failure,
  type CompileResult,
  type RenderFailure,
  type RenderResult,
  type StampResult,
} from './contract'
import { lintTemplate } from './lint'
import { assetsRoot, internalDir, templatesDir } from './assets'
import { loadPlatformTemplate, templateSha256 } from './templates'
import { sha256Hex, stampSheetData, stampSheetFiles } from './stamp'
import type { ChildInput } from './child'

type ChildResult = CompileResult | StampResult

/** argv marker telling the Lambda bundle to act as the render child. */
export const CHILD_FLAG = '--pegasus-typst-render-child'

export interface ChildCommand {
  command: string
  args: string[]
}

export interface RenderOptions {
  child: ChildCommand
  timeoutMs?: number
  /** Parent of the per-render temp dir. Default os.tmpdir(); tests isolate it. */
  tmpRoot?: string
  /** Child RSS cap; default RENDER_LIMITS.maxChildRssBytes. */
  maxRssBytes?: number
  /** Where platform templates live; default the assets' templates dir. */
  templatesRoot?: string
  /** Where the stamp sheet lives; default the assets' internal dir. */
  internalRoot?: string
}

/**
 * A request in either form, as a files-form RenderRequest. A `platform` request
 * names a kind and is expanded from the bundled templates; anything else must
 * be a valid files-form request.
 */
function toRenderRequest(
  input: unknown,
  templatesRoot: string | undefined,
): { ok: true; request: RenderRequest } | { ok: false; result: RenderResult } {
  const isPlatform = typeof input === 'object' && input !== null && Object.hasOwn(input, 'platform')
  const parsed = isPlatform
    ? PlatformRenderRequest.safeParse(input)
    : RenderRequest.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      result: failure(
        'INVALID_REQUEST',
        'render request is invalid',
        parsed.error.issues.map((i) => ({
          severity: 'error' as const,
          message: `${i.path.join('.') || '(root)'}: ${i.message}`,
        })),
      ),
    }
  }
  if ('platform' in parsed.data) {
    const { platform, data, creationTimestamp } = parsed.data
    const t = loadPlatformTemplate(platform.kind, templatesRoot ?? templatesDir())
    return { ok: true, request: { entry: 'main.typ', files: t.files, data, creationTimestamp } }
  }
  return { ok: true, request: parsed.data }
}

/** A proxy nothing listens on: the compiler's HTTP client honours *_PROXY. */
const BLACKHOLE_PROXY = 'http://127.0.0.1:9'
const MAX_STDOUT_BYTES = Math.ceil((RENDER_LIMITS.maxPdfBytes * 4) / 3) + 1024 * 1024
const MAX_STDERR_BYTES = 16 * 1024
const RSS_POLL_MS = 50

/** Resident set size of `pid` from /proc, or null where /proc is unavailable (macOS). */
export function readRssBytes(pid: number): number | null {
  try {
    const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))
    return m ? Number(m[1]) * 1024 : null
  } catch {
    return null
  }
}

export function inputBytes(req: RenderRequest): number {
  let n = Buffer.byteLength(JSON.stringify(req.data ?? null))
  for (const f of Object.values(req.files)) {
    n += 'text' in f ? Buffer.byteLength(f.text) : Math.floor((f.base64.length * 3) / 4)
  }
  return n
}

export async function renderDocument(input: unknown, opts: RenderOptions): Promise<RenderResult> {
  const resolved = toRenderRequest(input, opts.templatesRoot)
  if (!resolved.ok) return resolved.result
  const request = resolved.request

  const fileCount = Object.keys(request.files).length
  if (fileCount > RENDER_LIMITS.maxFiles) {
    return failure('INPUT_TOO_LARGE', `${fileCount} files; the limit is ${RENDER_LIMITS.maxFiles}`)
  }
  const bytes = inputBytes(request)
  if (bytes > RENDER_LIMITS.maxInputBytes) {
    return failure(
      'INPUT_TOO_LARGE',
      `template and data are ${bytes} bytes; the limit is ${RENDER_LIMITS.maxInputBytes}`,
    )
  }

  const lint = lintTemplate(request)
  if (lint.length > 0) return failure('LINT_FAILED', lint[0]!.message, lint)

  const jail = fs.mkdtempSync(path.join(opts.tmpRoot ?? os.tmpdir(), 'pegasus-render-'))
  try {
    const workspace = path.join(jail, 'ws')
    fs.mkdirSync(workspace)
    const result = (await runInChild({ workspace, request }, jail, opts)) as CompileResult
    return result.ok ? { ...result, templateSha256: templateSha256(request.files) } : result
  } finally {
    fs.rmSync(jail, { recursive: true, force: true })
  }
}

function invalid(issues: { path: PropertyKey[]; message: string }[]): RenderFailure {
  return failure(
    'INVALID_REQUEST',
    'stamp request is invalid',
    issues.map((i) => ({
      severity: 'error' as const,
      message: `${i.path.map(String).join('.') || '(root)'}: ${i.message}`,
    })),
  )
}

/**
 * Stamps a signed copy: compiles the stamp sheet for the given values and
 * certificate, then overlays it onto the original (stamp.ts), all in the
 * disposable child under the same time and memory limits as a render.
 */
export async function stampDocument(input: unknown, opts: RenderOptions): Promise<StampResult> {
  const parsed = StampRequest.safeParse(input)
  if (!parsed.success) return invalid(parsed.error.issues)
  const stamp = parsed.data.stamp
  const original = Buffer.from(stamp.pdfBase64, 'base64')
  if (original.length > RENDER_LIMITS.maxPdfBytes) {
    return failure(
      'INPUT_TOO_LARGE',
      `original is ${original.length} bytes; the limit is ${RENDER_LIMITS.maxPdfBytes}`,
    )
  }
  if (sha256Hex(original) !== stamp.pdfSha256) {
    return failure('ORIGINAL_MISMATCH', "the original's bytes don't match its SHA-256")
  }
  const request: RenderRequest = {
    entry: 'main.typ',
    files: stampSheetFiles(opts.internalRoot ?? internalDir()),
    data: stampSheetData(stamp),
    creationTimestamp: stamp.creationTimestamp,
  }
  const jail = fs.mkdtempSync(path.join(opts.tmpRoot ?? os.tmpdir(), 'pegasus-stamp-'))
  try {
    const workspace = path.join(jail, 'ws')
    fs.mkdirSync(workspace)
    const result = await runInChild(
      {
        workspace,
        request,
        stamp: {
          pdfBase64: stamp.pdfBase64,
          placements: stamp.placements,
          creationTimestamp: stamp.creationTimestamp,
        },
      },
      jail,
      opts,
    )
    // A compile success here would mean the child skipped the overlay.
    if (result.ok && !('certificatePages' in result)) {
      return failure('RENDERER_CRASHED', 'stamp child returned no stamped document')
    }
    return result as StampResult
  } finally {
    fs.rmSync(jail, { recursive: true, force: true })
  }
}

/** The render Lambda's dispatch: `{stamp}` stamps, anything else renders. */
export function handleRenderEvent(
  input: unknown,
  opts: RenderOptions,
): Promise<RenderResult | StampResult> {
  const isStamp = typeof input === 'object' && input !== null && Object.hasOwn(input, 'stamp')
  return isStamp ? stampDocument(input, opts) : renderDocument(input, opts)
}

function runInChild(input: ChildInput, jail: string, opts: RenderOptions): Promise<ChildResult> {
  const timeoutMs = opts.timeoutMs ?? RENDER_LIMITS.timeoutMs
  const maxRssBytes = opts.maxRssBytes ?? RENDER_LIMITS.maxChildRssBytes
  return new Promise((resolve) => {
    const child = spawn(opts.child.command, opts.child.args, {
      // Deliberately NOT inheriting process.env: no AWS credentials, no
      // secrets, and a dead proxy for any outbound HTTP the compiler tries.
      env: {
        DOCUMENT_RENDER_ASSETS_DIR: assetsRoot(),
        HOME: jail,
        TMPDIR: jail,
        XDG_CACHE_HOME: path.join(jail, 'cache'),
        XDG_DATA_HOME: path.join(jail, 'data'),
        HTTPS_PROXY: BLACKHOLE_PROXY,
        HTTP_PROXY: BLACKHOLE_PROXY,
        ALL_PROXY: BLACKHOLE_PROXY,
        https_proxy: BLACKHOLE_PROXY,
        http_proxy: BLACKHOLE_PROXY,
        all_proxy: BLACKHOLE_PROXY,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const stdout: Buffer[] = []
    let stdoutBytes = 0
    let stderr = ''
    let verdict: ChildResult | null = null
    const kill = (result: ChildResult) => {
      verdict ??= result
      child.kill('SIGKILL')
    }

    const timer = setTimeout(
      () => kill(failure('TIMEOUT', `render did not finish within ${timeoutMs} ms`)),
      timeoutMs,
    )
    // Memory watchdog: the compile is one native call, so the child cannot
    // police itself; the parent samples its RSS and kills it over the cap.
    const watchdog = setInterval(() => {
      if (child.pid === undefined) return
      const rss = readRssBytes(child.pid)
      if (rss !== null && rss > maxRssBytes) {
        kill(
          failure(
            'MEMORY_LIMIT',
            `render used more than ${Math.round(maxRssBytes / 1024 / 1024)} MB of memory`,
          ),
        )
      }
    }, RSS_POLL_MS)

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        kill(failure('PDF_TOO_LARGE', 'renderer output exceeded the response limit'))
        return
      }
      stdout.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_STDERR_BYTES) stderr += chunk.toString('utf8')
    })
    // A child that dies before reading stdin makes the write EPIPE; the
    // 'close' handler reports it, so swallow the stream error here.
    child.stdin.on('error', () => {})
    child.on('error', (err) => kill(failure('RENDERER_CRASHED', err.message)))

    child.on('close', (code, signal) => {
      clearTimeout(timer)
      clearInterval(watchdog)
      if (verdict) return resolve(verdict)
      const out = Buffer.concat(stdout).toString('utf8')
      try {
        resolve(JSON.parse(out) as ChildResult)
      } catch {
        resolve(
          failure(
            'RENDERER_CRASHED',
            signal === 'SIGKILL'
              ? 'renderer was killed by the system (most likely out of memory) without a result'
              : `renderer exited (code ${code ?? 'null'}, signal ${signal ?? 'none'}) without a result`,
            stderr ? [{ severity: 'error', message: stderr.slice(-2000) }] : [],
          ),
        )
      }
    })

    child.stdin.end(JSON.stringify(input))
  })
}
