# Driver To Do: "Enter your ETA" rule (`submit-eta`), lead days configurable

**Branch:** `feat/driver-eta-reminder-rule` (worktree via /workstream-start)
**Goal:** a fourth built-in driver To Do rule that asks the driver to enter their arrival time
(window) for an upcoming act N days before it (N = tenant setting, default 2), and drops off
by itself once the window exists.

## Context (so a fresh agent needn't re-read the codebase)

- Driver To Do = `GET /api/v1/me/tasks` (`apps/api/src/handlers/me-tasks.ts`). Nothing is
  stored: tasks are computed on read by pure rules in `packages/domain/src/tasks/index.ts`
  (`DRIVER_TASK_RULES`, `evaluateDriverTasks`) from the driver's itinerary
  (`apps/api/src/lib/itinerary/fetch.ts`, one legacy read) + facts
  (`apps/api/src/lib/tasks/driver-task-facts.ts`). Only snooze/dismiss/blocked is stored
  (`TaskState`, keyed by `task:<rule>:<orderNum>:<item>`).
- Tenant enables rules in `operations.driverTaskRules` (`apps/api/src/lib/app-settings.ts`),
  edited in tenant-web `features/settings/app/DriverTaskRules`. All off by default.
- `me-tasks` today reads the itinerary only from `today-14` to `today` (past acts). The new
  rule needs future acts: `to = today + leadDays`.
- **Two ETA stores**, and the mobile app already routes between them
  (`apps/mobile/app/(drawer)/itinerary.tsx` `editEta`):
  - **Longhaul trip activity** (`source.kind = 'longhaul-activity'`): ETA is legacy
    (`estimated_date` + arrival window), written by
    `PATCH /onprem/longhaul/driver/activities/:id/eta`
    (`handlers/longhaul-cloud/driver-activity-eta.ts`), on the trip screen
    (`app/trip/[id].tsx`, `EtaEditorModal`). Driver may set it ONLY on `RDEL` / `SITIN`
    (`DRIVER_ETA_ACTIVITY_CODES`), and only when the activity is on a trip (`tripId != null`).
    Types with `isHasETA = false` take a window only.
  - **Local job / order-assigned act**: ETA is a Pegasus act fact (basis `ETA`,
    `lib/itinerary/act-facts.ts`), written by the itinerary ETA PUT
    (`myItineraryEtaHandler`), edited with `ItineraryEtaModal`.
- Both ETA writes are gated by the opt-in `operations.driverEtaSubmission`
  (`isDriverEtaEnabled`); off ⇒ 403 `DRIVER_ETA_DISABLED`.
- **Old-app hazard:** the shipped mobile app's `todo.tsx` `doTask` treats every target that
  isn't `upload-document` as mark-done. An old build receiving an ETA task would MARK THE ACT
  DONE on tap. The API must emit the new rule only to clients that say they understand it.

## Decisions

- **D1 Lead days (Steve, 2026-12-09):** new setting `operations.driverEtaReminderDays`, integer 1–14, unset ⇒ 2.
  One value per tenant (not per act type).
