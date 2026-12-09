import { describe, expect, it } from 'vitest'
import type { Delivery } from '@/api/queries/driver-planning'
import {
  CONFIRMED_AVAILABILITY_TIER,
  NO_CONFIDENCE,
  driverReportedTier,
  driverReportHintLabel,
  getConfidenceTier,
  getReadyTier,
} from './confidence-tier'

function activity(overrides?: Partial<Delivery>): Delivery {
  return {
    activityId: 1,
    plannedStart: '2026-06-01',
    plannedEnd: '2026-06-03',
    estimatedDate: '2026-06-02',
    actualDate: null,
    isCommitted: false,
    isConfirmed: false,
    city: 'DALLAS',
    state: 'TX',
    ...overrides,
  }
}

describe('getConfidenceTier', () => {
  it('ranks an actualized date highest — truck, deepest emerald', () => {
    const tier = getConfidenceTier(activity({ actualDate: '2026-06-15' }))
    expect(tier.icon).toBe('fa-truck-moving')
    expect(tier.colorClass).toBe('text-emerald-700')
    expect(tier.label).toBe('Verified complete')
  })

  it('ranks a driver-confirmed date next — checkered flag', () => {
    const tier = getConfidenceTier(activity({ isConfirmed: true }))
    expect(tier.icon).toBe('fa-flag-checkered')
    expect(tier.colorClass).toBe('text-emerald-600')
  })

  it('ranks a committed-only date below confirmed — check', () => {
    const tier = getConfidenceTier(activity({ isCommitted: true }))
    expect(tier.icon).toBe('fa-check')
    expect(tier.colorClass).toBe('text-emerald-500')
  })

  it('prefers the stronger signal when several are set', () => {
    expect(
      getConfidenceTier(
        activity({ actualDate: '2026-06-15', isConfirmed: true, isCommitted: true }),
      ).icon,
    ).toBe('fa-truck-moving')
    expect(getConfidenceTier(activity({ isConfirmed: true, isCommitted: true })).icon).toBe(
      'fa-flag-checkered',
    )
  })

  it('marks a planned-spread-only date as least certain — muted question mark', () => {
    const tier = getConfidenceTier(activity({ estimatedDate: null }))
    expect(tier.icon).toBe('fa-question')
    expect(tier.colorClass).toBe('text-muted-foreground')
  })

  it('treats a planned END with no start as a spread too', () => {
    // The Ready Date guess falls back to plannedEnd ?? plannedStart, so a row
    // carrying only an end date must still read as a spread, not as no signal.
    expect(getConfidenceTier(activity({ estimatedDate: null, plannedStart: null })).icon).toBe(
      'fa-question',
    )
  })

  it('gives a bare ETA no icon — an uncommitted estimate is not a signal', () => {
    expect(getConfidenceTier(activity())).toEqual(NO_CONFIDENCE)
  })

  it('gives a date-less activity no icon', () => {
    expect(
      getConfidenceTier(activity({ estimatedDate: null, plannedStart: null, plannedEnd: null })),
    ).toEqual(NO_CONFIDENCE)
  })

  it('keeps the planner-entered availability glyph out of the activity ladder', () => {
    // Nothing an activity can be should ever produce the calendar glyph — it is
    // reserved for a date a human typed into the roster.
    const activityIcons = [
      getConfidenceTier(activity({ actualDate: '2026-06-15' })).icon,
      getConfidenceTier(activity({ isConfirmed: true })).icon,
      getConfidenceTier(activity({ isCommitted: true })).icon,
      getConfidenceTier(activity({ estimatedDate: null })).icon,
    ]
    expect(activityIcons).not.toContain(CONFIRMED_AVAILABILITY_TIER.icon)
    expect(CONFIRMED_AVAILABILITY_TIER.icon).toBe('fa-calendar-check')
  })
})

// The driver's own ready-date report (mobile app). It is a ready-date source,
// not an activity date, so — like the planner's calendar-check — it must not
// borrow any activity glyph: the truck, flag and check already mean
// "complete", "confirmed with driver" and "driver committed".
describe('driverReportedTier', () => {
  it('uses its own phone glyph in sky blue', () => {
    const tier = driverReportedTier(null)
    expect(tier.icon).toBe('fa-mobile-screen')
    expect(tier.colorClass).toBe('text-sky-600')
    expect(tier.label).toBe('Reported by driver')
  })

  it('says when the driver reported it', () => {
    expect(driverReportedTier('2026-12-09T15:00:00.000Z').label).toMatch(
      /^Reported by driver · Dec 9\b/,
    )
  })

  it('ignores an unparseable timestamp rather than printing "Invalid Date"', () => {
    expect(driverReportedTier('garbage').label).toBe('Reported by driver')
  })

  it('shares no glyph with the activity ladder or the planner entry', () => {
    const taken = [
      CONFIRMED_AVAILABILITY_TIER.icon,
      getConfidenceTier(activity({ actualDate: '2026-06-15' })).icon,
      getConfidenceTier(activity({ isConfirmed: true })).icon,
      getConfidenceTier(activity({ isCommitted: true })).icon,
      getConfidenceTier(activity({ estimatedDate: null })).icon,
    ]
    expect(taken).not.toContain(driverReportedTier(null).icon)
  })
})

describe('driverReportHintLabel', () => {
  it("spells out the hidden report: the driver's date, place and when", () => {
    const label = driverReportHintLabel({
      date: '2026-12-18',
      state: 'FL',
      city: 'Miami',
      reportedAt: '2026-12-09T15:00:00.000Z',
    })
    expect(label).toMatch(/^Driver reported 12\/18 · FL, Miami \(Dec 9\b/)
    expect(label).toMatch(/dispatch's date is shown$/)
  })

  it('omits the place and time when the report has none', () => {
    expect(
      driverReportHintLabel({ date: '2026-12-18', state: null, city: null, reportedAt: null }),
    ).toBe("Driver reported 12/18 — dispatch's date is shown")
  })
})

// Both Availability views pick the Ready Date icon through this one function,
// so they can't drift apart again.
describe('getReadyTier', () => {
  const base = { date: '2026-06-02', state: 'TX', city: 'Dallas', driverReport: null }

  it('uses the planner glyph for a planner entry', () => {
    expect(getReadyTier({ ...base, kind: 'confirmed', source: null })).toBe(
      CONFIRMED_AVAILABILITY_TIER,
    )
  })

  it("uses the driver's phone for a driver report", () => {
    const tier = getReadyTier({
      ...base,
      kind: 'driver',
      source: null,
      driverReport: { date: '2026-06-02', state: 'TX', city: 'Dallas', reportedAt: null },
    })
    expect(tier.icon).toBe('fa-mobile-screen')
  })

  it("uses the source activity's glyph on the activity rungs", () => {
    const source = activity({ actualDate: '2026-06-15' })
    expect(getReadyTier({ ...base, kind: 'actual', source }).icon).toBe('fa-truck-moving')
  })

  it('has no icon when there is no source', () => {
    expect(getReadyTier({ ...base, kind: 'none', date: null, source: null })).toBe(NO_CONFIDENCE)
  })
})
