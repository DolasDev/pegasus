import { describe, expect, it } from 'vitest'
// The API does not depend on @pegasus/auth (see longhaul-read-scope.agree.test.ts),
// so read the shared catalog by path: a key without a rule would never be granted,
// and a rule without a key could not be asked for by any client.
import { FEATURE_KEYS } from '../../../../packages/auth/src/features'
import { FEATURE_RULES } from './features'

describe('FEATURE_RULES', () => {
  it('has exactly one rule for every key in the @pegasus/auth catalog', () => {
    expect(Object.keys(FEATURE_RULES).sort()).toEqual([...FEATURE_KEYS].sort())
  })
})
