// ---------------------------------------------------------------------------
// Runtime secrets for every Lambda built from apps/api (the API, assistant and
// support-triage functions, the crons and queue workers, the Cognito triggers,
// the document converter and the integration-event mapper).
//
// CDK used to bake these secrets into the functions' environment as plaintext
// (`secretValue.unsafeUnwrap()`): anyone with lambda:GetFunctionConfiguration
// could read them, and they counted against Lambda's 4 KB environment cap,
// which the api function hit in #1023. CDK now passes each secret's NAME in a
// `<VAR>_SECRET_ID` env var, and the entry points await `prepareRuntime()`
// before handling an event (the other Lambdas await ensureRuntimeSecrets(),
// which skips the API's env validation). It fetches every named secret in parallel and
// writes the value to `process.env[<VAR>]`, so the rest of the code (db.ts,
// workflow-internal.ts) keeps reading process.env unchanged.
//
// * A variable that is already set wins: local runs, tests and E2E set
//   DATABASE_URL directly and never touch Secrets Manager.
// * The fetch starts once per container. A failure clears the memo so the
//   next invocation retries, instead of a container staying broken.
// * After the secrets land, validateEnv() runs (it used to run at module
//   init, when DATABASE_URL is not there yet).
//
// Secrets are read once per container (no TTL). Rotating one of these needs
// the functions to recycle, as it did when the value lived in the env.
// ---------------------------------------------------------------------------

import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import { validateEnv } from './env'

/** Env vars that may be loaded from the secret named by `<VAR>_SECRET_ID`. */
export const RUNTIME_SECRET_VARS = ['DATABASE_URL', 'WORKFLOW_BROKER_SECRET'] as const

type SecretFetcher = (secretId: string) => Promise<string>

let _client: SecretsManagerClient | null = null

const fetchSecretString: SecretFetcher = async (secretId) => {
  _client ??= new SecretsManagerClient({})
  const out = await _client.send(new GetSecretValueCommand({ SecretId: secretId }))
  if (!out.SecretString) {
    throw new Error(`Secret ${secretId} has no SecretString`)
  }
  return out.SecretString
}

let _fetcher: SecretFetcher = fetchSecretString

/**
 * Load every runtime secret whose `<VAR>_SECRET_ID` is set and whose `<VAR>`
 * is not, into process.env. Exported for tests; entry points use prepareRuntime().
 */
export async function loadRuntimeSecrets(): Promise<void> {
  await Promise.all(
    RUNTIME_SECRET_VARS.map(async (name) => {
      if (process.env[name]) return
      const secretId = process.env[`${name}_SECRET_ID`]
      if (!secretId) return
      process.env[name] = await _fetcher(secretId)
    }),
  )
}

let _loaded: Promise<void> | null = null

/**
 * Resolve once the runtime secrets are in process.env. For the cron, queue and
 * trigger Lambdas, which do not run the API's validateEnv(). Memoized per
 * container; a rejection is not cached, so the next invocation retries.
 */
export function ensureRuntimeSecrets(): Promise<void> {
  _loaded ??= loadRuntimeSecrets().catch((err: unknown) => {
    _loaded = null
    throw err
  })
  return _loaded
}

let _ready: Promise<void> | null = null

/**
 * Resolve once the runtime secrets are in process.env and the env validates.
 * Memoized per container; a rejection is not cached.
 */
export function prepareRuntime(): Promise<void> {
  _ready ??= ensureRuntimeSecrets()
    .then(() => {
      validateEnv()
    })
    .catch((err: unknown) => {
      _ready = null
      throw err
    })
  return _ready
}

/** Test hook: swap the Secrets Manager read and reset the memo. */
export function _setSecretFetcherForTesting(fetcher: SecretFetcher | null): void {
  _fetcher = fetcher ?? fetchSecretString
  _loaded = null
  _ready = null
}
