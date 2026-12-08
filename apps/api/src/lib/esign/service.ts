// ---------------------------------------------------------------------------
// E-sign: tasks, consent, signing, reads (plans/completed/esign.md).
//
// Every function takes the db and filters tenantId (and, on the public side,
// the link) EXPLICITLY: the portal's public handler works with the root client
// because the caller has no tenant session, only a link token.
// ---------------------------------------------------------------------------

import { randomUUID } from 'node:crypto'
import { Prisma, type GeneratedDocument, type PortalLink, type PrismaClient } from '@prisma/client'
import {
  STAMP_LIMITS,
  type Adoption,
  type CertificateData,
  type EsignField,
} from '../../document-render/contract'
import { DOCUMENT_KINDS, isPlatformKind } from '../document-kinds'
import {
  RendererUnavailableError,
  canonicalJson,
  documentGenerationDeps,
  sha256Hex,
  type DocumentGenerationDeps,
} from '../document-generation'
import { emitDomainEvent } from '../domain-events'
import { emailHint, phoneHint } from '../portal-access'
import { logger } from '../logger'
import { disclosureFor, DISCLOSURE_VERSION } from './disclosure'
import { nameMismatch } from './names'
import {
  type SubmittedValues,
  buildPlacements,
  daysBeforeLoad,
  fieldsNotCompleted,
  hasValuationGroup,
  portalFields,
  tooLateToSign,
  utcDate,
  type ValueIssue,
} from './fields'
import {
  SIGNED_RETENTION_DAYS,
  SignedBucketUnavailableError,
  esignDeps,
  signedRecordKey,
  type EsignDeps,
} from './deps'

/** An e-sign failure the handlers turn into HTTP as is. */
export class EsignError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422 | 500 | 503,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = 'EsignError'
  }
}

const DAY_MS = 24 * 60 * 60_000
/** A claim older than this with nothing stored is a crashed signing: it may be retaken. */
const STALE_CLAIM_MS = 2 * 60_000

const TASK_TITLES: Record<string, string> = {
  'rights-receipt': 'Sign the receipt for your moving publications',
  estimate: 'Sign your estimate',
  'bill-of-lading': 'Sign your bill of lading',
}

const fieldsOf = (doc: GeneratedDocument): EsignField[] => doc.fields as unknown as EsignField[]

const titleOf = (kind: string): string => (isPlatformKind(kind) ? DOCUMENT_KINDS[kind].title : kind)

function bolGuards(doc: GeneratedDocument, now: Date): void {
  if (doc.kind !== 'bill-of-lading') return
  if (!doc.loadDate) {
    throw new EsignError(
      422,
      'LOAD_DATE_MISSING',
      'This bill of lading has no load date, so the 3-day rule cannot be checked. Generate it again.',
    )
  }
  if (tooLateToSign(doc.loadDate, now)) {
    throw new EsignError(
      409,
      'BOL_TOO_LATE',
      'A bill of lading must be signed at least 3 days before loading (49 CFR 375.505(h)).',
      { loadDate: utcDate(doc.loadDate), daysBeforeLoad: daysBeforeLoad(doc.loadDate, now) },
    )
  }
}

// ── m2m: create an e-sign task ───────────────────────────────────────────────

export interface CreateTaskInput {
  tenantId: string
  link: PortalLink
  documentId: string
  title?: string | undefined
  dueAt?: Date | undefined
  by: string | null
}

/**
 * Puts a generated document in front of the order's customer as an `esign`
 * portal task. Idempotent per (link, document): a repeat returns the task.
 */
