# Driver To Do gaps: hide impossible uploads, add trip response / weight / paperwork

**Branch:** `feat/driver-todo-gaps`
**Goal:** every driver To Do can be completed, and the driver actions the office waits on have one.
**Approval:** Steve, 2026-12-30 ("write the plan and execute with /workstream-start"), for the scope
proposed in that session: the Driver Documents bug first, then three new rules.

## Problem

- `submit-bol` / `submit-weight-ticket` still appear when `operations.driverDocuments` is `false`.
  Tapping Upload only shows "disabled by your organization", so the driver can't complete them.
- Accept/Decline an offered trip, entering the actual weight and "I've submitted the paperwork"
  have no To Do.

## Design

New rules (all off until a tenant enables them; each also needs its driver setting):

| Rule               | Asks when                                                                                             | Clears when                       | Needs                                | Target                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------ | ------------------------------------------- |
| `respond-to-trip`  | a trip is Offered to the driver and they may answer (`tripResponseBlocker` null, planner has a login) | they answer, or it leaves Offered | `driverTripAccept`                   | `respond-trip` → `/trip/:id`                |
| `submit-weight`    | a longhaul LOAD / R19O is done and `sales.weight` is null or 0                                        | a weight is saved                 | `driverWeightEntry`                  | `enter-weight` → `WeightEntryModal`         |
| `submit-paperwork` | a longhaul RDEL / XDEL is done and the order has no finished submission                               | submitted or received             | `driverPaperworkSubmit` + site ready | `submit-paperwork` → `PaperworkSubmitModal` |

Decisions made here (defaults; easy to change):

- **Trip task is due today**, so it counts in the badge at once and is never "overdue". Key
  `task:respond-to-trip:<tripId>:trip`. `TaskSpec.orderNum` becomes `number | null` (null here).
- **A trip task can't be blocked** ("Can't do it" is hidden; the API answers 409
  `TASK_NOT_BLOCKABLE`): Decline with a reason is that answer, and blocking notifies by order.
- **No trip task when the planner has no Pegasus login:** the driver could not answer it.
- Only trips starting on or after today - 14 days (or with no start) ask, like every other rule.
- **Weight and paperwork are longhaul only** (longhaul activities and order-assigned), like the
  weight ticket. A local job goes to no van line.
- Paperwork waiting over 24 hours does not ask again; "submitted" is the driver's part done.
- **Old app builds never receive a new target**: each is gated on `?supports=`.
- Reads: still ONE legacy batch. Offered trips (with the planner's Windows username) are an extra
  statement in it, only when the rule is effective; the weight is an extra column on the two
  longhaul sources. Paperwork and responses are Postgres. A failed read produces no task and is
  reported in `meta.unavailable`.

No schema change, no migration, no new route.

## Steps

- [x] Tests, then fix: `me-tasks` drops both upload rules when Driver Documents is off (own commit)
- [x] Domain tests (`tasks.test.ts`), failing
- [x] Domain rules, targets, labels (`packages/domain/src/tasks/index.ts`)
- [x] API tests: itinerary fetch / rows, planner match, `me-tasks` (gates, supports, block refusal)
- [x] API: `lib/itinerary/*`, `lib/trip-planner-user.ts`, `lib/tasks/driver-task-facts.ts`, `me-tasks.ts`
- [x] Settings card tests, then `DriverTaskRules/index.tsx` (lock + hint per missing setting)
- [x] Mobile tests, then `todo.tsx`, `utils/tasks.ts`, `taskService.ts`, `BlockTaskModal.tsx`
- [x] Docs: `apps/mobile/README.md`, PATTERNS.md (target list), DECISIONS.md
- [x] `npm test`, typecheck, lint; e2e
- [x] Self-review, archive plan, PR, auto-merge

## Files

Modified: `packages/domain/src/tasks/index.ts` (+ test), `apps/api/src/handlers/me-tasks.ts` (+ test),
`apps/api/src/lib/tasks/driver-task-facts.ts`, `apps/api/src/lib/trip-planner-user.ts` (+ test),
`apps/api/src/lib/itinerary/{fetch,types,longhaul-activity-rows,order-assigned,local-job-tokens}.ts`
(+ tests), `apps/tenant-web/src/features/settings/app/DriverTaskRules/index.tsx` (+ test),
`apps/mobile/app/(drawer)/todo.tsx` (+ test), `apps/mobile/src/{utils/tasks,services/taskService}.ts`
(+ tests), `apps/mobile/src/components/BlockTaskModal.tsx`, docs above.

SDK: none. Built-in driver rules have no SDK surface (task queue plan, Phase 1).

## Risks

- `GET /me/itinerary` items gain `actualWeight` (additive).
- Drivers see the new rules only after an app store build. The upload fix needs no app build.
- Real-tenant SQL can't be run from here (AWS SSO expired). The batch was run on SQL Server 2022 with
  stub tables and returned the right rows; the columns used are ones existing
  handlers already read.

## After merge

EAS build (Android + iOS), enable rules per tenant, phone check.
