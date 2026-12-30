// ---------------------------------------------------------------------------
// Tenant-wide App Settings — schema + repo
//
// Backed by Tenant.appSettings (Json column). One nested object per main-menu
// section so the storage shape mirrors the /settings/app sub-nav. zod parses
// with defaults on every read, so:
//   - tenants that pre-date a new field still hydrate to a fully-typed object;
//   - adding a new optional preference is a code change, NOT a migration.
//
// Repo seam: getAppSettings / updateAppSettings are the only call sites that
// touch the storage. To migrate to AWS AppConfig, LaunchDarkly, or a
// dedicated TenantSetting table later, swap the body of these two functions;
// handlers and the UI continue to call the same interface.
// ---------------------------------------------------------------------------

import { z } from 'zod'
import type { PrismaClient } from '@prisma/client'
import {
  DEFAULT_ETA_LEAD_DAYS,
  DRIVER_TASK_RULES,
  ETA_LEAD_DAYS_MAX,
  ETA_LEAD_DAYS_MIN,
} from '@pegasus/domain'
import { isTaskRole, TASK_ROLES } from './task-routing'

// Mirrors the LonghaulClient union in lib/longhaul-client-config.ts. Inlined
// rather than imported because that module exports only a TS type, not a
// runtime array, and the short list is too stable to warrant a shared
// constants file. Keep in sync when a client is onboarded.
const LONGHAUL_CLIENTS = ['nwi', 'qmm', 'rvs'] as const

// ---------------------------------------------------------------------------
// Section schemas — each is `.object({...}).partial().default({})` so:
//   - every field is optional (no required key in storage),
//   - omitted sections hydrate to `{}` automatically,
//   - the whole tree always parses, even from the brand-new default `{}` blob.
//
// First real field: operations.longhaulClient (nwi | qmm | rvs | null). All other
// sections are scaffold-only for now — each ships with a one-line comment
// suggesting the first preference that could land there. Add fields by
// extending the relevant z.object and the FE will pick them up via the
// AppSettings type export.
// ---------------------------------------------------------------------------

const DashboardSchema = z
  .object({
    // e.g. defaultRefreshIntervalSeconds: z.number().int().positive().optional(),
  })
  .partial()
  .default({})

const MovesSchema = z
  .object({
    // e.g. defaultPageSize: z.number().int().positive().optional(),
  })
  .partial()
  .default({})

const QuotesSchema = z
  .object({
    // e.g. currencyDisplay: z.enum(['symbol', 'code']).optional(),
  })
  .partial()
  .default({})

const CustomersSchema = z
  .object({
    // e.g. defaultFilterKey: z.enum(['lastName', 'email', 'phone']).optional(),
  })
  .partial()
  .default({})

const DispatchSchema = z
  .object({
    // e.g. boardGrouping: z.enum(['status', 'crew', 'region']).optional(),
  })
  .partial()
  .default({})

const BillingSchema = z
  .object({
    // e.g. currencyDisplay: z.enum(['symbol', 'code']).optional(),
  })
  .partial()
  .default({})