export async function createEsignTask(
  db: PrismaClient,
  input: CreateTaskInput,
  now: Date = esignDeps().now(),
) {
  const doc = await db.generatedDocument.findFirst({
    where: { id: input.documentId, tenantId: input.tenantId },
  })
  if (!doc) throw new EsignError(404, 'DOCUMENT_NOT_FOUND', 'No generated document with this id')
  if (doc.subjectRef && doc.subjectRef !== input.link.orderRef) {
    throw new EsignError(
      409,
      'SUBJECT_MISMATCH',
      `This document was generated for "${doc.subjectRef}", not order "${input.link.orderRef}".`,
    )
  }
  const fields = portalFields(fieldsOf(doc))
  if (fields.length === 0) {
    throw new EsignError(422, 'NOTHING_TO_SIGN', 'This document has no fields the customer signs')
  }
  if (doc.kind === 'bill-of-lading' && !hasValuationGroup(fieldsOf(doc))) {
    throw new EsignError(
      422,
      'VALUATION_REQUIRED',
      'A bill of lading needs the valuation choice (49 CFR 375.505(b)(12)).',
    )
  }
  bolGuards(doc, now)
  const mismatch = nameMismatch(doc.shipperName, input.link.contactName)
  const warnings = mismatch ? [mismatch] : []

  return db.$transaction(async (tx) => {
    // Serialise ensures for one (link, document) so a retry race makes one task.
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`esign-task:${input.link.id}:${doc.id}`}, 0))`
    const existing = await tx.portalTask.findFirst({
      where: {
        tenantId: input.tenantId,
        linkId: input.link.id,
        kind: 'esign',
        payloadRef: doc.id,
        status: { in: ['open', 'completed'] },
      },
    })
    if (existing) return { task: existing, document: doc, created: false, warnings }
    const task = await tx.portalTask.create({
      data: {
        tenantId: input.tenantId,
        linkId: input.link.id,
        kind: 'esign',
        title: input.title ?? TASK_TITLES[doc.kind] ?? `Sign: ${titleOf(doc.kind)}`,
        dueAt: input.dueAt ?? null,
        payloadRef: doc.id,
      },
    })
    await tx.portalAudit.create({
      data: {
        linkId: input.link.id,
        action: 'task.created',
        actor: 'caller',
        detail: {
          by: input.by,
          taskId: task.id,
          documentId: doc.id,
          kind: doc.kind,
          ...(mismatch ? { warning: mismatch.code } : {}),
        },
      },
    })
    return { task, document: doc, created: true, warnings }
  })
}

// ── Public portal side ───────────────────────────────────────────────────────

export interface RequestMeta {
  ip: string | null
  userAgent: string | null
}

function audit(
  db: Prisma.TransactionClient,
  linkId: string,
  action: string,
  meta: RequestMeta,
  detail?: Prisma.InputJsonValue,
) {
  return db.portalAudit.create({
    data: {
      linkId,
      action,
      actor: 'customer',
      ip: meta.ip,
      userAgent: meta.userAgent,
      ...(detail !== undefined ? { detail } : {}),
    },
  })
}

async function esignTaskFor(db: PrismaClient, link: PortalLink, taskId: string) {
  const task = await db.portalTask.findFirst({
    where: { id: taskId, linkId: link.id, tenantId: link.tenantId, kind: 'esign' },
  })
  if (!task || !task.payloadRef || task.status === 'cancelled') {
    throw new EsignError(404, 'TASK_NOT_FOUND', 'This task is not available')
  }
  const doc = await db.generatedDocument.findFirst({
    where: { id: task.payloadRef, tenantId: link.tenantId },
  })
  if (!doc) throw new EsignError(404, 'TASK_NOT_FOUND', 'This task is not available')
  return { task, doc }
}

/** The consent this link's CURRENT contact gave to the current disclosure, if any. */
function currentConsent(db: PrismaClient, link: PortalLink) {
  return db.esignConsent.findFirst({
    where: {
      tenantId: link.tenantId,
      linkId: link.id,
      disclosureVersion: DISCLOSURE_VERSION,
      contactEmail: link.contactEmail,
    },
    orderBy: { acceptedAt: 'desc' },
  })
}

async function companyName(db: PrismaClient, tenantId: string): Promise<string> {
  const t = await db.tenant.findUnique({ where: { id: tenantId }, select: { name: true } })
  return t?.name ?? ''
}

async function originalUrl(
  doc: GeneratedDocument,
  gen: DocumentGenerationDeps,
): Promise<{ bytes: Buffer; url: string }> {
  const bytes = await gen.getPdf(doc.s3Key, doc.s3VersionId)
  if (sha256Hex(bytes) !== doc.pdfSha256) {
    logger.error('generated document failed its hash check', { documentId: doc.id })
    throw new EsignError(500, 'INTEGRITY_FAILED', 'This document could not be verified')
  }
  const url = await gen.presign(doc.s3Key, doc.s3VersionId, `${doc.kind}.pdf`)
  return { bytes, url }
}

/** What the portal shows for one e-sign task. */
export async function portalTaskView(
  db: PrismaClient,
  link: PortalLink,
  taskId: string,
  gen: DocumentGenerationDeps = documentGenerationDeps(),
  deps: EsignDeps = esignDeps(),
) {
  const { task, doc } = await esignTaskFor(db, link, taskId)
  const [consent, record, company] = await Promise.all([
    currentConsent(db, link),
    db.signingRecord.findFirst({ where: { taskId: task.id, tenantId: link.tenantId } }),
    companyName(db, link.tenantId),
  ])
  const { url } = await originalUrl(doc, gen)
  const disclosure = disclosureFor(company)
  const now = deps.now()
  return {
    task: {
      id: task.id,
      title: task.title,
      status: task.status,
      dueAt: task.dueAt?.toISOString() ?? null,
    },
    document: {
      id: doc.id,
      kind: doc.kind,
      title: titleOf(doc.kind),
      pageCount: doc.pageCount,
      pdfSha256: doc.pdfSha256,
      url,
      fields: portalFields(fieldsOf(doc)),
      loadDate: doc.loadDate ? utcDate(doc.loadDate) : null,
    },
    /** A BOL past its 3-day window: shown, but Sign is refused. */
    tooLate: doc.kind === 'bill-of-lading' && tooLateToSign(doc.loadDate, now),
    consent: consent
      ? {
          accepted: true,
          version: consent.disclosureVersion,
          acceptedAt: consent.acceptedAt.toISOString(),
        }
      : { accepted: false, version: disclosure.version, text: disclosure.text },
    signed:
      record?.status === 'signed'
        ? { signingRecordId: record.id, signedAt: record.signedAt?.toISOString() ?? null }
        : null,
  }
}

/** The customer has the PDF open (the viewer loaded it): what consent needs first. */
export async function markViewed(
  db: PrismaClient,
  link: PortalLink,
  taskId: string,
  meta: RequestMeta,
) {
  const { task, doc } = await esignTaskFor(db, link, taskId)
  await audit(db, link.id, 'document.viewed', meta, { taskId: task.id, documentId: doc.id })
}

/** Accept the e-records disclosure, after having opened `documentId`. */
export async function acceptConsent(
  db: PrismaClient,
  link: PortalLink,
  body: { version: string; documentId: string },
  meta: RequestMeta,
) {
  if (body.version !== DISCLOSURE_VERSION) {
    throw new EsignError(409, 'DISCLOSURE_CHANGED', 'The disclosure has changed. Read it again.')
  }
  // The view must be THIS sign-in's: a contact change ends every session, so
  // a view recorded before the latest verified code may be someone else's.
  const signedIn = await db.portalAudit.findFirst({
    where: { linkId: link.id, action: 'otp.verified' },
    orderBy: { at: 'desc' },
    select: { at: true },
  })
  const viewed = await db.portalAudit.findFirst({
    where: {
      linkId: link.id,
      action: 'document.viewed',
      detail: { path: ['documentId'], equals: body.documentId },
      ...(signedIn ? { at: { gte: signedIn.at } } : {}),
    },
  })
  if (!viewed) {
    throw new EsignError(
      409,
      'DOCUMENT_NOT_VIEWED',
      'Open the document before agreeing, so we know you can view it.',
    )
  }
  const disclosure = disclosureFor(await companyName(db, link.tenantId))
  const consent = await db.esignConsent.create({
    data: {
      tenantId: link.tenantId,
      linkId: link.id,
      disclosureVersion: disclosure.version,
      textSha256: disclosure.textSha256,
      contactName: link.contactName,
      contactEmail: link.contactEmail,
      contactPhone: link.contactPhone,
      viewedDocumentId: body.documentId,
      ip: meta.ip,
      userAgent: meta.userAgent,
    },
  })
  await audit(db, link.id, 'consent.accepted', meta, {
    consentId: consent.id,
    version: disclosure.version,
    textSha256: disclosure.textSha256,
  })
  return consent
}

// ── Sign ─────────────────────────────────────────────────────────────────────

const fmt = (d: Date) => d.toISOString().replace('T', ' ').slice(0, 19)

/**
 * Signs a task: validates the values against the stored fields, claims the
 * signing (one per task), stamps a copy in the renderer, stores it under
 * Object Lock and completes the task. See E6-E10.
 */
export async function signTask(
  db: PrismaClient,
  link: PortalLink,
  taskId: string,
  input: { adoption: Adoption; values: SubmittedValues },
  meta: RequestMeta,
  gen: DocumentGenerationDeps = documentGenerationDeps(),
  deps: EsignDeps = esignDeps(),
) {
  const { task, doc } = await esignTaskFor(db, link, taskId)
  const now = deps.now()

  const prior = await db.signingRecord.findFirst({
    where: { taskId: task.id, tenantId: link.tenantId },
  })
  if (prior?.status === 'signed') {
    throw new EsignError(409, 'ALREADY_SIGNED', 'This document is already signed.', {
      signingRecordId: prior.id,
    })
  }
  if (prior?.s3VersionId) {
    // The signed copy was stored but the finish didn't commit: finish it now.
    return finish(db, link, prior.id, meta)
  }
  if (prior && now.getTime() - prior.claimedAt.getTime() < STALE_CLAIM_MS) {
    throw new EsignError(
      409,
      'SIGNING_IN_PROGRESS',
      'This document is being signed. Try again in a moment.',
    )
  }
  if (task.status !== 'open') throw new EsignError(409, 'TASK_CLOSED', 'This task is closed.')

  const consent = await currentConsent(db, link)
  if (!consent) {
    throw new EsignError(409, 'CONSENT_REQUIRED', 'Agree to use electronic records first.')
  }
  bolGuards(doc, now)

  const allFields = fieldsOf(doc)
  const signedDate = utcDate(now)
  const built = buildPlacements(allFields, input.values, signedDate)
  if (!built.ok) {
    throw new EsignError(422, 'VALUES_INVALID', 'Some fields need attention.', {
      issues: built.issues satisfies ValueIssue[],
    })
  }

  // Claim. A stale crashed claim (nothing stored) is cleared first.
  if (prior) await db.signingRecord.deleteMany({ where: { id: prior.id, s3VersionId: null } })
  const dest = link.channel === 'sms' && link.contactPhone ? 'sms' : 'email'
  const verifiedTo = dest === 'sms' ? link.contactPhone! : link.contactEmail
  const recordId = randomUUID()
  const adoptionRecord =
    input.adoption.method === 'typed'
      ? { adoptedName: input.adoption.name, strokesSha256: null }
      : { adoptedName: null, strokesSha256: sha256Hex(canonicalJson(input.adoption.strokes)) }
  try {
    await db.signingRecord.create({
      data: {
        id: recordId,
        tenantId: link.tenantId,
        taskId: task.id,
        generatedDocumentId: doc.id,
        consentId: consent.id,
        linkId: link.id,
        orderRef: link.orderRef,
        signerName: link.contactName,
        verifiedChannel: dest,
        verifiedTo,
        adoptionMethod: input.adoption.method,
        ...adoptionRecord,
        values: built.stamped,
        signers: ['shipper'],
        auditTrail: [],
        originalSha256: doc.pdfSha256,
      },
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new EsignError(
        409,
        'SIGNING_IN_PROGRESS',
        'This document is being signed. Try again in a moment.',
      )
    }
    throw err
  }
  const release = () => db.signingRecord.deleteMany({ where: { id: recordId, s3VersionId: null } })

  try {
    const original = await gen.getPdf(doc.s3Key, doc.s3VersionId)
    if (sha256Hex(original) !== doc.pdfSha256) {
      logger.error('generated document failed its hash check before signing', {
        documentId: doc.id,
      })
      throw new EsignError(500, 'INTEGRITY_FAILED', 'This document could not be verified')
    }

    // Audit trail as of signing (oldest first; the newest 200), plus this event.
    const recent = await db.portalAudit.findMany({
      where: { linkId: link.id },
      orderBy: { at: 'desc' },
      take: STAMP_LIMITS.maxAuditEvents - 1,
    })
    const events = [
      ...recent.reverse().map((a) => ({
        at: fmt(a.at),
        action: a.action,
        ip: a.ip,
        userAgent: a.userAgent?.slice(0, 512) ?? null,
      })),
      {
        at: fmt(now),
        action: 'document.signed',
        ip: meta.ip,
        userAgent: meta.userAgent?.slice(0, 512) ?? null,
      },
    ]
    const certificate: CertificateData = {
      company: (await companyName(db, link.tenantId)).slice(0, 200),
      documentTitle: titleOf(doc.kind),
      documentId: doc.id,
      signingRecordId: recordId,
      originalSha256: doc.pdfSha256,
      ...(nameMismatch(doc.shipperName, link.contactName)
        ? { printedName: doc.shipperName!.slice(0, 200) }
        : {}),
      signer: {
        name: link.contactName.slice(0, 200),
        verifiedBy: dest,
        verifiedTo: dest === 'sms' ? phoneHint(verifiedTo) : emailHint(verifiedTo),
      },
      consent: {
        version: consent.disclosureVersion,
        textSha256: consent.textSha256,
        acceptedAt: `${fmt(consent.acceptedAt)} UTC`,
      },
      adoptionMethod: input.adoption.method,
      signedAt: `${fmt(now)} UTC`,
      signers: ['shipper'],
      notCompleted: fieldsNotCompleted(allFields).slice(0, 100),
      events,
    }

    let stamped
    try {
      stamped = await deps.stamp({
        stamp: {
          pdfBase64: original.toString('base64'),
          pdfSha256: doc.pdfSha256,
          placements: built.placements,
          adoption: input.adoption,
          certificate,
          creationTimestamp: Math.floor(now.getTime() / 1000),
        },
      })
    } catch (err) {
      if (err instanceof RendererUnavailableError) {
        throw new EsignError(
          503,
          'RENDERER_UNAVAILABLE',
          'Signing is temporarily unavailable. Try again.',
        )
      }
      throw err
    }
    if (!stamped.ok) {
      logger.error('stamp failed', {
        documentId: doc.id,
        code: stamped.code,
        message: stamped.message,
      })
      throw new EsignError(500, 'STAMP_FAILED', 'The signed copy could not be made.', {
        stampCode: stamped.code,
      })
    }
    const signedBytes = Buffer.from(stamped.pdfBase64, 'base64')
    const signedSha256 = sha256Hex(signedBytes)
    if (signedSha256 !== stamped.sha256) {
      throw new EsignError(500, 'INTEGRITY_FAILED', 'The signed copy could not be verified')
    }

    const retainUntil = new Date(now.getTime() + SIGNED_RETENTION_DAYS * DAY_MS)
    const key = signedRecordKey(link.tenantId, recordId)
    let stored: { versionId: string }
    try {
      stored = await deps.putSigned(key, signedBytes, signedSha256, retainUntil)
    } catch (err) {
      if (err instanceof SignedBucketUnavailableError) {
        throw new EsignError(503, 'SIGNING_UNAVAILABLE', 'Signing is not available right now.')
      }
      throw err
    }
    // From here the locked object exists: record it at once, so a crash before
    // the finish is completed by the next attempt instead of storing again.
    await db.signingRecord.update({
      where: { id: recordId },
      data: {
        signedSha256,
        s3Key: key,
        s3VersionId: stored.versionId,
        pageCount: stamped.pageCount,
        sizeBytes: signedBytes.length,
        retainUntil,
        auditTrail: events,
        // The time printed on the certificate and stamped as the date; the
        // finish (possibly a later retry) reuses it.
        signedAt: now,
      },
    })
  } catch (err) {
    await release()
    throw err
  }
  return finish(db, link, recordId, meta)
}

/** Completes a stored signing: record signed, task completed, audit, event. */
async function finish(db: PrismaClient, link: PortalLink, recordId: string, meta: RequestMeta) {
  return db.$transaction(async (tx) => {
    const record = await tx.signingRecord.findFirstOrThrow({
      where: { id: recordId, tenantId: link.tenantId },
      include: { generatedDocument: { select: { kind: true } } },
    })
    const signedAt = record.signedAt ?? new Date() // always set after the put
    const { count } = await tx.signingRecord.updateMany({
      where: { id: recordId, status: 'signing' },
      data: { status: 'signed', signedAt },
    })
    if (count === 1) {
      await tx.portalTask.updateMany({
        where: { id: record.taskId, tenantId: link.tenantId, status: 'open' },
        data: { status: 'completed', completedAt: signedAt },
      })
      await audit(tx, link.id, 'document.signed', meta, {
        taskId: record.taskId,
        documentId: record.generatedDocumentId,
        signingRecordId: record.id,
        signedSha256: record.signedSha256,
      })
      await emitDomainEvent(tx, {
        tenantId: link.tenantId,
        eventType: 'document.signed',
        payload: {
          signingRecordId: record.id,
          documentId: record.generatedDocumentId,
          taskId: record.taskId,
          orderRef: record.orderRef,
          kind: record.generatedDocument.kind,
          originalSha256: record.originalSha256,
          signedSha256: record.signedSha256,
          signers: record.signers,
        },
      })
    }
    return {
      signingRecordId: record.id,
      signedAt: signedAt.toISOString(),
      signedSha256: record.signedSha256,
    }
  })
}

// ── Reads of the signed copy ─────────────────────────────────────────────────

async function signedUrl(
  record: {
    id: string
    s3Key: string | null
    s3VersionId: string | null
    signedSha256: string | null
  },
  kind: string,
  deps: EsignDeps,
): Promise<string> {
  if (!record.s3Key || !record.s3VersionId || !record.signedSha256) {
    throw new EsignError(404, 'NOT_SIGNED', 'Not signed yet')
  }
  const bytes = await deps.getSigned(record.s3Key, record.s3VersionId)
  if (sha256Hex(bytes) !== record.signedSha256) {
    logger.error('signed record failed its hash check', { signingRecordId: record.id })
    throw new EsignError(500, 'INTEGRITY_FAILED', 'The signed copy could not be verified')
  }
  return deps.presignSigned(record.s3Key, record.s3VersionId, `${kind}-signed.pdf`)
}

/** The customer's own signed copy (portal). */
export async function portalSignedCopy(
  db: PrismaClient,
  link: PortalLink,
  taskId: string,
  deps: EsignDeps = esignDeps(),
) {
  const { task, doc } = await esignTaskFor(db, link, taskId)
  const record = await db.signingRecord.findFirst({
    where: { taskId: task.id, tenantId: link.tenantId, status: 'signed' },
  })
  if (!record) throw new EsignError(404, 'NOT_SIGNED', 'Not signed yet')
  return { url: await signedUrl(record, doc.kind, deps), signedSha256: record.signedSha256 }
}

/** A signing record and a URL to its signed copy (m2m). */
export async function readSigningRecord(
  db: PrismaClient,
  tenantId: string,
  id: string,
  deps: EsignDeps = esignDeps(),
) {
  const record = await db.signingRecord.findFirst({
    where: { id, tenantId, status: 'signed' },
    include: { generatedDocument: { select: { kind: true } }, consent: true },
  })
  if (!record) throw new EsignError(404, 'NOT_FOUND', 'No signed record with this id')
  const url = await signedUrl(record, record.generatedDocument.kind, deps)
  return { record, url }
}
