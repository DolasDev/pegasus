import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NodeCompiler } from '@myriaddreamin/typst-ts-node-compiler'
import { compileInWorkspace, writeWorkspace } from './compile'
import { defaultAssets } from './assets'
import { lintTemplate } from './lint'
import {
  PLATFORM_TEMPLATE_KINDS,
  loadPlatformTemplate,
  type PlatformTemplateKind,
} from './templates'
import type { CompileResult, CompileSuccess, RenderRequest } from './contract'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function render(kind: PlatformTemplateKind, data?: unknown): CompileResult {
  const t = loadPlatformTemplate(kind)
  const req: RenderRequest = {
    entry: 'main.typ',
    files: t.files,
    data: data ?? t.sample,
    creationTimestamp: 1_764_806_400,
  }
  expect(lintTemplate(req)).toEqual([])
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-test-'))
  dirs.push(ws)
  writeWorkspace(ws, req, defaultAssets())
  const r = compileInWorkspace(ws, req, defaultAssets())
  // PEGASUS_RENDER_OUT=<dir> writes the PDFs for a visual check.
  const out = process.env['PEGASUS_RENDER_OUT']
  if (out && r.ok)
    fs.writeFileSync(path.join(out, `${kind}.pdf`), Buffer.from(r.pdfBase64, 'base64'))
  return r
}

function ok(r: CompileResult): CompileSuccess {
  if (!r.ok) throw new Error(`${r.code}: ${r.message} ${JSON.stringify(r.diagnostics)}`)
  return r
}

const ids = (r: CompileSuccess, signer?: string) =>
  r.fields.filter((f) => !signer || f.signer === signer).map((f) => f.id)

describe('platform templates render their samples', () => {
  it('covers every kind', () => {
    expect([...PLATFORM_TEMPLATE_KINDS].sort()).toEqual(
      fs.readdirSync(path.join(__dirname, 'assets/templates')).sort(),
    )
  })

  it('rights-receipt: initials + signature + date, all shipper', () => {
    const r = ok(render('rights-receipt'))
    expect(r.pageCount).toBe(1)
    expect(ids(r)).toEqual(['agreement.initials', 'shipper.signature', 'shipper.date'])
    expect(ids(r, 'carrier')).toEqual([])
    expect(r.warnings).toEqual([])
  })

  it('estimate (non-binding, volume): both parties sign', () => {
    const r = ok(render('estimate'))
    expect(ids(r, 'shipper')).toEqual(['shipper.signature', 'shipper.date'])
    expect(ids(r, 'carrier')).toEqual(['carrier.signature', 'carrier.date'])
    expect(r.warnings).toEqual([])
  })

  it('estimate (binding, weight) renders too', () => {
    const sample = loadPlatformTemplate('estimate').sample as { estimate: Record<string, unknown> }
    ok(
      render('estimate', {
        ...sample,
        estimate: { ...sample.estimate, type: 'binding', basis: 'weight' },
      }),
    )
  })

  it('estimate rejects an unknown estimate type with a readable error', () => {
    const sample = loadPlatformTemplate('estimate').sample as { estimate: Record<string, unknown> }
    const r = render('estimate', { ...sample, estimate: { ...sample.estimate, type: 'guess' } })
    expect(r).toMatchObject({ ok: false, code: 'COMPILE_FAILED' })
    expect(!r.ok && r.message).toMatch(/estimate.type must be binding or non-binding/)
  })

  it('bill-of-lading: valuation choice group, pre-move signature, origin fields staged, inventory ack on a later page', () => {
    const r = ok(render('bill-of-lading'))
    expect(r.pageCount).toBeGreaterThanOrEqual(4)
    const valuation = r.fields.filter((f) => f.kind === 'choice:valuation').map((f) => f.id)
    expect(valuation).toEqual(['valuation.fvp', 'valuation.released'])
    expect(ids(r, 'shipper')).toEqual([
      'valuation.fvp',
      'valuation.released',
      'valuation.initials',
      'shipper.premove.signature',
      'shipper.premove.date',
      'shipper.origin.signature',
      'shipper.origin.date',
      'inventory.shipper.ack',
    ])
    // Only the pre-move fields are signed remotely (plans/in-progress/esign.md E4).
    const stageOf = (id: string) => r.fields.find((f) => f.id === id)!.stage
    expect(stageOf('valuation.fvp')).toBe('pre-move')
    expect(stageOf('shipper.premove.signature')).toBe('pre-move')
    expect(stageOf('shipper.origin.signature')).toBe('origin')
    expect(stageOf('carrier.origin.signature')).toBe('origin')
    expect(stageOf('inventory.shipper.ack')).toBe('origin')
    expect(r.fields.find((f) => f.id === 'inventory.shipper.ack')!.page).toBe(r.pageCount)
  })

  it('bill-of-lading without an inventory still carries the origin acknowledgement', () => {
    const sample = loadPlatformTemplate('bill-of-lading').sample as Record<string, unknown>
    const { inventory: _omit, ...rest } = sample
    const r = ok(render('bill-of-lading', rest))
    expect(r.fields.some((f) => f.id === 'inventory.shipper.ack')).toBe(true)
  })
})

describe('pegasus/doc.typ money()', () => {
  it.each([
    [0, '$0.00'],
    [5, '$0.05'],
    [123456, '$1,234.56'],
    [100000000, '$1,000,000.00'],
    [-250, '-$2.50'],
  ])('%i cents -> %s', (cents, expected) => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'money-test-'))
    dirs.push(ws)
    const req: RenderRequest = {
      entry: 'main.typ',
      files: {
        'main.typ': {
          text: `#import "pegasus/doc.typ": money\n#metadata(money(${cents})) <m>`,
        },
      },
      data: null,
      creationTimestamp: 0,
    }
    writeWorkspace(ws, req, defaultAssets())
    // Evaluate through the real compiler and read the value back via a label.
    const c = NodeCompiler.create({ workspace: ws })
    const doc = c.compile({ mainFilePath: path.join(ws, 'main.typ') }).result!
    expect(c.query(doc, { selector: '<m>', field: 'value' })).toEqual([expected])
  })
})
