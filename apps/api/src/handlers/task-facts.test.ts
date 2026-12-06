// GET /api/v1/task-facts is PUBLIC (task queue 3c-2). Through the real app with
// no auth mocked, so a mount behind dual-auth, or under /pegii/tasks (whose
// GET /:taskId would swallow "facts"), fails here.
import { describe, expect, it } from 'vitest'
import { TASK_FACT_CATALOG, validateTaskPredicate } from '@pegasus/domain'
import { app } from '../app'

type Body = {
  data: {
    facts: { pattern: string; type: string; example: string }[]
    operators: Record<string, string[]>
    limits: Record<string, number>
  }
}

describe('GET /api/v1/task-facts (public)', () => {
  it('serves the catalog, operators and limits without credentials', async () => {
    const res = await app.request('/api/v1/task-facts')
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600')
    const { data } = (await res.json()) as Body
    expect(data.facts).toEqual(JSON.parse(JSON.stringify(TASK_FACT_CATALOG)))
    expect(data.facts.map((f) => f.pattern)).toContain('documents.<type>')
    expect(data.operators).toMatchObject({ bool: ['eq', 'neq'] })
    expect(data.limits).toMatchObject({ maxDepth: 4, maxRules: 20 })
  })

  it("every entry's example is a path the write paths accept", async () => {
    const { data } = (await (await app.request('/api/v1/task-facts')).json()) as Body
    for (const f of data.facts) {
      const value =
        f.type === 'bool' ? true : f.type === 'number' ? 1 : f.type === 'taskStatus' ? 'done' : 'x'
      expect(validateTaskPredicate({ path: f.example, op: 'eq', value })).toEqual({ ok: true })
    }
  })

  it('control: the authenticated pegII surface refuses the same tokenless request', async () => {
    const res = await app.request('/api/v1/pegii/task-definitions')
    expect(res.status).toBe(401)
  })
})
