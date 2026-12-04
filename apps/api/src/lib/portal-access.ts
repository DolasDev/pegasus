// ---------------------------------------------------------------------------
// Customer portal access — the login-free page where a tenant's customer
// handles their move (plans/todo/customer-portal.md; Phase 1 is
// plans/in-progress/customer-portal-access.md).
//
// Workflow/automation code ensures ONE link per order (`orderRef`) and gives
// the customer contact; it delivers the URL itself (the platform sends nothing
// but the one-time code). The token alone grants nothing: opening it asks for a
// code, sent to the contact ON FILE — the page never takes an address. Verifying
// mints a short session bearer (X-Portal-Session header, never a cookie).
//
// Copied from crew links (lib/crew-link.ts), not generalised from them. Every
// limit is counted in Postgres: the API has no request throttling.
//
// The link token is stored twice: its SHA-256 (lookup, lib/opaque-token) and a
// KMS ciphertext bound to {purpose:'portal_link', tenantId}, so a repeat ensure
// can return the SAME url a workflow already sent. A database read alone never
// yields a usable token.
// ---------------------------------------------------------------------------

import { KMSClient, EncryptCommand, DecryptCommand } from '@aws-sdk/client-kms'
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2'

export { generateOtpCode, hashOtp, otpMatches, phoneHint } from './crew-link'

/** A link lives this long after its last ensure; ensuring again extends it. */
export const LINK_TTL_MS = 180 * 24 * 60 * 60_000
/** A sent code is accepted for this long. */
export const OTP_TTL_MS = 10 * 60_000
/** A verified session lasts this long (never past its link's expiry). */
export const SESSION_TTL_MS = 2 * 60 * 60_000
/** Wrong codes in a row that burn the link. */
export const MAX_FAILED_ATTEMPTS = 5
/** Codes one link may send per rolling hour. */
export const OTP_SENDS_PER_LINK_PER_HOUR = 3
/** Codes one destination (email or phone) may receive per rolling day, across
 *  every link and tenant — callers supply the address, so cap the address. */
export const OTP_SENDS_PER_DESTINATION_PER_DAY = 10

export const LINK_TOKEN = /^cpl_[0-9a-f]{48}$/
export const SESSION_TOKEN = /^cps_[0-9a-f]{48}$/

export type PortalChannel = 'email' | 'sms'

/** Master switch — the public surface and the /portal routes 404 when off. */
export function isPortalEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['CUSTOMER_PORTAL_ENABLED'] === 'true'
}

/**
 * The page a customer opens: `<tenant SPA origin>/portal/<token>`.
 *
 * The origin is the tenant SPA, which the crew-link and feedback features
 * already carry in env. The api Lambda's environment is capped at 4 KB (the
 * #1023 deploy failed at 4118 bytes), so CDK sets CUSTOMER_PORTAL_PUBLIC_WEB_URL
 * only when it differs from those, and this falls back to them.
 */
export function portalUrl(token: string, env: NodeJS.ProcessEnv = process.env): string {
  const origin =
    env['CUSTOMER_PORTAL_PUBLIC_WEB_URL'] ||
    env['CREW_LEADER_LINK_PUBLIC_WEB_URL'] ||
    env['FEEDBACK_PUBLIC_WEB_URL'] ||
    ''
  return `${origin.replace(/\/+$/, '')}/portal/${token}`
}

/**
 * SES configuration set for the code email, built by dolas-infra for the invite
 * rollout. A constant, not env, to keep the api Lambda's environment under 4 KB;
 * packages/infra grants `ses:SendEmail` on this same name and its test pins the
 * two together.
 */
export const PORTAL_EMAIL_CONFIGURATION_SET = 'pegasus-invite-emails'

/** `j•••@example.com` — enough for the customer to recognise their address. */
export function emailHint(email: string): string {
  const at = email.lastIndexOf('@')
  if (at < 1) return '•••'
  return `${email[0]}•••${email.slice(at)}`
}

/** Normalised form used for the per-destination cap and the snapshot. */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase()
}

// ---------------------------------------------------------------------------
// Side effects behind one seam, so tests swap them without mocking modules.
// ---------------------------------------------------------------------------

