// ---------------------------------------------------------------------------
// Document generation (plans/completed/document-generation-api.md).
//
// validate → render (the sandboxed render Lambda, #1020) → store the bytes in
// the documents bucket → record a GeneratedDocument + `document.generated`.
//
// The stored bytes ARE the record: a document is never re-rendered. Reads
// fetch the exact S3 version the row names and check pdfSha256 before handing
// out a URL (K2). Retries are safe with a requestKey (K6).
// ---------------------------------------------------------------------------

import { createHash, randomUUID } from 'node:crypto'
import { InvokeCommand, LambdaClient, type InvokeCommandOutput } from '@aws-sdk/client-lambda'
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { Prisma, type GeneratedDocument } from '@prisma/client'
import type {
  PlatformRenderRequest,
  RenderDiagnostic,
  RenderResult,
} from '../document-render/contract'
import { emitDomainEvent } from './domain-events'
import { isPlatformKind, loadDateOf, shipperNameOf, validateKindData } from './document-kinds'
import { documentsBucketName } from './documents-s3'

/** Master switch: the generate and read routes 404 when off. */
export function isDocumentGenerationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['DOCUMENT_GENERATION_ENABLED'] === 'true'
}

/** How long a presigned download URL lives. */
export const DOWNLOAD_URL_TTL_SECONDS = 300
/** The API Lambda times out at 29 s; the render compile is capped at 10 s (K7). */
export const RENDER_INVOKE_TIMEOUT_MS = 20_000

// ---------------------------------------------------------------------------
// Dependencies (injectable for tests)
// ---------------------------------------------------------------------------

export interface StoredObject {
  versionId: string
}

export interface DocumentGenerationDeps {
  render(req: PlatformRenderRequest): Promise<RenderResult>
  putPdf(key: string, bytes: Buffer, sha256Hex: string): Promise<StoredObject>
  getPdf(key: string, versionId: string): Promise<Buffer>
  presign(key: string, versionId: string, filename: string): Promise<string>
  now(): Date
}

let _lambda: LambdaClient | null = null
let _s3: S3Client | null = null

/**
 * One synchronous invoke of the render Lambda (render or stamp). Any failure
 * to get an answer is a RendererUnavailableError (the caller retries: 503).
 */
export async function invokeRenderLambda<T>(payload: unknown): Promise<T> {
  const fn = process.env['DOCUMENT_RENDER_FUNCTION_NAME']
  if (!fn) throw new RendererUnavailableError('DOCUMENT_RENDER_FUNCTION_NAME is not set')
  _lambda ??= new LambdaClient({})
  let out: InvokeCommandOutput
  try {
    out = await _lambda.send(
      new InvokeCommand({ FunctionName: fn, Payload: Buffer.from(JSON.stringify(payload)) }),
      { abortSignal: AbortSignal.timeout(RENDER_INVOKE_TIMEOUT_MS) },
    )
  } catch (err) {
    // An abort (our deadline: AbortError), throttling, a network failure or a
    // missing grant: the renderer couldn't answer. The caller retries (503).
    const name = err instanceof Error ? err.name : 'Error'
    throw new RendererUnavailableError(`render invoke failed: ${name}: ${String(err)}`)
  }
  const body = out.Payload ? Buffer.from(out.Payload).toString('utf8') : ''
  if (out.FunctionError) {
    throw new RendererUnavailableError(
      `render function error: ${out.FunctionError} ${body.slice(0, 300)}`,
    )
  }
  return JSON.parse(body) as T
}

