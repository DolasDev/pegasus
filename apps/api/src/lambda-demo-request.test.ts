import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LambdaFunctionURLEvent } from 'aws-lambda'

const { s3Send, sesSend, log } = vi.hoisted(() => ({
  s3Send: vi.fn(),
  sesSend: vi.fn(),
  log: { info: vi.fn(), error: vi.fn() },
}))

interface Command {
  kind: string
  input: Record<string, unknown>
}

vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: class {
    send = s3Send
  },
  ListObjectsV2Command: class {
    kind = 'list'
    constructor(public input: unknown) {}
  },
  PutObjectCommand: class {
    kind = 'put'
    constructor(public input: unknown) {}
  },
}))
vi.mock('@aws-sdk/client-sesv2', () => ({
  SESv2Client: class {
    send = sesSend
  },
  SendEmailCommand: class {
    constructor(public input: unknown) {}
  },
}))
vi.mock('./lib/logger', () => ({ createLogger: () => log }))

import { DAILY_CAP, handler, MAX_BODY_BYTES } from './lambda-demo-request'

const VALID = {
  name: 'Pat Example',
  company: 'Example Movers',
  email: 'pat@example.com',
  phone: '',
  message: '',
  reference: '',
}

function post(fields: Record<string, string>, base64 = true): LambdaFunctionURLEvent {
  const body = new URLSearchParams(fields).toString()
  return {
    requestContext: { http: { method: 'POST' } },
    body: base64 ? Buffer.from(body).toString('base64') : body,
    isBase64Encoded: base64,
  } as unknown as LambdaFunctionURLEvent
}

/** An in-memory bucket that refuses to overwrite, like S3 with If-None-Match. */
let bucket: Map<string, string>
/** Lets a test hide slots from the listing, as a simultaneous request would. */
let listedCount: number | null

const slotTaken = () => Object.assign(new Error('taken'), { $metadata: { httpStatusCode: 412 } })

async function submit(fields: Record<string, string>, base64 = true) {
  const result = await handler(post(fields, base64))
  if (typeof result === 'string') throw new Error('expected a structured result')
  return { status: result.statusCode, location: result.headers?.['location'] }
}

interface Email {
  FromEmailAddress: string
  Destination: { ToAddresses: string[] }
  ReplyToAddresses: string[]
  Content: { Simple: { Subject: { Data: string }; Body: { Text: { Data: string } } } }
}
const sentEmail = () => (sesSend.mock.calls[0]?.[0] as { input: Email }).input

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('DEMO_REQUESTS_BUCKET', 'demo-bucket')
  vi.stubEnv('DEMO_REQUEST_FROM_ADDRESS', 'no-reply@site.example')
  vi.stubEnv('DEMO_REQUEST_TO_ADDRESS', 'inbox@site.example')
  vi.stubEnv('DEMO_REQUEST_CONFIGURATION_SET', 'set')
  bucket = new Map()
  listedCount = null
  sesSend.mockResolvedValue({})
  s3Send.mockImplementation(async (command: Command) => {
    if (command.kind === 'list') return { KeyCount: listedCount ?? bucket.size }
    const key = String(command.input['Key'])
    expect(command.input['IfNoneMatch']).toBe('*')
    if (bucket.has(key)) throw slotTaken()
    bucket.set(key, String(command.input['Body']))
    return {}
  })
})