export interface CodeEmail {
  to: string
  /** Shown as the sender's display name: the tenant's name. */
  fromName: string
  code: string
  minutes: number
}

export interface PortalDeps {
  sealToken(token: string, tenantId: string): Promise<string>
  unsealToken(ciphertext: string, tenantId: string): Promise<string>
  sendCodeEmail(email: CodeEmail): Promise<void>
}

let _kms: KMSClient | null = null
let _ses: SESv2Client | null = null

function kmsKeyId(): string {
  // The same key that seals workflow secrets; the API Lambda already holds
  // Encrypt/Decrypt on it. The context below keeps the purposes apart.
  const id = process.env['WORKFLOW_TOKEN_KMS_KEY_ID']
  if (!id) throw new Error('WORKFLOW_TOKEN_KMS_KEY_ID environment variable is not set')
  return id
}

const tokenContext = (tenantId: string) => ({ purpose: 'portal_link', tenantId })

/** RFC 5322 display name: drop characters that could break the header and
 *  RFC 2047-encode anything outside printable ASCII. */
export function displayName(name: string): string {
  const clean = name.replace(/["<>\\\r\n]/g, '').trim() || 'Pegasus'
  if (/^[\x20-\x7e]+$/.test(clean)) return `"${clean}"`
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`
}

export function codeEmailContent(e: CodeEmail) {
  const subject = `Your ${e.fromName.replace(/[\r\n]/g, ' ')} code: ${e.code}`
  const text =
    `Your one-time code is ${e.code}.\n\n` +
    `It expires in ${e.minutes} minutes. If you didn't ask for it, you can ignore this email.\n`
  const html =
    `<p>Your one-time code is <strong style="font-size:20px;letter-spacing:2px">${e.code}</strong>.</p>` +
    `<p>It expires in ${e.minutes} minutes. If you didn't ask for it, you can ignore this email.</p>`
  return { subject, text, html }
}

export const defaultPortalDeps: PortalDeps = {
  async sealToken(token, tenantId) {
    const out = await (_kms ??= new KMSClient({})).send(
      new EncryptCommand({
        KeyId: kmsKeyId(),
        Plaintext: Buffer.from(token, 'utf8'),
        EncryptionContext: tokenContext(tenantId),
      }),
    )
    if (!out.CiphertextBlob) throw new Error('KMS Encrypt returned no CiphertextBlob')
    return Buffer.from(out.CiphertextBlob).toString('base64')
  },
  async unsealToken(ciphertext, tenantId) {
    const out = await (_kms ??= new KMSClient({})).send(
      new DecryptCommand({
        CiphertextBlob: Buffer.from(ciphertext, 'base64'),
        EncryptionContext: tokenContext(tenantId),
      }),
    )
    if (!out.Plaintext) throw new Error('KMS Decrypt returned no Plaintext')
    return Buffer.from(out.Plaintext).toString('utf8')
  },
  async sendCodeEmail(e) {
    const from = process.env['PORTAL_EMAIL_FROM_ADDRESS']
    if (!from) throw new Error('PORTAL_EMAIL_FROM_ADDRESS environment variable is not set')
    const { subject, text, html } = codeEmailContent(e)
    await (_ses ??= new SESv2Client({})).send(
      new SendEmailCommand({
        FromEmailAddress: `${displayName(e.fromName)} <${from}>`,
        Destination: { ToAddresses: [e.to] },
        ConfigurationSetName: PORTAL_EMAIL_CONFIGURATION_SET,
        Content: {
          Simple: {
            Subject: { Data: subject, Charset: 'UTF-8' },
            Body: {
              Text: { Data: text, Charset: 'UTF-8' },
              Html: { Data: html, Charset: 'UTF-8' },
            },
          },
        },
      }),
    )
  },
}

let deps: PortalDeps = defaultPortalDeps

export function portalDeps(): PortalDeps {
  return deps
}

/** Tests only: swap the side effects; returns a restore function. */
export function setPortalDepsForTests(next: Partial<PortalDeps>): () => void {
  const prev = deps
  deps = { ...deps, ...next }
  return () => {
    deps = prev
  }
}
