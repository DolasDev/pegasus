// Mounting checks through the REAL app (not a bare Hono): /warehouse-layouts/schema is public,
// while every other /warehouse-layouts route demands credentials. The #447 failure mode was a
// catch-all middleware on one mount swallowing another prefix's requests.
import { describe, expect, it } from 'vitest'
import { app } from '../app'

describe('GET /api/v1/warehouse-layouts/schema (public)', () => {
  it('serves the layout format as JSON Schema without credentials', async () => {
    const res = await app.request('/api/v1/warehouse-layouts/schema')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('public')
    const body = (await res.json()) as {
      data: { schema: { properties: Record<string, unknown> }; limits: { positions: number } }
    }
    expect(Object.keys(body.data.schema.properties)).toContain('racks')
    expect(body.data.limits.positions).toBe(5000)
  })
})

describe('route placement', () => {
  it.each([
    '/api/v1/warehouse-layouts',
    '/api/v1/warehouse-layouts/main',
    '/api/v1/warehouse-layouts/main/stock',
  ])('%s demands credentials', async (path) => {
    expect((await app.request(path)).status).toBe(401)
  })

  it('publishing demands credentials', async () => {
    const res = await app.request('/api/v1/warehouse-layouts/main', { method: 'POST', body: '{}' })
    expect(res.status).toBe(401)
  })
})