- **D2 Which acts:** `today <= act.day <= today + N`, not done (`doneState === false`).
  - Longhaul: only `RDEL` / `SITIN` on a trip (the only ETAs a driver can set). NOTE: `SITIN`
    is in `STORAGE_CODES` (`lib/itinerary/values.ts`), so `kind = 'storage'` and
    `isDriverAct` rejects it. This rule must match longhaul acts by code + `known`, NOT via
    `isDriverAct`, or Delivery-to-storage is silently dropped.
  - Local / order-assigned: every `isDriverAct` act.
  - On longhaul trips, pack/load/etc. get no reminder (driver can't set those ETAs).
- **D3 Satisfied by an arrival TIME WINDOW (Steve, 2026-12-09)** — a date alone does not
  clear the task:
  - longhaul (`RDEL` / `SITIN`): legacy `arrivalWindow` set (`arrival_window_start/end`,
    #668 columns). Set by the driver's trip-screen editor or by dispatch on the Gantt —
    either counts (it is the same legacy field).
  - local / order-assigned: the driver's own ETA fact WITH a window (`assertion.eta.window`).
    A dispatcher's local-job arrival window does NOT count. Act facts unreadable ⇒
    `unknown` ⇒ no task (fail closed, as today).
  - Task title says so: "Enter your arrival time for <act>", and the mobile editors should
    make the window easy to add (ItineraryEtaModal: open with the window toggle on).
- **D4 Due day (Steve, 2026-12-09):** `act.day - N`, so it shows under "Today" on the reminder day and "Overdue"
  after that until entered. One task per act (key `task:submit-eta:<order>:<itemKey>`).
- **D5 ETA submission off ⇒ rule inert:** the API drops `submit-eta` from the effective rule
  set when `driverEtaSubmission` is off (meta.enabledRules reflects that); the settings UI
  disables the checkbox with a hint pointing at Driver ETAs.
- **D6 Client opt-in:** `GET /me/tasks?today=…&supports=enter-eta`. Without it the rule is
  skipped for that request (mobile client sends no app-version/capability header today).
  The block route re-evaluates WITH `submit-eta` included regardless of `supports` (a
  client can only block a key it was shown, so no hazard; no flag threading).

## Checklist

- [x] 1. Domain (`packages/domain/src/tasks/index.ts`, TDD in `__tests__/tasks.test.ts`)
  - add `'submit-eta'` to `DRIVER_TASK_RULES` + label "Enter arrival times before upcoming acts"
  - move `DRIVER_ETA_ACTIVITY_CODES` (RDEL, SITIN) into domain; API re-exports/imports it
  - `TaskAct` gains `tripId: number | null` and `arrivalTimeSet: boolean | 'unknown'` (computed in the API per D3)
  - `DriverTaskFacts` gains `etaLeadDays: number`
  - `TaskTarget` gains `{ kind: 'enter-eta'; itemKey; day; tripId: number | null }`
  - `submitEta(f)` per D2–D4; wire into `evaluateDriverTasks`
  - export `DEFAULT_ETA_LEAD_DAYS = 2`, `ETA_LEAD_DAYS_MAX = 14`
- [x] 2. API settings: `driverEtaReminderDays` int 1..14 nullable in `OperationsSchema` +
      `etaLeadDays(settings)` helper; schema test.
- [x] 3. API facts: `taskActFrom` computes `tripId` + `arrivalTimeSet` per D3.
- [x] 4. API `me-tasks.ts`: parse `supports`; effective rules = enabled − (`submit-eta` unless
      ETA submission on AND client supports `enter-eta`); itinerary `to = today + N` only when
      `submit-eta` is effective (else unchanged); `meta.to` reflects it. Blocking path: evaluate
      with `submit-eta` included (ETA setting still applies). Integration tests: rule off,
      ETA setting off, no `supports`, longhaul RDEL/SITIN with/without arrival window (estimated date alone ⇒ still open),
      other longhaul codes and tripless activities ignored, local act with no ETA / date-only
      ETA / ETA with window, facts unreadable, N boundary (day = today+N in,
      today+N+1 out), past act not included.
- [x] 5. (skipped: `/me/tasks` is not in openapi-spec.ts) OpenAPI: document `supports` + `enter-eta` target if `/me/tasks` is in the spec
      (it currently is not — then skip).
- [x] 6. tenant-web `DriverTaskRules`: new checkbox; number input "Remind N days before"
      (1–14) shown when checked; checkbox disabled + hint when Driver ETAs is off. Tests.
- [x] 7. Mobile: `taskService` sends `supports=enter-eta` on GET; `todo.tsx` handles
      `enter-eta`: `tripId` ⇒ `router.push('/trip/<id>')`; else load that day's itinerary item by
      key and open `ItineraryEtaModal`, save via `ItineraryService.setEta`, refresh. Make
      `doTask` exhaustive (unknown kind ⇒ no-op + log, never mark-done). Jest tests.
- [x] 8. Docs: `dolas/agents/project/PATTERNS.md` / `GOTCHAS.md` — the old-app target
      hazard and the `supports` opt-in pattern.
- [~] 9. Gates: `npm run typecheck`, `npm test` (domain, api with local Postgres, tenant-web,
  mobile), lint. Archive plan → `plans/completed/`, PR via /workstream-finish.

## Files

Modify: `packages/domain/src/tasks/index.ts`, `packages/domain/src/tasks/__tests__/tasks.test.ts`,
`packages/domain/src/index.ts` (exports), `apps/api/src/lib/app-settings.ts` (+test),
`apps/api/src/lib/tasks/driver-task-facts.ts` (+test), `apps/api/src/handlers/me-tasks.ts`
(+test), `apps/api/src/handlers/longhaul-cloud/driver-activity-eta.ts` (import codes),
`apps/tenant-web/src/features/settings/app/DriverTaskRules/index.tsx` (+test),
`apps/tenant-web/src/api/queries/app-settings.ts` (type), `apps/mobile/src/services/taskService.ts`,
`apps/mobile/app/(drawer)/todo.tsx`, `apps/mobile/src/types/tasks.ts` (if needed), mobile tests,
`dolas/agents/project/PATTERNS.md`, `GOTCHAS.md`.
No Prisma migration (settings are JSON). No infra change. No SDK change (driver To Do is not
an integrations/workflows surface).

## Risks / side effects

- **Wider itinerary read** when the rule is on: `today-14 .. today+N` instead of `..today`.
  Still one legacy batch; `ITINERARY_ROW_CAP` 1000 per source is far above a driver's 3 weeks.
- **Mobile release needed** for drivers to see the rule (EAS build, Android + iOS). Until
  then old builds simply don't get it (D6) — the API can ship first, safely.
- A dispatcher-set longhaul arrival window clears the task (D3). Check NW data after rollout
  for how often dispatch pre-fills it.
- Tenant must enable both Driver ETAs and the rule; nothing changes for anyone until they do.

## Outcome (2026-12-09)

Built as planned. Deviations and details:

- Domain: `TaskAct.arrivalTimeSet` (not `etaSet`); `ETA_LEAD_DAYS_MIN` exported too.
  `DRIVER_ETA_ACTIVITY_CODES` is now a domain `ReadonlySet`; the API ETA route imports and
  re-exports it (mobile keeps its own copy in `src/utils/driver-eta.ts`, untouched).
- API: `supports` parsed as a comma list; the block route evaluates with every target.
  `/me/tasks` is not in the OpenAPI spec, so step 5 was a no-op.
- tenant-web: the `submit-eta` checkbox is disabled while Driver ETAs is off (unless already
  on, so it can be turned off); the lead-days input appears when checked; PATCH sends
  `driverEtaReminderDays` only when changed. New test file `DriverTaskRules/__tests__`.
- Mobile: button label "Enter time"; a tripless act loads its itinerary day to get the item,
  then opens `ItineraryEtaModal` with `windowByDefault`; unknown targets are a logged no-op.
- Gates (local): `npm run typecheck`, lint, and tests for domain / api (394 files, local
  Postgres) / tenant-web / mobile all green. Coverage `autoUpdate` raised floors in
  `apps/api` and `packages/domain` vitest configs locally; restored to main's values per the
  "local ratchet ≠ hook" rule (not committed).

## Owed after merge

- Mobile release (EAS, Android + iOS) before drivers see the rule; old builds never get it.
- Per tenant: enable Driver ETAs + "Enter arrival times before upcoming acts", set lead days.
- Staging check with a mapped driver (longhaul RDEL on a trip, and a local job).
- After rollout: check NW for how often dispatch pre-fills longhaul arrival windows (D3).