export const defaultDocumentGenerationDeps: DocumentGenerationDeps = {
  render: (req) => invokeRenderLambda<RenderResult>(req),
  async putPdf(key, bytes, sha256Hex) {
    _s3 ??= new S3Client({})
    const out = await _s3.send(
      new PutObjectCommand({
        Bucket: documentsBucketName(),
        Key: key,
        Body: bytes,
        ContentType: 'application/pdf',
        // S3 verifies the bytes it stores against this checksum.
        ChecksumSHA256: Buffer.from(sha256Hex, 'hex').toString('base64'),
      }),
    )
    if (!out.VersionId)
      throw new Error('documents bucket returned no VersionId (is versioning on?)')
    return { versionId: out.VersionId }
  },
  async getPdf(key, versionId) {
    _s3 ??= new S3Client({})
    const out = await _s3.send(
      new GetObjectCommand({ Bucket: documentsBucketName(), Key: key, VersionId: versionId }),
    )
    if (!out.Body) throw new Error('documents bucket returned no body')
    return Buffer.from(await out.Body.transformToByteArray())
  },
  async presign(key, versionId, filename) {
    _s3 ??= new S3Client({})
    return getSignedUrl(
      _s3,
      new GetObjectCommand({
        Bucket: documentsBucketName(),
        Key: key,
        VersionId: versionId,
        ResponseContentType: 'application/pdf',
        ResponseContentDisposition: `inline; filename="${filename}"`,
      }),
      { expiresIn: DOWNLOAD_URL_TTL_SECONDS },
    )
  },
  now: () => new Date(),
}

let _deps: DocumentGenerationDeps = defaultDocumentGenerationDeps
export function documentGenerationDeps(): DocumentGenerationDeps {
  return _deps
}
export function setDocumentGenerationDepsForTests(
  deps: Partial<DocumentGenerationDeps> | null,
): void {
  _deps = deps ? { ...defaultDocumentGenerationDeps, ...deps } : defaultDocumentGenerationDeps
}

// ---------------------------------------------------------------------------
// Errors (handlers map these to HTTP)
// ---------------------------------------------------------------------------

export class RendererUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RendererUnavailableError'
  }
}

export type GenerateError =
  | { code: 'UNKNOWN_KIND'; message: string }
  | { code: 'KIND_NOT_AVAILABLE'; message: string }
  | { code: 'DATA_INVALID'; message: string; issues: { path: string; message: string }[] }
  | { code: 'REQUEST_KEY_CONFLICT'; message: string; documentId: string }
  | { code: 'RENDER_FAILED'; message: string; renderCode: string; diagnostics: RenderDiagnostic[] }
  | { code: 'INTEGRITY_FAILED'; message: string }

export type GenerateOutcome =
  { ok: true; document: GeneratedDocument; created: boolean } | { ok: false; error: GenerateError }

// ---------------------------------------------------------------------------
// Canonical JSON → data hash
// ---------------------------------------------------------------------------

/** JSON with object keys sorted at every level, so equal data hashes equally. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const obj = value as Record<string, unknown>
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`
}

export const sha256Hex = (b: Buffer | string): string =>
  createHash('sha256').update(b).digest('hex')

export function generatedDocumentKey(tenantId: string, id: string): string {
  return `generated/${tenantId}/${id}.pdf`
}

// ---------------------------------------------------------------------------
// Generate
// ---------------------------------------------------------------------------

export interface GenerateInput {
  tenantId: string
  principalId: string
  kind: string
  data: unknown
  subjectRef?: string | undefined
  requestKey?: string | undefined
}

/** A requestKey replay: same data → the stored row; different data → conflict. */
function replay(existing: GeneratedDocument, kind: string, dataSha256: string): GenerateOutcome {
  if (existing.kind === kind && existing.dataSha256 === dataSha256) {
    return { ok: true, document: existing, created: false }
  }
  return {
    ok: false,
    error: {
      code: 'REQUEST_KEY_CONFLICT',
      message: 'this requestKey was already used with a different kind or data',
      documentId: existing.id,
    },
  }
}

/**
 * Generate and store one document. `tenantDb` is the tenant-scoped client;
 * its `$transaction` writes the row and the outbox event together.
 */
