// ---------------------------------------------------------------------------
// Unit tests for apps/api/src/lib/app-settings.ts
//
// Covers the parse-with-defaults guarantee (any tenant row, even {}, hydrates
// to a fully-typed AppSettings), the deep-merge semantics of mergeAppSettings,
// and the zod validation that rejects bad longhaulClient values.
//
// The repo functions getAppSettings / updateAppSettings are exercised via the
// handler test (settings.test.ts) where the Prisma client is mocked. Here we
// just verify the pure schema + merger behavior.
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest'
import {
  AppSettingsSchema,
  AppSettingsPatchSchema,
  mergeAppSettings,
  etaLeadDays,
  isDriverEtaEnabled,
  isDriverWeightEnabled,
  isDriverPaperworkEnabled,
  isDriverMemosEnabled,
  isDriverApprovalsEnabled,
  isDriverPayDetailEnabled,
  isDriverDocumentsEnabled,
  isDriverReadyEnabled,
  isDriverTripAcceptEnabled,
  type AppSettings,
} from './app-settings'

describe('AppSettingsSchema', () => {
  it('hydrates an empty object to a fully-typed AppSettings (every section present)', () => {
    const parsed = AppSettingsSchema.parse({})
    // Each section is present and defaults to {}; spot-check a couple.
    expect(parsed.dashboard).toEqual({})
    expect(parsed.operations).toEqual({})
    // The full set of sections matches the main-menu list.
    expect(Object.keys(parsed).sort()).toEqual([
      'billing',
      'customers',
      'dashboard',
      'dispatch',
      'moves',
      'operations',
      'quotes',
    ])
  })

  it.each(['nwi', 'qmm', 'rvs'] as const)('accepts operations.longhaulClient %s', (client) => {
    const parsed = AppSettingsSchema.parse({ operations: { longhaulClient: client } })
    expect(parsed.operations.longhaulClient).toBe(client)
  })

  it('normalises email allowed-recipient domains to lowercase bare domains', () => {
    const parsed = AppSettingsSchema.parse({
      operations: { emailAllowedRecipientDomains: [' NWMovers.com ', 'mail.example.co.uk'] },
    })
    expect(parsed.operations.emailAllowedRecipientDomains).toEqual([
      'nwmovers.com',
      'mail.example.co.uk',
    ])
  })

  it.each([
    ['@nwmovers.com'],
    ['user@nwmovers.com'],
    ['http://nwmovers.com'],
    ['localhost'],
    ['*.nwmovers.com'],
  ])('rejects %s as an email allowed-recipient domain', (bad) => {
    expect(() =>
      AppSettingsSchema.parse({ operations: { emailAllowedRecipientDomains: [bad] } }),
    ).toThrow()
  })

  it('accepts the built-in driver task rules, and nothing else', () => {
    const parsed = AppSettingsSchema.parse({
      operations: { driverTaskRules: ['submit-bol', 'submit-arrival-times'] },
    })
    expect(parsed.operations.driverTaskRules).toEqual(['submit-bol', 'submit-arrival-times'])
    expect(AppSettingsSchema.parse({}).operations.driverTaskRules).toBeUndefined()
    expect(() =>
      AppSettingsSchema.parse({ operations: { driverTaskRules: ['submit-anything'] } }),
    ).toThrow()
  })

  it('accepts task routing by known role to legacy or cloud, and nothing else', () => {
    const parsed = AppSettingsSchema.parse({
      operations: { taskRouting: { operations: 'cloud', coordinator: 'legacy' } },
    })
    expect(parsed.operations.taskRouting).toEqual({ operations: 'cloud', coordinator: 'legacy' })
    expect(AppSettingsSchema.parse({}).operations.taskRouting).toBeUndefined()
    expect(
      AppSettingsSchema.safeParse({ operations: { taskRouting: { OPS: 'cloud' } } }).success,
    ).toBe(false)
    expect(
      AppSettingsSchema.safeParse({ operations: { taskRouting: { operations: 'both' } } }).success,
    ).toBe(false)
  })

  it('accepts null for operations.longhaulClient (explicit "unconfigured")', () => {
    const parsed = AppSettingsSchema.parse({ operations: { longhaulClient: null } })
    expect(parsed.operations.longhaulClient).toBeNull()
  })

  it('rejects an unknown operations.longhaulClient value', () => {
    const r = AppSettingsSchema.safeParse({ operations: { longhaulClient: 'acme' } })
    expect(r.success).toBe(false)
  })

  it('strips unknown keys at the root and inside a section', () => {
    const parsed = AppSettingsSchema.parse({
      operations: { longhaulClient: 'nwi', somethingNew: 'ignored' },
      futureSection: { foo: 'bar' },
    })
    expect(parsed.operations).toEqual({ longhaulClient: 'nwi' })
    expect((parsed as unknown as Record<string, unknown>).futureSection).toBeUndefined()
  })
})

