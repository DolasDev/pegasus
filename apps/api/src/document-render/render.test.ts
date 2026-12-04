import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readRssBytes, renderDocument, type ChildCommand } from './render'
import { runChild } from './child'
import { RENDER_LIMITS, type RenderResult } from './contract'
import { loadPlatformTemplate, templateSha256 } from './templates'

// Real child process, running the TypeScript source through tsx — the same
// spawn/stdin/stdout/kill path the Lambda uses with its own bundle.
const child: ChildCommand = {
  command: process.execPath,
  args: ['--import', 'tsx', path.join(__dirname, 'child-entry.ts')],
}

const req = (main: string, data: unknown = {}) => ({
  files: { 'main.typ': { text: main } },
  data,
  creationTimestamp: 1_764_806_400,
})

// A private tmp root per test: other test files render concurrently into the
// shared os.tmpdir(), so listing that would race.
const roots: string[] = []
const privateTmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'render-test-root-'))
  roots.push(d)
  return d
}
afterEach(() => {
  for (const d of roots.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('renderDocument (child process)', () => {
  it('renders in the child and cleans up its workspace', async () => {
    const tmpRoot = privateTmp()
    const r = await renderDocument(
      req('#set text(font: "DejaVu Sans")\n#let d = json(bytes(sys.inputs.data))\nHi #d.n', {
        n: 'Jane',
      }),
      { child, tmpRoot },
    )
    expect(r).toMatchObject({ ok: true, pageCount: 1 })
    expect(fs.readdirSync(tmpRoot)).toEqual([])
  }, 30_000)

  it('kills a compile that runs past the timeout and still cleans up', async () => {
    // CPU-only runaway: small nested ranges (`range(n)` builds a whole array, so
    // one huge range is a memory bomb too), an integer counter, flat memory.
    const tmpRoot = privateTmp()
    const started = Date.now()
    const r = await renderDocument(
      req('#let n = 0\n#for i in range(100000) { for j in range(100000) { n = n + 1 } }\n#n'),
      { child, timeoutMs: 2_000, tmpRoot },
    )
    expect(r).toMatchObject({ ok: false, code: 'TIMEOUT' })
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(fs.readdirSync(tmpRoot)).toEqual([])
  }, 30_000)

  it('kills a compile that grows past the memory cap', async () => {
    // Millions of content nodes: in a 1024 MB container this was OOM-killed
    // by the kernel ~2 s in. The watchdog must get there first.
    const tmpRoot = privateTmp()
    const r = await renderDocument(req('#for i in range(3000000) [x ]'), {
      child,
      timeoutMs: 20_000,
      maxRssBytes: 300 * 1024 * 1024,
      tmpRoot,
    })
    expect(r).toMatchObject({
      ok: false,
      code: 'MEMORY_LIMIT',
      message: 'render used more than 300 MB of memory',
    })
    expect(fs.readdirSync(tmpRoot)).toEqual([])
  }, 30_000)

  it('names a system kill (e.g. the kernel OOM killer) as such', async () => {
    const r = await renderDocument(req('hi'), {
      child: { command: process.execPath, args: ['-e', 'process.kill(process.pid, "SIGKILL")'] },
    })
    expect(r).toMatchObject({ ok: false, code: 'RENDERER_CRASHED' })
    expect(!r.ok && r.message).toMatch(/killed by the system/)
  })

  it('cannot fetch a package even when the import dodges the lint', async () => {
    // A computed spec defeats any text scan; the child's blackholed proxy
    // (and, in AWS, the egress-free subnet) is what stops the download.
    const r = await renderDocument(
      req('#let ns = "@pre" + "view"\n#import ns + "/tablex:0.0.9": tablex\nhi'),
      { child },
    )
    expect(r).toMatchObject({ ok: false, code: 'COMPILE_FAILED' })
    expect(!r.ok && r.message).toMatch(/failed to download package/)
  }, 30_000)

  it('reports a child that dies without a result', async () => {
    const r = await renderDocument(req('hi'), {
      child: {
        command: process.execPath,
        args: ['-e', 'process.stderr.write("boom"); process.exit(3)'],
      },
    })
    expect(r).toMatchObject({ ok: false, code: 'RENDERER_CRASHED' })
    expect(!r.ok && r.message).toMatch(/code 3/)
    expect(!r.ok && r.diagnostics[0]?.message).toBe('boom')
  })

  it('reports a command that cannot start', async () => {
    const r = await renderDocument(req('hi'), {
      child: { command: '/nonexistent/node', args: [] },
    })
    expect(r).toMatchObject({ ok: false, code: 'RENDERER_CRASHED' })
  })
})

describe('readRssBytes', () => {
  it('reads a live process from /proc (Linux) and null for a missing one', () => {
    if (process.platform !== 'linux') return
    expect(readRssBytes(process.pid)).toBeGreaterThan(10 * 1024 * 1024)
    expect(readRssBytes(2 ** 22 + 12345)).toBeNull()
  })
})

describe('renderDocument (before any child)', () => {
  const never: ChildCommand = { command: '/nonexistent/should-not-run', args: [] }

  it('rejects an invalid request', async () => {
    const r = await renderDocument({ files: {} }, { child: never })
    expect(r).toMatchObject({ ok: false, code: 'INVALID_REQUEST' })
    expect(!r.ok && r.diagnostics.map((d) => d.message)).toContain(
      'creationTimestamp: Invalid input: expected number, received undefined',
    )
  })

  it('rejects input over the size limit', async () => {
    const big = 'x'.repeat(RENDER_LIMITS.maxInputBytes)
    expect(await renderDocument(req('hi', { big }), { child: never })).toMatchObject({
      ok: false,
      code: 'INPUT_TOO_LARGE',
    })
  })

  it('rejects too many files', async () => {
    const files = Object.fromEntries(
      Array.from({ length: RENDER_LIMITS.maxFiles + 1 }, (_, i) => [`f${i}.typ`, { text: '' }]),
    )
    expect(
      await renderDocument(
        { files, data: {}, creationTimestamp: 0, entry: 'f0.typ' },
        { child: never },
      ),
    ).toMatchObject({ ok: false, code: 'INPUT_TOO_LARGE' })
  })

  it('returns lint failures without compiling', async () => {
    expect(
      await renderDocument(req('#import "@preview/cetz:0.3.4": canvas'), { child: never }),
    ).toMatchObject({ ok: false, code: 'LINT_FAILED' })
  })
})

describe('runChild (in-process)', () => {
  const io = (input: string) => {
    let out = ''
    return {
      io: { readInput: async () => input, writeOutput: async (j: string) => void (out = j) },
      result: () => JSON.parse(out) as RenderResult,
    }
  }

  it('compiles and writes one JSON result', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'child-test-'))
    try {
      const h = io(
        JSON.stringify({
          workspace: ws,
          request: { entry: 'main.typ', ...req('#set text(font: "DejaVu Sans")\nHi') },
        }),
      )
      await runChild(h.io)
      expect(h.result()).toMatchObject({ ok: true, pageCount: 1 })
    } finally {
      fs.rmSync(ws, { recursive: true, force: true })
    }
  })

  it('turns a thrown error into RENDERER_CRASHED', async () => {
    const h = io('not json')
    await runChild(h.io)
    expect(h.result()).toMatchObject({ ok: false, code: 'RENDERER_CRASHED' })
  })
})

