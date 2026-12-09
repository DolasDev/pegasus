import { formatReadyPlace, readyFormError, readyHiddenNote, readySourceLabel } from './driver-ready'
import type { DriverReadyView } from '../types'

function view(over: Partial<DriverReadyView> = {}): DriverReadyView {
  return {
    kind: 'estimated',
    date: '2026-12-11',
    state: 'TX',
    city: 'Houston',
    driverReport: null,
    canSubmit: true,
    ...over,
  }
}

describe('formatReadyPlace', () => {
  it('reads "City, ST"', () => {
    expect(formatReadyPlace('Miami', 'FL')).toBe('Miami, FL')
  })
  it('falls back to whichever half there is', () => {
    expect(formatReadyPlace(null, 'FL')).toBe('FL')
    expect(formatReadyPlace('Miami', null)).toBe('Miami')
    expect(formatReadyPlace(null, null)).toBeNull()
  })
})

describe('readySourceLabel', () => {
  it('names dispatch for a planner entry', () => {
    expect(readySourceLabel(view({ kind: 'confirmed' }))).toBe('Set by dispatch')
  })

  it("names the driver's own update, with its day", () => {
    expect(
      readySourceLabel(
        view({
          kind: 'driver',
          driverReport: {
            date: '2026-12-18',
            state: 'FL',
            city: 'Miami',
            reportedAt: '2026-12-09T15:00:00.000Z',
          },
        }),
      ),
    ).toMatch(/^Your update · Dec 9\b/)
  })

  it.each(['actual', 'estimated', 'spread'] as const)(
    'reads an activity date (%s) as coming from the trip',
    (kind) => {
      expect(readySourceLabel(view({ kind }))).toBe("From your trip's last stop")
    },
  )

  it('says there is nothing yet', () => {
    expect(readySourceLabel(view({ kind: 'none', date: null }))).toBe('No ready date yet')
  })
})

describe('readyHiddenNote', () => {
  const report = { date: '2026-12-18', state: 'FL', city: 'Miami', reportedAt: null }

  it("explains that dispatch's date is shown instead of the driver's update", () => {
    expect(readyHiddenNote(view({ kind: 'confirmed', driverReport: report }))).toBe(
      "Your update (Fri, Dec 18, 2026 · Miami, FL) was sent. Dispatch's date takes priority.",
    )
  })

  it('is null when the update is what shows, or there is none', () => {
    expect(readyHiddenNote(view({ kind: 'driver', driverReport: report }))).toBeNull()
    expect(readyHiddenNote(view({ kind: 'confirmed' }))).toBeNull()
  })
})

describe('readyFormError', () => {
  it('accepts a complete form', () => {
    expect(readyFormError({ date: '2026-12-18', city: 'Miami', state: 'fl' })).toBeNull()
  })
  it('needs a city', () => {
    expect(readyFormError({ date: '2026-12-18', city: '  ', state: 'FL' })).toBe('Enter the city.')
  })
  it('refuses a comma in the city', () => {
    expect(readyFormError({ date: '2026-12-18', city: 'Miami, FL', state: 'FL' })).toBe(
      'Enter just the city — the state goes in its own box.',
    )
  })
  it('needs a 2-letter state', () => {
    expect(readyFormError({ date: '2026-12-18', city: 'Miami', state: 'Florida' })).toBe(
      'Enter the 2-letter state, like TX.',
    )
  })
})