describe('AppSettingsPatchSchema', () => {
  it('accepts a sparse patch touching only one section', () => {
    const r = AppSettingsPatchSchema.safeParse({ operations: { longhaulClient: 'nwi' } })
    expect(r.success).toBe(true)
  })

  it('rejects an unknown section at the root (strict)', () => {
    const r = AppSettingsPatchSchema.safeParse({ futureSection: {} })
    expect(r.success).toBe(false)
  })

  it('rejects a bad value even inside an otherwise valid patch', () => {
    const r = AppSettingsPatchSchema.safeParse({ operations: { longhaulClient: 'bogus' } })
    expect(r.success).toBe(false)
  })
})

describe('mergeAppSettings', () => {
  function freshDefaults(): AppSettings {
    return AppSettingsSchema.parse({})
  }

  it('overlays a section without touching siblings', () => {
    const current = freshDefaults()
    const next = mergeAppSettings(current, { operations: { longhaulClient: 'qmm' } })
    expect(next.operations.longhaulClient).toBe('qmm')
    // Untouched sections survive intact.
    expect(next.dashboard).toEqual({})
    expect(next.billing).toEqual({})
  })

  it('flipping the value preserves merge identity (old → new)', () => {
    const current = AppSettingsSchema.parse({ operations: { longhaulClient: 'nwi' } })
    const next = mergeAppSettings(current, { operations: { longhaulClient: 'qmm' } })
    expect(next.operations.longhaulClient).toBe('qmm')
  })

  it('explicit null clears the value (admin "unconfigure" action)', () => {
    const current = AppSettingsSchema.parse({ operations: { longhaulClient: 'nwi' } })
    const next = mergeAppSettings(current, { operations: { longhaulClient: null } })
    expect(next.operations.longhaulClient).toBeNull()
  })

  it('an empty patch is a no-op', () => {
    const current = AppSettingsSchema.parse({ operations: { longhaulClient: 'nwi' } })
    const next = mergeAppSettings(current, {})
    expect(next).toEqual(current)
  })
})

describe('operations.driverEtaSubmission', () => {
  it('is OFF when unset — a tenant opts in', () => {
    expect(isDriverEtaEnabled(AppSettingsSchema.parse({}))).toBe(false)
  })

  it('is OFF when explicitly null or false', () => {
    expect(
      isDriverEtaEnabled(AppSettingsSchema.parse({ operations: { driverEtaSubmission: null } })),
    ).toBe(false)
    expect(
      isDriverEtaEnabled(AppSettingsSchema.parse({ operations: { driverEtaSubmission: false } })),
    ).toBe(false)
  })

  it('is ON only when explicitly true', () => {
    expect(
      isDriverEtaEnabled(AppSettingsSchema.parse({ operations: { driverEtaSubmission: true } })),
    ).toBe(true)
  })

  it('rejects a non-boolean', () => {
    expect(() =>
      AppSettingsPatchSchema.parse({ operations: { driverEtaSubmission: 'yes' } }),
    ).toThrow()
  })

  it('merging keeps the other operations keys', () => {
    const current = AppSettingsSchema.parse({ operations: { longhaulClient: 'nwi' } })
    const next = mergeAppSettings(current, { operations: { driverEtaSubmission: true } })
    expect(next.operations).toEqual({ longhaulClient: 'nwi', driverEtaSubmission: true })
  })
})

describe('operations.driverEtaReminderDays', () => {
  it('defaults to 2 days when unset or null', () => {
    expect(etaLeadDays(AppSettingsSchema.parse({}))).toBe(2)
    expect(
      etaLeadDays(AppSettingsSchema.parse({ operations: { driverEtaReminderDays: null } })),
    ).toBe(2)
  })

  it('takes a whole number of days from 1 to 14', () => {
    expect(etaLeadDays(AppSettingsSchema.parse({ operations: { driverEtaReminderDays: 5 } }))).toBe(
      5,
    )
    for (const bad of [0, 15, 2.5, '3']) {
      expect(() =>
        AppSettingsPatchSchema.parse({ operations: { driverEtaReminderDays: bad } }),
      ).toThrow()
    }
  })

  it('accepts the submit-eta rule', () => {
    expect(
      AppSettingsPatchSchema.parse({ operations: { driverTaskRules: ['submit-eta'] } }).operations,
    ).toEqual({ driverTaskRules: ['submit-eta'] })
  })
})

