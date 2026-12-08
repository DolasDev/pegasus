import { describe, expect, it } from 'vitest'
import { nameMismatch, normalizeName } from './names'

describe('normalizeName', () => {
  it('ignores case, spacing and punctuation', () => {
    expect(normalizeName('  Jane  Q. Customer ')).toBe('jane q customer')
    expect(normalizeName("O'Brien-Smith, Pat")).toBe('o brien smith pat')
  })
})

describe('nameMismatch', () => {
  it('is null when the names agree up to case, spacing and punctuation', () => {
    expect(nameMismatch('Jane Q. Customer', 'jane q customer')).toBeNull()
  })

  it('is null when the document has no printed name (generated before it was stored)', () => {
    expect(nameMismatch(null, 'Jane Customer')).toBeNull()
    expect(nameMismatch('  ', 'Jane Customer')).toBeNull()
  })

  it('warns, naming both, when they differ', () => {
    expect(nameMismatch('Jane Q. Customer', 'E-sign Smoke Test')).toMatchObject({
      code: 'SIGNER_NAME_MISMATCH',
      documentName: 'Jane Q. Customer',
      contactName: 'E-sign Smoke Test',
    })
    // A dropped middle initial is still a difference worth a look.
    expect(nameMismatch('Jane Q. Customer', 'Jane Customer')).not.toBeNull()
  })
})
