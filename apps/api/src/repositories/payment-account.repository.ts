// ---------------------------------------------------------------------------
// Online payments — TenantPaymentAccount + the StripeEvent idempotency ledger.
//
// Tenant routes pass the tenant-scoped client (TenantPaymentAccount is in
// TENANT_SCOPED_MODELS). The Stripe webhook is pre-tenant and passes the base
// client: it finds the row by the Stripe-signed `account` id, never by a tenant
// id from the payload.
// ---------------------------------------------------------------------------

import { Prisma, type PrismaClient } from '@prisma/client'
import type { StripeAccountSnapshot } from '../lib/stripe/client'

export type PaymentAccountRow = Prisma.TenantPaymentAccountGetPayload<object>

export function findPaymentAccount(
  db: PrismaClient,
  tenantId: string,
): Promise<PaymentAccountRow | null> {
  return db.tenantPaymentAccount.findFirst({ where: { tenantId } })
}

export function findPaymentAccountByStripeId(
  db: PrismaClient,
  stripeAccountId: string,
): Promise<PaymentAccountRow | null> {
  return db.tenantPaymentAccount.findUnique({ where: { stripeAccountId } })
}

function snapshotFields(s: StripeAccountSnapshot, now: Date) {
  return {
    chargesEnabled: s.chargesEnabled,
    payoutsEnabled: s.payoutsEnabled,
    detailsSubmitted: s.detailsSubmitted,
    requirementsDue: s.requirementsDue,
    disabledReason: s.disabledReason,
    stripeSyncedAt: now,
  }
}

/**
 * Records a newly created connected account. Two concurrent first calls both
 * reach Stripe with the same idempotency key (so the same `acct_`); the loser
 * of the `tenantId` unique race returns the winner's row.
 */
export async function createPaymentAccount(
  db: PrismaClient,
  input: { tenantId: string; snapshot: StripeAccountSnapshot; livemode: boolean },
): Promise<PaymentAccountRow> {
  try {
    return await db.tenantPaymentAccount.create({
      data: {
        tenantId: input.tenantId,
        stripeAccountId: input.snapshot.id,
        livemode: input.livemode,
        ...snapshotFields(input.snapshot, new Date()),
      },
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const existing = await findPaymentAccount(db, input.tenantId)
      if (existing) return existing
    }
    throw err
  }
}

/** Overwrites the cached Stripe flags with a fresh read from Stripe. */
export function applyAccountSnapshot(
  db: PrismaClient,
  stripeAccountId: string,
  snapshot: StripeAccountSnapshot,
): Promise<PaymentAccountRow> {
  return db.tenantPaymentAccount.update({
    where: { stripeAccountId },
    data: snapshotFields(snapshot, new Date()),
  })
}

// ---------------------------------------------------------------------------
// StripeEvent ledger
// ---------------------------------------------------------------------------

/**
 * Records a delivery and says whether to handle it. A redelivery of an event
 * whose earlier handling FAILED (processedAt still null) is handled again, so
 * dedupe never swallows Stripe's retry.
 */
export async function beginStripeEvent(
  db: PrismaClient,
  evt: { id: string; type: string; account: string | null; livemode: boolean },
): Promise<'handle' | 'already_processed'> {
  const row = await db.stripeEvent.upsert({
    where: { id: evt.id },
    create: { ...evt, attempts: 1 },
    update: { attempts: { increment: 1 } },
  })
  return row.processedAt ? 'already_processed' : 'handle'
}

export async function finishStripeEvent(db: PrismaClient, id: string): Promise<void> {
  await db.stripeEvent.update({ where: { id }, data: { processedAt: new Date(), error: null } })
}

export async function failStripeEvent(db: PrismaClient, id: string, error: string): Promise<void> {
  await db.stripeEvent.update({ where: { id }, data: { error: error.slice(0, 1000) } })
}

/**
 * Sets Pegasus's platform fee for a tenant (admin-only, plan D9). Returns the
 * before and after rows, or null when the tenant has no payment account yet.
 * The caller validates the fee and passes a transaction so the audit row
 * commits with it.
 */
export async function setPlatformFee(
  tx: Prisma.TransactionClient,
  tenantId: string,
  fee: { feeBps: number; feeFlatCents: number },
): Promise<{ before: PaymentAccountRow; after: PaymentAccountRow } | null> {
  const before = await tx.tenantPaymentAccount.findUnique({ where: { tenantId } })
  if (!before) return null
  const after = await tx.tenantPaymentAccount.update({
    where: { tenantId },
    data: { feeBps: fee.feeBps, feeFlatCents: fee.feeFlatCents },
  })
  return { before, after }
}
