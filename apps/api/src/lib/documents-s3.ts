// ---------------------------------------------------------------------------
// S3 helpers for the document management system.
//
// Two pure functions that build presigned upload/download URLs for the
// documents bucket. The S3 client is a lazy singleton so Lambda cold-starts
// don't pay re-instantiation cost on every request.
//
// Callers MUST treat S3 keys as internal-only — they must not appear in any
// HTTP response body.
// ---------------------------------------------------------------------------

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  CopyObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3'
import { randomUUID } from 'node:crypto'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

/** Returns the configured documents bucket name, throwing if unset. */
export function documentsBucketName(): string {
  const name = process.env['DOCUMENTS_BUCKET_NAME']
  if (!name || name.length === 0) {
    throw new Error('DOCUMENTS_BUCKET_NAME environment variable is not set')
  }
  return name
}

let _client: S3Client | null = null
function client(): S3Client {
  return (_client ??= new S3Client({}))
}

/**
 * Builds the canonical S3 key for an uploaded document original.
 *
 * Layout: `{tenantId}/{entityType}/{entityId}/{documentId}/original/{filename}`.
 * The filename is sanitized to remove path-traversal characters and control
 * characters before it joins the key, so a malicious upload cannot escape its
 * tenant prefix. The `original/` segment is load-bearing — the converter
 * Lambda's S3 event notification filter and the key-migration script both
 * assume originals live under that exact prefix.
 */
export function buildS3Key(opts: {
  tenantId: string
  entityType: string
  entityId: string
  documentId: string
  filename: string
}): string {
  const safe = opts.filename.replace(/[^\w.-]/g, '_')
  return `${opts.tenantId}/${opts.entityType}/${opts.entityId}/${opts.documentId}/original/${safe}`
}

/**
 * Builds the S3 key for a derived variant (thumb/web). The variant writer in
 * the converter Lambda uses this; the API read path uses the `s3Key` stored
 * on the variant row rather than re-deriving it, so that a future change to
 * the variant layout does not silently break old rows.
 */
export function buildVariantS3Key(opts: {
  tenantId: string
  entityType: string
  entityId: string
  documentId: string
  variant: 'thumb' | 'web'
}): string {
  return `${opts.tenantId}/${opts.entityType}/${opts.entityId}/${opts.documentId}/variants/${opts.variant}.jpg`
}

/**
 * Builds the S3 key for a workflow blob (sdk-feedback/0025) under a tenant
 * prefix: `blobs/{tenantId}/{blobId}`. A blob is opaque bytes a workflow stages
 * (a document to upload, a fetched image), keyed by an opaque id. The tenant
 * prefix is the isolation boundary: the API only ever builds a key from the
 * REQUESTING tenant, so tenant A can never address tenant B's blob (it would
 * resolve to `blobs/A/<id>`, which does not exist → 404). A lifecycle rule on
 * the `blobs/` prefix expires them (TTL). `newBlobId` mints the opaque id.
 */
export function newBlobId(): string {
  return randomUUID()
}

export function buildBlobS3Key(tenantId: string, blobId: string): string {
  return `blobs/${tenantId}/${blobId}`
}

/**
 * Write a buffer to the documents bucket (server-side). Used by the outbound
 * caller's `response_to_blob` (land a partner GET response into a blob). Bounded
 * by the Lambda's memory/payload — the large-file streaming path is a follow-up.
 */
export async function putObjectBuffer(
  key: string,
  body: Buffer,
  contentType: string,
): Promise<void> {
  await client().send(
    new PutObjectCommand({
      Bucket: documentsBucketName(),
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  )
}

/**
 * Issues a presigned PUT URL valid for 15 minutes.
 *
 * `ContentType` and `ContentLength` are baked into the signature so the
 * client cannot upload a different file type or a larger file than what
 * was authorized.
 */
export async function presignUpload(args: {
  key: string
  mimeType: string
  sizeBytes: number
}): Promise<string> {
  return getSignedUrl(
    client(),
    new PutObjectCommand({
      Bucket: documentsBucketName(),
      Key: args.key,
      ContentType: args.mimeType,
      ContentLength: args.sizeBytes,
    }),
    { expiresIn: 15 * 60 },
  )
}

/**
 * A `Content-Disposition` that downloads as `filename`. The quoted form is
 * reduced to safe ASCII for old clients; `filename*` (RFC 5987) carries the
 * real name, percent-encoded, so neither can break out of the header.
 */
export function attachmentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\%;]/g, '_')
  const encoded = encodeURIComponent(filename.replace(/\p{Surrogate}/gu, '\ufffd')).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

/**
 * Issues a presigned GET URL valid for 5 minutes. With `downloadFilename` the
 * browser saves the object under that name instead of showing it.
 */
export async function presignDownload(
  key: string,
  opts: { downloadFilename?: string } = {},
): Promise<string> {
  return getSignedUrl(
    client(),
    new GetObjectCommand({
      Bucket: documentsBucketName(),
      Key: key,
      ...(opts.downloadFilename !== undefined
        ? { ResponseContentDisposition: attachmentDisposition(opts.downloadFilename) }
        : {}),
    }),
    { expiresIn: 5 * 60 },
  )
}

/**
 * HEAD an object in the documents bucket. Returns its size, or `null` when
 * the object does not exist. Used by the workflow finalize flow as a cheap
 * size pre-check before downloading an artifact for validation.
 */
export async function headObject(key: string): Promise<{ sizeBytes: number } | null> {
  try {
    const res = await client().send(
      new HeadObjectCommand({ Bucket: documentsBucketName(), Key: key }),
    )
    return { sizeBytes: res.ContentLength ?? 0 }
  } catch (err: unknown) {
    // HeadObject surfaces a missing key as `NotFound` (no body on HEAD, so
    // the SDK cannot parse a NoSuchKey error shape).
    const name = (err as { name?: string }).name
    if (name === 'NotFound' || name === 'NoSuchKey') return null
    throw err
  }
}

/**
 * Fetch an object's full contents from the documents bucket. Only used for
 * workflow artifacts, which are capped at a few MB by the finalize size
 * pre-check — never call this for arbitrary documents.
 */
export async function getObjectBuffer(key: string): Promise<Buffer> {
  const res = await client().send(new GetObjectCommand({ Bucket: documentsBucketName(), Key: key }))
  if (!res.Body) {
    throw new Error(`S3 GetObject returned no body for key ${key}`)
  }
  return Buffer.from(await res.Body.transformToByteArray())
}

/**
 * Server-side copy of an object within the documents bucket. Used by the
 * workflow fork flow to duplicate a GLOBAL artifact under a tenant-owned key
 * without round-tripping the bytes through the API. Both keys live in the
 * same bucket; `CopySource` is `${bucket}/${srcKey}` per the S3 contract.
 */
export async function copyObject(srcKey: string, destKey: string): Promise<void> {
  const bucket = documentsBucketName()
  await client().send(
    new CopyObjectCommand({
      Bucket: bucket,
      CopySource: `${bucket}/${srcKey}`,
      Key: destKey,
    }),
  )
}