export async function generateDocument(
  tenantDb: Prisma.TransactionClient & {
    $transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>
  },
  input: GenerateInput,
  deps: DocumentGenerationDeps = documentGenerationDeps(),
): Promise<GenerateOutcome> {
  if (!isPlatformKind(input.kind)) {
    return {
      ok: false,
      error: { code: 'UNKNOWN_KIND', message: `unknown document kind: ${input.kind}` },
    }
  }
  const kind = input.kind
  const valid = validateKindData(kind, input.data)
  if (!valid.ok) {
    return valid.code === 'KIND_NOT_AVAILABLE'
      ? { ok: false, error: { code: 'KIND_NOT_AVAILABLE', message: valid.message } }
      : {
          ok: false,
          error: {
            code: 'DATA_INVALID',
            message: 'data does not match the kind’s contract',
            issues: valid.issues,
          },
        }
  }
  const dataSha256 = sha256Hex(canonicalJson(valid.data))
  const loadDate = loadDateOf(kind, valid.data)
  const shipperName = shipperNameOf(valid.data)

  if (input.requestKey) {
    const existing = await tenantDb.generatedDocument.findUnique({
      where: { tenantId_requestKey: { tenantId: input.tenantId, requestKey: input.requestKey } },
    })
    if (existing) return replay(existing, kind, dataSha256)
  }

  const now = deps.now()
  const rendered = await deps.render({
    platform: { kind },
    data: valid.data,
    creationTimestamp: Math.floor(now.getTime() / 1000),
  })
  if (!rendered.ok) {
    return {
      ok: false,
      error: {
        code: 'RENDER_FAILED',
        message: rendered.message,
        renderCode: rendered.code,
        diagnostics: rendered.diagnostics,
      },
    }
  }
  const bytes = Buffer.from(rendered.pdfBase64, 'base64')
  const pdfSha256 = sha256Hex(bytes)
  if (pdfSha256 !== rendered.sha256) {
    return {
      ok: false,
      error: {
        code: 'INTEGRITY_FAILED',
        message: 'rendered PDF does not match the renderer’s hash',
      },
    }
  }

  const id = randomUUID()
  const key = generatedDocumentKey(input.tenantId, id)
  const stored = await deps.putPdf(key, bytes, pdfSha256)

  try {
    const document = await tenantDb.$transaction(async (tx) => {
      const row = await tx.generatedDocument.create({
        data: {
          id,
          tenantId: input.tenantId,
          kind,
          subjectRef: input.subjectRef ?? null,
          requestKey: input.requestKey ?? null,
          templateSource: 'platform',
          templateSha256: rendered.templateSha256,
          typstVersion: rendered.typstVersion,
          rendererPackageVersion: rendered.rendererPackageVersion,
          dataSha256,
          pdfSha256,
          pageCount: rendered.pageCount,
          sizeBytes: bytes.length,
          fields: rendered.fields as unknown as Prisma.InputJsonValue,
          loadDate: loadDate ? new Date(`${loadDate}T00:00:00.000Z`) : null,
          shipperName,
          s3Key: key,
          s3VersionId: stored.versionId,
          createdBy: input.principalId,
          createdAt: now,
        },
      })
      await emitDomainEvent(tx, {
        tenantId: input.tenantId,
        eventType: 'document.generated',
        payload: {
          documentId: row.id,
          kind,
          subjectRef: row.subjectRef,
          pdfSha256,
          pageCount: row.pageCount,
        },
      })
      return row
    })
    return { ok: true, document, created: true }
  } catch (err) {
    // Two retries with one requestKey raced: the other one stored first. Our
    // S3 object is an orphan (unreferenced, harmless); answer as a replay.
    if (
      input.requestKey &&
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002'
    ) {
      const existing = await tenantDb.generatedDocument.findUnique({
        where: { tenantId_requestKey: { tenantId: input.tenantId, requestKey: input.requestKey } },
      })
      if (existing) return replay(existing, kind, dataSha256)
    }
    throw err
  }
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export type ReadOutcome =
  | { ok: true; document: GeneratedDocument; url: string; expiresInSeconds: number }
  | { ok: false; code: 'NOT_FOUND' | 'INTEGRITY_FAILED' }

/**
 * The stored document plus a short-lived URL to its exact S3 version, issued
 * only after the stored bytes hash to the recorded pdfSha256.
 */
export async function readGeneratedDocument(
  tenantDb: Prisma.TransactionClient,
  tenantId: string,
  id: string,
  deps: DocumentGenerationDeps = documentGenerationDeps(),
): Promise<ReadOutcome> {
  const document = await tenantDb.generatedDocument.findFirst({ where: { id, tenantId } })
  if (!document) return { ok: false, code: 'NOT_FOUND' }
  const bytes = await deps.getPdf(document.s3Key, document.s3VersionId)
  if (sha256Hex(bytes) !== document.pdfSha256) return { ok: false, code: 'INTEGRITY_FAILED' }
  const url = await deps.presign(
    document.s3Key,
    document.s3VersionId,
    `${document.kind}-${document.id}.pdf`,
  )
  return { ok: true, document, url, expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS }
}
