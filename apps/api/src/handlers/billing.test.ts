// ---------------------------------------------------------------------------
// Unit tests for the billing handler
//
// All database calls are isolated via vi.mock('../repositories').
// calculateInvoiceBalance is overridden from the partial domain mock so
// the spread into the response shape is predictable.
// No database connection required.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import { DomainError } from '@pegasus/domain'
import type { AppEnv } from '../types'
import { registerTestErrorHandler } from '../test-helpers'
import { billingHandler } from './billing'

vi.mock('../repositories', () => ({
  findMoveById: vi.fn(),
  findAcceptedQuoteByMoveId: vi.fn(),
  findInvoiceByMoveId: vi.fn(),
  findInvoiceById: vi.fn(),
  listInvoices: vi.fn(),
  countInvoices: vi.fn(),
  createInvoice: vi.fn(),
  recordPayment: vi.fn(),
}))

vi.mock('../lib/domain-events', () => ({
  emitDomainEvent: vi.fn(),
}))

import type * as Domain from '@pegasus/domain'

vi.mock('@pegasus/domain', async (importOriginal) => {
  const actual = await importOriginal<typeof Domain>()
  return { ...actual, calculateInvoiceBalance: vi.fn() }
})

import {
  findMoveById,
  findAcceptedQuoteByMoveId,
  findInvoiceByMoveId,
  findInvoiceById,
  listInvoices,
  countInvoices,
  createInvoice,
  recordPayment,
} from '../repositories'
import { calculateInvoiceBalance } from '@pegasus/domain'
import { emitDomainEvent } from '../lib/domain-events'
import { checkEventPayload } from '../lib/event-catalog'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type JsonBody = Record<string, unknown>

async function json(res: Response): Promise<JsonBody> {
  return res.json() as Promise<JsonBody>
}

