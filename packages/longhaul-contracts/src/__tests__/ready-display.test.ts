import { describe, it, expect } from 'vitest'

import {
  formatReadyLocation,
  parseReadyLocation,
  resolveReadyDisplay,
  type ReadyActivity,
  type ReadyInputRow,
} from '../index'

function activity(over: Partial<ReadyActivity> = {}): ReadyActivity {
  return {
    plannedStart: null,
    plannedEnd: null,
    estimatedDate: null,
    actualDate: null,
    city: 'DALLAS',
    state: 'TX',
    ...over,
  }
}

function row(over: Partial<ReadyInputRow<ReadyActivity>> = {}): ReadyInputRow<ReadyActivity> {
  return {
    confirmedAvailableDate: null,
    confirmedAvailableLocation: null,
    driverReportedDate: null,
    driverReportedLocation: null,
    driverReportedAt: null,
    shipments: [],
    deliveries: [],
    ...over,
  }
}

describe('parseReadyLocation', () => {
  it('splits the canonical "ST, City" storage format', () => {
    expect(parseReadyLocation('TX, Fort Worth')).toEqual({ state: 'TX', city: 'Fort Worth' })
  })

  it('upper-cases the state', () => {
    expect(parseReadyLocation('tx, Austin')).toEqual({ state: 'TX', city: 'Austin' })
  })

  it('puts a string without a leading 2-letter code entirely into city', () => {
    expect(parseReadyLocation('Somewhere far')).toEqual({ state: '', city: 'Somewhere far' })
  })

  it('handles null', () => {
    expect(parseReadyLocation(null)).toEqual({ state: '', city: '' })
  })
})

describe('formatReadyLocation', () => {
  it('round-trips through parseReadyLocation', () => {
    expect(parseReadyLocation(formatReadyLocation(' tx ', ' Austin '))).toEqual({
      state: 'TX',
      city: 'Austin',
    })
  })

  it('returns whichever half is present', () => {
    expect(formatReadyLocation('TX', '')).toBe('TX')
    expect(formatReadyLocation('', 'Austin')).toBe('Austin')
  })
})

describe('resolveReadyDisplay — the ladder', () => {
  const finalActivity = activity({ actualDate: '2026-12-01', city: 'EL PASO', state: 'TX' })

  it('ops manual entry wins over everything, including a driver report', () => {
    const d = resolveReadyDisplay(
      row({
        confirmedAvailableDate: '2026-12-20',
        confirmedAvailableLocation: 'GA, Atlanta',
        driverReportedDate: '2026-12-18',
        driverReportedLocation: 'FL, Miami',
        driverReportedAt: '2026-12-09T15:00:00Z',
        shipments: [finalActivity],
      }),
    )
    expect(d.kind).toBe('confirmed')
    expect(d).toMatchObject({ date: '2026-12-20', state: 'GA', city: 'Atlanta', source: null })
  })

  it('a driver report is one step below ops: it beats even a verified-complete activity', () => {
    const d = resolveReadyDisplay(
      row({
        driverReportedDate: '2026-12-18',
        driverReportedLocation: 'FL, Miami',
        driverReportedAt: '2026-12-09T15:00:00Z',
        shipments: [finalActivity],
      }),
    )
    expect(d.kind).toBe('driver')
    expect(d).toMatchObject({ date: '2026-12-18', state: 'FL', city: 'Miami', source: null })
  })

  it('falls through to the final activity when neither override exists', () => {
    const d = resolveReadyDisplay(row({ shipments: [activity(), finalActivity] }))
    expect(d.kind).toBe('actual')
    expect(d).toMatchObject({ date: '2026-12-01', state: 'TX', city: 'El Paso' })
    expect(d.source).toBe(finalActivity)
  })

  it('reads estimated, then the planned spread, off the final activity', () => {
    expect(
      resolveReadyDisplay(row({ shipments: [activity({ estimatedDate: '2026-12-05' })] })).kind,
    ).toBe('estimated')
    const spread = resolveReadyDisplay(
      row({ shipments: [activity({ plannedStart: '2026-12-03', plannedEnd: '2026-12-04' })] }),
    )
    expect(spread).toMatchObject({ kind: 'spread', date: '2026-12-04' })
  })

  it('falls back to the last delivery when there are no shipments', () => {
    const d = resolveReadyDisplay(
      row({ deliveries: [activity({ estimatedDate: '2026-12-07', city: 'RENO', state: 'NV' })] }),
    )
    expect(d).toMatchObject({ kind: 'estimated', city: 'Reno', state: 'NV' })
  })

  it('is "none" with nulls when there is nothing at all', () => {
    expect(resolveReadyDisplay(row())).toMatchObject({
      kind: 'none',
      date: null,
      state: null,
      city: null,
      source: null,
      driverReport: null,
    })
  })

  it('never mixes sources: an ops date with no location shows no location', () => {
    const d = resolveReadyDisplay(
      row({ confirmedAvailableDate: '2026-12-20', shipments: [finalActivity] }),
    )
    expect(d).toMatchObject({ kind: 'confirmed', state: null, city: null })
  })

  it('treats a row from an older API (no driver fields at all) as having no report', () => {
    const legacy = {
      confirmedAvailableDate: null,
      confirmedAvailableLocation: null,
      shipments: [finalActivity],
      deliveries: [],
    }
    const d = resolveReadyDisplay(legacy)
    expect(d.kind).toBe('actual')
    expect(d.driverReport).toBeNull()
  })

  it('ignores a driver location with no driver date', () => {
    const d = resolveReadyDisplay(
      row({ driverReportedLocation: 'FL, Miami', shipments: [finalActivity] }),
    )
    expect(d.kind).toBe('actual')
    expect(d.driverReport).toBeNull()
  })
})

describe('resolveReadyDisplay — driverReport', () => {
  const report = {
    driverReportedDate: '2026-12-18',
    driverReportedLocation: 'FL, Miami',
    driverReportedAt: '2026-12-09T15:00:00Z',
  }
  const expected = {
    date: '2026-12-18',
    state: 'FL',
    city: 'Miami',
    reportedAt: '2026-12-09T15:00:00Z',
  }

  it('is carried when the report is what shows', () => {
    expect(resolveReadyDisplay(row(report)).driverReport).toEqual(expected)
  })

  it('is still carried when an ops entry hides it, so the board can hint at it', () => {
    const d = resolveReadyDisplay(row({ ...report, confirmedAvailableDate: '2026-12-20' }))
    expect(d.kind).toBe('confirmed')
    expect(d.driverReport).toEqual(expected)
  })
})
