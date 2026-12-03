import { describe, it, expect } from 'vitest'
import path from 'node:path'
import { createHandler } from './lambda-document-render'

describe('document render Lambda handler', () => {
  it('renders through the child command it was built with', async () => {
    const handler = createHandler({
      command: process.execPath,
      args: ['--import', 'tsx', path.join(__dirname, 'document-render/child-entry.ts')],
    })
    const r = await handler({
      files: { 'main.typ': { text: '#set text(font: "DejaVu Sans")\nHello' } },
      data: null,
      creationTimestamp: 0,
    })
    expect(r).toMatchObject({ ok: true, pageCount: 1 })
  }, 30_000)

  it('returns INVALID_REQUEST for a malformed event without spawning', async () => {
    const handler = createHandler({ command: '/nonexistent', args: [] })
    expect(await handler('nope')).toMatchObject({ ok: false, code: 'INVALID_REQUEST' })
  })
})
