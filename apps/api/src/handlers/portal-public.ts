// ---------------------------------------------------------------------------
// Public customer-portal endpoint — /api/public/v1/portal
//
// Where a tenant's customer (no login) handles their move. Mounted PRE-TENANT
// like crew links: the caller carries only the opaque link token in the path,
// and the tenant is resolved FROM the token with the root `db`
// (lib/portal-access.ts has the model and limits):
//
//   POST /:token/otp     — send a one-time code to the contact ON FILE.
//   POST /:token/verify  — trade the code for a session bearer.
//   GET  /:token/home    — (session) tenant name, order reference, open tasks
//                          (and signed e-sign tasks, for the download).
//
// E-sign (Phase 2b, plans/completed/esign.md E11/E12), all with a session:
//   GET  /:token/tasks/:taskId          — the document (hash-checked URL), the
//                                         customer's fields, consent state.
//   POST /:token/tasks/:taskId/viewed   — the viewer opened the PDF (audited;
//                                         consent requires it).
//   POST /:token/consent                — accept the e-records disclosure.
//   POST /:token/tasks/:taskId/sign     — adopt a signature and sign.
//   GET  /:token/tasks/:taskId/signed   — a URL to the signed copy.
// This handler uses the ROOT client, so every e-sign query filters the link
// and its tenant explicitly (lib/esign/service.ts).
//
// The session travels in the X-Portal-Session header, never a cookie, and the
// link token sits in the path, so nothing here is CSRF-susceptible. Unknown,
// expired, revoked and burned links are one uniform 404. Every step is written
// to PortalAudit with the caller's IP and user agent: the e-sign completion
// certificate (Phase 2) is printed from that trail. The whole surface 404s
// unless CUSTOMER_PORTAL_ENABLED.
// ---------------------------------------------------------------------------

import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { type Prisma, type PortalLink } from '@prisma/client'
import type { AppEnv } from '../types'
import { db as rootDb } from '../db'
import { logger } from '../lib/logger'
import { generateOpaqueToken, tokenMatches, tokenPrefixOf } from '../lib/opaque-token'
import {
  LINK_TOKEN,
  MAX_FAILED_ATTEMPTS,
  OTP_SENDS_PER_DESTINATION_PER_DAY,
  OTP_SENDS_PER_LINK_PER_HOUR,
  OTP_TTL_MS,
  SESSION_TOKEN,
  SESSION_TTL_MS,
  emailHint,
  generateOtpCode,
  hashOtp,
  isPortalEnabled,
  otpMatches,
  phoneHint,
  portalDeps,
} from '../lib/portal-access'
import { sendTenantSms } from '../services/sms/outbound'
import { Adoption } from '../document-render/contract'
import { isDocumentGenerationEnabled } from '../lib/document-generation'
import { SubmittedValues } from '../lib/esign/fields'
import {
  EsignError,
  acceptConsent,
  markViewed,
  portalSignedCopy,
  portalTaskView,
  signTask,
  type RequestMeta,
} from '../lib/esign/service'

type C = Context<AppEnv>

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS

export class PortalHttpError extends Error {
  constructor(
    readonly status: 400 | 401 | 404 | 409 | 429 | 502,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message)
  }
}

const linkInactive = () =>
  new PortalHttpError(
    404,
    'LINK_INACTIVE',
    'This link is no longer active. Contact your moving company for a new one.',
  )

const sessionExpired = () =>
  new PortalHttpError(401, 'SESSION_EXPIRED', 'Your session has ended. Request a new code.')

const sendFailed = () =>
  new PortalHttpError(502, 'SEND_FAILED', "The code couldn't be sent. Try again in a minute.")

async function guarded(c: C, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof PortalHttpError) {
      return c.json({ error: err.message, code: err.code, ...err.extra }, err.status)
    }
    if (err instanceof EsignError) {
      return c.json({ error: err.message, code: err.code, ...err.extra }, err.status)
    }
    throw err
  }
}

/** Where the request came from: API Gateway's own view first (not forgeable
 *  by the caller), then the proxy header for local runs. */
export function clientIp(c: C): string | null {
  const env = c.env as
    | {
        requestContext?: { http?: { sourceIp?: string }; identity?: { sourceIp?: string } }
      }
    | undefined
  const fromGateway = env?.requestContext?.http?.sourceIp ?? env?.requestContext?.identity?.sourceIp
  if (fromGateway) return fromGateway
  const forwarded = c.req.header('x-forwarded-for')
  return forwarded ? (forwarded.split(',')[0]?.trim() ?? null) : null
}

