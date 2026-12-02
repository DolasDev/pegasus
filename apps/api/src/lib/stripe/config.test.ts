import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const send = vi.fn()
vi.mock('@aws-sdk/client-secrets-manager', () => ({
  SecretsManagerClient: class {
    send = send
  },
  GetSecretValueCommand: class {
    constructor(readonly input: unknown) {}
  },
}))

import {
  isLiveKey,
  loadStripeKeys,
  PaymentsNotConfiguredError,
  resetStripeKeysCache,
} from './config'

const ENV = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_SECRET_PREFIX'] as const

beforeEach(() => {
  send.mockReset()
  resetStripeKeysCache()
  for (const k of ENV) delete process.env[k]
})
afterEach(() => {
  for (const k of ENV) delete process.env[k]
})

describe('loadStripeKeys', () => {
  it('prefers env vars (local dev) and reads the mode from the key', async () => {
    process.env['STRIPE_SECRET_KEY'] = 'sk_test_abc'
    process.env['STRIPE_WEBHOOK_SECRET'] = 'whsec_1'
    await expect(loadStripeKeys()).resolves.toEqual({
      secretKey: 'sk_test_abc',
      webhookSecret: 'whsec_1',
      livemode: false,
    })
    expect(send).not.toHaveBeenCalled()
  })

  it('reads `${prefix}/platform` from Secrets Manager and caches it', async () => {
    process.env['STRIPE_SECRET_PREFIX'] = 'pegasus/staging/stripe'
    send.mockResolvedValue({
      SecretString: JSON.stringify({ secretKey: 'sk_live_x', webhookSecret: 'whsec_2' }),
    })
    const keys = await loadStripeKeys(1_000)
    expect(keys).toEqual({ secretKey: 'sk_live_x', webhookSecret: 'whsec_2', livemode: true })
    expect(send.mock.calls[0]![0]).toEqual({
      input: { SecretId: 'pegasus/staging/stripe/platform' },
    })
    await loadStripeKeys(2_000)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('a missing webhook secret is null (the webhook then fails closed)', async () => {
    process.env['STRIPE_SECRET_PREFIX'] = 'p'
    send.mockResolvedValue({ SecretString: JSON.stringify({ secretKey: 'sk_test_x' }) })
    await expect(loadStripeKeys()).resolves.toMatchObject({ webhookSecret: null })
  })

  it('throws PaymentsNotConfiguredError when there is no prefix, no secret, or no key', async () => {
    await expect(loadStripeKeys()).rejects.toBeInstanceOf(PaymentsNotConfiguredError)

    process.env['STRIPE_SECRET_PREFIX'] = 'p'
    send.mockRejectedValueOnce(
      Object.assign(new Error('nope'), { name: 'ResourceNotFoundException' }),
    )
    await expect(loadStripeKeys()).rejects.toBeInstanceOf(PaymentsNotConfiguredError)

    send.mockResolvedValueOnce({ SecretString: '{}' })
    await expect(loadStripeKeys()).rejects.toBeInstanceOf(PaymentsNotConfiguredError)
  })
})

describe('isLiveKey', () => {
  it('recognises live secret and restricted keys only', () => {
    expect(isLiveKey('sk_live_1')).toBe(true)
    expect(isLiveKey('rk_live_1')).toBe(true)
    expect(isLiveKey('sk_test_1')).toBe(false)
    expect(isLiveKey('pk_live_1')).toBe(false)
  })
})
