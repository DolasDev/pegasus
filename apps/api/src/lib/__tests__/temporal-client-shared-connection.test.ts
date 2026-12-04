// ---------------------------------------------------------------------------
// The cached shared connection must pick up a rotated platform key without a
// reconnect: getTemporalClient() hands Connection.connect an apiKey FUNCTION,
// and re-reads the secret once SHARED_KEY_TTL_MS has passed. The rotation
// runbook (scripts/temporal/rotate-platform-key.sh) relies on this instead of
// a redeploy.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import type * as TemporalClient from '@temporalio/client'
// vi.mock below is hoisted above this import, so temporal-client binds the fake.
import {
  SHARED_KEY_TTL_MS,
  _resetSharedTemporalApiKeyForTesting,
  _setTemporalClientForTesting,
  getTemporalClient,
} from '../temporal-client'

const connectOptions = vi.hoisted(
  () => [] as Array<{ apiKey?: unknown; tls?: unknown; address?: string }>,
)

vi.mock('@temporalio/client', async (importOriginal) => {
  const actual = await importOriginal<typeof TemporalClient>()
  return {
    ...actual,
    Connection: {
      connect: vi.fn(async (opts: (typeof connectOptions)[number]) => {
        connectOptions.push(opts)
        return { close: vi.fn() }
      }),
    },
    Client: vi.fn(function (this: Record<string, unknown>, opts: unknown) {
      this['opts'] = opts
    }),
  }
})

describe('getTemporalClient — shared key rotation', () => {
  const saved = { ...process.env }
  let values: string[]

  beforeEach(() => {
    vi.useFakeTimers({ now: 0 })
    connectOptions.length = 0
    process.env['TEMPORAL_ADDRESS'] = 'pegasus-staging.example.tmprl.cloud:7233'
    process.env['TEMPORAL_NAMESPACE'] = 'pegasus-staging.example'
    process.env['TEMPORAL_CLOUD_SECRET_ARN'] =
      'arn:aws:secretsmanager:us-east-1:111111111111:secret:pegasus/staging/temporal-cloud-aBcDeF'
    delete process.env['TEMPORAL_CLOUD_API_KEY']
    values = [JSON.stringify({ apiKey: 'old' }), JSON.stringify({ apiKey: 'new' })]
    const secrets = new SecretsManagerClient({ region: 'us-east-1' })
    vi.spyOn(secrets, 'send').mockImplementation(
      async () => ({ SecretString: values.shift() }) as never,
    )
    _resetSharedTemporalApiKeyForTesting(secrets)
    _setTemporalClientForTesting(null)
  })

  afterEach(() => {
    vi.useRealTimers()
    process.env = { ...saved }
    _resetSharedTemporalApiKeyForTesting()
    _setTemporalClientForTesting(null)
  })

  it('connects once, with an apiKey function that follows a rotated key', async () => {
    const first = await getTemporalClient()
    expect(connectOptions).toHaveLength(1)
    const opts = connectOptions[0]!
    expect(opts.tls).toBe(true)
    expect(typeof opts.apiKey).toBe('function')
    const apiKey = opts.apiKey as () => string
    expect(apiKey()).toBe('old')

    // Within the TTL: same client, same key, no re-read.
    vi.setSystemTime(SHARED_KEY_TTL_MS - 1)
    expect(await getTemporalClient()).toBe(first)
    expect(apiKey()).toBe('old')

    // Past the TTL: the secret is re-read and the SAME connection's key
    // function returns the rotated key — no reconnect.
    vi.setSystemTime(SHARED_KEY_TTL_MS + 1)
    expect(await getTemporalClient()).toBe(first)
    expect(apiKey()).toBe('new')
    expect(connectOptions).toHaveLength(1)
  })
})
