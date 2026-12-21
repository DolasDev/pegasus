// ---------------------------------------------------------------------------
// One alert per message when Pegasus is open in several tabs.
//
//   • An unfocused tab first asks whether another tab is focused; if so it
//     stays quiet, because that tab shows the pop-up (or the open conversation).
//   • Whoever alerts claims the message id in localStorage, under a Web Lock so
//     two tabs can't both win.
//
// Scoped by user: sessions are per tab, so two tabs can be two different users.
// ---------------------------------------------------------------------------

const ANSWER_MS = 250
const KEEP = 100

export type AlertCoordinator = {
  otherTabFocused: () => Promise<boolean>
  claim: (messageId: string) => Promise<boolean>
  close: () => void
}

export function isLooking(): boolean {
  return !document.hidden && document.hasFocus()
}

export function createAlertCoordinator(userId: string): AlertCoordinator {
  const name = `pegasus.chatAlerts.${userId}`
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(name)
  const waiting = new Set<() => void>()

  if (channel) {
    channel.onmessage = (e: MessageEvent<unknown>) => {
      if (e.data === 'focused?' && isLooking()) channel.postMessage('focused')
      if (e.data === 'focused') waiting.forEach((answer) => answer())
    }
  }

  function tryClaim(messageId: string): boolean {
    try {
      const ids = JSON.parse(localStorage.getItem(name) ?? '[]') as string[]
      if (ids.includes(messageId)) return false
      localStorage.setItem(name, JSON.stringify([...ids, messageId].slice(-KEEP)))
    } catch {
      // Storage unavailable: a duplicate alert beats none.
    }
    return true
  }

  return {
    otherTabFocused: () =>
      new Promise((resolve) => {
        if (!channel) return resolve(false)
        const finish = (answer: boolean) => {
          clearTimeout(timer)
          waiting.delete(yes)
          resolve(answer)
        }
        const yes = () => finish(true)
        const timer = setTimeout(() => finish(false), ANSWER_MS)
        waiting.add(yes)
        channel.postMessage('focused?')
      }),
    claim: async (messageId) =>
      // `locks` is missing outside secure contexts.
      navigator.locks
        ? navigator.locks.request(name, () => tryClaim(messageId))
        : tryClaim(messageId),
    close: () => channel?.close(),
  }
}