describe('renderDocument — platform form (Phase 2a K3)', () => {
  it('renders a platform template by kind and returns its template hash', async () => {
    const t = loadPlatformTemplate('rights-receipt')
    const r = await renderDocument(
      { platform: { kind: 'rights-receipt' }, data: t.sample, creationTimestamp: 1_764_806_400 },
      { child, tmpRoot: privateTmp() },
    )
    if (!r.ok) throw new Error(`${r.code}: ${r.message}`)
    expect(r.pageCount).toBe(1)
    expect(r.templateSha256).toBe(templateSha256(t.files))
    expect(r.templateSha256).toMatch(/^[0-9a-f]{64}$/)
  }, 30_000)

  it('gives the files form the same hash for the same files', async () => {
    const t = loadPlatformTemplate('rights-receipt')
    const r = await renderDocument(
      { files: t.files, data: t.sample, creationTimestamp: 1_764_806_400 },
      { child, tmpRoot: privateTmp() },
    )
    expect(r).toMatchObject({ ok: true, templateSha256: templateSha256(t.files) })
  }, 30_000)

  it('refuses an unknown kind, and a request mixing both forms', async () => {
    for (const bad of [
      { platform: { kind: 'invoice' }, data: {}, creationTimestamp: 1 },
      { platform: { kind: 'estimate' }, files: {}, data: {}, creationTimestamp: 1 },
    ]) {
      const r = await renderDocument(bad, { child, tmpRoot: privateTmp() })
      expect(r).toMatchObject({ ok: false, code: 'INVALID_REQUEST' })
    }
  })
})

describe('templateSha256', () => {
  it('is order-independent and treats text and base64 of the same bytes alike', () => {
    const a = templateSha256({ 'main.typ': { text: 'hi' }, 'b.typ': { text: 'x' } })
    const b = templateSha256({
      'b.typ': { base64: Buffer.from('x').toString('base64') },
      'main.typ': { text: 'hi' },
    })
    expect(a).toBe(b)
    expect(templateSha256({ 'main.typ': { text: 'hi!' } })).not.toBe(
      templateSha256({ 'main.typ': { text: 'hi' } }),
    )
  })
})
