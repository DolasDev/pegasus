import { describe, expect, it } from 'vitest'
import {
  PAPERWORK_PENDING_STALE_MS,
  PAPERWORK_RESUBMIT_AFTER_MS,
  choosePaperworkAssignees,
  isPaperworkMethod,
  paperworkSubmitBlocker,
  toSalesmanCode,
  type PaperworkSubmissionSummary,
} from '../index'

const NOW = new Date('2026-12-03T12:00:00Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms)

function sub(over: Partial<PaperworkSubmissionSummary> = {}): PaperworkSubmissionSummary {
  return { status: 'submitted', createdAt: ago(60_000), submittedAt: ago(60_000), ...over }
}

describe('isPaperworkMethod', () => {
  it('accepts the three methods only', () => {
    expect(['portal', 'email', 'other'].every(isPaperworkMethod)).toBe(true)
    expect(isPaperworkMethod('fax')).toBe(false)
    expect(isPaperworkMethod(undefined)).toBe(false)
  })
})

describe('toSalesmanCode', () => {
  it('reads positive codes from numbers and strings', () => {
    expect(toSalesmanCode(42)).toBe(42)
    expect(toSalesmanCode(' 7 ')).toBe(7)
  })
  it('treats empty, zero, negative and junk as none', () => {
    for (const v of [null, undefined, '', '  ', 0, '0', -3, 'abc', 1.5, '12x']) {
      expect(toSalesmanCode(v)).toBeNull()
    }
  })
})

describe('choosePaperworkAssignees', () => {
  it('lists the financial coordinator first, then the dispatcher', () => {
    expect(
      choosePaperworkAssignees({
        fcId: 12,
        fcName: 'Jane FC',
        operationsId: 30,
        operationsName: 'Dan',
      }),
    ).toEqual([
      { kind: 'fc', code: 12, name: 'Jane FC' },
      { kind: 'dispatcher', code: 30, name: 'Dan' },
    ])
  })
  it('falls back to the dispatcher when there is no FC', () => {
    expect(
      choosePaperworkAssignees({
        fcId: 0,
        fcName: '',
        operationsId: '30',
        operationsName: ' Dan ',
      }),
    ).toEqual([{ kind: 'dispatcher', code: 30, name: 'Dan' }])
  })
  it('does not list the same person twice', () => {
    expect(
      choosePaperworkAssignees({
        fcId: 30,
        fcName: 'Dan',
        operationsId: 30,
        operationsName: 'Dan',
      }),
    ).toEqual([{ kind: 'fc', code: 30, name: 'Dan' }])
  })
  it('is empty when the order has neither', () => {
    expect(
      choosePaperworkAssignees({
        fcId: null,
        fcName: null,
        operationsId: null,
        operationsName: null,
      }),
    ).toEqual([])
  })
  it('gives a null name when the name is missing', () => {
    expect(choosePaperworkAssignees({ operationsId: 9 })).toEqual([
      { kind: 'dispatcher', code: 9, name: null },
    ])
  })
  it('gives a null name when the name is blank', () => {
    expect(choosePaperworkAssignees({ fcId: 5, fcName: '  ' })[0]).toEqual({
      kind: 'fc',
      code: 5,
      name: null,
    })
  })
})

describe('paperworkSubmitBlocker', () => {
  it('allows the first submission', () => {
    expect(paperworkSubmitBlocker(null, NOW)).toBeNull()
  })
  it('allows a new one after a received submission', () => {
    expect(paperworkSubmitBlocker(sub({ status: 'received' }), NOW)).toBeNull()
  })
  it('blocks while a submission has waited less than 24 hours', () => {
    const s = sub({ submittedAt: ago(PAPERWORK_RESUBMIT_AFTER_MS - 1) })
    expect(paperworkSubmitBlocker(s, NOW)).toBe('WAITING')
  })
  it('allows a new one once a submission has waited 24 hours', () => {
    const s = sub({ submittedAt: ago(PAPERWORK_RESUBMIT_AFTER_MS) })
    expect(paperworkSubmitBlocker(s, NOW)).toBeNull()
  })
  it('blocks while a fresh submission is still being created', () => {
    const s = sub({ status: 'pending', submittedAt: null, createdAt: ago(1_000) })
    expect(paperworkSubmitBlocker(s, NOW)).toBe('IN_PROGRESS')
  })
  it('measures a submission with no submittedAt from when it was created', () => {
    const fresh = sub({ submittedAt: null, createdAt: ago(1_000) })
    expect(paperworkSubmitBlocker(fresh, NOW)).toBe('WAITING')
    const old = sub({ submittedAt: null, createdAt: ago(PAPERWORK_RESUBMIT_AFTER_MS) })
    expect(paperworkSubmitBlocker(old, NOW)).toBeNull()
  })
  it('allows a new one when a pending submission went stale', () => {
    const s = sub({
      status: 'pending',
      submittedAt: null,
      createdAt: ago(PAPERWORK_PENDING_STALE_MS),
    })
    expect(paperworkSubmitBlocker(s, NOW)).toBeNull()
  })
})