function audit(
  c: C,
  linkId: string,
  action: string,
  detail?: Prisma.InputJsonValue,
): Promise<unknown> {
  return rootDb.portalAudit.create({
    data: {
      linkId,
      action,
      actor: 'customer',
      ip: clientIp(c),
      userAgent: c.req.header('user-agent')?.slice(0, 512) ?? null,
      ...(detail !== undefined ? { detail } : {}),
    },
  })
}

/** The live link the path token names, or the uniform 404. */
async function liveLink(c: C): Promise<PortalLink> {
  const token = c.req.param('token') ?? ''
  if (!LINK_TOKEN.test(token)) throw linkInactive()
  const candidates = await rootDb.portalLink.findMany({
    where: { tokenPrefix: tokenPrefixOf(token) },
  })
  const link = candidates.find((row) => tokenMatches(token, row.tokenHash))
  if (!link || link.revokedAt || link.burnedAt || link.expiresAt.getTime() <= Date.now()) {
    throw linkInactive()
  }
  return link
}

/** The live link plus a valid session for it (X-Portal-Session). */
async function authorised(c: C): Promise<PortalLink> {
  const link = await liveLink(c)
  const token = c.req.header('x-portal-session') ?? ''
  if (!SESSION_TOKEN.test(token)) throw sessionExpired()
  const sessions = await rootDb.portalSession.findMany({
    where: { tokenPrefix: tokenPrefixOf(token), linkId: link.id },
  })
  const session = sessions.find((s) => tokenMatches(token, s.tokenHash))
  if (!session || session.expiresAt.getTime() <= Date.now()) throw sessionExpired()
  return link
}

/** Where this link's codes go, given its channel and the contact on file. */
function destinationOf(link: PortalLink): { channel: 'email' | 'sms'; to: string; hint: string } {
  if (link.channel === 'sms' && link.contactPhone) {
    return { channel: 'sms', to: link.contactPhone, hint: phoneHint(link.contactPhone) }
  }
  return { channel: 'email', to: link.contactEmail, hint: emailHint(link.contactEmail) }
}

export const portalPublicHandler = new Hono<AppEnv>()

portalPublicHandler.use('*', async (c, next) => {
  if (!isPortalEnabled()) return c.json({ error: 'Not found', code: 'NOT_FOUND' }, 404)
  await next()
  // The token is in the URL: keep it out of caches and Referer headers.
  c.header('Cache-Control', 'no-store')
  c.header('Referrer-Policy', 'no-referrer')
})

// ── POST /:token/otp — send a code to the contact on file ──────────────────────
portalPublicHandler.post('/:token/otp', (c) =>
  guarded(c, async () => {
    const link = await liveLink(c)
    const dest = destinationOf(link)

    // Claim the slot FIRST, then count including it: parallel requests each see
    // the others' rows, so no burst gets past the limits. Over a limit, the
    // claim is withdrawn.
    const now = Date.now()
    const code = generateOtpCode()
    const expiresAt = new Date(now + OTP_TTL_MS)
    const otp = await rootDb.portalOtp.create({
      data: {
        linkId: link.id,
        destination: dest.to,
        codeHash: hashOtp(link.id, code),
        expiresAt,
      },
    })
    const withdraw = () => rootDb.portalOtp.deleteMany({ where: { id: otp.id } })
    const [forLink, forDestination] = await Promise.all([
      rootDb.portalOtp.count({
        where: { linkId: link.id, createdAt: { gt: new Date(now - HOUR_MS) } },
      }),
      rootDb.portalOtp.count({
        where: { destination: dest.to, createdAt: { gt: new Date(now - DAY_MS) } },
      }),
    ])
    if (
      forLink > OTP_SENDS_PER_LINK_PER_HOUR ||
      forDestination > OTP_SENDS_PER_DESTINATION_PER_DAY
    ) {
      await withdraw()
      throw new PortalHttpError(429, 'TOO_MANY_CODES', 'Too many codes requested. Try again later.')
    }

    // A code that never went out must not replace the one the customer holds
    // (verify takes the newest row), so every failure withdraws it.
    const minutes = Math.round(OTP_TTL_MS / 60_000)
    if (dest.channel === 'email') {
      const tenant = await rootDb.tenant.findUnique({
        where: { id: link.tenantId },
        select: { name: true },
      })
      try {
        await portalDeps().sendCodeEmail({
          to: dest.to,
          fromName: tenant?.name ?? 'Pegasus',
          code,
          minutes,
        })
      } catch (err) {
        await withdraw()
        logger.warn('portal code email failed', { tenantId: link.tenantId, error: String(err) })
        throw sendFailed()
      }
    } else {
      let result: Awaited<ReturnType<typeof sendTenantSms>>
      try {
        result = await sendTenantSms(rootDb, link.tenantId, {
          to: dest.to,
          body: `Your one-time code is ${code}. It expires in ${minutes} minutes.`,
          dedupKey: `portal-otp:${otp.id}`,
        })
      } catch (err) {
        await withdraw()
        logger.warn('portal code sms failed', { tenantId: link.tenantId, error: String(err) })
        throw sendFailed()
      }
      if (result.kind !== 'sent') {
        await withdraw()
        if (result.kind === 'opted_out') {
          throw new PortalHttpError(
            409,
            'OPTED_OUT',
            'This phone has opted out of texts from this company. Reply START to their number to opt back in.',
          )
        }
        throw sendFailed()
      }
    }

    // A fresh code is a fresh start on wrong guesses (still bounded by the send caps).
    await rootDb.portalLink.update({ where: { id: link.id }, data: { failedAttempts: 0 } })
    await audit(c, link.id, 'otp.sent', { channel: dest.channel, to: dest.hint })
    return c.json({
      data: {
        sent: true,
        channel: dest.channel,
        destinationHint: dest.hint,
        expiresAt: expiresAt.toISOString(),
      },
    })
  }),
)

