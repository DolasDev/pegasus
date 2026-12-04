import { describe, it, expect, vi, afterEach } from 'vitest'
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2'
import { KMSClient, EncryptCommand, type DecryptCommand } from '@aws-sdk/client-kms'
import {
  codeEmailContent,
  defaultPortalDeps,
  displayName,
  emailHint,
  isPortalEnabled,
  normaliseEmail,
  portalUrl,
} from './portal-access'

describe('portal-access helpers', () => {
  it('is off unless the flag is exactly "true"', () => {
    expect(isPortalEnabled({})).toBe(false)
    expect(isPortalEnabled({ CUSTOMER_PORTAL_ENABLED: '1' })).toBe(false)
    expect(isPortalEnabled({ CUSTOMER_PORTAL_ENABLED: 'true' })).toBe(true)
  })

  it('builds the page url on the tenant SPA origin', () => {
    expect(portalUrl('cpl_x', { CUSTOMER_PORTAL_PUBLIC_WEB_URL: 'https://a.example//' })).toBe(
      'https://a.example/portal/cpl_x',
    )
  })

  it('falls back to the crew-link, then the feedback origin (4 KB env cap)', () => {
    const crew = 'https://crew.example/'
    const feedback = 'https://feedback.example'
    expect(
      portalUrl('cpl_x', {
        CREW_LEADER_LINK_PUBLIC_WEB_URL: crew,
        FEEDBACK_PUBLIC_WEB_URL: feedback,
      }),
    ).toBe('https://crew.example/portal/cpl_x')
    expect(portalUrl('cpl_x', { FEEDBACK_PUBLIC_WEB_URL: feedback })).toBe(
      'https://feedback.example/portal/cpl_x',
    )
    expect(
      portalUrl('cpl_x', {
        CUSTOMER_PORTAL_PUBLIC_WEB_URL: 'https://a.example',
        CREW_LEADER_LINK_PUBLIC_WEB_URL: crew,
      }),
    ).toBe('https://a.example/portal/cpl_x')
  })

  it('hints an address without revealing it', () => {
    expect(emailHint('jane@example.com')).toBe('j•••@example.com')
    expect(emailHint('broken')).toBe('•••')
  })

  it('normalises email', () => {
    expect(normaliseEmail('  Jane@Example.COM ')).toBe('jane@example.com')
  })

  it('makes a safe From display name', () => {
    expect(displayName('Acme Movers')).toBe('"Acme Movers"')
    expect(displayName('Evil" <x@y>\r\nBcc: z')).toBe('"Evil x@yBcc: z"')
    expect(displayName('Déménagement Ltée')).toBe(
      `=?UTF-8?B?${Buffer.from('Déménagement Ltée').toString('base64')}?=`,
    )
    expect(displayName(' "" ')).toBe('"Pegasus"')
  })

  it('puts the code and its lifetime in the email', () => {
    const c = codeEmailContent({ to: 'a@b.c', fromName: 'Acme\r\nX', code: '123456', minutes: 10 })
    expect(c.subject).toBe('Your Acme  X code: 123456')
    expect(c.text).toContain('123456')
    expect(c.text).toContain('10 minutes')
    expect(c.html).toContain('123456')
  })
})

describe('defaultPortalDeps (AWS calls)', () => {
  const saved = { ...process.env }
  afterEach(() => {
    process.env = { ...saved }
    vi.restoreAllMocks()
  })

  it('sends the code email through SES with the configured sender and config set', async () => {
    process.env['PORTAL_EMAIL_FROM_ADDRESS'] = 'no-reply@pegasus-qa.dolas.dev'
    const send = vi.spyOn(SESv2Client.prototype, 'send').mockResolvedValue({} as never)
    await defaultPortalDeps.sendCodeEmail({
      to: 'jane@example.com',
      fromName: 'Acme Movers',
      code: '654321',
      minutes: 10,
    })
    const cmd = send.mock.calls[0]![0] as SendEmailCommand
    expect(cmd).toBeInstanceOf(SendEmailCommand)
    expect(cmd.input).toMatchObject({
      FromEmailAddress: '"Acme Movers" <no-reply@pegasus-qa.dolas.dev>',
      Destination: { ToAddresses: ['jane@example.com'] },
      ConfigurationSetName: 'pegasus-invite-emails',
    })
  })

  it('refuses to send without a sender address', async () => {
    delete process.env['PORTAL_EMAIL_FROM_ADDRESS']
    await expect(
      defaultPortalDeps.sendCodeEmail({ to: 'a@b.c', fromName: 'x', code: '1', minutes: 1 }),
    ).rejects.toThrow(/PORTAL_EMAIL_FROM_ADDRESS/)
  })

  it('seals and unseals the token with a tenant-bound KMS context', async () => {
    process.env['WORKFLOW_TOKEN_KMS_KEY_ID'] = 'key-1'
    const send = vi
      .spyOn(KMSClient.prototype, 'send')
      .mockImplementation(async (cmd: unknown) =>
        cmd instanceof EncryptCommand
          ? { CiphertextBlob: Buffer.from('sealed') }
          : { Plaintext: Buffer.from('cpl_token') },
      )
    const ct = await defaultPortalDeps.sealToken('cpl_token', 'tenant-1')
    expect(await defaultPortalDeps.unsealToken(ct, 'tenant-1')).toBe('cpl_token')
    const [enc, dec] = send.mock.calls.map((c) => c[0] as EncryptCommand | DecryptCommand)
    expect(enc!.input).toMatchObject({
      KeyId: 'key-1',
      EncryptionContext: { purpose: 'portal_link', tenantId: 'tenant-1' },
    })
    expect(dec!.input).toMatchObject({
      EncryptionContext: { purpose: 'portal_link', tenantId: 'tenant-1' },
    })
  })
})
