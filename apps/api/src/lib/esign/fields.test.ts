import { describe, expect, it } from 'vitest'
import type { EsignField } from '../../document-render/contract'
import {
  buildPlacements,
  daysBeforeLoad,
  fieldsNotCompleted,
  hasValuationGroup,
  portalFields,
  tooLateToSign,
} from './fields'

const f = (id: string, kind: string, extra: Partial<EsignField> = {}): EsignField => ({
  id,
  kind,
  label: id,
  required: true,
  signer: 'shipper',
  page: 1,
  x: 10,
  y: 10,
  w: 100,
  h: 30,
  pageWidth: 612,
  pageHeight: 792,
  ...extra,
})

const BOL: EsignField[] = [
  f('valuation.fvp', 'choice:valuation'),
  f('valuation.released', 'choice:valuation'),
  f('valuation.initials', 'initials'),
  f('shipper.premove.signature', 'signature'),
  f('shipper.premove.date', 'date'),
  f('shipper.origin.signature', 'signature', { stage: 'origin' }),
  f('carrier.origin.signature', 'signature', { signer: 'carrier', stage: 'origin' }),
  f('note', 'text', { required: false }),
]

describe('portal fields', () => {
  it('are the shipper’s pre-move fields; a field without a stage (pre-2b) is pre-move', () => {
    expect(portalFields(BOL).map((x) => x.id)).toEqual([
      'valuation.fvp',
      'valuation.released',
      'valuation.initials',
      'shipper.premove.signature',
      'shipper.premove.date',
      'note',
    ])
    expect(hasValuationGroup(BOL)).toBe(true)
    expect(hasValuationGroup(BOL.filter((x) => !x.kind.startsWith('choice:')))).toBe(false)
  })

  it('lists what the signing leaves for others, with who and when', () => {
    expect(fieldsNotCompleted(BOL)).toEqual([
      'shipper.origin.signature (shipper, origin)',
      'carrier.origin.signature (carrier, origin)',
    ])
  })
})

describe('buildPlacements', () => {
  const ok = {
    'valuation.released': true,
    'valuation.initials': ' jqc ',
    'shipper.premove.signature': true,
  }

  it('stamps signatures, trimmed initials, the server date on every date field, and the chosen option', () => {
    const r = buildPlacements(BOL, ok, '2026-12-07')
    if (!r.ok) throw new Error(JSON.stringify(r.issues))
    expect(r.placements.map((p) => [p.field.id, p.value])).toEqual([
      ['valuation.initials', { kind: 'initials', text: 'jqc' }],
      ['shipper.premove.signature', { kind: 'signature' }],
      ['shipper.premove.date', { kind: 'text', text: '2026-12-07' }],
      ['valuation.released', { kind: 'tick' }],
    ])
    expect(r.stamped).toEqual({
      'valuation.initials': 'jqc',
      'shipper.premove.signature': true,
      'shipper.premove.date': '2026-12-07',
      'valuation.released': true,
    })
  })

  it('refuses unknown, in-person, carrier and date fields, and a missing or double choice', () => {
    const r = buildPlacements(
      BOL,
      {
        ...ok,
        'valuation.fvp': true,
        'shipper.origin.signature': true,
        'carrier.origin.signature': true,
        'shipper.premove.date': '1999-01-01',
        nope: 'x',
      },
      '2026-12-07',
    )
    if (r.ok) throw new Error('expected issues')
    expect(r.issues.map((i) => i.field).sort()).toEqual(
      [
        'carrier.origin.signature',
        'choice:valuation',
        'nope',
        'shipper.origin.signature',
        'shipper.premove.date',
      ].sort(),
    )
    const none = buildPlacements(
      BOL,
      { 'valuation.initials': 'J', 'shipper.premove.signature': true },
      'd',
    )
    expect(none).toMatchObject({ ok: false, issues: [{ field: 'choice:valuation' }] })
  })

  it('requires required fields and checks value types', () => {
    const r = buildPlacements(
      BOL,
      {
        'valuation.fvp': true,
        'valuation.initials': 'TOOLONGINIT',
        'shipper.premove.signature': 'yes',
      },
      '2026-12-07',
    )
    if (r.ok) throw new Error('expected issues')
    expect(r.issues).toEqual(
      expect.arrayContaining([
        { field: 'valuation.initials', message: 'initials are at most 8 characters' },
        { field: 'shipper.premove.signature', message: 'a signature field takes true' },
      ]),
    )
  })
})

describe('the 3-day rule (375.505(h))', () => {
  const load = new Date('2026-12-14T00:00:00Z')
  it('counts UTC calendar days, whatever the time of day', () => {
    expect(daysBeforeLoad(load, new Date('2026-12-11T00:00:00Z'))).toBe(3)
    expect(daysBeforeLoad(load, new Date('2026-12-11T23:59:59Z'))).toBe(3)
    expect(daysBeforeLoad(load, new Date('2026-12-12T00:00:01Z'))).toBe(2)
  })
  it('allows signing 3 or more days before loading, refuses fewer, ignores documents without a load date', () => {
    expect(tooLateToSign(load, new Date('2026-12-11T20:00:00Z'))).toBe(false)
    expect(tooLateToSign(load, new Date('2026-12-12T01:00:00Z'))).toBe(true)
    expect(tooLateToSign(load, new Date('2026-12-15T01:00:00Z'))).toBe(true)
    expect(tooLateToSign(null, new Date())).toBe(false)
  })
})
