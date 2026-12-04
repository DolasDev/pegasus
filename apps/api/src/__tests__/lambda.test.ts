// The api Lambda must not hand an event to the app until the runtime secrets
// (DATABASE_URL, WORKFLOW_BROKER_SECRET) are loaded: lib/runtime-secrets.ts.

import { describe, it, expect, vi, beforeEach } from 'vitest'

const prepareRuntime = vi.fn<() => Promise<void>>()
const honoHandler = vi.fn(async () => ({ statusCode: 200, body: 'ok' }))

vi.mock('../lib/runtime-secrets', () => ({ prepareRuntime }))
vi.mock('../app', () => ({ app: {} }))
vi.mock('hono/aws-lambda', () => ({ handle: () => honoHandler }))

describe('lambda entry', () => {
  beforeEach(() => {
    prepareRuntime.mockReset()
    honoHandler.mockClear()
  })

  it('awaits the runtime secrets, then handles the event', async () => {
    prepareRuntime.mockResolvedValue(undefined)
    const { handler } = await import('../lambda')
    const res = await handler({} as never, {} as never)
    expect(res).toEqual({ statusCode: 200, body: 'ok' })
    expect(prepareRuntime).toHaveBeenCalled()
    expect(honoHandler).toHaveBeenCalledTimes(1)
  })

  it('does not reach the app when the secrets fail to load', async () => {
    prepareRuntime.mockRejectedValue(new Error('AccessDenied'))
    const { handler } = await import('../lambda')
    await expect(handler({} as never, {} as never)).rejects.toThrow('AccessDenied')
    expect(honoHandler).not.toHaveBeenCalled()
  })
})
