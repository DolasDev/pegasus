import { readdirSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _setSecretFetcherForTesting,
  loadRuntimeSecrets,
  prepareRuntime,
  RUNTIME_SECRET_VARS,
} from './runtime-secrets'

const KEYS = [
  ...RUNTIME_SECRET_VARS,
  ...RUNTIME_SECRET_VARS.map((v) => `${v}_SECRET_ID`),
  'SKIP_AUTH',
]

describe('runtime secrets', () => {
  let saved: Record<string, string | undefined>
  const fetcher = vi.fn<(secretId: string) => Promise<string>>()

  beforeEach(() => {
    saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
    for (const k of KEYS) delete process.env[k]
    process.env['SKIP_AUTH'] = 'true'
    fetcher.mockReset()
    _setSecretFetcherForTesting(fetcher)
  })

  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    _setSecretFetcherForTesting(null)
  })

  it('loads each var from the secret its _SECRET_ID names', async () => {
    process.env['DATABASE_URL_SECRET_ID'] = 'pegasus/test/database-url'
    process.env['WORKFLOW_BROKER_SECRET_SECRET_ID'] = 'pegasus/test/workflow-broker-secret'
    fetcher.mockImplementation(async (id) => `value-of:${id}`)

    await loadRuntimeSecrets()

    expect(process.env['DATABASE_URL']).toBe('value-of:pegasus/test/database-url')
    expect(process.env['WORKFLOW_BROKER_SECRET']).toBe(
      'value-of:pegasus/test/workflow-broker-secret',
    )
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('leaves an already-set var alone (local runs and tests)', async () => {
    process.env['DATABASE_URL'] = 'postgres://local'
    process.env['DATABASE_URL_SECRET_ID'] = 'pegasus/test/database-url'

    await loadRuntimeSecrets()

    expect(process.env['DATABASE_URL']).toBe('postgres://local')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('skips a var with no _SECRET_ID (feature not deployed)', async () => {
    process.env['DATABASE_URL'] = 'postgres://local'

    await loadRuntimeSecrets()

    expect(process.env['WORKFLOW_BROKER_SECRET']).toBeUndefined()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('prepareRuntime fetches once per container', async () => {
    process.env['DATABASE_URL_SECRET_ID'] = 'pegasus/test/database-url'
    fetcher.mockResolvedValue('postgres://from-secret')

    await Promise.all([prepareRuntime(), prepareRuntime()])
    await prepareRuntime()

    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(process.env['DATABASE_URL']).toBe('postgres://from-secret')
  })

  it('prepareRuntime retries after a failed fetch', async () => {
    process.env['DATABASE_URL_SECRET_ID'] = 'pegasus/test/database-url'
    fetcher.mockRejectedValueOnce(new Error('throttled'))
    fetcher.mockResolvedValueOnce('postgres://from-secret')

    await expect(prepareRuntime()).rejects.toThrow('throttled')
    await expect(prepareRuntime()).resolves.toBeUndefined()

    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(process.env['DATABASE_URL']).toBe('postgres://from-secret')
  })

  it('prepareRuntime validates the env after loading', async () => {
    // No DATABASE_URL and no secret to load it from.
    await expect(prepareRuntime()).rejects.toThrow(/DATABASE_URL/)
  })
})

describe('Lambda entry points', () => {
  // CDK passes DATABASE_URL_SECRET_ID, not DATABASE_URL, to every apps/api
  // Lambda. An entry that never loads it throws "DATABASE_URL environment
  // variable is not set" on its first query, in production only.
  const NO_DATABASE = new Set([
    'lambda-demo-request.ts', // company site form: its own S3 bucket and SES only
    'lambda-document-render.ts', // sandboxed pure compute, no network
    'lambda-outbox-leaf-renew.ts', // renews the relay leaf certificate only
  ])

  it('every entry that may use the database loads the runtime secrets first', () => {
    const src = path.resolve(__dirname, '..')
    const entries = [
      ...readdirSync(src)
        .filter((f) => /^lambda.*\.ts$/.test(f) && !f.endsWith('.test.ts'))
        .filter((f) => !NO_DATABASE.has(f))
        .map((f) => path.join(src, f)),
      path.join(src, 'cognito/pre-token.ts'),
      path.join(src, 'cognito/pre-sign-up.ts'),
    ]
    const missing = entries.filter(
      (f) => !/\b(ensureRuntimeSecrets|prepareRuntime)\(\)/.test(readFileSync(f, 'utf8')),
    )
    expect(missing.map((f) => path.relative(src, f))).toEqual([])
    expect(entries.length).toBeGreaterThan(20)
  })
})
