// ---------------------------------------------------------------------------
// The shared (platform) Temporal key is read from Secrets Manager at runtime
// (TEMPORAL_CLOUD_SECRET_ARN) and re-read every SHARED_KEY_TTL_MS, so a key
// rotated by scripts/temporal/rotate-platform-key.sh reaches warm containers
// without a redeploy. TEMPORAL_CLOUD_API_KEY still wins for local runs.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import {
  SHARED_KEY_TTL_MS,
  _resetSharedTemporalApiKeyForTesting,
  loadSharedTemporalApiKey,
} from '../temporal-client'

const ARN =
  'arn:aws:secretsmanager:us-east-1:111111111111:secret:pegasus/staging/temporal-cloud-aBcDeF'

function fakeSecrets(values: Array<string | Error>) {
  const client = new SecretsManagerClient({ region: 'us-east-1' })
  const send = vi.spyOn(client, 'send').mockImplementation(async () => {
    const next = values.shift()
    if (next === undefined) throw new Error('no more fake values')
    if (next instanceof Error) throw next
    return { SecretString: next } as never
  })
  return { client, send }
}

describe('loadSharedTemporalApiKey', () => {
  const saved = { ...process.env }
  beforeEach(() => {
    delete process.env['TEMPORAL_CLOUD_API_KEY']
    process.env['TEMPORAL_CLOUD_SECRET_ARN'] = ARN
  })
  afterEach(() => {
    process.env = { ...saved }
    _resetSharedTemporalApiKeyForTesting()
    vi.restoreAllMocks()
  })

  it('prefers TEMPORAL_CLOUD_API_KEY without touching Secrets Manager', async () => {
    process.env['TEMPORAL_CLOUD_API_KEY'] = 'env-key'
    const { client, send } = fakeSecrets([])
    _resetSharedTemporalApiKeyForTesting(client)
    await expect(loadSharedTemporalApiKey()).resolves.toBe('env-key')
    expect(send).not.toHaveBeenCalled()
  })

  it('reads the apiKey field of the secret the ARN names, and caches it', async () => {
    const { client, send } = fakeSecrets([JSON.stringify({ apiKey: 'k1', other: 'x' })])
    _resetSharedTemporalApiKeyForTesting(client)
    await expect(loadSharedTemporalApiKey(1_000)).resolves.toBe('k1')
    await expect(loadSharedTemporalApiKey(1_000 + SHARED_KEY_TTL_MS - 1)).resolves.toBe('k1')
    expect(send).toHaveBeenCalledTimes(1)
    const cmd = send.mock.calls[0]![0] as GetSecretValueCommand
    expect(cmd).toBeInstanceOf(GetSecretValueCommand)
    expect(cmd.input).toEqual({ SecretId: ARN })
  })

  it('re-reads after the TTL and picks up a rotated key', async () => {
    const { client, send } = fakeSecrets([
      JSON.stringify({ apiKey: 'old' }),
      JSON.stringify({ apiKey: 'new' }),
    ])
    _resetSharedTemporalApiKeyForTesting(client)
    await expect(loadSharedTemporalApiKey(0)).resolves.toBe('old')
    await expect(loadSharedTemporalApiKey(SHARED_KEY_TTL_MS)).resolves.toBe('new')
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('keeps the key it holds when a re-read fails', async () => {
    const { client } = fakeSecrets([JSON.stringify({ apiKey: 'k1' }), new Error('throttled')])
    _resetSharedTemporalApiKeyForTesting(client)
    await loadSharedTemporalApiKey(0)
    await expect(loadSharedTemporalApiKey(SHARED_KEY_TTL_MS)).resolves.toBe('k1')
  })

  it('throws when the first read fails, or the secret has no apiKey', async () => {
    const { client } = fakeSecrets([new Error('AccessDenied'), JSON.stringify({ nope: 1 })])
    _resetSharedTemporalApiKeyForTesting(client)
    await expect(loadSharedTemporalApiKey(0)).rejects.toThrow(/AccessDenied/)
    await expect(loadSharedTemporalApiKey(0)).rejects.toThrow(/no apiKey field/)
  })

  it('throws when neither the key nor the ARN is configured', async () => {
    delete process.env['TEMPORAL_CLOUD_SECRET_ARN']
    await expect(loadSharedTemporalApiKey()).rejects.toThrow(/TEMPORAL_CLOUD_SECRET_ARN/)
  })

  it('shares one in-flight read between concurrent callers', async () => {
    const { client, send } = fakeSecrets([JSON.stringify({ apiKey: 'k1' })])
    _resetSharedTemporalApiKeyForTesting(client)
    const keys = await Promise.all([loadSharedTemporalApiKey(0), loadSharedTemporalApiKey(0)])
    expect(keys).toEqual(['k1', 'k1'])
    expect(send).toHaveBeenCalledTimes(1)
  })
})
