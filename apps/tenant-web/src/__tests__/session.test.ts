import { setSession, getSession, clearSession, type Session } from '../auth/session'
import { queryClient } from '../lib/query-client'

const makeSession = (overrides?: Partial<Session>): Session => ({
  sub: 'user-123',
  tenantId: 'tenant-456',
  tenantName: 'Tenant Four-Five-Six',
  roleNames: ['tenant_admin'],
  role: 'tenant_admin',
  email: 'test@example.com',
  expiresAt: Math.floor(Date.now() / 1000) + 3600, // 1 hour from now
  ssoProvider: null,
  token: 'id-token-abc',
  ...overrides,
})

beforeEach(() => {
  clearSession()
})

describe('setSession', () => {
  it('writes the session to sessionStorage', () => {
    setSession(makeSession())
    expect(getSession()).not.toBeNull()
  })

  it("drops the previous user's cached data, screens included", () => {
    queryClient.setQueryData(['me', 'permissions'], { features: ['settings'] })
    setSession(makeSession({ sub: 'someone-else' }))
    expect(queryClient.getQueryData(['me', 'permissions'])).toBeUndefined()
  })
})

describe('getSession', () => {
  it('returns null when nothing is stored', () => {
    expect(getSession()).toBeNull()
  })

  it('returns the stored session after setSession()', () => {
    const session = makeSession()
    setSession(session)
    expect(getSession()).toEqual(session)
  })

  it('returns null for an expired session', () => {
    setSession(makeSession({ expiresAt: Math.floor(Date.now() / 1000) - 1 }))
    expect(getSession()).toBeNull()
  })
})

describe('clearSession', () => {
  it('removes the stored session', () => {
    setSession(makeSession())
    clearSession()
    expect(getSession()).toBeNull()
  })
})
