import { useSyncExternalStore } from 'react'

// ---------------------------------------------------------------------------
// Chat alert settings for THIS browser (localStorage): notification permission
// is granted per browser, so the choice lives there too.
// ---------------------------------------------------------------------------

export type ChatAlertSettings = {
  sound: boolean
  desktop: boolean
  /** The "turn on desktop notifications" prompt was dismissed. */
  promptDismissed: boolean
}

const KEY = 'pegasus.chatAlertSettings'
const DEFAULTS: ChatAlertSettings = { sound: true, desktop: false, promptDismissed: false }

const listeners = new Set<() => void>()

function readRaw(): string {
  try {
    return localStorage.getItem(KEY) ?? ''
  } catch {
    return ''
  }
}

function parse(raw: string): ChatAlertSettings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(raw || '{}') as Partial<ChatAlertSettings>) }
  } catch {
    return DEFAULTS
  }
}

export const getChatAlertSettings = (): ChatAlertSettings => parse(readRaw())

export function setChatAlertSettings(patch: Partial<ChatAlertSettings>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...getChatAlertSettings(), ...patch }))
  } catch {
    // Storage unavailable (private mode): the defaults stay in force.
  }
  listeners.forEach((l) => l())
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  window.addEventListener('storage', onChange)
  return () => {
    listeners.delete(onChange)
    window.removeEventListener('storage', onChange)
  }
}

export const useChatAlertSettings = (): ChatAlertSettings =>
  parse(useSyncExternalStore(subscribe, readRaw))

export function desktopPermission(): NotificationPermission | 'unsupported' {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
}

/** Asks the browser (must run from a click) and turns desktop alerts on if allowed. */
export async function enableDesktopAlerts(): Promise<NotificationPermission | 'unsupported'> {
  if (desktopPermission() === 'unsupported') return 'unsupported'
  const permission = await Notification.requestPermission()
  setChatAlertSettings({ desktop: permission === 'granted' })
  return permission
}
