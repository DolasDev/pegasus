import { getConfig } from '../config'

// ---------------------------------------------------------------------------
// Public customer-portal API — the page a tenant's customer (no login) opens
// from the link their moving company sent. See
// apps/api/src/handlers/portal-public.ts.
//
// Deliberately NOT apiFetch: that attaches the signed-in tenant user's bearer,
// and this page must never send one (staff opening a customer's link would
// otherwise hand their Cognito token to a public endpoint). The only credential
// is the session from verifying the one-time code, sent as X-Portal-Session and
// kept in sessionStorage — never a cookie.
// ---------------------------------------------------------------------------

export class PortalError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    /** Wrong-code attempts left before the link locks. */
    readonly attemptsLeft: number | null = null,
  ) {
    super(message)
    this.name = 'PortalError'
  }
}

async function call<T>(
  token: string,
  path: string,
  init: RequestInit & { session?: string | null } = {},
): Promise<T> {
  const { session, ...rest } = init
  const headers = new Headers(rest.headers)
  headers.set('Content-Type', 'application/json')
  if (session) headers.set('X-Portal-Session', session)
  const res = await globalThis.fetch(
    `${getConfig().apiUrl}/api/public/v1/portal/${encodeURIComponent(token)}${path}`,
    { ...rest, headers, credentials: 'omit', referrerPolicy: 'no-referrer' },
  )
  const json = (await res.json().catch(() => ({}))) as {
    data?: T
    error?: string
    code?: string
    attemptsLeft?: number
  }
  if (!res.ok || json.error) {
    throw new PortalError(
      json.error ?? 'Something went wrong. Try again.',
      json.code ?? 'UNKNOWN',
      res.status,
      json.attemptsLeft ?? null,
    )
  }
  return json.data as T
}

// ── Session storage (per link token) ─────────────────────────────────────────

const sessionKey = (token: string) => `portal-session:${token}`

export function loadSession(token: string): string | null {
  try {
    return globalThis.sessionStorage.getItem(sessionKey(token))
  } catch {
    return null
  }
}

export function saveSession(token: string, session: string | null): void {
  try {
    if (session) globalThis.sessionStorage.setItem(sessionKey(token), session)
    else globalThis.sessionStorage.removeItem(sessionKey(token))
  } catch {
    // Private mode / blocked storage: the session simply lasts this page view.
  }
}

// ── Types + calls ────────────────────────────────────────────────────────────

export interface CodeSent {
  sent: true
  channel: 'email' | 'sms'
  destinationHint: string
  expiresAt: string
}

export interface PortalTaskSummary {
  id: string
  kind: string
  title: string
  dueAt: string | null
  createdAt: string
}

export interface PortalHome {
  company: { name: string }
  order: { reference: string }
  customer: { name: string }
  tasks: PortalTaskSummary[]
}

export function requestCode(token: string) {
  return call<CodeSent>(token, '/otp', { method: 'POST' })
}

export function verifyCode(token: string, code: string) {
  return call<{ session: string; expiresAt: string }>(token, '/verify', {
    method: 'POST',
    body: JSON.stringify({ code }),
  })
}

export function getHome(token: string, session: string) {
  return call<PortalHome>(token, '/home', { session })
}
