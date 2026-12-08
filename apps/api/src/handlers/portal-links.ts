// ---------------------------------------------------------------------------
// /api/v1/portal — the tenant side of the customer portal.
//
//   PUT  /links                      ManagePortalLink  ensure the order's link (idempotent)
//   GET  /links/:orderRef            ReadPortalLink    link status, tasks, audit trail
//   POST /links/:orderRef/revoke     ManagePortalLink  revoke it
//   POST /links/:orderRef/esign-tasks ManagePortalLink  put a generated document
//                                    in front of the customer to sign (Phase 2b,
//                                    plans/completed/esign.md E13; also needs
//                                    DOCUMENT_GENERATION_ENABLED)
//
// Workflow/automation code calls PUT with the order reference and the customer
// contact, gets the url back and delivers it through its own channels (D6: the
// platform sends nothing but the one-time code). One link per order (D8):
//
//   - no link            → a new token; `created: true`.
//   - live, same contact → the same url (the token is unsealed from KMS),
//                          expiry extended.
//   - live, NEW contact  → the same url, but every pending code and session is
//                          killed and `contact.changed` is audited: a code
//                          already sent to the old address stops working.
//   - revoked / burned / expired → a NEW token on the same row; `reissued: true`.
//     The old url stays dead.
//
// Mounted on the M2M v1 plane (dualAuthMiddleware): a workflow_runtime `vnd_`
// key or a tenant session. Scoped `db`: PortalLink/PortalTask are tenant-scoped
// (lib/prisma.ts); the audit/otp/session children hang off the link. 404 for
// everything when CUSTOMER_PORTAL_ENABLED is off.
// ---------------------------------------------------------------------------

import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { Prisma, type PortalLink, type PortalTask, type PrismaClient } from '@prisma/client'
import { isValidE164 } from '@pegasus/domain'
import type { AppEnv } from '../types'
import { Actions } from '../authz/actions'
import { dualAuthMiddleware } from '../middleware/dual-auth'
import { requirePermission } from '../middleware/rbac'
import { generateOpaqueToken } from '../lib/opaque-token'
import { logger } from '../lib/logger'
import {
  LINK_TTL_MS,
  isPortalEnabled,
  normaliseEmail,
  portalDeps,
  portalUrl,
} from '../lib/portal-access'
import { isDocumentGenerationEnabled } from '../lib/document-generation'
import { EsignError, createEsignTask } from '../lib/esign/service'

type C = Context<AppEnv>

/** URL-safe, so it can sit in a path segment unencoded. */
const ORDER_REF = /^[A-Za-z0-9._-]{1,64}$/
const AUDIT_LIMIT = 200

const EnsureBody = z
  .object({
    orderRef: z
      .string()
      .regex(ORDER_REF, 'orderRef must be 1-64 characters of letters, digits, ".", "_" or "-"'),
    contact: z
      .object({
        name: z.string().trim().min(1).max(200),
        email: z.string().trim().max(254).pipe(z.email()),
        phone: z.string().refine(isValidE164, 'phone must be E.164, e.g. +14045551212').optional(),
      })
      .strict(),
    /** How the one-time code is delivered. `sms` needs `contact.phone`. */
    channel: z.enum(['email', 'sms']).default('email'),
  })
  .strict()
  .refine((b) => b.channel !== 'sms' || b.contact.phone, {
    message: 'channel "sms" needs contact.phone',
    path: ['channel'],
  })

type EnsureInput = z.infer<typeof EnsureBody>

function status(link: PortalLink, now = Date.now()): 'active' | 'revoked' | 'locked' | 'expired' {
  if (link.revokedAt) return 'revoked'
  if (link.burnedAt) return 'locked'
  if (link.expiresAt.getTime() <= now) return 'expired'
  return 'active'
}

function linkDto(link: PortalLink, url: string | null) {
  return {
    id: link.id,
    orderRef: link.orderRef,
    url,
    status: status(link),
    channel: link.channel,
    contact: { name: link.contactName, email: link.contactEmail, phone: link.contactPhone },
    expiresAt: link.expiresAt.toISOString(),
    revokedAt: link.revokedAt?.toISOString() ?? null,
    createdAt: link.createdAt.toISOString(),
  }
}

function callerAudit(c: C, linkId: string, action: string, detail?: Prisma.InputJsonValue) {
  return c.get('db').portalAudit.create({
    data: {
      linkId,
      action,
      actor: 'caller',
      detail: { by: c.get('userId') ?? null, ...(detail as object | undefined) },
    },
  })
}

function contactOf(input: EnsureInput) {
  return {
    contactName: input.contact.name,
    contactEmail: normaliseEmail(input.contact.email),
    contactPhone: input.contact.phone ?? null,
    channel: input.channel,
  }
}

