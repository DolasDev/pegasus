import { ALL_STATUSES, defaultStatusKey, statusKey } from './trip-filters'

describe('defaultStatusKey', () => {
  it('opens on In-Progress first', () => {
    expect(defaultStatusKey(['offered', 'accepted', 'in-progress', 'finalized'])).toBe(
      'in-progress',
    )
  })

  it('matches In Progress however it is spelled', () => {
    expect(defaultStatusKey(['accepted', 'in progress'])).toBe('in progress')
    expect(defaultStatusKey(['inprogress'])).toBe('inprogress')
  })

  it('falls through Accepted → Offered → Finalized', () => {
    expect(defaultStatusKey(['finalized', 'offered', 'accepted'])).toBe('accepted')
    expect(defaultStatusKey(['finalized', 'offered'])).toBe('offered')
    expect(defaultStatusKey(['finalized', 'something else'])).toBe('finalized')
  })

  it('falls back to All when none of them has a trip', () => {
    expect(defaultStatusKey(['something else'])).toBe(ALL_STATUSES)
    expect(defaultStatusKey([])).toBe(ALL_STATUSES)
  })
})

describe('statusKey', () => {
  it('trims and lower-cases', () => {
    expect(statusKey('  In-Progress ')).toBe('in-progress')
    expect(statusKey(null)).toBe('')
  })
})
