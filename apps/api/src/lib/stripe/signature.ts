// ---------------------------------------------------------------------------
// Stripe webhook signature verification (manual, no `stripe` package).
//
// Header: `Stripe-Signature: t=<unix seconds>,v1=<hex>[,v1=<hex>…][,v0=…]`.
// Signed payload: `${t}.${rawBody}` — the raw request body, byte for byte, read
// once as text BEFORE any JSON parse. HMAC-SHA256 keyed with the endpoint's
// `whsec_…` secret; accept if ANY v1 matches (Stripe sends several during a
// secret roll). `v0` is ignored. Tolerance 5 minutes (Stripe's default), so a
// captured delivery can't be replayed later.
// Source: https://docs.stripe.com/webhooks (verify manually).
// ---------------------------------------------------------------------------

import { createHmac, timingSafeEqual } from 'node:crypto'

export const SIGNATURE_TOLERANCE_SECONDS = 300

export type SignatureResult =
  | { ok: true }
  | { ok: false; reason: 'NO_SECRET' | 'MALFORMED_HEADER' | 'TIMESTAMP_OUT_OF_RANGE' | 'NO_MATCH' }

function parseHeader(header: string): { t: number; v1: string[] } | null {
  let t: number | null = null
  const v1: string[] = []
  for (const part of header.split(',')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const value = part.slice(idx + 1).trim()
    if (key === 't' && /^\d+$/.test(value)) t = Number(value)
    else if (key === 'v1' && /^[0-9a-f]+$/i.test(value)) v1.push(value.toLowerCase())
  }
  return t === null || v1.length === 0 ? null : { t, v1 }
}

export function computeStripeSignature(rawBody: string, timestamp: number, secret: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex')
}

export function verifyStripeSignature(input: {
  rawBody: string
  header: string | undefined
  secret: string | null
  nowSeconds: number
  toleranceSeconds?: number
}): SignatureResult {
  if (!input.secret) return { ok: false, reason: 'NO_SECRET' }
  const parsed = input.header ? parseHeader(input.header) : null
  if (!parsed) return { ok: false, reason: 'MALFORMED_HEADER' }
  const tolerance = input.toleranceSeconds ?? SIGNATURE_TOLERANCE_SECONDS
  if (Math.abs(input.nowSeconds - parsed.t) > tolerance) {
    return { ok: false, reason: 'TIMESTAMP_OUT_OF_RANGE' }
  }
  const expected = Buffer.from(computeStripeSignature(input.rawBody, parsed.t, input.secret), 'hex')
  const match = parsed.v1.some((sig) => {
    const given = Buffer.from(sig, 'hex')
    return given.length === expected.length && timingSafeEqual(given, expected)
  })
  return match ? { ok: true } : { ok: false, reason: 'NO_MATCH' }
}
