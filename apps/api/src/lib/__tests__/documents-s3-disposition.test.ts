import { describe, it, expect, beforeAll } from 'vitest'
import { attachmentDisposition, presignDownload } from '../documents-s3'

// Presigning is local arithmetic; these credentials are fake and nothing is sent.
beforeAll(() => {
  process.env['DOCUMENTS_BUCKET_NAME'] = 'pegasus-documents-123456789012-us-east-1'
  process.env['AWS_REGION'] = 'us-east-1'
  process.env['AWS_ACCESS_KEY_ID'] = 'test'
  process.env['AWS_SECRET_ACCESS_KEY'] = 'test'
})

describe('attachmentDisposition', () => {
  it('quotes a plain name', () => {
    expect(attachmentDisposition('bol 12.pdf')).toBe(
      `attachment; filename="bol 12.pdf"; filename*=UTF-8''bol%2012.pdf`,
    )
  })

  it('cannot be broken out of with quotes, line breaks or path parts', () => {
    const value = attachmentDisposition('a"\r\nX-Evil: 1;\\é.pdf')
    expect(value).not.toMatch(/[\r\n\\]/)
    expect(value.match(/"/g)).toHaveLength(2)
    expect(value).toContain('%C3%A9.pdf')
    expect(value).toMatch(/^[\x20-\x7e]+$/)
  })

  it('survives a lone surrogate', () => {
    expect(() => attachmentDisposition('a\ud800.pdf')).not.toThrow()
  })
})

describe('presignDownload', () => {
  it('adds a disposition only when a download name is given', async () => {
    const plain = new URL(await presignDownload('t/chat/x/d/variants/thumb.jpg'))
    expect(plain.searchParams.has('response-content-disposition')).toBe(false)
    // The CSP in packages/infra/lib/stacks/frontend-stack.ts names this host.
    expect(plain.host).toBe('pegasus-documents-123456789012-us-east-1.s3.us-east-1.amazonaws.com')

    const named = new URL(
      await presignDownload('t/chat/x/d/original/a.pdf', { downloadFilename: 'a.pdf' }),
    )
    expect(named.searchParams.get('response-content-disposition')).toBe(
      attachmentDisposition('a.pdf'),
    )
  })
})
