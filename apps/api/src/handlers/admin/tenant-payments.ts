// ---------------------------------------------------------------------------
// Admin tenant payments handler — /api/admin/tenants/:tenantId/payment-account
//
// A platform admin's view of a tenant's Stripe connected account, and the only
// place Pegasus's platform fee is set (online-payments plan D9; Phase 1b).
//
//   GET /payment-account      { configured, account } — account is null until
//                             the tenant starts Stripe onboarding
//   PUT /payment-account/fee  { feeBps, feeFlatCents } → the updated account
//
// The fee lives on the tenant's TenantPaymentAccount row, so it can only be set
// once the tenant has started onboarding (404 PAYMENT_ACCOUNT_NOT_FOUND before).
// Until then, and by default, it is 0 + 0.
//
// Auth: adminAuthMiddleware on the parent router. DB: the root client; every
// query names tenantId explicitly. Gated by PAYMENTS_ENABLED: GET reports
// `configured: false`, the PUT answers 404.
// ---------------------------------------------------------------------------

import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { DomainError, paymentAccountStatus, validatePlatformFee } from '@pegasus/domain'
import type { AdminEnv } from '../../types'
import { db } from '../../db'
import { writeAuditLog } from './audit'
import { paymentsEnabled } from '../../lib/stripe/config'
import {
  setPlatformFee,
  type PaymentAccountRow,
} from '../../repositories/payment-account.repository'

export const adminTenantPaymentsRouter = new Hono<AdminEnv>()

function toDto(row: PaymentAccountRow) {
  return {
    status: paymentAccountStatus(row),
    stripeAccountId: row.stripeAccountId,
    livemode: row.livemode,
    chargesEnabled: row.chargesEnabled,
    payoutsEnabled: row.payoutsEnabled,
    detailsSubmitted: row.detailsSubmitted,
    requirementsDue: Array.isArray(row.requirementsDue) ? row.requirementsDue : [],
    disabledReason: row.disabledReason,
    feeBps: row.feeBps,
    feeFlatCents: row.feeFlatCents,
    stripeSyncedAt: row.stripeSyncedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function snapshot(row: PaymentAccountRow): Prisma.InputJsonValue {
  return toDto(row)
}

async function tenantExists(tenantId: string): Promise<boolean> {
  return (await db.tenant.count({ where: { id: tenantId } })) > 0
}

adminTenantPaymentsRouter.get('/', async (c) => {
  const tenantId = c.req.param('tenantId') ?? ''
  if (!(await tenantExists(tenantId))) {
    return c.json({ error: 'Tenant not found', code: 'NOT_FOUND' }, 404)
  }
  const configured = paymentsEnabled()
  const row = configured ? await db.tenantPaymentAccount.findUnique({ where: { tenantId } }) : null
  return c.json({ data: { configured, account: row ? toDto(row) : null } })
})

const FeeBody = z.object({ feeBps: z.number(), feeFlatCents: z.number() }).strict()

adminTenantPaymentsRouter.put(
  '/fee',
  async (c, next) => {
    if (!paymentsEnabled()) return c.json({ error: 'Not found', code: 'NOT_FOUND' }, 404)
    await next()
  },
  validator('json', (value, c) => {
    const r = FeeBody.safeParse(value)
    if (!r.success) return c.json({ error: r.error.message, code: 'VALIDATION_ERROR' }, 400)
    return r.data
  }),
  async (c) => {
    const tenantId = c.req.param('tenantId') ?? ''
    const fee = c.req.valid('json')
    try {
      validatePlatformFee(fee)
    } catch (err) {
      if (err instanceof DomainError) return c.json({ error: err.message, code: err.code }, 400)
      throw err
    }

    const result = await db.$transaction(async (tx) => {
      const changed = await setPlatformFee(tx, tenantId, fee)
      if (!changed) return null
      await writeAuditLog(
        tx,
        c.get('adminSub'),
        c.get('adminEmail'),
        'SET_PLATFORM_FEE',
        'TENANT',
        tenantId,
        snapshot(changed.before),
        snapshot(changed.after),
        c.req.header('x-forwarded-for') ?? c.req.header('x-real-ip'),
        c.req.header('user-agent'),
      )
      return changed.after
    })

    if (!result) {
      return c.json(
        {
          error: 'This tenant has not started online-payments setup yet',
          code: 'PAYMENT_ACCOUNT_NOT_FOUND',
        },
        404,
      )
    }
    return c.json({ data: toDto(result) })
  },
)
