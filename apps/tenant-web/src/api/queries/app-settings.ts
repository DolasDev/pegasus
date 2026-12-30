// ---------------------------------------------------------------------------
// Tenant-wide App Settings — TanStack Query bindings
//
// Mirror of apps/api/src/lib/app-settings.ts. The types are duplicated rather
// than imported to keep the tenant-web build independent of the api package
// (the repo has no shared "client types" package today — every queries module
// declares its DTOs locally; see queries/driver-planning.ts for the same
// pattern).
// ---------------------------------------------------------------------------

import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import type { DriverTaskRuleId } from '@pegasus/domain'
import { apiFetch } from '@/api/client'

// ---------------------------------------------------------------------------
// Types — must stay in sync with AppSettingsSchema on the API side. Each
// section is an open object so the UI can add new optional fields without
// touching this file in lockstep.
// ---------------------------------------------------------------------------

export type LonghaulClient = 'nwi' | 'qmm' | 'rvs'

/** A task store: MoveManager (`legacy`) or Pegasus (`cloud`). */
export type TaskStore = 'legacy' | 'cloud'

export interface OperationsSettings {
  longhaulClient?: LonghaulClient | null
  /** Domains platform email may be sent to; unset/empty ⇒ email disabled. */
  emailAllowedRecipientDomains?: string[] | null
  /** Built-in driver To Do rules turned on; unset/empty ⇒ drivers get no tasks. */
  driverTaskRules?: DriverTaskRuleId[] | null
  /** Drivers may submit ETAs from the mobile app; opt-in — only `true` enables it. */
  driverEtaSubmission?: boolean | null
  /** `submit-eta` lead time, 1-14 days; unset ⇒ 2. */
  driverEtaReminderDays?: number | null
  /** Drivers may enter actual weights from the mobile app; opt-in — only `true` enables it. */
  driverWeightEntry?: boolean | null
  /** Drivers may report submitted paperwork from the mobile app; opt-in — only `true` enables it. */
  driverPaperworkSubmit?: boolean | null
  /** Drivers may write order memos to the order's coordinators from the mobile app; opt-in — only `true` enables it. */
  driverMemos?: boolean | null
  /** Drivers see a shipment's approvals, third-party services and crates; opt-in — only `true` enables it. */
  driverApprovals?: boolean | null
  /** Drivers may open the settlements and deductions behind their balances; opt-in — only `true` enables it. */
  driverPayDetail?: boolean | null
  /** Drivers may Accept / Decline an offered trip (the planner approves); opt-in — only `true` enables it. */
  driverTripAccept?: boolean | null
  /** Driver app shows shipment documents; opt-OUT — on unless explicitly `false`. */
  driverDocuments?: boolean | null
  /** Drivers may report their own ready date/location from the mobile app; opt-in — only `true` enables it. */
  driverReadySubmission?: boolean | null
  /** Which store each role's new tasks use; a role with no entry uses legacy. */
  taskRouting?: Record<string, TaskStore> | null
}

export interface AppSettings {
  dashboard: Record<string, never> & object
  moves: Record<string, never> & object
  quotes: Record<string, never> & object
  customers: Record<string, never> & object
  dispatch: Record<string, never> & object
  billing: Record<string, never> & object
  operations: OperationsSettings
}

/** Sparse patch — any subset of sections; inside each section every field is
 *  optional. The API rejects unknown section keys (strict), so adding a new
 *  section on the FE without the corresponding API change will fail loudly. */
export type AppSettingsPatch = Partial<{
  dashboard: AppSettings['dashboard']
  moves: AppSettings['moves']
  quotes: AppSettings['quotes']
  customers: AppSettings['customers']
  dispatch: AppSettings['dispatch']
  billing: AppSettings['billing']
  operations: OperationsSettings
}>

// ---------------------------------------------------------------------------
// Query keys + options
// ---------------------------------------------------------------------------

export const appSettingsKeys = {
  all: ['app-settings'] as const,
  detail: () => [...appSettingsKeys.all, 'detail'] as const,
}

// apiFetch already unwraps the `{ data }` envelope from the API — the type
// parameter is the type of `data` itself, not the wrapper. See queries/
// driver-planning.ts for the same convention.
export const appSettingsQueryOptions = queryOptions({
  queryKey: appSettingsKeys.detail(),
  queryFn: () => apiFetch<AppSettings>('/api/v1/settings/app'),
})

// ---------------------------------------------------------------------------
// Mutation — partial update; primes the query cache with the merged response
// so subscribers (any open section page) re-render immediately.
// ---------------------------------------------------------------------------

export function useUpdateAppSettings() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (patch: AppSettingsPatch) =>
      apiFetch<AppSettings>('/api/v1/settings/app', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),
    onSuccess: (data) => {
      qc.setQueryData(appSettingsKeys.detail(), data)
    },
  })
}
