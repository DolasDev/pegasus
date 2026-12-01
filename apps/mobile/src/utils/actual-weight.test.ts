import { actualWeightOf, parseActualWeight } from './actual-weight'

describe('parseActualWeight', () => {
  it.each([
    ['8420', 8420],
    ['8,420', 8420],
    [' 99999 ', 99999],
    ['1', 1],
  ])('reads %j as %d', (text, expected) => expect(parseActualWeight(text)).toBe(expected))

  it.each(['', ' ', '0', '-5', '12.5', '8,42', '1e4', 'abc', '100000'])('rejects %j', (text) =>
    expect(parseActualWeight(text)).toBeNull(),
  )
})

describe('actualWeightOf', () => {
  it('reads the flat shadow_weight the API returns', () => {
    expect(actualWeightOf({ order_num: 1, shadow_weight: 8420 })).toBe(8420)
  })

  it.each([undefined, null, 0])('%s means no weight recorded', (shadow_weight) => {
    expect(actualWeightOf({ order_num: 1, shadow_weight })).toBeNull()
  })
})