describe('demo request — accepted', () => {
  it.each([true, false])('saves, emails our inbox and thanks (base64 body: %s)', async (b64) => {
    expect(await submit(VALID, b64)).toEqual({ status: 303, location: '/thanks.html' })
    expect([...bucket.keys()][0]).toMatch(/^requests\/\d{4}-\d{2}-\d{2}\/01\.json$/)
    expect(JSON.parse([...bucket.values()][0] ?? '')).toMatchObject({ email: VALID.email })
    expect(sentEmail().Destination.ToAddresses).toEqual(['inbox@site.example'])
    expect(sentEmail().ReplyToAddresses).toEqual([VALID.email])
    expect(sentEmail().FromEmailAddress).toContain('<no-reply@site.example>')
  })

  it('keeps line breaks in the message and counts each as one character', async () => {
    const message = `${'a'.repeat(1000)}\r\n${'b'.repeat(999)}`
    expect((await submit({ ...VALID, message })).location).toBe('/thanks.html')
    expect(sentEmail().Content.Simple.Body.Text.Data).toContain('a\nb')
  })

  it('cannot be made to add header lines', async () => {
    await submit({ ...VALID, company: 'Acme\r\nBcc: x@evil.example', name: 'A\nB' })
    expect(sentEmail().Content.Simple.Subject.Data).toBe('Demo request: Acme Bcc: x@evil.example')
    expect(sentEmail().Content.Simple.Body.Text.Data).toContain('Name: A B')
  })

  it('never logs what the visitor typed', async () => {
    sesSend.mockRejectedValue(new Error('bad address pat@example.com'))
    await submit(VALID)
    const logged = JSON.stringify([log.info.mock.calls, log.error.mock.calls])
    for (const value of [VALID.email, VALID.name, VALID.company]) {
      expect(logged).not.toContain(value)
    }
  })
})

describe('demo request — refused', () => {
  it.each([
    ['no name', { name: '   ' }],
    ['no company', { company: '' }],
    ['no email', { email: '' }],
    ['an email with no domain', { email: 'pat@example' }],
    ['two emails', { email: 'pat@example.com, x@evil.example' }],
    ['an email carrying a header', { email: 'pat@example.com\r\nBcc: x@evil.example' }],
    ['an email in brackets', { email: '<pat@example.com>' }],
    ['a long name', { name: 'a'.repeat(121) }],
    ['a long phone', { phone: '1'.repeat(41) }],
    ['a long message', { message: 'a'.repeat(2001) }],
    ['a huge body', { message: 'a'.repeat(MAX_BODY_BYTES + 1) }],
  ])('%s', async (_name, change) => {
    expect(await submit({ ...VALID, ...change })).toEqual({
      status: 303,
      location: '/demo-error.html',
    })
    expect(s3Send).not.toHaveBeenCalled()
    expect(sesSend).not.toHaveBeenCalled()
    expect(log.error).not.toHaveBeenCalled()
  })

  it('saves and sends nothing when the trap field is filled', async () => {
    const bot = { ...VALID, reference: 'http://spam.example' }
    expect((await submit(bot)).location).toBe('/demo-error.html')
    expect(s3Send).not.toHaveBeenCalled()
    expect(sesSend).not.toHaveBeenCalled()
  })

  it('sends a visitor who opens the address back to the form', async () => {
    const event = { requestContext: { http: { method: 'GET' } } } as LambdaFunctionURLEvent
    expect(await handler(event)).toMatchObject({
      statusCode: 303,
      headers: { location: '/#demo' },
    })
  })
})

describe('demo request — daily cap', () => {
  it('takes the next slot when a simultaneous request got there first', async () => {
    await submit(VALID)
    listedCount = 0
    expect((await submit(VALID)).location).toBe('/thanks.html')
    expect(bucket.size).toBe(2)
  })

  it.each([
    ['the listing shows it', null],
    ['only the writes show it', 0],
  ])('refuses and raises an error once the day is full (%s)', async (_name, listed) => {
    for (let i = 0; i < DAILY_CAP; i++) await submit(VALID)
    sesSend.mockClear()
    listedCount = listed
    expect((await submit(VALID)).location).toBe('/demo-error.html')
    expect(bucket.size).toBe(DAILY_CAP)
    expect(sesSend).not.toHaveBeenCalled()
    expect(log.error).toHaveBeenCalledOnce()
  })
})

describe('demo request — failures', () => {
  it('does not thank anyone when nothing was saved', async () => {
    s3Send.mockRejectedValue(new Error('down'))
    expect((await submit(VALID)).location).toBe('/demo-error.html')
    expect(sesSend).not.toHaveBeenCalled()
    expect(log.error).toHaveBeenCalledOnce()
  })

  it('thanks but raises an error when it was saved and the email failed', async () => {
    sesSend.mockRejectedValue(new Error('down'))
    expect((await submit(VALID)).location).toBe('/thanks.html')
    expect(bucket.size).toBe(1)
    expect(log.error).toHaveBeenCalledOnce()
  })
})
