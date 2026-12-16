import type React from 'react'

// The thread list is an inverted FlatList. VirtualizedList flips the list AND composes the same
// flip onto ListEmptyComponent, so the two cancel out. That flip is platform-specific — scaleY:-1
// on iOS, scale:-1 (both axes) on Android — and VirtualizedList picks it at module load. A
// transform of our own on the empty state REPLACES the composed one, which is how a scaleY-only
// "flip it back" left the empty-chat text mirrored on Android. So render on each platform and
// require the product of every flip between the list and the text to be the identity.

jest.mock('../../chat/ChatContext', () => ({
  useChat: () => ({ myUserId: 'u1', refreshInbox: jest.fn() }),
}))
jest.mock('../../chat/useChatThread', () => ({
  useChatThread: () => ({
    state: { loaded: true, messages: [], pending: [], hasOlder: false },
    error: null,
    loadingOlder: false,
    loadOlder: jest.fn(),
    send: jest.fn(),
    remove: jest.fn(),
  }),
}))

type Transform = Record<string, number>
type Node = { type: unknown; props: { style?: unknown }; parent: Node | null }

/**
 * Net [x, y] scale from every transform on `node` and its host (native) ancestors. Composite
 * wrappers pass the same style down to their host view, so counting them would double-count.
 */
function netScale(StyleSheet: { flatten: (s: unknown) => unknown }, node: Node | null) {
  let x = 1
  let y = 1
  for (let n = node; n; n = n.parent) {
    if (typeof n.type !== 'string') continue
    const flat = StyleSheet.flatten(n.props.style) as { transform?: Transform[] } | undefined
    for (const t of flat?.transform ?? []) {
      if (t.scale !== undefined) {
        x *= t.scale
        y *= t.scale
      }
      if (t.scaleX !== undefined) x *= t.scaleX
      if (t.scaleY !== undefined) y *= t.scaleY
    }
  }
  return [x, y]
}

describe.each(['ios', 'android'] as const)('ChatThreadView empty state on %s', (os) => {
  it('renders the empty-chat text unflipped (not upside down, not mirrored)', () => {
    // VirtualizedList reads Platform.OS at module load, so each platform needs a fresh module
    // registry — which means require() inside isolateModules, not a top-level import.
    /* eslint-disable @typescript-eslint/no-require-imports */
    jest.isolateModules(() => {
      const RN = require('react-native')
      RN.Platform.OS = os
      // `/pure`: the default entry registers afterAll hooks, which can't be added inside a test.
      const { render, cleanup } = require('@testing-library/react-native/pure')
      const { ChatThreadView } = require('../chat/ChatThreadView') as {
        ChatThreadView: React.ComponentType<{ orderNum: number }>
      }
      const R = require('react') as typeof React

      const screen = render(R.createElement(ChatThreadView, { orderNum: 42 }))
      const text = screen.getByText('No messages yet. Say hello to the office.')
      // Sanity: the list itself is inverted on this platform, so a flip is in the path.
      expect(screen.UNSAFE_getByType(RN.FlatList).props.inverted).toBe(true)
      expect(netScale(RN.StyleSheet, text)).toEqual([1, 1])
      cleanup()
    })
    /* eslint-enable @typescript-eslint/no-require-imports */
  })
})
