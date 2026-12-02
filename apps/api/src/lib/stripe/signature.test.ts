import { describe, it, expect } from 'vitest'
import { computeStripeSignature, verifyStripeSignature } from './signature'

const SECRET = 'whsec_test_secret'
const BODY = '{"id":"evt_1","type":"account.updated","livemode":false}'
const NOW = 1_764_700_000

function header(t: number, ...sigs: string[]): string {
  return [`t=${t}`, ...sigs.map((s) => `v1=${s}`)].join(',')
}

describe('verifyStripeSignature', () => {
  it('accepts a valid signature over the raw body', () => {
    const sig = computeStripeSignature(BODY, NOW, SECRET)
    expect(
      verifyStripeSignature({
        rawBody: BODY,
        header: header(NOW, sig),
        secret: SECRET,
        nowSeconds: NOW,
      }),
    ).toEqual({ ok: true })
  })

  it('matches Stripe’s documented construction: HMAC-SHA256 of `${t}.${body}`', async () => {
    const { createHmac } = await import('node:crypto')
    const expected = createHmac('sha256', SECRET).update(`${NOW}.${BODY}`).digest('hex')
    expect(computeStripeSignature(BODY, NOW, SECRET)).toBe(expected)
  })

  it('accepts when any one of several v1 signatures matches (secret roll)', () => {
    const good = computeStripeSignature(BODY, NOW, SECRET)
    const other = computeStripeSignature(BODY, NOW, 'whsec_old')
    expect(
      verifyStripeSignature({
        rawBody: BODY,
        header: `${header(NOW, other, good)},v0=deadbeef`,
        secret: SECRET,
        nowSeconds: NOW,
      }).ok,
    ).toBe(true)
  })

  it('fails closed when no secret is configured', () => {
    const sig = computeStripeSignature(BODY, NOW, SECRET)
    expect(
      verifyStripeSignature({
        rawBody: BODY,
        header: header(NOW, sig),
        secret: null,
        nowSeconds: NOW,
      }),
    ).toEqual({ ok: false, reason: 'NO_SECRET' })
  })

  it('rejects a body changed by even one byte (e.g. re-serialised JSON)', () => {
    const sig = computeStripeSignature(BODY, NOW, SECRET)
    const reserialised = JSON.stringify(JSON.parse(BODY), null, 1)
    expect(
      verifyStripeSignature({
        rawBody: reserialised,
        header: header(NOW, sig),
        secret: SECRET,
        nowSeconds: NOW,
      }),
    ).toEqual({ ok: false, reason: 'NO_MATCH' })
  })

  it('rejects a timestamp outside the 5-minute tolerance (replay)', () => {
    const old = NOW - 301
    const sig = computeStripeSignature(BODY, old, SECRET)
    expect(
      verifyStripeSignature({
        rawBody: BODY,
        header: header(old, sig),
        secret: SECRET,
        nowSeconds: NOW,
      }),
    ).toEqual({ ok: false, reason: 'TIMESTAMP_OUT_OF_RANGE' })
  })

  it('rejects a signature made with a different timestamp than the header claims', () => {
    const sig = computeStripeSignature(BODY, NOW - 10, SECRET)
    expect(
      verifyStripeSignature({
        rawBody: BODY,
        header: header(NOW, sig),
        secret: SECRET,
        nowSeconds: NOW,
      }).ok,
    ).toBe(false)
  })

  it('rejects missing, malformed or v0-only headers', () => {
    for (const h of [
      undefined,
      '',
      'garbage',
      `t=${NOW}`,
      `v1=abc`,
      `t=${NOW},v0=abcd`,
      `t=x,v1=ab`,
    ]) {
      expect(
        verifyStripeSignature({ rawBody: BODY, header: h, secret: SECRET, nowSeconds: NOW }),
      ).toEqual({ ok: false, reason: 'MALFORMED_HEADER' })
    }
  })
})
