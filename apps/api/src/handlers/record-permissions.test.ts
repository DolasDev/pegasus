// ---------------------------------------------------------------------------
// Who may call each quote, customer, invoice and inventory route.
//
// Every route runs as every role through the real .cedar policies (offline
// backend); only the repositories are mocked. A route that is missing from ROUTES
// fails the last test, so a new one can't ship without a permission decision.
// ---------------------------------------------------------------------------

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { PrismaClient } from '@prisma/client'
import type { AppEnv } from '../types'
import { ROLE_OPTIONS } from '../authz/role-options'
import { _clearAuthzCache } from '../lib/authz'
import { registerTestErrorHandler } from '../test-helpers'

const { repo, touched } = vi.hoisted(() => {
  const touched: string[] = []
  // Every repository call is recorded and finds nothing, so an allowed request
  // ends in a 404/422 or an empty list and a denied one leaves no trace.
  const repo = (name: string) => async () => {
    touched.push(name)
    if (name.startsWith('list')) return []
    return name.startsWith('count') ? 0 : null
  }
  return { repo, touched }
})

vi.mock('../repositories', () =>
  Object.fromEntries(
    [
      'createQuote',
      'findQuoteById',
      'listQuotes',
      'countQuotes',
      'addLineItem',
      'finalizeQuote',
      'acceptQuote',
      'createCustomer',
      'findCustomerById',
      'findCustomerByEmail',
      'listCustomers',
      'countCustomers',
      'updateCustomer',
      'deleteCustomer',
      'createContact',
      'listQuotesByCustomerId',
      'listQuotesByMoveId',
      'findMoveById',
      'findAcceptedQuoteByMoveId',
      'findInvoiceByMoveId',
      'findInvoiceById',
      'listInvoices',
      'countInvoices',
      'createInvoice',
      'recordPayment',
      'createRoom',
      'findRoomById',
      'listRoomsByMoveId',
      'countRoomsByMoveId',
      'addItem',
      'createMove',
      'listMoves',
      'countMoves',
      'updateMoveStatus',
      'assignCrewMember',
      'assignVehicle',
    ].map((name) => [name, repo(name)]),
  ),
)

import { billingHandler } from './billing'
import { customersHandler } from './customers'
import { inventoryHandler } from './inventory'
import { movesHandler } from './moves'
import { quotesHandler } from './quotes'

const ADMIN = ['tenant_admin']
const SALES = ['tenant_admin', 'sales']
const BILLING = ['tenant_admin', 'accountant']
// workflow_runtime is the automation service role; its policy holds the read actions.
const INVOICE_READERS = ['tenant_admin', 'accountant', 'viewer', 'reporting', 'workflow_runtime']
const READERS = [...INVOICE_READERS, 'sales']
// Needs ListMoves too, which workflow_runtime does not hold.
const MOVE_READERS = READERS.filter((role) => role !== 'workflow_runtime')

const contact = { firstName: 'A', lastName: 'B', email: 'a@example.com' }
const lineItem = { description: 'Packing', quantity: 1, unitPrice: 10 }

/** [method, path as registered, roles allowed, body]. */
const ROUTES: [string, string, string[], unknown?][] = [
  ['GET', '/quotes', READERS],
  ['GET', '/quotes/:id', READERS],
  [
    'POST',
    '/quotes',
    SALES,
    { moveId: 'm', priceAmount: 10, validUntil: '2027-01-01T00:00:00.000Z' },
  ],
  ['POST', '/quotes/:id/line-items', SALES, lineItem],
  ['POST', '/quotes/:id/finalize', SALES],
  ['POST', '/quotes/:id/accept', SALES],

  ['GET', '/customers', READERS],
  ['GET', '/customers/:id', READERS],
  ['GET', '/customers/:customerId/quotes', READERS],
  ['POST', '/customers', SALES, { ...contact, userId: 'u', primaryContact: contact }],
  ['PUT', '/customers/:id', SALES, { firstName: 'C' }],
  ['POST', '/customers/:id/contacts', SALES, contact],
  ['DELETE', '/customers/:id', ADMIN],

  ['GET', '/invoices', INVOICE_READERS],
  ['GET', '/invoices/:id', INVOICE_READERS],
  ['POST', '/invoices', BILLING, { moveId: 'm' }],
  ['POST', '/invoices/:id/payments', BILLING, { amount: 1, method: 'CASH' }],

  // Drivers pass this gate and are then held to their own moves (inventory.test.ts).
  ['GET', '/moves/:moveId/inventory', [...MOVE_READERS, 'driver']],
  ['POST', '/moves/:moveId/rooms', ADMIN, { name: 'Den' }],
  ['POST', '/moves/:moveId/rooms/:roomId/items', ADMIN, { name: 'Sofa' }],

  // Registered by moves.ts, but it returns quotes.
  ['GET', '/moves/:moveId/quotes', READERS],
]

const guarded = new Hono<AppEnv>()
  .route('/quotes', quotesHandler)
  .route('/customers', customersHandler)
  .route('/invoices', billingHandler)
  .route('/moves', inventoryHandler)

function call(roleNames: string[], method: string, path: string, body?: unknown) {
  const app = new Hono<AppEnv>()
  registerTestErrorHandler(app)
  app.use('*', async (c, next) => {
    c.set('tenantId', 'test-tenant-id')
    const db: Record<string, unknown> = {
      tenant: { findUnique: async () => ({ customerSource: null }) },
    }
    db['$transaction'] = (cb: (tx: unknown) => unknown) => cb(db)
    c.set('db', db as unknown as PrismaClient)
    c.set('principal', { sub: 'user-1', tenantId: 'test-tenant-id', roleNames })
    await next()
  })
  app.route('/', guarded)
  app.route('/moves', movesHandler)
  return app.request(path.replace(/:\w+/g, 'x'), {
    method,
    ...(body === undefined
      ? {}
      : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
}

beforeEach(() => {
  touched.length = 0
  _clearAuthzCache()
})

describe('record permissions', () => {
  it.each(ROUTES)('%s %s is open to exactly %j', async (method, path, allowed, body) => {
    const got: string[] = []
    for (const { name } of ROLE_OPTIONS) {
      touched.length = 0
      const res = await call([name], method, path, body)
      if (res.status === 403) {
        expect((await res.json()) as unknown).toMatchObject({ code: 'FORBIDDEN' })
        expect(touched, `${name} was refused after data was read or written`).toEqual([])
      } else {
        expect(touched, `${name} was let in but reached no data`).not.toEqual([])
        got.push(name)
      }
    }
    expect(got.sort()).toEqual([...allowed].sort())
  })

  it('refuses a user with no roles before looking at the body', async () => {
    for (const [method, path] of ROUTES) {
      const res = await call([], method, path)
      expect(res.status, `${method} ${path}`).toBe(403)
    }
  })

  it('covers every route these handlers register', () => {
    const registered = new Set(guarded.routes.map((r) => `${r.method} ${r.path}`))
    const listed = new Set(ROUTES.map(([method, path]) => `${method} ${path}`))
    expect([...registered].filter((r) => !listed.has(r))).toEqual([])
  })
})
