import type { SupportThreadStatus } from '@pegasus/domain'

// Ported from tenant-web (features/support/format.ts), plus the device context
// a new thread carries in place of the web's page URL and browser.

/** The customer's view of a thread's status. */
export function statusLabel(status: SupportThreadStatus): string {
  switch (status) {
    case 'awaiting_operator':
      return 'Waiting for support'
    case 'awaiting_customer':
      return 'Support replied'
    case 'resolved':
      return 'Resolved'
  }
}

/** Short time for a list row: clock time today, otherwise the date. */
export function formatSupportTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  return sameDay
    ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/**
 * What Steve sees about the device: the API keeps only `pageUrl` (a web URL),
 * `userAgent` and `appVersion`, so the platform and model ride in `userAgent`.
 */
export function supportDeviceContext(input: {
  os: string
  osVersion: string | number | null | undefined
  model: string | null | undefined
  version: string | null | undefined
  build: string | null | undefined
}): { userAgent: string; appVersion?: string } {
  const os = input.osVersion != null ? `${input.os} ${input.osVersion}` : input.os
  const userAgent = `Pegasus Driver (${[os, input.model].filter(Boolean).join('; ')})`
  if (!input.version) return { userAgent }
  return {
    userAgent,
    appVersion: input.build ? `${input.version} (${input.build})` : input.version,
  }
}
