import { describe, it, expect } from 'vitest'
import { lintTemplate } from './lint'
import type { RenderRequest } from './contract'

const req = (files: RenderRequest['files'], entry = 'main.typ'): RenderRequest => ({
  entry,
  files,
  data: {},
  creationTimestamp: 0,
})

const messages = (r: RenderRequest) => lintTemplate(r).map((d) => d.message)

describe('lintTemplate', () => {
  it('accepts relative imports, images and the stdlib import', () => {
    expect(
      lintTemplate(
        req({
          'main.typ': {
            text: '#import "pegasus/esign.typ": field\n#import "parts/header.typ": hdr\n',
          },
          'parts/header.typ': { text: '#let hdr = [x]' },
          'img/logo.png': { base64: 'iVBORw0KGgo=' },
        }),
      ),
    ).toEqual([])
  })

  it('requires the entry file', () => {
    expect(messages(req({ 'other.typ': { text: '' } }))).toEqual([
      'entry file "main.typ" is not among the template files',
    ])
  })

  it.each([
    ['#import "@preview/cetz:0.3.4": canvas'],
    ['#include "@local/x:1.0.0/a.typ"'],
    ['#let m = "@preview/" + "cetz:0.3.4"'],
  ])('refuses package references: %s', (src) => {
    const diags = lintTemplate(req({ 'main.typ': { text: `ok\n${src}\n` } }))
    expect(diags).toHaveLength(1)
    expect(diags[0]).toMatchObject({ severity: 'error', path: 'main.typ', line: 2 })
    expect(diags[0]!.message).toMatch(/packages are not available/)
  })

  it.each(['../escape.typ', 'a/../../b.typ', 'a//b.typ', './main.typ'])(
    'refuses non-normalised path %s',
    (p) => {
      expect(messages(req({ 'main.typ': { text: '' }, [p]: { text: '' } }))).toEqual([
        `path "${p}" must be a normalised relative path`,
      ])
    },
  )

  it('reserves the pegasus/ stdlib directory', () => {
    expect(
      messages(
        req({ 'main.typ': { text: '' }, 'pegasus/esign.typ': { text: '#let field = none' } }),
      ),
    ).toEqual(['path "pegasus/esign.typ" is reserved for the Pegasus stdlib'])
  })

  it('refuses unsupported file types', () => {
    expect(messages(req({ 'main.typ': { text: '' }, 'x.ttf': { base64: '' } }))).toEqual([
      'file "x.ttf" has an unsupported extension (allowed: .typ, .png, .jpg, .jpeg, .svg)',
    ])
  })

  it('requires .typ files to be text', () => {
    expect(messages(req({ 'main.typ': { base64: '' } }))).toEqual([
      'file "main.typ" must be sent as text',
    ])
  })
})
