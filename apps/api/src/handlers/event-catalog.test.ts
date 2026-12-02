// GET /api/v1/event-catalog is PUBLIC. These tests go through the real app with
// no auth middleware mocked, so a mount behind dual-auth (or under /events,
// whose GET /:eventType would swallow "catalog") fails here. The control case
// proves the same request without a token IS refused on a protected route.
import { describe, expect, it } from 'vitest'
import { app } from '../app'
import { EVENT_CATALOG } from '../lib/event-catalog'

type Body = { data?: unknown; code?: string }

describe('GET /api/v1/event-catalog (public)', () => {
  it('serves the whole catalog without credentials', async () => {
    const res = await app.request('/api/v1/event-catalog')
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600')
    const body = (await res.json()) as Body
    expect(body.data).toEqual(JSON.parse(JSON.stringify(EVENT_CATALOG)))
  })

  it('includes the newest domain event and the pegII events', async () => {
    const res = await app.request('/api/v1/event-catalog')
    const names = ((await res.json()) as { data: { name: string }[] }).data.map((e) => e.name)
    expect(names).toContain('shipment.actual_weight_entered')
    expect(names).toContain('pegii.shipment.opened')
  })

  it('serves one entry by name', async () => {
    const res = await app.request('/api/v1/event-catalog/sms.received')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { name: string; source: string } }
    expect(body.data).toMatchObject({ name: 'sms.received', source: 'domain' })
  })

  it('answers 404 NOT_FOUND for an unknown name', async () => {
    const res = await app.request('/api/v1/event-catalog/no.such_event')
    expect(res.status).toBe(404)
    expect(((await res.json()) as Body).code).toBe('NOT_FOUND')
  })

  it('control: a protected route refuses the same tokenless request', async () => {
    const res = await app.request('/api/v1/event-types')
    expect(res.status).toBe(401)
  })
})