const OperationsSchema = z
  .object({
    /// Tenant-wide longhaul client selector. Mirrored into the legacy
    /// `Tenant.longhaulClient` column on write (see handlers/settings.ts) so
    /// the cloud-direct longhaul handlers keep reading from the column they
    /// already read from. The mirror lets us collapse to a single source of
    /// truth later without churning every handler in this PR.
    longhaulClient: z.enum(LONGHAUL_CLIENTS).nullable().optional(),
    /// Domains a platform email (POST /api/v1/email/send) may be addressed to,
    /// e.g. ["nwmovers.com"]. Every `to`/`cc` address must match one exactly
    /// (case-insensitive). Unset or empty ⇒ the tenant cannot send email at all
    /// — email stays internal-only by construction (plan decision D2). Tenant
    /// admins set it; workflow runtimes cannot.
    emailAllowedRecipientDomains: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(
            /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
            'must be a bare domain like example.com',
          ),
      )
      .max(50)
      .nullable()
      .optional(),
    /// The built-in driver To Do rules this tenant turns on (task queue plan,
    /// Phase 1; @pegasus/domain DRIVER_TASK_RULES). Unset or empty ⇒ drivers
    /// get no To Do tasks — every rule is off until the tenant enables it.
    driverTaskRules: z
      .array(z.enum(DRIVER_TASK_RULES))
      .max(DRIVER_TASK_RULES.length)
      .nullable()
      .optional(),
    /// Which task store each role uses (task queue plan Phase 3a, TQ-D4):
    /// `{ "<role>": "legacy" | "cloud" }`, keys from TASK_ROLES (`operations`
    /// + the Cedar role groups). A role with no entry, and a role-less task,
    /// use legacy. Patching replaces the whole map.
    taskRouting: z
      .record(
        z.string().refine(isTaskRole, { message: `must be one of: ${TASK_ROLES.join(', ')}` }),
        z.enum(['legacy', 'cloud']),
      )
      .nullable()
      .optional(),
    /// Whether drivers may submit ETAs from the mobile app (the trip screen's
    /// Delivery / SIT-IN ETA editor and the itinerary's ETA action). Opt-in:
    /// unset, null or false ⇒ off, and both ETA write routes answer 403
    /// DRIVER_ETA_DISABLED. Read it through isDriverEtaEnabled, never directly.
    driverEtaSubmission: z.boolean().nullable().optional(),
    /// `submit-eta` driver To Do rule: ask for the arrival time this many days
    /// before the act (1-14). Unset or null ⇒ DEFAULT_ETA_LEAD_DAYS (2). Read it
    /// through etaLeadDays.
    driverEtaReminderDays: z
      .number()
      .int()
      .min(ETA_LEAD_DAYS_MIN)
      .max(ETA_LEAD_DAYS_MAX)
      .nullable()
      .optional(),
    /// Whether drivers may enter a shipment's actual weight from the mobile app.
    /// Opt-in: unset, null or false ⇒ off, and the write answers 403
    /// DRIVER_WEIGHT_DISABLED. Read it through isDriverWeightEnabled.
    driverWeightEntry: z.boolean().nullable().optional(),
    /// Whether drivers may report their own ready date and location (Ready
    /// Date / State / City on Operations → Availability) from the mobile app.
    /// Opt-in: unset, null or false ⇒ off. The app still SHOWS the ready info;
    /// the write answers 403 DRIVER_READY_DISABLED. Read it through
    /// isDriverReadyEnabled.
    driverReadySubmission: z.boolean().nullable().optional(),
    /// Whether drivers may say a shipment's paperwork was submitted from the
    /// mobile app (a MoveManager task for the move's financial coordinator).
    /// Opt-in: unset, null or false ⇒ off, and the write answers 403
    /// DRIVER_PAPERWORK_DISABLED. Read it through isDriverPaperworkEnabled.
    driverPaperworkSubmit: z.boolean().nullable().optional(),
    /// Whether drivers may write MoveManager order memos to the order's ops,
    /// customer service or finance coordinator from the mobile app (and see the
    /// memos drivers sent on that order). Opt-in: unset, null or false ⇒ off,
    /// and the routes answer 403 DRIVER_MEMOS_DISABLED. Read it through
    /// isDriverMemosEnabled.
    driverMemos: z.boolean().nullable().optional(),
    /// Whether drivers see a shipment's accessorial approvals, third-party
    /// services and crates (MoveManager's, read-only). Opt-in: unset, null or
    /// false ⇒ off, and the route answers 403 DRIVER_APPROVALS_DISABLED. Read it
    /// through isDriverApprovalsEnabled.
    driverApprovals: z.boolean().nullable().optional(),
    /// Whether drivers may open the itemized settlements and deductions behind
    /// their balances (Account → pay detail). The totals show either way. Opt-in:
    /// unset, null or false ⇒ off, and the route answers 403
    /// DRIVER_PAY_DETAIL_DISABLED. Read it through isDriverPayDetailEnabled.
    driverPayDetail: z.boolean().nullable().optional(),
    /// Whether the driver app shows a shipment's documents (the shipment
    /// screen's Documents tab and the To Do "upload document" action). Unlike
    /// the other driver flags this is opt-OUT: unset, null or true ⇒ on; only an
    /// explicit false turns it off, and the app then shows "disabled by your
    /// organization" instead. GET /me/tasks also drops the upload rules when off.
    /// Otherwise app-only: the documents API is shared with office users and does
    /// not enforce it. Read it through isDriverDocumentsEnabled.
    driverDocuments: z.boolean().nullable().optional(),
    /// Whether drivers may Accept or Decline a trip Offered to them from the
    /// mobile app. Both are provisional: the trip's planner approves or rejects
    /// them, and only an approved Accept moves the trip to Accepted. Opt-in:
    /// unset, null or false ⇒ off, and the driver routes answer 403
    /// DRIVER_TRIP_ACCEPT_DISABLED. Read it through isDriverTripAcceptEnabled.
    driverTripAccept: z.boolean().nullable().optional(),
  })
  .partial()
  .default({})

// ---------------------------------------------------------------------------
// Root schema
// ---------------------------------------------------------------------------

// No root-level `.default({})` — each section already carries its own default,
// so passing `{}` to .parse() hydrates the full tree. A root default would
// fight TypeScript (it'd want to provide all section defaults explicitly) for
// no behavioral gain.
export const AppSettingsSchema = z.object({
  dashboard: DashboardSchema,
  moves: MovesSchema,
  quotes: QuotesSchema,
  customers: CustomersSchema,
  dispatch: DispatchSchema,
  billing: BillingSchema,
  operations: OperationsSchema,
})

export type AppSettings = z.infer<typeof AppSettingsSchema>

/** Driver ETA submission is opt-in: only an explicit `true` turns it on. */
export function isDriverEtaEnabled(settings: AppSettings): boolean {
  return settings.operations.driverEtaSubmission === true
}

/** `submit-eta`'s lead time: the tenant's days, or the default. */
export function etaLeadDays(settings: AppSettings): number {
  return settings.operations.driverEtaReminderDays ?? DEFAULT_ETA_LEAD_DAYS
}

