// The REAL S3 / Lambda calls behind e-sign (the integration test fakes them):
// command shapes, so a lost header shows up here, not as an S3 refusal in prod.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda'
import { type GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { defaultEsignDeps, signedRecordKey, SignedBucketUnavailableError } from './deps'

const BUCKET = 'pegasus-signed-records-111111111111-us-east-1'
const saved = { ...process.env }

beforeEach(() => {
  process.env['SIGNED_RECORDS_BUCKET_NAME'] = BUCKET
  process.env['DOCUMENT_RENDER_FUNCTION_NAME'] = 'render-fn'
  process.env['AWS_REGION'] = 'us-east-1'
  process.env['AWS_ACCESS_KEY_ID'] = 'AKIATEST'
  process.env['AWS_SECRET_ACCESS_KEY'] = 'secret'
})
afterEach(() => {
  process.env = { ...saved }
  vi.restoreAllMocks()
})

describe('e-sign deps (real clients, send stubbed)', () => {
  it('puts the signed copy with GOVERNANCE retention, its retain-until, and a SHA-256 checksum algorithm', async () => {
    const send = vi
      .spyOn(S3Client.prototype, 'send')
      .mockResolvedValue({ VersionId: 'v1' } as never)
    const until = new Date('2029-12-06T00:00:00Z')
    const sha = 'ab'.repeat(32)
    const out = await defaultEsignDeps.putSigned(
      'signed/t/r.pdf',
      Buffer.from('%PDF-x'),
      sha,
      until,
    )
    expect(out).toEqual({ versionId: 'v1' })
    const cmd = send.mock.calls[0]![0] as PutObjectCommand
    expect(cmd).toBeInstanceOf(PutObjectCommand)
    expect(cmd.input).toMatchObject({
      Bucket: BUCKET,
      Key: 'signed/t/r.pdf',
      ContentType: 'application/pdf',
      // S3 refuses an Object Lock upload without Content-MD5 or the algorithm header.
      ChecksumAlgorithm: 'SHA256',
      ChecksumSHA256: Buffer.from(sha, 'hex').toString('base64'),
      ObjectLockMode: 'GOVERNANCE',
      ObjectLockRetainUntilDate: until,
    })
  })

  it('refuses a put that comes back without a VersionId', async () => {
    vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never)
    await expect(
      defaultEsignDeps.putSigned('k', Buffer.from('x'), 'ab'.repeat(32), new Date()),
    ).rejects.toThrow(/VersionId/)
  })

  it('reads the exact version', async () => {
    const send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({
      Body: { transformToByteArray: async () => new Uint8Array([1, 2]) },
    } as never)
    expect(await defaultEsignDeps.getSigned('signed/t/r.pdf', 'v9')).toEqual(Buffer.from([1, 2]))
    const cmd = send.mock.calls[0]![0] as GetObjectCommand
    expect(cmd.input).toEqual({ Bucket: BUCKET, Key: 'signed/t/r.pdf', VersionId: 'v9' })
  })

  it('presigns that version as a 5-minute attachment download', async () => {
    const url = new URL(
      await defaultEsignDeps.presignSigned('signed/t/r.pdf', 'v9', 'estimate-signed.pdf'),
    )
    expect(url.hostname).toContain(BUCKET)
    expect(url.pathname).toBe('/signed/t/r.pdf')
    expect(url.searchParams.get('versionId')).toBe('v9')
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300')
    expect(url.searchParams.get('response-content-disposition')).toBe(
      'attachment; filename="estimate-signed.pdf"',
    )
  })

  it('stamps through the render Lambda', async () => {
    const send = vi.spyOn(LambdaClient.prototype, 'send').mockResolvedValue({
      Payload: Buffer.from(JSON.stringify({ ok: true, sha256: 'x' })),
    } as never)
    const req = { stamp: { pdfBase64: '' } } as never
    expect(await defaultEsignDeps.stamp(req)).toEqual({ ok: true, sha256: 'x' })
    const cmd = send.mock.calls[0]![0] as InvokeCommand
    expect(cmd.input.FunctionName).toBe('render-fn')
    expect(JSON.parse(Buffer.from(cmd.input.Payload as Uint8Array).toString())).toEqual(req)
  })

  it('is unavailable without its bucket', async () => {
    delete process.env['SIGNED_RECORDS_BUCKET_NAME']
    await expect(
      defaultEsignDeps.putSigned('k', Buffer.from('x'), 'ab'.repeat(32), new Date()),
    ).rejects.toBeInstanceOf(SignedBucketUnavailableError)
    expect(signedRecordKey('t1', 'r1')).toBe('signed/t1/r1.pdf')
  })
})
