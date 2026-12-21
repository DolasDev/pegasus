import { describe, expect, it } from 'vitest'
import {
  isTripResponseKind,
  isTripResponseStale,
  latestResponse,
  tripResponseBlocker,
  type TripResponseSummary,
} from '../index'

const offered = { statusId: 2, driverId: 7 }
const at = (n: number) => new Date(Date.UTC(2026, 11, 21, 0, n))
const r = (
  kind: TripResponseSummary['kind'],
  status: TripResponseSummary['status'],
  minute: number,
): TripResponseSummary => ({ kind, status, createdAt: at(minute) })

describe('tripResponseBlocker', () => {
  it('lets the trip driver respond to an Offered trip with no history', () => {
    expect(tripResponseBlocker(offered, 7, [])).toBeNull()
  })

  it('refuses another driver, or a trip with no driver', () => {
    expect(tripResponseBlocker(offered, 8, [])).toBe('NOT_YOUR_TRIP')
    expect(tripResponseBlocker({ statusId: 2, driverId: null }, 7, [])).toBe('NOT_YOUR_TRIP')
  })

  it('refuses a trip that is not Offered', () => {
    for (const statusId of [1, 3, 4, 5, null]) {
      expect(tripResponseBlocker({ statusId, driverId: 7 }, 7, [])).toBe('NOT_OFFERED')
    }
  })

  it('refuses while a response waits for the planner', () => {
    expect(tripResponseBlocker(offered, 7, [r('accept', 'pending', 1)])).toBe('RESPONSE_PENDING')
    expect(tripResponseBlocker(offered, 7, [r('decline', 'pending', 1)])).toBe('RESPONSE_PENDING')
  })

  it('refuses after the planner rejected an Accept', () => {
    expect(tripResponseBlocker(offered, 7, [r('accept', 'rejected', 1)])).toBe('ACCEPT_REJECTED')
  })

  it('refuses after the planner approved a Decline', () => {
    expect(tripResponseBlocker(offered, 7, [r('decline', 'approved', 1)])).toBe('DECLINE_APPROVED')
  })

  it('lets the driver respond again after the planner rejected a Decline', () => {
    expect(tripResponseBlocker(offered, 7, [r('decline', 'rejected', 1)])).toBeNull()
  })

  it('decides by the latest response, whatever the input order', () => {
    const prior = [r('decline', 'rejected', 5), r('accept', 'pending', 1)]
    expect(tripResponseBlocker(offered, 7, prior)).toBeNull()
    expect(tripResponseBlocker(offered, 7, [...prior, r('accept', 'pending', 9)])).toBe(
      'RESPONSE_PENDING',
    )
  })

  it('a superseded response clears an earlier outcome (the trip changed since)', () => {
    const prior = [r('accept', 'rejected', 1), r('accept', 'superseded', 2)]
    expect(tripResponseBlocker(offered, 7, prior)).toBeNull()
  })
})

describe('isTripResponseStale', () => {
  it('is fresh while the trip is Offered to the same driver', () => {
    expect(isTripResponseStale(offered, 7)).toBe(false)
  })
  it('is stale once the trip leaves Offered or changes driver', () => {
    expect(isTripResponseStale({ statusId: 3, driverId: 7 }, 7)).toBe(true)
    expect(isTripResponseStale({ statusId: 2, driverId: 8 }, 7)).toBe(true)
    expect(isTripResponseStale({ statusId: 2, driverId: null }, 7)).toBe(true)
  })
})

describe('latestResponse / isTripResponseKind', () => {
  it('picks the newest row', () => {
    expect(latestResponse([])).toBeNull()
    expect(latestResponse([r('accept', 'pending', 3), r('decline', 'rejected', 1)])?.kind).toBe(
      'accept',
    )
  })
  it('accepts only accept / decline', () => {
    expect(isTripResponseKind('accept')).toBe(true)
    expect(isTripResponseKind('decline')).toBe(true)
    expect(isTripResponseKind('approve')).toBe(false)
    expect(isTripResponseKind(null)).toBe(false)
  })
})