function post(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

function buildApp() {
  const app = new Hono<AppEnv>()
  registerTestErrorHandler(app)
  app.use('*', async (c, next) => {
    c.set('tenantId', 'test-tenant-id')
    c.set('principal', { sub: 'test-sub', tenantId: 'test-tenant-id', roleNames: ['tenant_admin'] })
    // `$transaction` runs the callback with `tx === fakeDb` itself, so mocked
    // repository functions resolve identically inside the transaction wrapper.
    const fakeDb = {} as Record<string, unknown>
    fakeDb['$transaction'] = vi.fn((cb: (tx: unknown) => unknown) => cb(fakeDb))
    c.set('db', fakeDb as unknown as PrismaClient)
    await next()
  })
  app.route('/', billingHandler)
  return app
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const mockBalance = { amount: 1000, currency: 'USD' }

const mockMove = { id: 'move-1', tenantId: 'test-tenant-id', status: 'COMPLETED' }

const mockAcceptedQuote = {
  id: 'quote-1',
  moveId: 'move-1',
  status: 'ACCEPTED',
  price: { amount: 1000, currency: 'USD' },
}

const mockInvoice = {
  id: 'inv-1',
  moveId: 'move-1',
  tenantId: 'test-tenant-id',
  status: 'ISSUED',
  total: { amount: 1000, currency: 'USD' },
  payments: [],
  createdAt: new Date(),
  updatedAt: new Date(),
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('billing handler', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(calculateInvoiceBalance).mockReturnValue(mockBalance as never)
  })

  // ── POST / (generate invoice) ─────────────────────────────────────────────

  describe('POST /', () => {
    it('returns 404 NOT_FOUND when move does not exist', async () => {
      vi.mocked(findMoveById).mockResolvedValue(null)
      const res = await buildApp().request('/', post({ moveId: 'move-1' }))
      expect(res.status).toBe(404)
      expect((await json(res)).code).toBe('NOT_FOUND')
    })

    it('returns 409 CONFLICT when invoice already exists for the move', async () => {
      vi.mocked(findMoveById).mockResolvedValue(mockMove as never)
      vi.mocked(findInvoiceByMoveId).mockResolvedValue(mockInvoice as never)
      const res = await buildApp().request('/', post({ moveId: 'move-1' }))
      expect(res.status).toBe(409)
      expect((await json(res)).code).toBe('CONFLICT')
    })

    it('returns 422 PRECONDITION_FAILED when no accepted quote found', async () => {
      vi.mocked(findMoveById).mockResolvedValue(mockMove as never)
      vi.mocked(findInvoiceByMoveId).mockResolvedValue(null)
      vi.mocked(findAcceptedQuoteByMoveId).mockResolvedValue(null)
      const res = await buildApp().request('/', post({ moveId: 'move-1' }))
      expect(res.status).toBe(422)
      expect((await json(res)).code).toBe('PRECONDITION_FAILED')
    })

    it('returns 422 with DomainError code when repository throws DomainError', async () => {
      vi.mocked(findMoveById).mockResolvedValue(mockMove as never)
      vi.mocked(findInvoiceByMoveId).mockResolvedValue(null)
      vi.mocked(findAcceptedQuoteByMoveId).mockResolvedValue(mockAcceptedQuote as never)
      vi.mocked(createInvoice).mockRejectedValue(
        new DomainError('Invoice total mismatch', 'TOTAL_MISMATCH'),
      )
      const res = await buildApp().request('/', post({ moveId: 'move-1' }))
      expect(res.status).toBe(422)
      const body = await json(res)
      expect(body.code).toBe('TOTAL_MISMATCH')
      expect(body.error).toBe('Invoice total mismatch')
    })

    it('returns 201 with invoice and balance on success', async () => {
      vi.mocked(findMoveById).mockResolvedValue(mockMove as never)
      vi.mocked(findInvoiceByMoveId).mockResolvedValue(null)
      vi.mocked(findAcceptedQuoteByMoveId).mockResolvedValue(mockAcceptedQuote as never)
      vi.mocked(createInvoice).mockResolvedValue(mockInvoice as never)
      const res = await buildApp().request('/', post({ moveId: 'move-1' }))
      expect(res.status).toBe(201)
      const body = await json(res)
      const data = body.data as JsonBody
      expect(data['id']).toBe('inv-1')
      expect(data['balance']).toEqual(mockBalance)
    })
  })

  // ── GET / ─────────────────────────────────────────────────────────────────

  describe('GET /', () => {
    it('returns 200 with invoice list and meta.total', async () => {
      vi.mocked(listInvoices).mockResolvedValue([mockInvoice] as never)
      vi.mocked(countInvoices).mockResolvedValue(8 as never)
      const res = await buildApp().request('/')
      expect(res.status).toBe(200)
      const body = await json(res)
      expect((body.data as unknown[]).length).toBe(1)
      const meta = body.meta as { total: number; count: number; limit: number; offset: number }
      expect(meta.total).toBe(8)
      expect(meta.count).toBe(1)
    })
  })

  // ── GET /:id ──────────────────────────────────────────────────────────────

  describe('GET /:id', () => {
    it('returns 200 with invoice and balance', async () => {
      vi.mocked(findInvoiceById).mockResolvedValue(mockInvoice as never)
      const res = await buildApp().request('/inv-1')
      expect(res.status).toBe(200)
      const body = await json(res)
      const data = body.data as JsonBody
      expect(data['balance']).toEqual(mockBalance)
    })

    it('returns 404 NOT_FOUND when invoice does not exist', async () => {
      vi.mocked(findInvoiceById).mockResolvedValue(null)
      const res = await buildApp().request('/inv-1')
      expect(res.status).toBe(404)
      expect((await json(res)).code).toBe('NOT_FOUND')
    })
  })

  // ── POST /:id/payments ────────────────────────────────────────────────────

  describe('POST /:id/payments', () => {
    const validPayment = { amount: 500, method: 'CARD' }
    const mockUpdatedInvoice = {
      ...mockInvoice,
      payments: [
        {
          id: 'pay-1',
          amount: { amount: 500, currency: 'USD' },
          method: 'CARD',
          paidAt: new Date(),
        },
      ],
    }

    it('returns 201 with updated invoice and balance', async () => {
      vi.mocked(findInvoiceById).mockResolvedValue(mockInvoice as never)
      vi.mocked(recordPayment).mockResolvedValue(mockUpdatedInvoice as never)
      const res = await buildApp().request('/inv-1/payments', post(validPayment))
      expect(res.status).toBe(201)
      const body = await json(res)
      expect((body.data as JsonBody)['balance']).toEqual(mockBalance)
    })

    it('returns 404 NOT_FOUND when invoice does not exist', async () => {
      vi.mocked(findInvoiceById).mockResolvedValue(null)
      const res = await buildApp().request('/inv-1/payments', post(validPayment))
      expect(res.status).toBe(404)
      expect((await json(res)).code).toBe('NOT_FOUND')
      expect(emitDomainEvent).not.toHaveBeenCalled()
    })

    it('returns 400 VALIDATION_ERROR when method is invalid', async () => {
      const res = await buildApp().request(
        '/inv-1/payments',
        post({ amount: 500, method: 'CRYPTO' }),
      )
      expect(res.status).toBe(400)
      expect((await json(res)).code).toBe('VALIDATION_ERROR')
    })

    // The handler computes balances in order: before the payment (from the
    // pre-fetched invoice), after the payment (from recordPayment's refetch),
    // then once more for the response body. mockReturnValueOnce chains model
    // that sequence; the beforeEach mockReturnValue covers the response call.

    it('does not emit invoice.paid for a partial payment (balance stays > 0)', async () => {
      vi.mocked(findInvoiceById).mockResolvedValue(mockInvoice as never)
      vi.mocked(recordPayment).mockResolvedValue(mockUpdatedInvoice as never)
      vi.mocked(calculateInvoiceBalance)
        .mockReturnValueOnce({ amount: 1000, currency: 'USD' } as never) // before
        .mockReturnValueOnce({ amount: 500, currency: 'USD' } as never) // after
      const res = await buildApp().request('/inv-1/payments', post(validPayment))
      expect(res.status).toBe(201)
      expect(emitDomainEvent).not.toHaveBeenCalled()
    })

    it('emits invoice.paid when the payment crosses the boundary to fully paid', async () => {
      vi.mocked(findInvoiceById).mockResolvedValue(mockInvoice as never)
      vi.mocked(recordPayment).mockResolvedValue(mockUpdatedInvoice as never)
      vi.mocked(calculateInvoiceBalance)
        .mockReturnValueOnce({ amount: 500, currency: 'USD' } as never) // before
        .mockReturnValueOnce({ amount: 0, currency: 'USD' } as never) // after
      const res = await buildApp().request('/inv-1/payments', post(validPayment))
      expect(res.status).toBe(201)
      expect(emitDomainEvent).toHaveBeenCalledTimes(1)
      expect(emitDomainEvent).toHaveBeenCalledWith(expect.anything(), {
        tenantId: 'test-tenant-id',
        eventType: 'invoice.paid',
        payload: {
          invoiceId: 'inv-1',
          moveId: 'move-1',
          totalAmount: 1000,
          totalCurrency: 'USD',
        },
      })
      expect(
        checkEventPayload('invoice.paid', vi.mocked(emitDomainEvent).mock.calls[0]![1].payload),
      ).toEqual({
        ok: true,
      })
    })

    it('does not emit invoice.paid for a payment on an already-paid invoice', async () => {
      vi.mocked(findInvoiceById).mockResolvedValue(mockInvoice as never)
      vi.mocked(recordPayment).mockResolvedValue(mockUpdatedInvoice as never)
      vi.mocked(calculateInvoiceBalance)
        .mockReturnValueOnce({ amount: 0, currency: 'USD' } as never) // before
        .mockReturnValueOnce({ amount: 0, currency: 'USD' } as never) // after
      const res = await buildApp().request('/inv-1/payments', post(validPayment))
      expect(res.status).toBe(201)
      expect(emitDomainEvent).not.toHaveBeenCalled()
    })

    it('does not emit when the payment write fails', async () => {
      vi.mocked(findInvoiceById).mockResolvedValue(mockInvoice as never)
      vi.mocked(recordPayment).mockRejectedValue(new Error('db error'))
      const res = await buildApp().request('/inv-1/payments', post(validPayment))
      expect(res.status).toBe(500)
      expect(emitDomainEvent).not.toHaveBeenCalled()
    })
  })
})
