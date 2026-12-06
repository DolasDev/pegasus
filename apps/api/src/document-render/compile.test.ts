import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { compileInWorkspace, disallowedFonts, embeddedFonts, writeWorkspace } from './compile'
import { defaultAssets } from './assets'
import type { RenderRequest, CompileResult, CompileSuccess } from './contract'

let ws: string
beforeEach(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-test-'))
})
afterEach(() => {
  fs.rmSync(ws, { recursive: true, force: true })
})

const assets = defaultAssets()

function compile(
  main: string,
  data: unknown = {},
  extra: RenderRequest['files'] = {},
): CompileResult {
  const req: RenderRequest = {
    entry: 'main.typ',
    files: { 'main.typ': { text: main }, ...extra },
    data,
    creationTimestamp: 1_764_806_400,
  }
  writeWorkspace(ws, req, assets)
  return compileInWorkspace(ws, req, assets)
}

function ok(r: CompileResult): CompileSuccess {
  if (!r.ok) throw new Error(`expected success, got ${r.code}: ${r.message}`)
  return r
}

const SANS = '#set text(font: "DejaVu Sans")\n'

describe('compileInWorkspace', () => {
  it('renders data from sys.inputs and reports the e-sign fields', () => {
    const r = ok(
      compile(
        `${SANS}#import "pegasus/esign.typ": field
#let d = json(bytes(sys.inputs.data))
Shipper: #d.name
#field("sig", "signature", label: "Sign")
#pagebreak()
#field("val.fvp", "choice:valuation", width: 0.3in, height: 0.3in)`,
        { name: 'Jane' },
      ),
    )
    expect(r.pageCount).toBe(2)
    expect(r.fields.map((f) => [f.id, f.kind, f.page])).toEqual([
      ['sig', 'signature', 1],
      ['val.fvp', 'choice:valuation', 2],
    ])
    expect(r.fields[0]).toMatchObject({
      label: 'Sign',
      required: true,
      w: 187.2,
      pageWidth: 595.276,
    })
    const pdf = Buffer.from(r.pdfBase64, 'base64')
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    expect(r.sha256).toBe(createHash('sha256').update(pdf).digest('hex'))
    expect(r.typstVersion).toMatch(/^\d+\.\d+\.\d+/)
    expect(r.rendererPackageVersion).toBe('0.7.0')
    // Non-empty: the PDF/A-2b output must expose its fonts to the allowlist
    // scan (an empty list would make the check vacuous).
    const fonts = embeddedFonts(pdf)
    expect(fonts.length).toBeGreaterThan(0)
    expect(fonts.every((f) => f.startsWith('DejaVuSans'))).toBe(true)
  })

  it('is deterministic for the same request (same timestamp ⇒ same bytes)', () => {
    const a = ok(compile(`${SANS}Hello`))
    fs.rmSync(ws, { recursive: true, force: true })
    fs.mkdirSync(ws)
    const b = ok(compile(`${SANS}Hello`))
    expect(b.sha256).toBe(a.sha256)
  })

  it('returns 1-based line/column diagnostics for a syntax error', () => {
    const r = compile('Line one\n#let x = (1, 2\nLine three')
    expect(r).toMatchObject({ ok: false, code: 'COMPILE_FAILED', message: 'unclosed delimiter' })
    expect(!r.ok && r.diagnostics[0]).toEqual({
      severity: 'error',
      message: 'unclosed delimiter',
      path: 'main.typ',
      line: 2,
      column: 10,
    })
  })

  it('refuses a font the renderer does not have', () => {
    expect(compile('#set text(font: "Comic Sans MS")\nHi')).toMatchObject({
      ok: false,
      code: 'FONT_NOT_AVAILABLE',
    })
  })

  it('refuses duplicate field ids', () => {
    expect(
      compile(`#import "pegasus/esign.typ": field
#field("a", "text")
#field("a", "text")`),
    ).toMatchObject({ ok: false, code: 'FIELDS_INVALID', message: 'duplicate esign field id "a"' })
  })

  it('surfaces the stdlib assertion for an unknown field kind', () => {
    const r = compile('#import "pegasus/esign.typ": field\n#field("a", "thumbprint")')
    expect(r).toMatchObject({ ok: false, code: 'COMPILE_FAILED' })
    expect(!r.ok && r.message).toMatch(/esign field kind must be one of/)
  })

  it('cannot read outside the workspace', () => {
    const r = compile('#read("../../../etc/hostname")')
    expect(r).toMatchObject({ ok: false, code: 'COMPILE_FAILED' })
    expect(!r.ok && r.message).toMatch(/outside of project root/)
  })

  it('reads template images', () => {
    const png1x1 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    ok(
      compile(
        `${SANS}#image("img/dot.png", width: 1cm)`,
        {},
        { 'img/dot.png': { base64: png1x1 } },
      ),
    )
  })
})

describe('disallowedFonts', () => {
  it('keeps shipped families and rejects everything else', () => {
    expect(
      disallowedFonts([
        'DejaVuSans-Bold',
        'DejaVuSansMono',
        'LibertinusSerif-Regular',
        'NewCM10-Regular',
        'Ubuntu-Regular',
        'ArialMT',
      ]),
    ).toEqual(['Ubuntu-Regular', 'ArialMT'])
  })
})

describe('embeddedFonts', () => {
  it('strips subset tags and dedupes', () => {
    const pdf = Buffer.from('/BaseFont /ABCDEF+DejaVuSans-Bold /BaseFont /GHIJKL+DejaVuSans-Bold')
    expect(embeddedFonts(pdf)).toEqual(['DejaVuSans-Bold'])
  })
})
