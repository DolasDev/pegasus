// ---------------------------------------------------------------------------
// Quotes handler — create quote, add line items, finalize, retrieve
// ---------------------------------------------------------------------------

import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { z } from 'zod'
import type { PrismaClient } from '@prisma/client'
import { canFinalizeQuote } from '@pegasus/domain'
import type { AppEnv } from '../types'
import { requirePermission } from '../middleware/rbac'
import { Actions } from '../authz/actions'
import { emitDomainEvent } from '../lib/domain-events'
import {
  createQuote,
  findQuoteById,
  listQuotes,
  countQuotes,
  addLineItem,
  finalizeQuote,
  acceptQuote,
} from '../repositories'

const LineItemSchema = z.object({
  description: z.string().min(1),
  quantity: z.number().int().positive(),
  unitPrice: z.number().positive(),
  currency: z.string().min(1).optional(),
})

const CreateQuoteBody = z.object({
  moveId: z.string().min(1),
  priceAmount: z.number().positive(),
  priceCurrency: z.string().min(1).optional(),
  validUntil: z.string().datetime(),
  rateTableId: z.string().min(1).optional(),
  lineItems: z.array(LineItemSchema).optional().default([]),
})

const AddLineItemBody = z.object({
  description: z.string().min(1),
  quantity: z.number().int().positive(),
  unitPrice: z.number().positive(),
  currency: z.string().min(1).optional(),
})

export const quotesHandler = new Hono<AppEnv>()

quotesHandler.post(
  '/',
  requirePermission(Actions.CreateQuote),
  validator('json', (value, c) => {
    const r = CreateQuoteBody.safeParse(value)
    if (!r.success) return c.json({ error: r.error.message, code: 'VALIDATION_ERROR' }, 400)
    return r.data
  }),
  async (c) => {
    const db = c.get('db')
    const tenantId = c.get('tenantId')
    const body = c.req.valid('json')
    const data = await createQuote(db, tenantId, {
      moveId: body.moveId,
      priceAmount: body.priceAmount,
      validUntil: new Date(body.validUntil),
      lineItems: body.lineItems.map((li) => ({
        description: li.description,
        quantity: li.quantity,
        unitPrice: li.unitPrice,
        ...(li.currency !== undefined ? { currency: li.currency } : {}),
      })),
      ...(body.priceCurrency !== undefined ? { priceCurrency: body.priceCurrency } : {}),
      ...(body.rateTableId !== undefined ? { rateTableId: body.rateTableId } : {}),
    })
    return c.json({ data }, 201)
  },
)

quotesHandler.get('/', requirePermission(Actions.ReadQuote), async (c) => {
  const db = c.get('db')
  const limit = Math.min(Number(c.req.query('limit') ?? '50'), 100)
  const offset = Number(c.req.query('offset') ?? '0')
  const [data, total] = await Promise.all([listQuotes(db, { limit, offset }), countQuotes(db)])
  return c.json({ data, meta: { total, count: data.length, limit, offset } })
})

quotesHandler.get('/:id', requirePermission(Actions.ReadQuote), async (c) => {
  const db = c.get('db')
  const id = c.req.param('id') ?? ''
  const data = await findQuoteById(db, id)
  if (!data) return c.json({ error: 'Quote not found', code: 'NOT_FOUND' }, 404)
  return c.json({ data })
})

quotesHandler.post(
  '/:id/line-items',
  requirePermission(Actions.UpdateQuote),
  validator('json', (value, c) => {
    const r = AddLineItemBody.safeParse(value)
    if (!r.success) return c.json({ error: r.error.message, code: 'VALIDATION_ERROR' }, 400)
    return r.data
  }),
  async (c) => {
    const db = c.get('db')
    const id = c.req.param('id') ?? ''
    const body = c.req.valid('json')
    const quote = await findQuoteById(db, id)
    if (!quote) return c.json({ error: 'Quote not found', code: 'NOT_FOUND' }, 404)
    if (quote.status !== 'DRAFT') {
      return c.json(
        { error: 'Line items can only be added to DRAFT quotes', code: 'INVALID_STATE' },
        422,
      )
    }
    const data = await addLineItem(db, id, {
      description: body.description,
      quantity: body.quantity,
      unitPrice: body.unitPrice,
      ...(body.currency !== undefined ? { currency: body.currency } : {}),
    })
    return c.json({ data }, 201)
  },
)

quotesHandler.post('/:id/finalize', requirePermission(Actions.UpdateQuote), async (c) => {
  const db = c.get('db')
  const id = c.req.param('id') ?? ''
  const quote = await findQuoteById(db, id)
  if (!quote) return c.json({ error: 'Quote not found', code: 'NOT_FOUND' }, 404)
  if (quote.status !== 'DRAFT') {
    return c.json({ error: 'Only DRAFT quotes can be finalized', code: 'INVALID_STATE' }, 422)
  }
  if (!canFinalizeQuote(quote)) {
    return c.json(
      {
        error: 'Quote must have at least one line item before finalizing',
        code: 'INVALID_STATE',
      },
      422,
    )
  }
  const data = await finalizeQuote(db, id)
  return c.json({ data })
})

quotesHandler.post('/:id/accept', requirePermission(Actions.UpdateQuote), async (c) => {
  const db = c.get('db')
  const tenantId = c.get('tenantId')
  const id = c.req.param('id') ?? ''
  const quote = await findQuoteById(db, id)
  if (!quote) return c.json({ error: 'Quote not found', code: 'NOT_FOUND' }, 404)
  if (quote.status !== 'SENT') {
    return c.json({ error: 'Only SENT quotes can be accepted', code: 'INVALID_STATE' }, 422)
  }
  // The status write and the outbox row commit atomically — the trigger
  // dispatcher must never see a quote.accepted event without the ACCEPTED row.
  // acceptQuote is a compare-and-set on status: SENT; null means a concurrent
  // request changed the status between the precheck and the update, so no
  // event is emitted and the request is rejected like the precheck would have.
  const data = await db.$transaction(async (tx) => {
    const accepted = await acceptQuote(tx as PrismaClient, id)
    if (!accepted) return null
    await emitDomainEvent(tx, {
      tenantId,
      eventType: 'quote.accepted',
      payload: { quoteId: id, moveId: quote.moveId },
    })
    return accepted
  })
  if (!data) {
    return c.json({ error: 'Only SENT quotes can be accepted', code: 'INVALID_STATE' }, 422)
  }
  return c.json({ data })
})
