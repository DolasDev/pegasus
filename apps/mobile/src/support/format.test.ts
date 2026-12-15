import { formatSupportTime, statusLabel, supportDeviceContext } from './format'

describe('support format', () => {
  it('labels statuses from the customer side', () => {
    expect(statusLabel('awaiting_operator')).toBe('Waiting for support')
    expect(statusLabel('awaiting_customer')).toBe('Support replied')
    expect(statusLabel('resolved')).toBe('Resolved')
  })

  it('shows clock time today and the date otherwise; nothing for a bad date', () => {
    const now = new Date(2026, 11, 15, 15, 0)
    expect(formatSupportTime(new Date(2026, 11, 15, 9, 5).toISOString(), now)).toMatch(/9:05/)
    expect(formatSupportTime(new Date(2026, 11, 1, 9, 5).toISOString(), now)).toMatch(/Dec|12/)
    expect(formatSupportTime('nope', now)).toBe('')
  })

  it('folds platform and model into userAgent, version + build into appVersion', () => {
    expect(
      supportDeviceContext({
        os: 'ios',
        osVersion: '18.2',
        model: 'iPhone 15',
        version: '1.2.0',
        build: '7',
      }),
    ).toEqual({ userAgent: 'Pegasus Driver (ios 18.2; iPhone 15)', appVersion: '1.2.0 (7)' })
    expect(
      supportDeviceContext({
        os: 'android',
        osVersion: 34,
        model: null,
        version: null,
        build: null,
      }),
    ).toEqual({ userAgent: 'Pegasus Driver (android 34)' })
  })
})
