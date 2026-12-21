import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAlertCoordinator, type AlertCoordinator } from './coordinator'

// Both "tabs" share this document, so focus answers for whichever is asked.
class FakeChannel {
  static all: FakeChannel[] = []
  onmessage: ((e: { data: unknown }) => void) | null = null
  constructor(readonly name: string) {
    FakeChannel.all.push(this)
  }
  postMessage(data: unknown) {
    for (const c of FakeChannel.all) {
      if (c !== this && c.name === this.name) queueMicrotask(() => c.onmessage?.({ data }))
    }
  }
  close() {
    FakeChannel.all = FakeChannel.all.filter((c) => c !== this)
  }
}

let open: AlertCoordinator[] = []
const tab = (user = 'u1') => {
  const c = createAlertCoordinator(user)
  open.push(c)
  return c
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('BroadcastChannel', FakeChannel)
})
afterEach(() => {
  open.forEach((c) => c.close())
  open = []
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('alert coordinator', () => {
  it('lets one tab claim a message, per user', async () => {
    const [a, b, other] = [tab(), tab(), tab('u2')]
    expect(await a.claim('m1')).toBe(true)
    expect(await b.claim('m1')).toBe(false)
    expect(await b.claim('m2')).toBe(true)
    expect(await other.claim('m1')).toBe(true)
  })

  it('knows when another tab of the same user is focused', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const a = tab()
    tab('u2')
    expect(await a.otherTabFocused()).toBe(false)
    tab()
    expect(await a.otherTabFocused()).toBe(true)
  })

  it('answers no when the other tab is not focused', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    const a = tab()
    tab()
    expect(await a.otherTabFocused()).toBe(false)
  })
})
