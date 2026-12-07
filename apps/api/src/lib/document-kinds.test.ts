import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { compileInWorkspace, writeWorkspace } from '../document-render/compile'
import { defaultAssets } from '../document-render/assets'
import { loadPlatformTemplate } from '../document-render/templates'
import { DOCUMENT_KINDS, kindJsonSchema, loadDateOf, validateKindData } from './document-kinds'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function renders(kind: 'rights-receipt' | 'estimate' | 'bill-of-lading', data: unknown) {
  const t = loadPlatformTemplate(kind)
  const req = { entry: 'main.typ', files: t.files, data, creationTimestamp: 1_764_806_400 }
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'kinds-test-'))
  dirs.push(ws)
  writeWorkspace(ws, req, defaultAssets())
  return compileInWorkspace(ws, req, defaultAssets())
}

// Only what each contract REQUIRES — every optional field left out.
const MINIMAL = {
  'rights-receipt': {
    carrier: { name: 'A Van Lines', usdot: '1' },
    shipper: { name: 'J' },
    order: { number: 'O-1' },
    publications: { readyToMove: true, yourRights: false },
    links: { readyToMove: 'https://example.com/a', yourRights: 'https://example.com/b' },
  },
  estimate: {
    carrier: { name: 'A Van Lines', usdot: '1' },
    shipper: { name: 'J', phone: '555' },
    order: { number: 'O-1', origin: 'A', destination: 'B', pickupDate: '2026-12-14' },
    estimate: {
      number: 'E-1',
      date: '2026-12-03',
      type: 'binding',
      basis: 'weight',
      surveyWaived: true,
      estimatedWeightLbs: 1000,
      lines: [{ description: 'Linehaul', amountCents: 100 }],
      totalCents: 100,
      paymentForms: ['Visa'],
    },
  },
  'bill-of-lading': {
    carrier: { name: 'A Van Lines', usdot: '1' },
    shipper: { name: 'J' },
    order: { number: 'O-1', origin: 'A', destination: 'B' },
    bol: { number: 'B-1', loadDate: '2026-12-14', deliveryWindow: '2026-12-20' },
    valuation: { declaredValueCents: 100000, fvpChargeCents: 1000 },
    charges: [{ description: 'Linehaul', amountCents: 100 }],
  },
} as const

const KINDS = ['rights-receipt', 'estimate', 'bill-of-lading'] as const

describe('document kinds', () => {
  it.each(KINDS)('%s: its sample.json validates', (kind) => {
    expect(validateKindData(kind, loadPlatformTemplate(kind).sample)).toMatchObject({ ok: true })
    // The bundled copy the API serves is the template's own sample.
    expect(DOCUMENT_KINDS[kind].sample).toEqual(loadPlatformTemplate(kind).sample)
  })

  it.each(KINDS)(
    '%s: a required-fields-only payload validates and renders',
    (kind) => {
      const v = validateKindData(kind, MINIMAL[kind])
      expect(v).toMatchObject({ ok: true })
      const r = renders(kind, MINIMAL[kind])
      if (!r.ok) throw new Error(`${r.code}: ${r.message} ${JSON.stringify(r.diagnostics)}`)
      expect(r.pageCount).toBeGreaterThan(0)
      expect(r.fields.length).toBeGreaterThan(0)
    },
    30_000,
  )

  it('bill of lading: generatable, needs a YYYY-MM-DD loadDate, and exposes it for the 3-day rule', () => {
    expect(DOCUMENT_KINDS['bill-of-lading'].generatable).toBe(true)
    expect(kindJsonSchema('bill-of-lading')).toMatchObject({ type: 'object' })
    const bad = structuredClone(MINIMAL['bill-of-lading']) as unknown as {
      bol: Record<string, unknown>
    }
    bad.bol['loadDate'] = 'Dec 14'
    expect(validateKindData('bill-of-lading', bad)).toMatchObject({
      ok: false,
      issues: [{ path: 'bol.loadDate' }],
    })
    delete bad.bol['loadDate']
    expect(validateKindData('bill-of-lading', bad)).toMatchObject({ ok: false })
    expect(loadDateOf('bill-of-lading', MINIMAL['bill-of-lading'])).toBe('2026-12-14')
    expect(loadDateOf('estimate', MINIMAL.estimate)).toBeNull()
  })

  it('reports field-level errors, with the rules the template relies on', () => {
    const e = structuredClone(MINIMAL.estimate) as unknown as {
      estimate: Record<string, unknown>
    }
    e.estimate['surveyWaived'] = false
    e.estimate['basis'] = 'volume'
    e.estimate['totalCents'] = 99
    e.estimate['extra'] = 1
    const r = validateKindData('estimate', e)
    if (r.ok || r.code !== 'DATA_INVALID') throw new Error('expected DATA_INVALID')
    const paths = r.issues.map((i) => i.path)
    expect(paths).toEqual(expect.arrayContaining(['estimate']))
    // strict() rejects the unknown key before the cross-field rules run.
    expect(r.issues.some((i) => /extra/.test(i.message))).toBe(true)

    delete e.estimate['extra']
    const r2 = validateKindData('estimate', e)
    if (r2.ok || r2.code !== 'DATA_INVALID') throw new Error('expected DATA_INVALID')
    expect(r2.issues.map((i) => i.path).sort()).toEqual(
      ['estimate.basis', 'estimate.surveyDate', 'estimate.totalCents'].sort(),
    )

    const rr = structuredClone(MINIMAL['rights-receipt']) as unknown as {
      publications: Record<string, boolean>
    }
    rr.publications['readyToMove'] = false
    expect(validateKindData('rights-receipt', rr)).toMatchObject({
      ok: false,
      issues: [{ path: 'publications' }],
    })
  })

  it('publishes each generatable kind as a JSON Schema', () => {
    const s = kindJsonSchema('estimate') as {
      type: string
      required: string[]
      properties: Record<string, unknown>
    }
    expect(s.type).toBe('object')
    expect(s.required.sort()).toEqual(['carrier', 'estimate', 'order', 'shipper'])
    expect(JSON.stringify(s)).toContain('Total estimated charges')
    expect(kindJsonSchema('rights-receipt')).toMatchObject({ type: 'object' })
  })
})