describe('operations.driverReadySubmission', () => {
  it.each([undefined, null, false])(
    'is OFF when %s — a tenant opts in',
    (driverReadySubmission) => {
      expect(
        isDriverReadyEnabled(AppSettingsSchema.parse({ operations: { driverReadySubmission } })),
      ).toBe(false)
    },
  )

  it('is ON only when explicitly true', () => {
    expect(
      isDriverReadyEnabled(
        AppSettingsSchema.parse({ operations: { driverReadySubmission: true } }),
      ),
    ).toBe(true)
  })

  it('rejects a non-boolean', () => {
    expect(() =>
      AppSettingsPatchSchema.parse({ operations: { driverReadySubmission: 'yes' } }),
    ).toThrow()
  })
})

describe('operations.driverWeightEntry', () => {
  it.each([undefined, null, false])('is OFF when %s — a tenant opts in', (driverWeightEntry) => {
    expect(
      isDriverWeightEnabled(AppSettingsSchema.parse({ operations: { driverWeightEntry } })),
    ).toBe(false)
  })

  it('is ON only when explicitly true', () => {
    expect(
      isDriverWeightEnabled(AppSettingsSchema.parse({ operations: { driverWeightEntry: true } })),
    ).toBe(true)
  })
})

describe('operations.driverPaperworkSubmit', () => {
  it.each([undefined, null, false])(
    'is OFF when %s — a tenant opts in',
    (driverPaperworkSubmit) => {
      expect(
        isDriverPaperworkEnabled(
          AppSettingsSchema.parse({ operations: { driverPaperworkSubmit } }),
        ),
      ).toBe(false)
    },
  )

  it('is ON only when explicitly true', () => {
    expect(
      isDriverPaperworkEnabled(
        AppSettingsSchema.parse({ operations: { driverPaperworkSubmit: true } }),
      ),
    ).toBe(true)
  })

  it('is patchable on its own', () => {
    const current = AppSettingsSchema.parse({ operations: { driverWeightEntry: true } })
    const next = mergeAppSettings(current, { operations: { driverPaperworkSubmit: true } })
    expect(next.operations).toEqual({ driverWeightEntry: true, driverPaperworkSubmit: true })
  })
})

describe('operations.driverMemos', () => {
  it.each([undefined, null, false])('is OFF when %s — a tenant opts in', (driverMemos) => {
    expect(isDriverMemosEnabled(AppSettingsSchema.parse({ operations: { driverMemos } }))).toBe(
      false,
    )
  })

  it('is ON only when explicitly true', () => {
    expect(
      isDriverMemosEnabled(AppSettingsSchema.parse({ operations: { driverMemos: true } })),
    ).toBe(true)
  })

  it('is patchable on its own', () => {
    const current = AppSettingsSchema.parse({ operations: { driverPaperworkSubmit: true } })
    const next = mergeAppSettings(current, { operations: { driverMemos: true } })
    expect(next.operations).toEqual({ driverPaperworkSubmit: true, driverMemos: true })
  })
})

describe('operations.driverApprovals', () => {
  it.each([
    [undefined, false],
    [null, false],
    [false, false],
    [true, true],
  ])('%s ⇒ %s — a tenant opts in', (driverApprovals, on) => {
    expect(
      isDriverApprovalsEnabled(AppSettingsSchema.parse({ operations: { driverApprovals } })),
    ).toBe(on)
  })
})

describe('operations.driverPayDetail', () => {
  it.each([
    [undefined, false],
    [null, false],
    [false, false],
    [true, true],
  ])('%s ⇒ %s — a tenant opts in', (driverPayDetail, on) => {
    expect(
      isDriverPayDetailEnabled(AppSettingsSchema.parse({ operations: { driverPayDetail } })),
    ).toBe(on)
  })
})

describe('operations.driverTripAccept', () => {
  it.each([
    [undefined, false],
    [null, false],
    [false, false],
    [true, true],
  ])('%s ⇒ %s — a tenant opts in', (driverTripAccept, on) => {
    expect(
      isDriverTripAcceptEnabled(AppSettingsSchema.parse({ operations: { driverTripAccept } })),
    ).toBe(on)
  })
})

describe('operations.driverDocuments', () => {
  it.each([undefined, null, true])('is ON when %s — a tenant opts out', (driverDocuments) => {
    expect(
      isDriverDocumentsEnabled(AppSettingsSchema.parse({ operations: { driverDocuments } })),
    ).toBe(true)
  })

  it('is OFF only when explicitly false', () => {
    expect(
      isDriverDocumentsEnabled(AppSettingsSchema.parse({ operations: { driverDocuments: false } })),
    ).toBe(false)
  })

  it('is patchable on its own', () => {
    const current = AppSettingsSchema.parse({ operations: { driverMemos: true } })
    const next = mergeAppSettings(current, { operations: { driverDocuments: false } })
    expect(next.operations).toEqual({ driverMemos: true, driverDocuments: false })
  })
})
