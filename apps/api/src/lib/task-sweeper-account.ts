// ---------------------------------------------------------------------------
// The task-sweeper's per-tenant service account (task queue 3c-2, Steve's Q2).
//
// Lane (d) of the task sweeper reads a legacy order to evaluate task
// predicates. pegII tokens need a subject (lib/pegii-token.ts refuses
// PEGII_PRINCIPAL_UNRESOLVED), and a definition-driven task has no Workflow to
// act as, so the read is attributed to this account: one service-account
// TenantUser per tenant, created on first use.
//
// It has NO roles and NO API key. It never calls the Pegasus API, so Cedar
// never evaluates it; it exists only to be the pegII token's subject. User
// lists hide service accounts (repositories/users.ts). TenantUser is not
// auto-scoped, so every query here binds tenantId; (tenantId, email) is unique.
// ---------------------------------------------------------------------------

import { Prisma, type PrismaClient } from '@prisma/client'

export const TASK_SWEEPER_ACCOUNT_EMAIL = 'svc-task-sweeper@svc.invalid'

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'

/** The tenant's task-sweeper account id, created on first use. */
export async function ensureTaskSweeperAccount(
  db: PrismaClient,
  tenantId: string,
): Promise<string> {
  const where = { tenantId, email: TASK_SWEEPER_ACCOUNT_EMAIL }
  const existing = await db.tenantUser.findFirst({ where, select: { id: true } })
  if (existing) return existing.id
  try {
    const created = await db.tenantUser.create({
      data: {
        ...where,
        isServiceAccount: true,
        status: 'ACTIVE',
        activatedAt: new Date(),
        roleNames: [],
      },
      select: { id: true },
    })
    return created.id
  } catch (err) {
    // Two ticks raced the create: the loser uses the winner's row.
    if (!isUniqueViolation(err)) throw err
    const winner = await db.tenantUser.findFirst({ where, select: { id: true } })
    if (!winner) throw err
    return winner.id
  }
}