/** Driver ready-date reporting is opt-in: only an explicit `true` turns it on. */
export function isDriverReadyEnabled(settings: AppSettings): boolean {
  return settings.operations.driverReadySubmission === true
}

/** Driver actual-weight entry is opt-in: only an explicit `true` turns it on. */
export function isDriverWeightEnabled(settings: AppSettings): boolean {
  return settings.operations.driverWeightEntry === true
}

/** Driver "paperwork submitted" is opt-in: only an explicit `true` turns it on. */
export function isDriverPaperworkEnabled(settings: AppSettings): boolean {
  return settings.operations.driverPaperworkSubmit === true
}

/** Driver order memos are opt-in: only an explicit `true` turns them on. */
export function isDriverMemosEnabled(settings: AppSettings): boolean {
  return settings.operations.driverMemos === true
}

/** Driver approvals are opt-in: only an explicit `true` turns them on. */
export function isDriverApprovalsEnabled(settings: AppSettings): boolean {
  return settings.operations.driverApprovals === true
}

/** Driver pay detail is opt-in: only an explicit `true` turns it on. */
export function isDriverPayDetailEnabled(settings: AppSettings): boolean {
  return settings.operations.driverPayDetail === true
}

/** Driver trip accept / decline is opt-in: only an explicit `true` turns it on. */
export function isDriverTripAcceptEnabled(settings: AppSettings): boolean {
  return settings.operations.driverTripAccept === true
}

/** Driver documents are opt-OUT: only an explicit `false` turns them off. */
export function isDriverDocumentsEnabled(settings: AppSettings): boolean {
  return settings.operations.driverDocuments !== false
}

/** Partial-update payload accepted by PATCH /settings/app. Same shape as the
 *  root, but every section is optional and inner objects are partial — a
 *  caller can send `{ operations: { longhaulClient: 'qmm' } }` and leave the
 *  other six sections alone. */
export const AppSettingsPatchSchema = z
  .object({
    dashboard: DashboardSchema.optional(),
    moves: MovesSchema.optional(),
    quotes: QuotesSchema.optional(),
    customers: CustomersSchema.optional(),
    dispatch: DispatchSchema.optional(),
    billing: BillingSchema.optional(),
    operations: OperationsSchema.optional(),
  })
  .strict()

export type AppSettingsPatch = z.infer<typeof AppSettingsPatchSchema>

// ---------------------------------------------------------------------------
// Repo — the swap seam
// ---------------------------------------------------------------------------

/** Reads the tenant's appSettings JSON, parses-with-defaults, and returns a
 *  fully-typed object. Throws PrismaClientKnownRequestError if the tenant
 *  doesn't exist (let the handler decide whether to translate that to 404). */
export async function getAppSettings(db: PrismaClient, tenantId: string): Promise<AppSettings> {
  const row = await db.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { appSettings: true },
  })
  // The Json column can be anything in TS terms; zod is the guard. Unknown
  // keys are stripped silently (zod's default), which is fine for a forwards-
  // compatible schema.
  return parseAppSettings(row.appSettings)
}

/** Parse-with-defaults for a raw `Tenant.appSettings` value a handler already
 *  selected alongside other tenant columns (saves the second tenant read
 *  getAppSettings would make). */
export function parseAppSettings(raw: unknown): AppSettings {
  return AppSettingsSchema.parse(raw ?? {})
}

/** Deep-merges `patch` into the tenant's current appSettings, revalidates the
 *  result, and writes it back. Section-level objects are merged shallowly:
 *  patching `{ operations: { longhaulClient: 'qmm' } }` keeps any other
 *  `operations.*` keys intact. */
export async function updateAppSettings(
  db: PrismaClient,
  tenantId: string,
  patch: AppSettingsPatch,
): Promise<AppSettings> {
  const current = await getAppSettings(db, tenantId)
  const next = mergeAppSettings(current, patch)
  await db.tenant.update({
    where: { id: tenantId },
    data: { appSettings: next as unknown as object },
  })
  return next
}

/** Exported for tests + the handler that needs to compute the merged value
 *  before writing the mirror column. Pure: doesn't touch the DB. */
export function mergeAppSettings(current: AppSettings, patch: AppSettingsPatch): AppSettings {
  const merged: AppSettings = {
    dashboard: { ...current.dashboard, ...(patch.dashboard ?? {}) },
    moves: { ...current.moves, ...(patch.moves ?? {}) },
    quotes: { ...current.quotes, ...(patch.quotes ?? {}) },
    customers: { ...current.customers, ...(patch.customers ?? {}) },
    dispatch: { ...current.dispatch, ...(patch.dispatch ?? {}) },
    billing: { ...current.billing, ...(patch.billing ?? {}) },
    operations: { ...current.operations, ...(patch.operations ?? {}) },
  }
  // Re-parse so any cleared fields (set to undefined by the spread) drop out
  // and the result is a clean, fully-typed AppSettings.
  return AppSettingsSchema.parse(merged)
}
