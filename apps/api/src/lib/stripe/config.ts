// ---------------------------------------------------------------------------
// Online payments — feature switch + Stripe platform keys
// (plans/in-progress/online-payments.md, Phase 1a).
//
// PAYMENTS_ENABLED (set by CDK) gates /api/v1/payments, the Stripe webhook and
// the `payments` capability on /me. Absent is off.
//
// The platform keys live in ONE Secrets Manager secret,
// `${STRIPE_SECRET_PREFIX}/platform`, a JSON object
// `{ "secretKey": "sk_…", "webhookSecret": "whsec_…" }`. They are loaded lazily
// at request time, never at INIT, so a missing secret is a clean 503
// (`PAYMENTS_NOT_CONFIGURED`) rather than a Lambda crash, and deploys don't need
// the secret to exist. Cached for a few minutes so a rotation is picked up.
//
// Local dev / tests: STRIPE_SECRET_KEY + STRIPE_WEBHOOK_SECRET env vars win over
// Secrets Manager.
// ---------------------------------------------------------------------------

import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import { logger } from '../logger'

export function paymentsEnabled(): boolean {
  return process.env['PAYMENTS_ENABLED'] === 'true'
}

/** The tenant SPA origin, for Stripe's onboarding return/refresh URLs. */
export function paymentsWebUrl(): string {
  return (process.env['PAYMENTS_WEB_URL'] ?? 'http://localhost:5173').replace(/\/+$/, '')
}

export interface StripeKeys {
  readonly secretKey: string
  /** Absent means the webhook rejects everything (fail closed). */
  readonly webhookSecret: string | null
  /** True for a live-mode key (`sk_live_` / `rk_live_`). */
  readonly livemode: boolean
}

/** Thrown when no platform key is configured; handlers map it to 503. */
export class PaymentsNotConfiguredError extends Error {
  constructor() {
    super('Stripe platform keys are not configured')
    this.name = 'PaymentsNotConfiguredError'
  }
}

const CACHE_TTL_MS = 5 * 60_000
let cached: { keys: StripeKeys; at: number } | null = null
let smClient: SecretsManagerClient | null = null

export function isLiveKey(secretKey: string): boolean {
  return /^(sk|rk)_live_/.test(secretKey)
}

function build(secretKey: string, webhookSecret: string | undefined | null): StripeKeys {
  return {
    secretKey,
    webhookSecret: webhookSecret ? webhookSecret : null,
    livemode: isLiveKey(secretKey),
  }
}

/**
 * The platform keys. @throws PaymentsNotConfiguredError when none are configured
 * (env vars absent and the secret missing or malformed).
 */
export async function loadStripeKeys(now: number = Date.now()): Promise<StripeKeys> {
  const envKey = process.env['STRIPE_SECRET_KEY']
  if (envKey) return build(envKey, process.env['STRIPE_WEBHOOK_SECRET'])

  if (cached && now - cached.at < CACHE_TTL_MS) return cached.keys

  const prefix = process.env['STRIPE_SECRET_PREFIX']
  if (!prefix) throw new PaymentsNotConfiguredError()
  try {
    smClient ??= new SecretsManagerClient({})
    const out = await smClient.send(new GetSecretValueCommand({ SecretId: `${prefix}/platform` }))
    const parsed = JSON.parse(out.SecretString ?? '{}') as {
      secretKey?: unknown
      webhookSecret?: unknown
    }
    if (typeof parsed.secretKey !== 'string' || !parsed.secretKey) {
      throw new Error('secretKey missing from the Stripe platform secret')
    }
    const keys = build(
      parsed.secretKey,
      typeof parsed.webhookSecret === 'string' ? parsed.webhookSecret : null,
    )
    cached = { keys, at: now }
    return keys
  } catch (err) {
    // Never log the secret value; the error from SM/JSON.parse doesn't carry it.
    logger.warn('Stripe platform keys unavailable', {
      reason: err instanceof Error ? err.name : 'unknown',
    })
    throw new PaymentsNotConfiguredError()
  }
}

/** Test seam: drop the cached keys. */
export function resetStripeKeysCache(): void {
  cached = null
}
