import { describe, expect, it } from 'vitest'
import {
  DRIVER_MEMO_RECIPIENTS,
  DRIVER_MEMO_SUBJECT_MAX,
  DRIVER_MEMO_TEXT_MAX,
  driverMemoSubject,
  driverMemoTextBlocker,
  isDriverMemoRecipient,
  isMemoAcknowledged,
  memoRecipientsFromOrder,
  resolveMemoRecipient,
  type DriverMemoOrderPeople,
} from '../index'

const PEOPLE: DriverMemoOrderPeople = {
  coordinatorId: 11,
  coordinatorName: ' Casey Service ',
  operationsId: '22',
  operationsName: 'Olive Ops',
  fcId: 33,
  fcName: 'Finn Finance',
}

describe('isDriverMemoRecipient', () => {
  it('accepts the three role keys only', () => {
    expect(DRIVER_MEMO_RECIPIENTS.every(isDriverMemoRecipient)).toBe(true)
    expect(isDriverMemoRecipient('dispatcher')).toBe(false)
    expect(isDriverMemoRecipient(7)).toBe(false)
  })
})

describe('memoRecipientsFromOrder', () => {
  it('lists ops, customer service and finance in that order, with names and codes', () => {
    expect(memoRecipientsFromOrder(PEOPLE)).toEqual([
      { role: 'ops', label: 'Ops coordinator', code: 22, name: 'Olive Ops', assigned: true },
      {
        role: 'cs',
        label: 'Customer service coordinator',
        code: 11,
        name: 'Casey Service',
        assigned: true,
      },
      {
        role: 'finance',
        label: 'Finance coordinator',
        code: 33,
        name: 'Finn Finance',
        assigned: true,
      },
    ])
  })

  it('marks a party with no code as unassigned (and drops its name)', () => {
    const r = memoRecipientsFromOrder({ ...PEOPLE, fcId: 0, fcName: 'Stale', operationsId: '  ' })
    expect(r.find((x) => x.role === 'finance')).toMatchObject({
      code: null,
      name: null,
      assigned: false,
    })
    expect(r.find((x) => x.role === 'ops')).toMatchObject({ assigned: false })
  })

  it('treats a missing sales row as nobody assigned', () => {
    expect(memoRecipientsFromOrder(null).every((x) => !x.assigned)).toBe(true)
  })
})

describe('resolveMemoRecipient', () => {
  it('resolves a role to its salesman code', () => {
    expect(resolveMemoRecipient(PEOPLE, 'cs')).toMatchObject({ role: 'cs', code: 11 })
  })
  it('is null when that party is not assigned', () => {
    expect(resolveMemoRecipient({ ...PEOPLE, coordinatorId: null }, 'cs')).toBeNull()
    expect(resolveMemoRecipient(null, 'ops')).toBeNull()
  })
})

describe('driverMemoSubject', () => {
  it('names the driver', () => {
    expect(driverMemoSubject('  Dana Driver ')).toBe('DRIVER MEMO - Dana Driver')
  })
  it('falls back when there is no name', () => {
    expect(driverMemoSubject(null)).toBe('DRIVER MEMO')
    expect(driverMemoSubject('   ')).toBe('DRIVER MEMO')
  })
  it('never exceeds the site limit', () => {
    expect(driverMemoSubject('x'.repeat(400))).toHaveLength(DRIVER_MEMO_SUBJECT_MAX)
  })
})

describe('driverMemoTextBlocker', () => {
  it('allows ordinary text', () => {
    expect(driverMemoTextBlocker('Customer asked to reschedule delivery')).toBeNull()
  })
  it('refuses empty and whitespace-only text', () => {
    expect(driverMemoTextBlocker('')).toBe('EMPTY')
    expect(driverMemoTextBlocker('  \n ')).toBe('EMPTY')
  })
  it('refuses text over the limit (after trimming)', () => {
    expect(driverMemoTextBlocker(` ${'a'.repeat(DRIVER_MEMO_TEXT_MAX)} `)).toBeNull()
    expect(driverMemoTextBlocker('a'.repeat(DRIVER_MEMO_TEXT_MAX + 1))).toBe('TOO_LONG')
  })
  it("refuses 'rejected' anywhere, any case (the site's trigger rule)", () => {
    for (const t of ['REJECTED', 'they ReJeCtEd it', 'unrejected']) {
      expect(driverMemoTextBlocker(t)).toBe('CONTAINS_REJECTED')
    }
    expect(driverMemoTextBlocker('reject the claim')).toBeNull()
  })
})

describe('isMemoAcknowledged', () => {
  it("is memo_status 'Y', trimmed, any case", () => {
    expect(isMemoAcknowledged('Y')).toBe(true)
    expect(isMemoAcknowledged(' y ')).toBe(true)
    expect(isMemoAcknowledged('N')).toBe(false)
    expect(isMemoAcknowledged(null)).toBe(false)
  })
})