const VerifyBody = z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code') })

// ── POST /:token/verify — trade the newest code for a session ─────────────────
portalPublicHandler.post('/:token/verify', (c) =>
  guarded(c, async () => {
    const link = await liveLink(c)
    const parsed = VerifyBody.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      throw new PortalHttpError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid body',
      )
    }
    const { code } = parsed.data
    const otp = await rootDb.portalOtp.findFirst({
      where: { linkId: link.id },
      orderBy: { createdAt: 'desc' },
    })
    const now = Date.now()
    // A code is good only for the contact the link names NOW: a contact change
    // that raced a send (killAccess ran before this code's row existed) must
    // not let the old address in.
    if (
      !otp ||
      otp.consumedAt ||
      otp.expiresAt.getTime() <= now ||
      otp.destination !== destinationOf(link).to
    ) {
      throw new PortalHttpError(400, 'CODE_EXPIRED', 'That code has expired. Request a new one.')
    }

    // Every attempt is counted BEFORE the compare (increment-then-read is
    // atomic), so a burst of parallel guesses can't all land inside the limit.
    const { failedAttempts } = await rootDb.portalLink.update({
      where: { id: link.id },
      data: { failedAttempts: { increment: 1 } },
      select: { failedAttempts: true },
    })
    const burn = async () => {
      await rootDb.portalLink.update({ where: { id: link.id }, data: { burnedAt: new Date(now) } })
      await audit(c, link.id, 'link.burned')
      logger.warn('portal link burned after too many wrong codes', {
        tenantId: link.tenantId,
        linkId: link.id,
      })
      return linkInactive()
    }
    if (failedAttempts > MAX_FAILED_ATTEMPTS) throw await burn()

    if (!otpMatches(link.id, code, otp.codeHash)) {
      if (failedAttempts >= MAX_FAILED_ATTEMPTS) throw await burn()
      await audit(c, link.id, 'otp.failed')
      throw new PortalHttpError(400, 'CODE_INCORRECT', "That code isn't right.", {
        attemptsLeft: MAX_FAILED_ATTEMPTS - failedAttempts,
      })
    }

    const minted = generateOpaqueToken('cps')
    const expiresAt = new Date(Math.min(now + SESSION_TTL_MS, link.expiresAt.getTime()))
    const consumed = await rootDb.$transaction(async (tx) => {
      // Single use: a concurrent verify of the same code gets nothing.
      const { count } = await tx.portalOtp.updateMany({
        where: { id: otp.id, consumedAt: null },
        data: { consumedAt: new Date(now) },
      })
      if (count === 0) return false
      await tx.portalLink.update({ where: { id: link.id }, data: { failedAttempts: 0 } })
      await tx.portalSession.create({
        data: {
          linkId: link.id,
          tokenPrefix: minted.tokenPrefix,
          tokenHash: minted.tokenHash,
          expiresAt,
        },
      })
      return true
    })
    if (!consumed) {
      throw new PortalHttpError(400, 'CODE_EXPIRED', 'That code has expired. Request a new one.')
    }
    await audit(c, link.id, 'otp.verified', { destination: otp.destination })
    return c.json({ data: { session: minted.plainToken, expiresAt: expiresAt.toISOString() } })
  }),
)