/** Kill everything a previous contact could still use. */
async function killAccess(db: PrismaClient, linkId: string) {
  await db.portalOtp.updateMany({
    where: { linkId, consumedAt: null },
    data: { consumedAt: new Date() },
  })
  await db.portalSession.deleteMany({ where: { linkId } })
}

async function ensureLink(c: C, input: EnsureInput) {
  const db = c.get('db')
  const tenantId = c.get('tenantId')
  const deps = portalDeps()
  const now = Date.now()
  const expiresAt = new Date(now + LINK_TTL_MS)
  const contact = contactOf(input)

  const existing = await db.portalLink.findFirst({ where: { orderRef: input.orderRef } })

  if (!existing || status(existing, now) !== 'active') {
    const minted = generateOpaqueToken('cpl')
    const tokenCiphertext = await deps.sealToken(minted.plainToken, tenantId)
    const token = { tokenPrefix: minted.tokenPrefix, tokenHash: minted.tokenHash, tokenCiphertext }
    if (!existing) {
      const link = await db.portalLink.create({
        data: { tenantId, orderRef: input.orderRef, ...contact, ...token, expiresAt },
      })
      await callerAudit(c, link.id, 'link.created', { channel: contact.channel })
      return { link, url: portalUrl(minted.plainToken), created: true, reissued: false }
    }
    // Dead link: a fresh token on the same row. The old url stays dead.
    await killAccess(db, existing.id)
    const link = await db.portalLink.update({
      where: { id: existing.id },
      data: {
        ...contact,
        ...token,
        expiresAt,
        revokedAt: null,
        burnedAt: null,
        failedAttempts: 0,
      },
    })
    await callerAudit(c, link.id, 'link.reissued', { previous: status(existing, now) })
    return { link, url: portalUrl(minted.plainToken), created: false, reissued: true }
  }

  const contactChanged =
    existing.contactName !== contact.contactName ||
    existing.contactEmail !== contact.contactEmail ||
    existing.contactPhone !== contact.contactPhone ||
    existing.channel !== contact.channel
  if (contactChanged) await killAccess(db, existing.id)
  const link = await db.portalLink.update({
    where: { id: existing.id },
    data: { ...contact, expiresAt },
  })
  if (contactChanged) {
    await callerAudit(c, link.id, 'contact.changed', {
      from: {
        name: existing.contactName,
        email: existing.contactEmail,
        phone: existing.contactPhone,
        channel: existing.channel,
      },
      to: {
        name: link.contactName,
        email: link.contactEmail,
        phone: link.contactPhone,
        channel: link.channel,
      },
    })
  }
  const token = await deps.unsealToken(existing.tokenCiphertext, tenantId)
  return { link, url: portalUrl(token), created: false, reissued: false }
}

export const portalLinksHandler = new Hono<AppEnv>()

portalLinksHandler.use('*', async (c, next) => {
  if (!isPortalEnabled()) return c.json({ error: 'Not found', code: 'NOT_FOUND' }, 404)
  await next()
})
portalLinksHandler.use('*', dualAuthMiddleware)

// ── PUT /links — ensure the order's link ───────────────────────────────────────
portalLinksHandler.put('/links', requirePermission(Actions.ManagePortalLink), async (c) => {
  const parsed = EnsureBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const where = issue?.path.length ? `${issue.path.join('.')}: ` : ''
    return c.json(
      { error: `${where}${issue?.message ?? 'Invalid body'}`, code: 'VALIDATION_ERROR' },
      400,
    )
  }
  let result: Awaited<ReturnType<typeof ensureLink>>
  try {
    result = await ensureLink(c, parsed.data)
  } catch (err) {
    // Two first-time ensures for one order race on the unique key: the loser
    // re-reads the winner's row.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      result = await ensureLink(c, parsed.data)
    } else {
      throw err
    }
  }
  logger.info('portal link ensured', {
    tenantId: c.get('tenantId'),
    linkId: result.link.id,
    created: result.created,
    reissued: result.reissued,
  })
  return c.json(
    {
      data: {
        ...linkDto(result.link, result.url),
        created: result.created,
        reissued: result.reissued,
      },
    },
    result.created ? 201 : 200,
  )
})

function taskDto(t: PortalTask, signingRecordId: string | null = null) {
  return {
    id: t.id,
    kind: t.kind,
    status: t.status,
    title: t.title,
    /** For an `esign` task: the GeneratedDocument to sign. */
    documentId: t.kind === 'esign' ? t.payloadRef : null,
    /** For a signed `esign` task: GET /signing-records/:id has the signed copy. */
    signingRecordId,
    dueAt: t.dueAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(),
    completedAt: t.completedAt?.toISOString() ?? null,
  }
}

