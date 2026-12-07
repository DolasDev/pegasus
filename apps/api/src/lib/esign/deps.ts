// ---------------------------------------------------------------------------
// E-sign I/O, injectable for tests (plans/in-progress/esign.md E2, E8).
//
//   stamp      → the render Lambda's `{stamp}` form (sandboxed; no DB or S3).
//   putSigned  → the signed-records bucket: versioned, Object Lock GOVERNANCE.
//                Every put sets its own retain-until (the bucket default is the
//                backstop), so the record knows exactly how long it is held.
//   getSigned / presignSigned → that exact version, for hash-checked reads.
//
// S3 requires Content-MD5 or x-amz-sdk-checksum-algorithm on an Object Lock
// upload (PutObject API reference); `ChecksumAlgorithm: 'SHA256'` with our own
// ChecksumSHA256 sends the algorithm header and makes S3 verify the bytes.
// Setting the retention on the put needs s3:PutObjectRetention (granted in
// api-stack.ts).
// ---------------------------------------------------------------------------

import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import type { StampRequest, StampResult } from '../../document-render/contract'
import { DOWNLOAD_URL_TTL_SECONDS, invokeRenderLambda } from '../document-generation'

/** Default retention of a signed record (D9: 3 years; Governance mode). */
export const SIGNED_RETENTION_DAYS = 1095

export class SignedBucketUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SignedBucketUnavailableError'
  }
}

export function signedRecordsBucketName(): string {
  const b = process.env['SIGNED_RECORDS_BUCKET_NAME']
  if (!b) throw new SignedBucketUnavailableError('SIGNED_RECORDS_BUCKET_NAME is not set')
  return b
}

export interface EsignDeps {
  stamp(req: StampRequest): Promise<StampResult>
  putSigned(
    key: string,
    bytes: Buffer,
    sha256Hex: string,
    retainUntil: Date,
  ): Promise<{ versionId: string }>
  getSigned(key: string, versionId: string): Promise<Buffer>
  presignSigned(key: string, versionId: string, filename: string): Promise<string>
  now(): Date
}

let _s3: S3Client | null = null
const s3 = () => (_s3 ??= new S3Client({}))

export const defaultEsignDeps: EsignDeps = {
  stamp: (req) => invokeRenderLambda<StampResult>(req),
  async putSigned(key, bytes, sha256Hex, retainUntil) {
    const out = await s3().send(
      new PutObjectCommand({
        Bucket: signedRecordsBucketName(),
        Key: key,
        Body: bytes,
        ContentType: 'application/pdf',
        ChecksumAlgorithm: 'SHA256',
        ChecksumSHA256: Buffer.from(sha256Hex, 'hex').toString('base64'),
        ObjectLockMode: 'GOVERNANCE',
        ObjectLockRetainUntilDate: retainUntil,
      }),
    )
    if (!out.VersionId) throw new Error('signed-records bucket returned no VersionId')
    return { versionId: out.VersionId }
  },
  async getSigned(key, versionId) {
    const out = await s3().send(
      new GetObjectCommand({ Bucket: signedRecordsBucketName(), Key: key, VersionId: versionId }),
    )
    if (!out.Body) throw new Error('signed-records bucket returned no body')
    return Buffer.from(await out.Body.transformToByteArray())
  },
  presignSigned(key, versionId, filename) {
    return getSignedUrl(
      s3(),
      new GetObjectCommand({
        Bucket: signedRecordsBucketName(),
        Key: key,
        VersionId: versionId,
        ResponseContentType: 'application/pdf',
        ResponseContentDisposition: `attachment; filename="${filename}"`,
      }),
      { expiresIn: DOWNLOAD_URL_TTL_SECONDS },
    )
  },
  now: () => new Date(),
}

let _deps: EsignDeps = defaultEsignDeps
export function esignDeps(): EsignDeps {
  return _deps
}
export function setEsignDepsForTests(deps: Partial<EsignDeps> | null): void {
  _deps = deps ? { ...defaultEsignDeps, ...deps } : defaultEsignDeps
}

export function signedRecordKey(tenantId: string, recordId: string): string {
  return `signed/${tenantId}/${recordId}.pdf`
}
