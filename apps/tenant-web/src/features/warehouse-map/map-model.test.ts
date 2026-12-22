import { describe, expect, it } from 'vitest'
import { ApiError } from '@/api/client'
import {
  buildSpots,
  describeSpot,
  highlightedNames,
  holdSummary,
  matchNames,
  needsSite,
  placementOf,
  siteProblem,
  totalsOf,
} from './map-model'
import { foundUnit, TEST_UNITS, testLayout } from './test-layout'

const stock = { version: 1, units: TEST_UNITS, unlocated: 4 }
const spots = buildSpots(testLayout(), stock)
const spot = (id: string, from = spots) => from.find((s) => s.id === id)!

describe('buildSpots', () => {
  it('shades by the share of positions holding freight', () => {
    expect(spot('A:1').shade).toBe('most')
    expect(spot('A:2').shade).toBe('none')
    expect(spot('zone:Bin 8').shade).toBe('all')
    const oneOfThree = buildSpots(testLayout(), { ...stock, units: { ...TEST_UNITS, 'B-2': 1 } })
    expect(spot('B:1', oneOfThree).shade).toBe('some')
  })

  it('never shows an unlinked position as empty', () => {
    expect(spot('A:3').shade).toBeNull()
    expect(spot('A:3').positions[0]).toMatchObject({ code: null, units: null })
  })

  it('leaves every count unknown without live stock, or for a name the counts lack', () => {
    expect(buildSpots(testLayout(), undefined).every((s) => s.shade === null)).toBe(true)
    const partial = buildSpots(testLayout(), { ...stock, units: { 'A-1': 1 } })
    expect(spot('A:1', partial).positions.map((p) => p.units)).toEqual([1, null])
    expect(spot('A:2', partial).shade).toBeNull()
  })
})

describe('totalsOf', () => {
  it('leaves held and unlinked positions out of the free count', () => {
    // Free: A-2, A-3, A-4, B-2, B-3. Not B-1 (held) and not A-5 (unlinked).
    expect(totalsOf(spots)).toEqual({ free: 5, occupied: 2, held: 1, unlinked: 1 })
  })
})

describe('holds and descriptions', () => {
  it('counts positions per hold label', () => {
    expect(holdSummary(spots)).toEqual([{ label: 'Leased to Acme', count: 1 }])
  })

  it('puts a spot into words', () => {
    expect(describeSpot(spot('A:1'))).toBe('Rack A, bay 1, 1 of 2 positions hold freight, 2 units')
    expect(describeSpot(spot('A:3'))).toBe('Rack A, bay 3, not in MoveManager')
    expect(describeSpot(spot('B:1'))).toContain('Leased to Acme (1 of 3)')
    expect(describeSpot(spot('zone:Bin 8'))).toBe('Bin 8, 7 units')
    expect(describeSpot(spot('A:1', buildSpots(testLayout(), undefined)))).toBe(
      'Rack A, bay 1, live stock is unavailable',
    )
  })
})

describe('search', () => {
  it('asks the site only for e-tickets and codes', () => {
    expect(['555', 'HU-12', 'lot-9'].map(needsSite)).toEqual([true, true, true])
    expect(['', 'A-1', '1234567890', 'Bin 8'].map(needsSite)).toEqual([false, false, false, false])
  })

  it('matches names ignoring case, and nothing for a blank query', () => {
    expect(matchNames(spots, 'bin')).toEqual(['Bin 8'])
    expect(matchNames(spots, ' ')).toEqual([])
  })

  it('tells the three placements apart', () => {
    expect(placementOf(foundUnit())).toBe('on-map')
    expect(placementOf(foundUnit({ position: null }))).toBe('not-on-map')
    expect(placementOf(foundUnit({ position: null, locationCode: null }))).toBe('no-location')
  })

  it('highlights the freight rather than look-alike names', () => {
    expect([...highlightedNames([foundUnit()], ['B-1'])]).toEqual(['A-1'])
    expect([...highlightedNames([foundUnit({ position: null })], ['B-1'])]).toEqual([])
    expect([...highlightedNames([], ['B-1'])]).toEqual(['B-1'])
  })
})

describe('siteProblem', () => {
  it('says when the site needs an update, and otherwise that it did not answer', () => {
    expect(siteProblem(new ApiError('x', 'PEGII_CAPABILITY_MISSING', 503))).toMatch(/newer version/)
    expect(siteProblem(new ApiError('x', 'PEGII_SOURCE_UNREACHABLE', 502))).toMatch(/didn’t answer/)
  })
})