async function findByRef(c: C): Promise<PortalLink | null> {
  const orderRef = c.req.param('orderRef') ?? ''
  if (!ORDER_REF.test(orderRef)) return null
  return c.get('db').portalLink.findFirst({ where: { orderRef } })
}

const notFound = (c: C) =>
  c.json({ error: 'No portal link for this order', code: 'NOT_FOUND' }, 404)

// ── GET /links/:orderRef — status, tasks and audit trail ──────────────────────
portalLinksHandler.get('/links/:orderRef', requirePermission(Actions.ReadPortalLink), async (c) => {
  const link = await findByRef(c)
  if (!link) return notFound(c)
  const db = c.get('db')
  const [tasks, audit, signed] = await Promise.all([
    db.portalTask.findMany({ where: { linkId: link.id }, orderBy: { createdAt: 'asc' } }),
    db.portalAudit.findMany({
      where: { linkId: link.id },
      orderBy: { at: 'desc' },
      take: AUDIT_LIMIT,
    }),
    db.signingRecord.findMany({
      where: { linkId: link.id, status: 'signed' },
      select: { id: true, taskId: true },
    }),
  ])
  const recordOf = new Map(signed.map((r) => [r.taskId, r.id]))
  // The url is not repeated on reads: only an ensure (ManagePortalLink) hands
  // it out, so a read-only viewer can't open the customer's portal.
  return c.json({
    data: {
      ...linkDto(link, null),
      tasks: tasks.map((t) => taskDto(t, recordOf.get(t.id) ?? null)),
      audit: audit.map((a) => ({
        action: a.action,
        actor: a.actor,
        ip: a.ip,
        userAgent: a.userAgent,
        detail: a.detail,
        at: a.at.toISOString(),
      })),
    },
  })
})

// ── POST /links/:orderRef/revoke ──────────────────────────────────────────────
portalLinksHandler.post(
  '/links/:orderRef/revoke',
  requirePermission(Actions.ManagePortalLink),
  async (c) => {
    const existing = await findByRef(c)
    if (!existing) return notFound(c)
    const db = c.get('db')
    let link = existing
    if (!existing.revokedAt) {
      await killAccess(db, existing.id)
      link = await db.portalLink.update({
        where: { id: existing.id },
        data: { revokedAt: new Date() },
      })
      await callerAudit(c, link.id, 'link.revoked')
    }
    return c.json({ data: linkDto(link, null) })
  },
)

const EsignTaskBody = z
  .object({
    documentId: z.uuid(),
    /** What the customer sees; defaults by document kind. */
    title: z.string().trim().min(1).max(200).optional(),
    dueAt: z.iso.datetime({ offset: true }).optional(),
  })
  .strict()

// ── POST /links/:orderRef/esign-tasks — ask the customer to sign a document ──
portalLinksHandler.post(
  '/links/:orderRef/esign-tasks',
  requirePermission(Actions.ManagePortalLink),
  async (c) => {
    if (!isDocumentGenerationEnabled()) {
      return c.json({ error: 'Not found', code: 'NOT_FOUND' }, 404)
    }
    const link = await findByRef(c)
    if (!link) return notFound(c)
    const parsed = EsignTaskBody.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const where = issue?.path.length ? `${issue.path.join('.')}: ` : ''
      return c.json(
        { error: `${where}${issue?.message ?? 'Invalid body'}`, code: 'VALIDATION_ERROR' },
        400,
      )
    }
    try {
      const out = await createEsignTask(c.get('db'), {
        tenantId: c.get('tenantId'),
        link,
        documentId: parsed.data.documentId,
        title: parsed.data.title,
        dueAt: parsed.data.dueAt ? new Date(parsed.data.dueAt) : undefined,
        by: c.get('userId') ?? null,
      })
      logger.info('portal esign task ensured', {
        tenantId: c.get('tenantId'),
        linkId: link.id,
        taskId: out.task.id,
        created: out.created,
      })
      for (const w of out.warnings) {
        logger.warn('portal esign task name mismatch', {
          tenantId: c.get('tenantId'),
          linkId: link.id,
          taskId: out.task.id,
          code: w.code,
        })
      }
      return c.json(
        {
          data: {
            ...taskDto(out.task),
            orderRef: link.orderRef,
            linkStatus: status(link),
            created: out.created,
            warnings: out.warnings,
          },
        },
        out.created ? 201 : 200,
      )
    } catch (err) {
      if (err instanceof EsignError) {
        return c.json({ error: err.message, code: err.code, ...err.extra }, err.status)
      }
      throw err
    }
  },
)