// ── GET /:token/home — what the customer sees first ───────────────────────────
portalPublicHandler.get('/:token/home', (c) =>
  guarded(c, async () => {
    const link = await authorised(c)
    const [tenant, tasks] = await Promise.all([
      rootDb.tenant.findUnique({ where: { id: link.tenantId }, select: { name: true } }),
      // Open tasks, plus signed e-sign tasks: the signed copy stays downloadable
      // in the portal (D6), so a completed signing must stay reachable.
      rootDb.portalTask.findMany({
        where: {
          linkId: link.id,
          tenantId: link.tenantId,
          OR: [{ status: 'open' }, { status: 'completed', kind: 'esign' }],
        },
        // Open first ('open' > 'completed'), then by due date and age.
        orderBy: [
          { status: 'desc' },
          { dueAt: { sort: 'asc', nulls: 'last' } },
          { createdAt: 'asc' },
        ],
        select: { id: true, kind: true, status: true, title: true, dueAt: true, createdAt: true },
      }),
    ])
    return c.json({
      data: {
        company: { name: tenant?.name ?? '' },
        order: { reference: link.orderRef },
        customer: { name: link.contactName },
        tasks: tasks.map((t) => ({
          id: t.id,
          kind: t.kind,
          status: t.status,
          title: t.title,
          dueAt: t.dueAt?.toISOString() ?? null,
          createdAt: t.createdAt.toISOString(),
        })),
      },
    })
  }),
)

// ── E-sign ─────────────────────────────────────────────────────────────────────

/** E-sign needs the generated documents too; without them its routes 404. */
function requireEsign(): void {
  if (!isDocumentGenerationEnabled()) {
    throw new PortalHttpError(404, 'NOT_FOUND', 'Not found')
  }
}

const meta = (c: C): RequestMeta => ({
  ip: clientIp(c),
  userAgent: c.req.header('user-agent')?.slice(0, 512) ?? null,
})

function badBody(issues: { path: PropertyKey[]; message: string }[]): PortalHttpError {
  const i = issues[0]
  const where = i?.path.length ? `${i.path.map(String).join('.')}: ` : ''
  return new PortalHttpError(400, 'VALIDATION_ERROR', `${where}${i?.message ?? 'Invalid body'}`)
}

const taskId = (c: C) => c.req.param('taskId') ?? ''

portalPublicHandler.get('/:token/tasks/:taskId', (c) =>
  guarded(c, async () => {
    requireEsign()
    const link = await authorised(c)
    return c.json({ data: await portalTaskView(rootDb, link, taskId(c)) })
  }),
)

portalPublicHandler.post('/:token/tasks/:taskId/viewed', (c) =>
  guarded(c, async () => {
    requireEsign()
    const link = await authorised(c)
    await markViewed(rootDb, link, taskId(c), meta(c))
    return c.json({ data: { viewed: true } })
  }),
)

const ConsentBody = z.object({ version: z.string().max(80), documentId: z.uuid() }).strict()

portalPublicHandler.post('/:token/consent', (c) =>
  guarded(c, async () => {
    requireEsign()
    const link = await authorised(c)
    const parsed = ConsentBody.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) throw badBody(parsed.error.issues)
    const consent = await acceptConsent(rootDb, link, parsed.data, meta(c))
    return c.json({
      data: {
        accepted: true,
        version: consent.disclosureVersion,
        acceptedAt: consent.acceptedAt.toISOString(),
      },
    })
  }),
)

const SignBody = z
  .object({
    adoption: Adoption,
    values: SubmittedValues,
    /** The explicit "I agree this is my signature" the Sign button sends. */
    agree: z.literal(true),
  })
  .strict()

portalPublicHandler.post('/:token/tasks/:taskId/sign', (c) =>
  guarded(c, async () => {
    requireEsign()
    const link = await authorised(c)
    const parsed = SignBody.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) throw badBody(parsed.error.issues)
    const signed = await signTask(rootDb, link, taskId(c), parsed.data, meta(c))
    logger.info('portal document signed', {
      tenantId: link.tenantId,
      linkId: link.id,
      signingRecordId: signed.signingRecordId,
    })
    return c.json({ data: signed })
  }),
)

portalPublicHandler.get('/:token/tasks/:taskId/signed', (c) =>
  guarded(c, async () => {
    requireEsign()
    const link = await authorised(c)
    return c.json({ data: await portalSignedCopy(rootDb, link, taskId(c)) })
  }),
)
