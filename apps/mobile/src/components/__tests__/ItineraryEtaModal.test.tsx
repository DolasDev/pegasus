import { initialDraft, shiftTime } from '../ItineraryEtaModal'
import type { ItineraryItem } from '../../types/itinerary'

describe('shiftTime', () => {
  it('steps HH:mm and stays within one day', () => {
    expect(shiftTime('08:00', 30)).toBe('08:30')
    expect(shiftTime('08:30', -30)).toBe('08:00')
    expect(shiftTime('00:00', -30)).toBe('00:00')
    expect(shiftTime('23:30', 30)).toBe('23:30')
  })
})

describe('initialDraft', () => {
  const item = (eta: unknown = null) =>
    ({
      day: '2026-11-18',
      assertion: eta ? { eta, done: null, assertedAt: '', byUserId: null } : null,
    }) as unknown as ItineraryItem

  it('starts on the act’s day with no window', () => {
    expect(initialDraft(item(), false)).toEqual({ day: '2026-11-18', window: null })
  })

  it('starts with a window when asked (To Do: only a window clears the task)', () => {
    expect(initialDraft(item(), true)).toEqual({
      day: '2026-11-18',
      window: { start: '08:00', end: '10:00' },
    })
    expect(initialDraft(item({ day: '2026-11-19', window: null }), true)).toEqual({
      day: '2026-11-19',
      window: { start: '08:00', end: '10:00' },
    })
  })

  it('keeps the driver’s own window', () => {
    const window = { start: '13:00', end: '15:00' }
    expect(initialDraft(item({ day: '2026-11-19', window }), true)).toEqual({
      day: '2026-11-19',
      window,
    })
  })
})
