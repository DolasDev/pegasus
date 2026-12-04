// Unit tests for the real AWS dependencies of document generation: the shape
// of each SDK command (Lambda invoke, S3 put/get) and how failures map.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda'
import { type GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import {
  RendererUnavailableError,
  canonicalJson,
  defaultDocumentGenerationDeps as deps,
  generatedDocumentKey,
  isDocumentGenerationEnabled,
} from './document-generation'

const saved = { ...process.env }
afterEach(() => {
  process.env = { ...saved }
  vi.restoreAllMocks()
})

describe('document generation deps', () => {
  it('invokes the render function with the platform request and parses the result', async () => {
    process.env['DOCUMENT_RENDER_FUNCTION_NAME'] = 'pegasus-staging-documents-Render'
    const send = vi.spyOn(LambdaClient.prototype, 'send').mockResolvedValue({
      Payload: Buffer.from(
        JSON.stringify({ ok: false, code: 'TIMEOUT', message: 't', diagnostics: [] }),
      ),
    } as never)
    const req = { platform: { kind: 'estimate' as const }, data: { a: 1 }, creationTimestamp: 5 }
    await expect(deps.render(req)).resolves.toMatchObject({ ok: false, code: 'TIMEOUT' })
    const cmd = send.mock.calls[0]![0] as InvokeCommand
    expect(cmd).toBeInstanceOf(InvokeCommand)
    expect(cmd.input.FunctionName).toBe('pegasus-staging-documents-Render')
    expect(JSON.parse(Buffer.from(cmd.input.Payload as Uint8Array).toString())).toEqual(req)
    // A client-side deadline inside the API Lambda's 29 s.
    expect(send.mock.calls[0]![1]).toMatchObject({ abortSignal: expect.any(AbortSignal) })
  })

  it('treats a function error or a missing function name as renderer-unavailable', async () => {
    const req = { platform: { kind: 'estimate' as const }, data: {}, creationTimestamp: 5 }
    delete process.env['DOCUMENT_RENDER_FUNCTION_NAME']
    await expect(deps.render(req)).rejects.toBeInstanceOf(RendererUnavailableError)

    process.env['DOCUMENT_RENDER_FUNCTION_NAME'] = 'fn'
    vi.spyOn(LambdaClient.prototype, 'send').mockResolvedValue({
      FunctionError: 'Unhandled',
      Payload: Buffer.from('{"errorMessage":"boom"}'),
    } as never)
    await expect(deps.render(req)).rejects.toThrow(/Unhandled/)
  })

  it('maps any invoke failure (our deadline, throttling, network) to renderer-unavailable', async () => {
    process.env['DOCUMENT_RENDER_FUNCTION_NAME'] = 'fn'
    const req = { platform: { kind: 'estimate' as const }, data: {}, creationTimestamp: 5 }
    for (const name of ['AbortError', 'TooManyRequestsException', 'ECONNRESET']) {
      const e = Object.assign(new Error(name), { name })
      vi.spyOn(LambdaClient.prototype, 'send').mockRejectedValueOnce(e as never)
      await expect(deps.render(req)).rejects.toBeInstanceOf(RendererUnavailableError)
    }
  })

  it('puts the PDF with its SHA-256 checksum and returns the version', async () => {
    process.env['DOCUMENTS_BUCKET_NAME'] = 'pegasus-documents-x'
    const send = vi
      .spyOn(S3Client.prototype, 'send')
      .mockResolvedValue({ VersionId: 'v9' } as never)
    const bytes = Buffer.from('%PDF')
    const hex = 'ab'.repeat(32)
    await expect(deps.putPdf('generated/t/i.pdf', bytes, hex)).resolves.toEqual({ versionId: 'v9' })
    const cmd = send.mock.calls[0]![0] as PutObjectCommand
    expect(cmd).toBeInstanceOf(PutObjectCommand)
    expect(cmd.input).toMatchObject({
      Bucket: 'pegasus-documents-x',
      Key: 'generated/t/i.pdf',
      ContentType: 'application/pdf',
      ChecksumSHA256: Buffer.from(hex, 'hex').toString('base64'),
    })
  })

  it('refuses a bucket that returns no version (versioning off)', async () => {
    process.env['DOCUMENTS_BUCKET_NAME'] = 'b'
    vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never)
    await expect(deps.putPdf('k', Buffer.from('x'), '00'.repeat(32))).rejects.toThrow(/VersionId/)
  })

  it('gets the exact stored version', async () => {
    process.env['DOCUMENTS_BUCKET_NAME'] = 'b'
    const send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({
      Body: { transformToByteArray: async () => new Uint8Array([37, 80]) },
    } as never)
    await expect(deps.getPdf('k', 'v2')).resolves.toEqual(Buffer.from([37, 80]))
    const cmd = send.mock.calls[0]![0] as GetObjectCommand
    expect(cmd.input).toEqual({ Bucket: 'b', Key: 'k', VersionId: 'v2' })
  })
})

describe('helpers', () => {
  it('canonicalJson sorts keys at every level and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { y: 1, x: 2 }], c: undefined } })).toBe(
      '{"a":{"d":[3,{"x":2,"y":1}]},"b":1}',
    )
  })

  it('keys generated PDFs away from the converter and blob-expiry prefixes', () => {
    const k = generatedDocumentKey('t1', 'd1')
    expect(k).toBe('generated/t1/d1.pdf')
    expect(k).not.toContain('/original/')
    expect(k.startsWith('blobs/')).toBe(false)
  })

  it('is off unless the flag is exactly "true"', () => {
    expect(isDocumentGenerationEnabled({})).toBe(false)
    expect(isDocumentGenerationEnabled({ DOCUMENT_GENERATION_ENABLED: '1' })).toBe(false)
    expect(isDocumentGenerationEnabled({ DOCUMENT_GENERATION_ENABLED: 'true' })).toBe(true)
  })
})
