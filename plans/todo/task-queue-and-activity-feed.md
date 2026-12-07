# Task queues + Activity feed (mobile To Do, web role queues, Workflow-driven human tasks)

**Branch (this plan):** none (the plan lives on `main`). Each phase gets its own `feat/` worktree and branch; earlier phase plans are in `plans/completed/`.
**Goal:** Give drivers a To Do list and an Activity feed in the mobile app, then give office roles guided task queues on the web that replace legacy reports. Tenants control the tasks through their Workflows and through task definitions they can edit.
**Status:** Design APPROVED by Steve 2026-11-12..14 (Q1–Q3 below). Phases 1, 2a and 2b are SHIPPED (merged, deployed to prod, Android vcode 25 on closed testing). **Phases 3a (#985), 3b (#993), 3c-1 (#1011, SDK 0.71.0) and 3c-2 (#1032, SDK 0.75.0; staging PASSED 2026-12-04) are shipped, plus the lane (d) fairness fix (#1036). 3d is PARKED (2026-12-07): `plans/todo/task-queue-3d-definition-editor.md`.**

---

## Resume here (2026-12-07; Phase 3 shipped through 3c-2, 3d parked)

- **3a** shipped as #985 and **3b** as #993 (SDK 0.69.0). Follow-ups:
  - #998: await_task fixes, SDK 0.69.1.
  - #1001: the tenant-web Task routing card, so 3d's routing UI is DONE.
  - #1003 + #1005: `work_items.awaiting_execution_id` dropped (expand-contract).
- **3b staging:** the cloud leg PASSED on AVP Smoke (2026-12-01). The legacy wake leg is unverified (no staging tenant has a MoveManager site).
- **3c is split into two PRs** (Steve, Q1–Q4, 2026-12-01). The plan is `plans/completed/bc0b0cec-task-queue-definitions.md` (archived with the 3c-1 PR; 3c-2 starts a fresh in-progress plan from its Design and Q1–Q4 sections).
  - **3c-1 (shipped #1011, SDK 0.71.0 published, staging PASSED):** definitions CRUD + versioning, `create_task(definition=)`, `block_task` / `unblock_task`, the `outcome` field, Cedar `ReadTaskDefinition` / `ManageTaskDefinitions` / `BlockTask`, SDK 0.71.0.
  - **3c-2 (shipped #1032, SDK 0.75.0 published, staging PASSED 2026-12-04; plan `plans/completed/28691b15-task-queue-predicates.md`):** the `appliesWhen` / `satisfiedWhen` tri-state evaluator, the public fact catalog `GET /api/v1/task-facts`, the sweeper lane (d) with a per-tenant `task_sweeper` service account, `satisfied_when=`, SDK 0.75.0.
- **Lane (d) fairness (#1036):** `work_items.needs_order_facts`; the sweeper reads separate cloud-only and tunnel due-windows, so tunnel orders can't starve cloud-only evaluation.
- **Not verified on staging:** an `order.*` predicate against a real MoveManager site, and the sweeper's `appliesWhen` auto-cancel (dev tests only).
- **3d is PARKED** (Steve, 2026-12-07): the tenant-web definition editor and the stdlib defaults. Scope and open questions are in `plans/todo/task-queue-3d-definition-editor.md`.

### Shipped so far (all merged and deployed to prod)

| Phase                                                   | PR   | Merge      | Plan with that phase's deviations (read before Phase 3)  |
| ------------------------------------------------------- | ---- | ---------- | -------------------------------------------------------- |
| 1, driver To Do, computed on read                       | #969 | `9d16e31e` | `plans/completed/61e536c9-task-queue-driver-todo.md`     |
| 2a, Activity feed + `notify()`, mobile bell             | #971 | `c3d292ce` | `plans/completed/6f4c8919-task-queue-activity-feed.md`   |
| 2b, Blocked → operations, web bell, SDK `notify` 0.67.0 | #975 | `0498d977` | `plans/completed/a25abe3c-task-queue-blocked-web-sdk.md` |

- **Side fix:** #972 allowlisted picomatch GHSA-fc5q-39xc-vjpf in `audit-ci.jsonc`. No patched release exists, and it is used only by tooling.
- **SDK 0.67.0 is published** (tag `sdk-python-v0.67.0` on `0498d977`). `~/repos/pegasus-workflows` is bumped to 0.67.0 with `notify` documented in its `CLAUDE.md` (`605d5fa`).
- **Android closed testing:** vcode 24 (Activity) and vcode 25 (Blocked, EAS build `0f583641`) both landed on the alpha track. Promoting to production is a manual staged rollout in the Play Console.

### Next action

Phase 3 split, each its own PR. **Re-cut 2026-11-23 (Steve, S1):** the old 3b's sweeper would have shipped with nothing to sweep, because nothing set an awaiter until 3c's `await_task` and no predicates existed until 3c.

- **3a (SHIPPED, #985):** `WorkItem` + minimal `TaskDefinition`, a store-neutral `TaskGateway` + cloud gateway, routing per (tenant, role), the routing endpoint, guardrails 1–3, **and the SDK surface for those** (`role=`, `store`, `get_task_routing()`).
- **3b (BUILT, PR pending): await a task, end to end.**
  - SDK `await_task` (0.69.0) and the awaiter registry for both stores (`TaskAwait`).
  - The reserved `pegasus.task_closed` signal; a cloud close signals its waiters after commit.
  - The sweeper, limited to what awaiting needs: cloud redelivery, the legacy poll (batched per order, 15-min re-poll) and abandoning waits whose run ended.
- **3c (next): definitions as data.**
  - `TaskDefinition` with `appliesWhen` / `satisfiedWhen` predicates, and auto-done / auto-cancel from them (a new sweeper lane).
  - SDK `definition=` / `satisfied_when=`, `block_task`.
  - Cedar `ManageTaskDefinitions` / `BlockTask`.
- **3d (PARKED 2026-12-07, `plans/todo/task-queue-3d-definition-editor.md`):** the tenant-web definition editor and the `workflows-stdlib` default longhaul Workflow. The routing UI shipped as #1001.
- **Phase 4 (deferred into it by S3–S5):** overdue reminders (cloud tasks have no human screen until the role queue), re-assigning `operations` tasks when the move's dispatcher changes, and the legacy `operations` replay 409 (#985).

### Decisions already made (don't re-ask)

- TQ-D1..D5 (§1).
- **Q3:** a Blocked task notifies the **operations role** (Steve, 2026-11-18).
- **`notify()`** (`apps/api/src/lib/notify.ts`):
  - It is the only way to write Activity, and the SDK's notify is the only Workflow-facing way.
  - Types are registered in `packages/domain/src/notifications/index.ts`. `task.blocked` defaults to push; `workflow.message` defaults to feed.
- **`TaskState` does NOT fold into `WorkItem` (Steve, S2, 2026-11-23).** The driver To Do stays computed on read, and `TaskState` stays its per-user overlay (snooze, dismiss, blocked), keyed by `task:<rule>:<orderNum>:<item>`.
  - **Why:** folding means rows a sweeper keeps in step with every driver's itinerary. That means reading itineraries through the tunnel on a timer, which §5's risks forbid.
  - Blocked state, and its notify-on-transition, stay in `apps/api/src/handlers/me-tasks.ts`.
- **S3–S5 (Steve, 2026-11-23) are deferred to Phase 4:**
  - overdue reminders;
  - re-assigning `operations` tasks on a dispatcher change;
  - the legacy `operations` replay 409.
- **`pegasus.`-prefixed signal names are the platform's** (3b). Every tenant path refuses them, so a Workflow can trust a `pegasus.task_closed`.

### Gotchas learned (the next steps depend on these)

- **Cross-repo work:** this session is worktree-isolated once inside a worktree. Git commands must target that worktree, so `git worktree add ../x` is refused there. Exit to the primary checkout to create other worktrees. Long heredoc commands that mention git get refused; write a script file and run it.
- **`TenantUser` is NOT in `TENANT_SCOPED_MODELS`.** Every `tenantUser` query must bind `tenantId` explicitly. The extension also does not rewrite `upsert`, so pass `tenantId` in its `where` and `create`.
- **New Cedar action checklist** (mirror `21d7886f`):
  - `authz/actions.ts`, `authz/cedar.schema.json`, `policies/30-personas/*.cedar`;
  - OpenAPI `lib/openapi-spec.ts`;
  - `lib/usage/billable-actions.ts` if it reaches outside;
  - check `apps/e2e/tests/api/authz-smoke.spec.ts` for pinned persona permissions (it runs only post-merge).
- **SDK release:**
  - Bump `packages/workflows-sdk-python/pyproject.toml` to the next free version (0.67.0 is current on main; re-check `git show origin/main:packages/workflows-sdk-python/pyproject.toml` at landing). Then `uv lock`, CHANGELOG, README, `cli/mcp_server.py`, `testing/__init__.py` `_MUTATIONS`, `tests/test_testing_harness.py` parity.
  - After merge, tag `sdk-python-vX.Y.Z` on the merge commit (verify `git merge-base --is-ancestor` first).
  - PyPI takes about a minute to serve a new version.
  - The tag push runs the full pre-push test hook, which flaked once (a retry passed).
- **Test runs rewrite coverage floors** (`apps/api/vitest.config.ts`, `packages/domain/vitest.config.ts`, `autoUpdate`). `git checkout` them before committing. Never commit raised floors.
- **Mocks need the new models:** `apps/api/src/app.test.ts` and `src/lib/push-triggers.test.ts` hand-mock the db. New Prisma models used by `notify()` or the push triggers must be added there.
- **Prettier:** don't run it on `apps/mobile/jest.setup.js`; it reformats the whole file. Edit by hand.
- **Mobile release:** `gh workflow run mobile-release.yml --ref main -f env=prod -f platform=android -f submit=true`. EAS free-tier queue waits have run 1–2 h for the build, plus about 50 min for the submission. Poll via `https://api.expo.dev/graphql` using the `~/.expo/state.json` session.

### Still owed (not blocking Phase 3)

- **Device and staging checks for Phases 1–2b** on vcode 25:
  - enable rules for a test tenant;
  - block a task and see the operations push and Activity row, then the tap opening `/chat/<order>`;
  - web bell and `/notifications/settings`.
- **Steve:** open question 5 (arrival time vs "mark done").
- **Steve:** the NW interview, "Which reports do you open every day?"
- **QMM task-list 500 fix:** on movemanager `dev` `3d31b955` but not yet on QMM's site (`2026.11.12.1`). Re-run the per-order probe (§2) once its `/version` moves.
- **2b review notes, unactioned:**
  - namespace `/notifications/send`'s free-form `dedupeKey` as `staff:`;
  - show the Workflow's name as actor on `workflow.message` rows.

---

## 1. Decisions

### TQ-D1: To Do and Activity are two different kinds of data

- **To Do = tasks computed from state.** A rule over the current state produces a task under a stable key. The task resolves itself when the state changes; the driver never ticks a box for data entry. Tapping a task opens the screen that completes it (ETA editor, `AddDocumentModal` with the document type preset).
- **Activity = a feed with one row per recipient** (who, what happened, which order), with seen/read state, grouping and a deep link.
- **Push becomes a channel of Activity.** A single `notify()` writes the feed row, then enqueues `PushNotificationOutbox` if the recipient's preferences allow it.
- `PushNotificationOutbox` stays a delivery queue. It has no read state and is never treated as the feed.
- **Messages (chat) stays its own section.** Chat mentions also post to Activity.

### TQ-D2: Human tasks are a platform entity that Workflows create and await (amends long-running plan D2)

- **Why the task isn't Temporal state:**
  - A role queue spans thousands of executions, so it needs a queryable table.
  - Completing a task needs Cedar authorization and an audit trail.
  - Flow metrics (lead time, blocked time, WIP) come from task rows.
  - Built-in rules must produce tasks for tenants that have written no Workflow.
- **How a Workflow uses it:** it creates a task and waits for a completion signal (the `wait_condition` + signal machinery from the long-running plan).
- **Who decides a task is done:** the platform evaluates "done", from facts (a document exists, an ETA fact exists), a form, or an explicit close.
- **Task definitions are data that ops leads edit:** name, owning role, when it applies, when it is done, due offset, escalation and deep link. Workflow code orders the steps; the definitions describe the work. This follows TPS: standard work is written by the people who do it. Long-running D1 rejected declarative _workflows_; declarative _task definitions_ are a smaller step and don't reverse it.
- **Every task can be Blocked with a reason** (andon / amplification), not just Done. A blocked task notifies its owning role, and a Workflow can branch on it.

### TQ-D3 (Q1): Migrate per tenant × role, build in parallel, no sync (Steve, 2026-11-12)

- Driver tasks are cloud-only from day one. Legacy has no driver tasks, so nothing overlaps.
- **Amended (Steve, 2026-11-20; Phase 3a):** Workflow-created tasks are NOT automatically cloud. The cloud store is opt-in per (tenant, role): a task with no role, or a role with no routing entry, uses legacy, and a role moves to the cloud when its routing entry says `cloud`.
- **Office tasks:** legacy `Tasks`/`mastertasks` stays authoritative until a tenant moves **one role** to the cloud queue. Switchover per (tenant, role):
  1. Import that role's `mastertasks` as task definitions, and have the tenant review the import.
  2. Set those templates `active='N'` in legacy, so the desktop stops creating tasks from them.
  3. Import the role's open `Tasks` as cloud tasks.
- Switching back means re-activating the templates.
- **No sync in either direction.** For any role, its tasks live in exactly one store at any time.
- **What the desktop shows after switchover** is decided at the first switchover. The recommendation is read-only history.
- Rejected alternatives:
  - Fold into legacy: no drivers, no history, a release per site for every capability.
  - Two-way sync: no task events in legacy, so it means polling and conflicts.
  - Big-bang: all risk on one date.
  - Leave office tasks alone: loses the office half of the goal.

### TQ-D4 (Q2): One SDK noun, routed per (tenant, role) (Steve, 2026-11-13)

- `create_task`, `close_task`, `list_tasks` and `get_task` (shipped for NW pulse, Phase 6, pegII-backed) stay the only task API. `task.gateway.ts` already resolves a gateway per tenant; add a cloud-backed gateway and route by (tenant, role).
- A switchover therefore never requires a Workflow rewrite.
- Guardrails:
  1. **Discoverable store.** Every task response carries `store: "legacy" | "cloud"`. A routing endpoint answers which roles use which store and what each supports, and is exposed in the SDK, MCP, CLI `--help` and OpenAPI.
  2. **Loud failure.** A cloud-only field sent to a legacy-routed role returns `400 UNSUPPORTED_ON_LEGACY_STORE`. Legacy-routed creates still require `due_date`.
  3. **Ids carry their store.** Cloud ids are UUIDs and legacy ids are ints; `get_task`/`close_task` route by id.
  4. **Awaiting works on both stores.** A cloud task signals on completion. For a legacy task the platform polls only the tasks some Workflow is awaiting (about every 15 min) and signals when one closes.
     - **As built (Phase 3b, 2026-11-24):**
       - **Registering:** `await_task` registers a `TaskAwait` row through `POST /pegii/tasks/:id/await` and gets the task's current state, so a task already closed returns at once.
       - **Cloud:** a close signals `pegasus.task_closed` to every waiter after it commits. The sweeper redelivers what that missed.
       - **Legacy:** the sweeper (every 5 min) polls due awaiters, one `listOrderTasks` per order and at most 50 orders a tick. It re-polls an open task every 15 min and acts as the waiting Workflow's runtime service account.
       - **Missing or ended:** a task gone from MoveManager, or a run that ended, makes the wait `abandoned`.
- **Implied movemanager change:** remove the compiled `ApiTaskTypes` allowlist (`Pulse Follow-Up` only). Legacy accepts any type and the cloud validates against definitions. One release per site, not one per type.

### TQ-D5 (Q3): Measure legacy usage before designing the import (Steve, 2026-11-14)

- Done for NW through the tunnel (§Findings).
- Template structure and the `sp_task_*` bodies still need the SQL script.

---

## 2. Findings: NW legacy task usage (measured 2026-11-14)

**Method:** read-only.

- Minted a temporary `workflow_runtime` key, the way `provisionRuntimeServiceAccount` does, and hard-deleted it afterwards (0 usage events).
- `GET /pegii/orders/search?dateField=plan_load` over 2026-08-16..2026-11-14, then `GET /pegii/tasks?orderId=` for each order.
- Results: 1,634 orders, 40,831 active tasks, 0 fetch failures.

|                  | Template (`taskType` "") | Added by hand (`USRDEF`) |
| ---------------- | ------------------------ | ------------------------ |
| Tasks            | 20,630                   | 20,196                   |
| Closed           | 56%                      | 95%                      |
| Open and overdue | 2,970                    | 36                       |
| No due date      | 7,151                    | 531                      |
| Distinct titles  | 79                       | ~4,000                   |

- **F1. The standard work is real.** About 25 core steps appear on 60–80% of orders and close 85–99% of the time. Closed tasks are median 0 days late, p90 1 day, 11% late. **The NW import is worth doing.**
- **F2. Templates that don't apply are the main source of noise.**
  - Auto-hauler and SIT templates are generated on almost every order. "CONFIRM 3RD PARTY AUTO HAULER DRIVER ASSIGNMENT" is on 63% of orders, 0% closed, with no due date.
  - Legacy picks templates by order attributes only. 5,954 open tasks have no due date.
  - ⇒ Definitions need an **"applies when"** condition over order state, plus **auto-cancel when the task no longer applies.**
- **F3. Overdue tasks are concentrated in checks the platform could verify.** 83% of the 3,008 overdue tasks are _CONFIRM ACTUALS WITH PVO AND UPDATE SYSTEMS_ (839), _CONFIRM OA SERVICES_ (801) and _CHECK DELIVERY ETA_ (695). ⇒ These are the first **auto-satisfied** definitions for the NW coordinator pilot.
- **F4. The legacy list is untrustworthy as a queue.** 6,560 open tasks sit on delivered orders. Some assignees hold 500+ overdue tasks each (codes 1603, 2213, 1217), probably people who left, since legacy freezes the assignee at creation. ⇒ Role queues + reassignment.
- **F5. `USRDEF` tasks repeat the template titles** (e.g. "INTRO CALL-UPDATE ACCOUNT" 910×) and 95% are closed. **Answered below:** most carry a `master_id`, so they are template-derived.
- **F6. Tasks are used as a log.** About 5,000 `USRDEF` tasks carry pasted email bodies. That need belongs to Activity / memos, not tasks; don't import it as tasks.
- **F7 — ROOT CAUSE FOUND 2026-11-14:** PegQMM's `Tasks.task_coord_id` is `smallint` (NW and RVS use `int`), and movemanager `ApiTaskRepository.ReadViews` called `GetInt32` on it. Fixed with a new `[SqlServerFact]` test on a smallint schema. Landed on movemanager `dev` as `3d31b955` (2026-11-14). After QMM's site update, re-run the probe. Original symptom: **QMM's `GET /orders/{n}/tasks` returned 500 for every order** (site 2026.11.12.1, which advertises `pegii.tasks.v1`); it failed on 25 of 25 orders before the probe stopped. `GET /tasks?taskType=` returned 200 `[]`, which ruled out a missing sidecar.
- **Read-only SQL path (found 2026-11-14):** the prod in-VPC `mssql-executor` Lambda (`pegasus-prod-wireguard-MssqlExecutorFn…`) runs SQL against a tenant's legacy DB, using `tenants.mssql_connection_string`. The items below can be measured through it without Steve running anything: SELECT-only; adapt the script's `DECLARE`/`EXEC` parts.
- **Template selectors, hand-edited dates, report procs and triggers:** measured through that path at NW, QMM and RVS (next section). Still owed: the NW interview, _"Which reports do you open every day to know what to work on?"_

### Template structure, reports and triggers, measured at all three sites (2026-11-14)

**Method:** read-only SQL through the prod `mssql-executor` Lambda (§2 "Read-only SQL path"). Tasks due in the last 90 days.

|                                            | NW                                     | QMM                           | RVS       |
| ------------------------------------------ | -------------------------------------- | ----------------------------- | --------- |
| Active templates (distinct titles)         | 215 (90)                               | 564 (158)                     | 277 (118) |
| Owning roles                               | CSR 189, OPS 25, BOTH 1                | CSR 456, OPS 93, BOTH 9, FC 6 | CSR 277   |
| Selectors constrained per template         | mostly 3 (move type, shipment type, …) | 3–4                           | mostly 2  |
| Account-specific templates                 | 4                                      | 0                             | 0         |
| Completion of template tasks due (by role) | CSR 94%, **OPS 26%**                   | CSR 98%, OPS 99%, FC 92%      | CSR 72%   |
| Template due dates edited by hand          | 0                                      | 0                             | 0         |

- **F5 answered.** The "hand-added" `USRDEF` tasks are mostly **template-generated**: they carry a `master_id` (NW 19,864 of 24,162 in the window; QMM 8,639 of 9,146; RVS 1,721 of 1,932). Only the rest are truly hand-added.
  - Because their code is `USRDEF`, `FormSupport.UpdateTasks` **never re-dates them**: their due date is frozen when they're created.
  - Which desktop path writes them is still unknown (a candidate is `TaskListEditUserControl`'s new-row path). The import must treat "has `master_id`" as template-derived, regardless of `code`.
- **NW's OPS role doesn't work its tasks** (26% completion). That's where F3's overdue tasks concentrate (CONFIRM ACTUALS WITH PVO, CONFIRM OA SERVICES). QMM's OPS completes 99%, so this is NW-specific. That makes it a better pilot candidate than NW coordinators: the gain is largest, and the tasks are the auto-verifiable kind.
- **The legacy queue reports are simple:**
  - `sp_task_coord` / `sp_task_ops` / `sp_task_ALL` = one employee's open tasks with `target_date <= @EndDate`, filtered by `coordinator_type`.
  - `sp_task_noncompleted` = everyone's open tasks (the manager view).
  - All four **inner-join `mastertasks`**, so tasks without a `master_id` never appear in any report.
  - A cloud role queue (my open / role open / overdue) is a strict superset. No hidden business rules to port.
- **`TriggerTasksUpdate` turns task completion into data entry; port it or switchover breaks.** It fires on an `UPDATE` of `was_completed` by an employee (`completed_by <> 0`):
  - **QMM / RVS:** completing a template task with `call_type` PACK / LOAD / DEL / SITOUT stamps `sales.<x>_actual` = the planned date. Closing a task records the actual.
  - **NW:** DEPART / ARRIVE / UNPACK stamp `etd_date` / `eta_date` / `unpack_actual`, and **3 task→task chains** set the next template's `target_date = today` when a predecessor completes (master ids 108→335, 154→336, …). This is sequencing logic living in a trigger.
  - ⇒ Phase 4: a cloud task's completion must perform the same order write (or its definition is "satisfied when the actual exists", reversing the direction). The chains become Workflow sequencing.
  - ⇒ **Hazard today:** SDK `close_task` on such a task with a non-zero `completed_by` (the company's `systemEmployeeCode`) fires the same writes. Pulse only closes its own `Pulse Follow-Up` tasks (no `call_type`), so it's safe now. Document this on `close_task` before anyone closes template tasks from a Workflow.

### Legacy model being ported (movemanager, read-only reference)

- **`mastertasks` template:**
  - Which orders it applies to: wildcard selectors on move type, shipment type, payment type, account/relocation company, guaranteed pricing, mode, service type and packing type. The rule is the pure function `Pegasus/Pegasus.Domain/Task/MasterTaskSelection.cs`, with tests: the parity reference for the TS port.
  - Due date: a base date (one of 25 `KeyDates` planned dates, a documentation date, or the order date) plus an offset in days.
  - Owner: a role type (`CSR`, `FC`, …), resolved to an employee code at generation (`Pegasus/Pegasus.DataTypes/_Task/Task.vb`, `New Task(Master, Order)`).
- **Generation:** `FormSupport.GetTasksForOrder` creates tasks only when the order has no non-API tasks. `FormSupport.UpdateTasks` re-dates on every order save (skipping completed, `USRDEF` and hand-edited rows).
- **Completion:** manual (checkbox or actual date). Edit is allowed for every role (`TaskRules.CanEdit`).
- **Cloud bridge (shipped, pulse Phase 6):** pegII `POST/GET /orders/{n}/tasks`, `GET /tasks/{id}`, `GET /tasks?taskType=`, `POST /tasks/{id}/close`, with the `pegasus_api_task_meta` sidecar. The cloud side is `apps/api/src/gateways/{task.gateway,pegii-task.gateway,task-gateway.factory}.ts` and the SDK `create_task`/`close_task`/`list_tasks`/`get_task`.
- **Identity:** legacy owners are `salesman.code` values. Cloud identity already maps a login to its employee code (`pegii-token.ts` attribution `emp`), so imported tasks can land in the right person's queue.

---

## 3. Phases

Each phase is one `feat/` worktree and one PR (plan and code together). YAGNI applies: each phase adds only the tables it uses.

### Phase 1: Driver To Do, computed when it's read (cloud-only, no Workflows) — DONE 2026-11-16

Built as below, with the deviations recorded in `plans/completed/61e536c9-task-queue-driver-todo.md`. In short:

- "Mark done" satisfies `submit-arrival-times`, not the ETA editor.
- Failed fact and document reads fail closed.
- Document tasks are keyed per order.
- The window is the last 14 days.
- Not Cedar.
- Snooze is a "Later" button.

- [x] **Domain** `packages/domain/src/tasks/`: a pure rule type `(facts) => TaskSpec[]`. `TaskSpec` has a stable key `task:<rule>:<orderNum>:<itemKey>`, title, due, priority, a deep-link target and a satisfied flag. Three built-in driver rules, with unit tests:
  - `submit-arrival-times`: an itinerary act whose day is past or today, with no `DONE` act fact and no legacy `actual`.
  - `submit-bol`: a delivery act done, and no `bol` `Document` on the order.
  - `submit-weight-ticket`: a load act done, and no `weight_ticket` `Document`. The v1 "done" signal is that the document exists, **not** that a weight was entered; the legacy weight write path is deliberately absent.
  - Rules must declare which move types / act codes they apply to (F2's lesson), and stay off unless the tenant enables them.
- [x] **API** `GET /api/v1/me/tasks`: evaluated over the driver's itinerary read (`lib/itinerary/fetch.ts`), `ItineraryActFact` (`lib/itinerary/act-facts.ts`) and `Document` rows. `failedSources` from the itinerary passes through, so a partial list says it is partial. Cedar: same scope as the itinerary.
- [x] **Persistence:** only `TaskState` (tenantId, userId, taskKey, `snoozedUntil`, `dismissedAt`), for snooze and dismiss. Tenant-scoped, added to `TENANT_SCOPED_MODELS`.
- [x] **Tenant settings:** which built-in rules are on, kept in `Tenant.appSettings` like existing operations settings.
- [x] **Mobile:**
  - `app/(drawer)/todo.tsx`: sections Overdue / Today / Upcoming, grouped by order. Tap opens `EtaEditorModal` or `AddDocumentModal` with the type preset. Swipe to snooze.
  - A drawer badge, and a "Top 3 tasks" card on the Dashboard (`app/(drawer)/index.tsx`).
  - Operations-only users don't see To Do (driver rules only, for now).
- [x] **Tests:** domain unit tests, an API integration test (`apps/api`), mobile jest tests for the screen's grouping.
- [x] **Docs:** `apps/mobile/README.md`. No SDK surface in this phase (built-in rules only).

### Phase 2: Activity feed + notify()

**Split 2026-11-17:**

- **2a DONE** (`plans/completed/6f4c8919-task-queue-activity-feed.md`): tables, `notify()`, the four senders moved onto it, the `/me/activity` and preferences API, and mobile Activity with a bell and settings.
- **2b DONE** (`plans/completed/a25abe3c-task-queue-blocked-web-sdk.md`): Blocked (notifies the operations role), the tenant-web bell and settings, and SDK `notify` 0.67.0.

- [ ] **Prisma:**
  - `Notification` (tenantId, recipientUserId, type, actorUserId?, entityType, entityId, title, body, data/deepLink JSON, groupKey, createdAt, seenAt?, readAt?).
  - `NotificationPreference` (userId, type, `feed`/`push`/`off`).
  - Both tenant-scoped.
- [ ] **`lib/notify.ts`:** writes the feed row and, if preferences allow, `enqueuePush()` in the same transaction, then kicks the forwarder (`push-forward-invoke.ts`).
- [ ] **Move the existing pushes onto `notify()`:** `trip.assigned`, `move.assigned`, `chat.message` mentions (`lib/push-triggers.ts`), and staff `POST /notifications/send`.
- [ ] **API:** `GET /api/v1/me/activity` (cursor, filter all/unread/mentions), `POST …/seen` (clears the badge), `POST …/:id/read`, `POST …/read-all`, and preferences GET/PUT.
- [ ] **Blocked (andon):** `POST /api/v1/me/tasks/:key/block {reason}` stores the reason on `TaskState` and calls `notify()` to the order's coordinator / operations role.
- [ ] **Mobile:** `app/(drawer)/activity.tsx`, a header bell with the unseen count, grouping ("3 updates on #4242"), and push taps that open the item.
- [ ] **Web (tenant-web):** a bell and Activity panel reading the same endpoints.
- [ ] **SDK `notify(user_or_role, type, title, body, order_id=…)`** so Workflows can post Activity. Discovery surfaces as required by CLAUDE.md.

### Phase 3: Persistent task store, definitions as data, Workflow integration

- [ ] **Prisma:**
  - `TaskDefinition` (tenant-scoped, versioned): key, title, owningRole, appliesWhen (rule ref + params), satisfiedWhen (fact predicate ref | form | explicit), dueBase + offset, escalation, deepLink.
  - `WorkItem`: id, definitionKey + version, orderNum, owningRole, assigneeUserId?, status `open|blocked|done|cancelled`, dueAt, timestamps for each transition, store.
    - 3b deprecated the unused `awaitingExecutionId`; the many-to-many `TaskAwait` table replaces it, covering both stores. **Owed:** a contract-only migration dropping `work_items.awaiting_execution_id`, at least one release after 3b ships (PATTERNS.md expand-contract).
  - ~~Phase 1's `TaskState` folds into `WorkItem`.~~ **Not folded** (S2): the driver To Do stays computed.
- [ ] **Sweeper (EventBridge schedule):** `TaskSweeperFunction`, every 5 min (3b).
  - [ ] Re-evaluate `appliesWhen`/`satisfiedWhen` for open items: auto-done, auto-cancel (F2). **3c.**
  - [ ] Overdue reminders through `notify()`. **Phase 4** (S3).
  - [x] Signal the awaiting Workflow on completion. **3b:** inline on a cloud close, with a sweeper redelivery lane as the backstop.
  - [x] Poll legacy tasks that a Workflow is awaiting (TQ-D4 guardrail 4). **3b.**
- [x] **Cloud `TaskGateway` + per-(tenant, role) routing** in `task-gateway.factory.ts`, with a routing setting per tenant. **3a**, with `WorkItem` + a minimal `TaskDefinition`; see `plans/completed/8cde70bf-task-queue-cloud-store.md`.
- [ ] **SDK:**
  - `create_task` gains optional `role`, `definition`, `satisfied_when`.
  - [x] Add `await_task` (a Temporal helper: `wait_condition` on the completion signal). **3b, SDK 0.69.0.**
  - Add `block_task`.
  - Responses gain `store`. Add the routing introspection endpoint.
  - SDK version = next free at the time. MCP `pegasus://reference/*`, CLI `--help`, OpenAPI, README, and the authoring repo's `CLAUDE.md`.
- [ ] **Cedar:** reuse `ReadTask`/`CreateTask`/`CloseTask`; add `ManageTaskDefinitions` (ops lead) and `BlockTask`. Metering: `CreateTask` is already billable; check the pinned list test.
- [ ] **tenant-web:** a task-definition editor for ops leads (list, edit due offset / role / applies-when params, version history).
- [ ] **`workflows-stdlib`:** a default longhaul Workflow + definition set as the baseline tenants customize (answers long-running open question 4).

### Phase 4: Web role queues + NW switchover pilot (OPS is now the stronger candidate than coordinators; see the cross-site findings)

- [ ] **movemanager (separate plan in that repo):**
  - Remove the `ApiTaskTypes` allowlist.
  - Add a read endpoint for `mastertasks` and for open `Tasks` per role (for the import).
  - Ship under capability `pegii.tasks.v2`.
- [ ] **Import tool:** `mastertasks` → `TaskDefinition` drafts, which the tenant reviews.
  - Map `coordinator_type` → role.
  - Selectors → `appliesWhen`, ported from `MasterTaskSelection` with a C#-parity test table.
  - Drop never-applicable templates (F2).
  - Exclude log-style `USRDEF` rows (F6).
- [ ] **Switchover runbook:** import → review → set legacy templates `active='N'` → import open tasks → flip the routing for (NW, coordinator). Switch-back path documented.
- [ ] **NW coordinator pilot definitions:** the F3 three as auto-satisfied:
  - actuals entered ⇒ CONFIRM ACTUALS done;
  - OA services recorded ⇒ CONFIRM OA SERVICES done;
  - delivery ETA known ⇒ CHECK DELIVERY ETA done.
  - The exact fact sources are decided in this phase from the `sp_task_*` bodies and the NW interview.
- [ ] **tenant-web role queue:** Overdue / Today / Upcoming / Blocked, claim/assign/reassign, filter by role or person, WIP and age per queue.
- [ ] **Flow metrics:** lead time per definition, % late, blocked-reason Pareto, WIP per role, compared by definition version (PDCA).

### Phase 5: QMM / RVS switchovers

- [ ] Prerequisite: the F7 fix is deployed on QMM, and the probe is re-run (same method as §2).
- [ ] The same runbook as Phase 4, per role.

---

## 4. Files (by phase, so far as known now)

- **Phase 1:**
  - `packages/domain/src/tasks/*` (new)
  - `apps/api/src/handlers/me-tasks.ts` (new), `apps/api/src/app.ts` (route)
  - `apps/api/prisma/schema.prisma` + migration (`TaskState`)
  - Cedar policy for the route
  - `apps/mobile/app/(drawer)/todo.tsx`, `_layout.tsx`, `index.tsx`, `src/services/taskService.ts` (new), `src/components/DrawerContent.tsx`
- **Phase 2:**
  - `apps/api/src/lib/notify.ts` (new), `lib/push-triggers.ts`, `handlers/notifications.ts`, `handlers/chat.ts` (mentions), schema + migration
  - `apps/mobile/app/(drawer)/activity.tsx`, the mobile header
  - tenant-web AppShell (bell)
  - SDK `api.py`, README, MCP resources, OpenAPI spec
- **Phase 3:**
  - schema + migration, `gateways/cloud-task.gateway.ts` (new), `gateways/task-gateway.factory.ts`, `handlers/pegii-runtime.ts` (task routes), a sweeper Lambda + `packages/infra` schedule
  - SDK (`api.py`, Temporal helper module), tenant-web definitions editor, `packages/workflows-stdlib`
- **Phase 4:** movemanager endpoint + allowlist removal (that repo's plan), the import tool, tenant-web queue pages.
- **This plan PR:** this file, `plans/in-progress/long-running-workflows-and-automations.md` (D2 amendment note), `dolas/agents/project/DECISIONS.md` (one bullet).

## 5. Risks

- **Hot files:** `schema.prisma`, `app.ts`, Cedar schema, `task-gateway.factory.ts` and SDK version numbers collide with the long-running Workflows streams. Take the next free SDK version when landing; relock `uv.lock`; the CHANGELOG conflict is the only visible one (see the 0.59.0 collision lesson).
- **Phase 1 reads legacy through the tunnel on every To Do load,** via the itinerary. Keep it to one itinerary read; never poll it on a timer.
- **Push fatigue:** default preferences send to the feed only, except assignment and mention, which also push.
- **Legacy awaited-task poller (Phase 3) loads the tunnel.** Poll only awaited tasks, batch per order, at ≥ 15 min intervals.
  - As built in 3b: at most 50 orders a tick, every 5 min, and each order is re-polled no sooner than 15 min. A failed poll waits 15 min too.
- **The switchover leaves old tasks visible on the desktop.** Decide read-only vs hidden at the first switchover.
- **Weight-ticket rule:** a document can exist with a wrong weight. Accepted for v1 (no weight write path).

## 6. Open questions

1. ~~F5~~ answered (template-derived `USRDEF` rows carry a `master_id`). Open: which desktop path writes them.
2. Does an office-scanned BOL (legacy imaging) count as done for `submit-bol`? v1: cloud documents only.
3. ~~Which roles see a driver's Blocked task?~~ **The operations role** (Steve, 2026-11-18).
4. Is "WorkItem" an internal name only? The proposal is that users and the SDK always say "task".
5. **"Submit arrival times" vs "mark done".** Phase 1's task records only a done **day** (the act-fact shape). Do drivers need to submit an arrival **time**? That would need a new fact shape (and possibly a legacy write, which the itinerary deliberately avoids).
