// ---------------------------------------------------------------------------
// Demo request form for the company site (CompanySiteStack `DemoRequestFunction`).
//
// pegasusmovemanager.com is static and allows no JavaScript, so its form is a
// plain HTML POST to /demo-request, which CloudFront routes to this function's
// URL. Every answer is a 303 to a static page on the site: the site maps
// 403/404 from any origin to its own 404 page, so never return those here.
//
// A request is saved first, then emailed. One S3 write does both the saving and
// the daily cap: requests take numbered slots (requests/<day>/<nn>.json) and
// the put is refused if the slot is taken, so a day can never hold more than
// DAILY_CAP. The function URL is public and the email shares its SES account with
// the customer portal's sign-in codes, so the cap bounds a flood's email and
// storage; the stack's reserved concurrency bounds its calls.
//
// ERROR lines are alarmed on (CompanySiteStack). Never log what a visitor typed.
// ---------------------------------------------------------------------------

import { randomUUID } from 'node:crypto'
import { ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2'
import type { LambdaFunctionURLEvent, LambdaFunctionURLResult } from 'aws-lambda'
import { z } from 'zod'
import { createLogger } from './lib/logger'

const logger = createLogger('pegasus-demo-request')
const s3 = new S3Client({})
const ses = new SESv2Client({})

export const DAILY_CAP = 50
/** Room for every field at its limit, percent-encoded. */
export const MAX_BODY_BYTES = 32 * 1024
/** The hidden field people never see. Matches apps/company-web/index.html. */
export const TRAP_FIELD = 'reference'

const THANKS = '/thanks.html'
const FAILED = '/demo-error.html'
const FORM = '/#demo'

/** Control characters become spaces, so no value can start a new line. */
// eslint-disable-next-line no-control-regex
const oneLine = (value: string) => value.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ')
const line = (max: number) => z.string().transform(oneLine).pipe(z.string().trim().max(max))

/** Plain ASCII address with nothing that has meaning in an email header. */
const EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/

// Limits match the maxlength attributes on the form.
const DemoRequest = z.object({
  name: line(120).pipe(z.string().min(1)),
  company: line(120).pipe(z.string().min(1)),
  email: line(254).pipe(z.string().regex(EMAIL)),
  phone: line(40),
  // Browsers count a line break as one character but send it as two.
  message: z
    .string()
    .transform((value) => value.replace(/\r\n?/g, '\n'))
    .pipe(z.string().trim().max(2000)),
})
type DemoRequest = z.infer<typeof DemoRequest>

function redirect(location: string): LambdaFunctionURLResult {
  return { statusCode: 303, headers: { location, 'cache-control': 'no-store' }, body: '' }
}

function env(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} environment variable is not set`)
  return value
}

function isSlotTaken(err: unknown): boolean {
  const status = (err as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata
    ?.httpStatusCode
  return status === 412 || status === 409
}

/** Saves the request in the day's next free slot. False when the day is full. */
async function save(request: DemoRequest, id: string, now: Date): Promise<boolean> {
  const bucket = env('DEMO_REQUESTS_BUCKET')
  const prefix = `requests/${now.toISOString().slice(0, 10)}/`
  const listed = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }))
  const body = JSON.stringify({ id, receivedAt: now.toISOString(), ...request })
  for (let slot = (listed.KeyCount ?? 0) + 1; slot <= DAILY_CAP; slot++) {
    try {
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: `${prefix}${String(slot).padStart(2, '0')}.json`,
          Body: body,
          ContentType: 'application/json',
          IfNoneMatch: '*',
        }),
      )
      return true
    } catch (err) {
      if (!isSlotTaken(err)) throw err
    }
  }
  return false
}

async function notify(request: DemoRequest): Promise<void> {
  const text = [
    'New demo request from pegasusmovemanager.com. Reply to this email to answer them.',
    '',
    `Name: ${request.name}`,
    `Company: ${request.company}`,
    `Email: ${request.email}`,
    `Phone: ${request.phone || 'not given'}`,
    '',
    'How their operation runs today:',
    request.message || 'not given',
    '',
  ].join('\n')
  await ses.send(
    new SendEmailCommand({
      FromEmailAddress: `"Pegasus website" <${env('DEMO_REQUEST_FROM_ADDRESS')}>`,
      // Only ever our own inbox: mailing the visitor would let anyone use the
      // form to send mail to strangers.
      Destination: { ToAddresses: [env('DEMO_REQUEST_TO_ADDRESS')] },
      ReplyToAddresses: [request.email],
      ConfigurationSetName: env('DEMO_REQUEST_CONFIGURATION_SET'),
      Content: {
        Simple: {
          Subject: { Data: `Demo request: ${request.company}`, Charset: 'UTF-8' },
          Body: { Text: { Data: text, Charset: 'UTF-8' } },
        },
      },
    }),
  )
}

export async function handler(event: LambdaFunctionURLEvent): Promise<LambdaFunctionURLResult> {
  if (event.requestContext.http.method !== 'POST') return redirect(FORM)

  const id = randomUUID()
  const raw = Buffer.from(event.body ?? '', event.isBase64Encoded ? 'base64' : 'utf8')
  if (raw.byteLength > MAX_BODY_BYTES) {
    logger.info('Demo request refused', { id, reason: 'too-large' })
    return redirect(FAILED)
  }

  const form = new URLSearchParams(raw.toString('utf8'))
  if (form.get(TRAP_FIELD)) {
    // Not "thanks": if autofill ever fills it for a real person, the error page
    // still gives them our email address. A bot doesn't read either.
    logger.info('Demo request dropped', { id, reason: 'trap' })
    return redirect(FAILED)
  }

  const parsed = DemoRequest.safeParse({
    name: form.get('name') ?? '',
    company: form.get('company') ?? '',
    email: form.get('email') ?? '',
    phone: form.get('phone') ?? '',
    message: form.get('message') ?? '',
  })
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))]
    logger.info('Demo request refused', { id, reason: 'invalid', fields })
    return redirect(FAILED)
  }

  try {
    if (!(await save(parsed.data, id, new Date()))) {
      logger.error('Demo request refused: daily cap reached', { id, cap: DAILY_CAP })
      return redirect(FAILED)
    }
  } catch (err) {
    logger.error('Demo request not saved', { id, error: errorName(err) })
    return redirect(FAILED)
  }

  try {
    await notify(parsed.data)
    logger.info('Demo request sent', { id })
  } catch (err) {
    // Saved, so it is not lost: the alarm sends us to the bucket.
    logger.error('Demo request saved but not emailed', { id, error: errorName(err) })
  }
  return redirect(THANKS)
}

/** The name only: SES error messages can quote the visitor's address. */
function errorName(err: unknown): string {
  return err instanceof Error ? err.name : 'unknown'
}
