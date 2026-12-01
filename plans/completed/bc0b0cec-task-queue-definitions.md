# Task queues — Phase 3c: task definitions as data

**Branch:** `feat/task-queue-definitions` (worktree `../pegasus-task-queue-definitions`)
**Parent plan:** `plans/todo/task-queue-and-activity-feed.md` §1 TQ-D2, §3 Phase 3. 3a shipped as #985, and 3b as #993 with fixes #998, #1001, #1003 and #1005.
**Goal:** Tenants describe recurring work as versioned `TaskDefinition` rows. A definition says when its task applies to an order and when it is done. The platform then completes or cancels cloud tasks itself, and anyone can mark a task Blocked.
**Status:** 3c-1 COMPLETE 2026-12-01 (Steve approved Q1–Q4 as recommended), landing as one PR. **3c-2** (predicates, fact catalog, sweeper lane) is a separate PR with a fresh plan seeded from the Design section below.

**Steve's answers (2026-12-01):**

- **Q1:** two PRs. 3c-1 is definitions CRUD + `definition=` + `block_task` + Cedar + SDK; 3c-2 is the evaluator, facts and sweeper lane.
- **Q2:** a per-tenant `task_sweeper` service account (Cedar `ReadOrder` only, created on first use) makes the lane's legacy reads.
- **Q3:** a new `outcome: done | cancelled` field on every task response; blocking does not wake `await_task`.
- **Q4:** open tasks keep their definition version.

## Scope

- **Cloud tasks only.** Legacy (MoveManager) tasks are never auto-closed or auto-cancelled by a definition. Closing a template task with a non-zero `completed_by` fires `TriggerTasksUpdate` order writes (parent plan §2), so the platform must not close them on its own.
- **In scope:**
  - definitions CRUD, versioned and immutable per version;
  - `create_task(definition=…)` and an ad-hoc `satisfied_when=` on a task;
  - the predicate language, the fact catalog and a sweeper lane;
  - `block_task` / `unblock_task`;
  - Cedar `ManageTaskDefinitions` / `BlockTask`;
  - the SDK and its four discovery surfaces.
- **Out of scope:**
  - the tenant-web definition editor and the `workflows-stdlib` default definition set (3d);
  - overdue reminders, re-assigning `operations` on a dispatcher change, and the legacy replay 409 (Phase 4, per S3–S5);
  - the `mastertasks` import (Phase 4).

## Findings that shape the design (verified in code 2026-12-01)

1. **The predicate format already exists.**
   - `lib/event-filter.ts` `FilterNode` = `FieldRule {path, op, value}` | `{all:[…]}` | `{any:[…]}`.
   - Operators: `eq neq gt gte lt lte in nin contains exists`.
   - It is validated by `validateFilterExpr` and already stored as tenant data (EVENT triggers).
   - Reuse the **format and the validator**, not the evaluator: see 2.
2. **`matchesFilter` is two-valued.** A missing path is `false` for every operator but `exists`. For a task, "the fact couldn't be read" must mean **don't act**. Otherwise one tunnel outage auto-cancels every task whose `appliesWhen` names a legacy fact.
   - ⇒ A new pure evaluator in `packages/domain` returns `true | false | unknown`. A fact the catalog marks unavailable for this order is `unknown`, and `unknown` propagates: `all` is unknown unless some child is false, `any` is unknown unless some child is true.
   - The lane acts only on a definite answer.
3. **Ordered comparisons are number-only.** So dates become **derived facts** at fact-building time:
   - booleans: `delivery.actualSet`;
   - day counts: `delivery.daysUntilPlanned`, `load.daysSinceActual`.
   - No date operators get added.
4. **`OrderGateway.searchOrders` takes a date window, not order numbers** (`OrderSearchCriteria {dateField, from, to, status, cursor, limit}`). So the lane cannot batch legacy reads by order list.
   - The lane reads **one order at a time** (`findOrderNativeById`), capped per tick like 3b's legacy poll lane: ≤ N orders a tick, each order ≥ 15 min apart.
   - It reads only orders whose definitions name a legacy fact.
5. **`WorkItem` records no creator** (no `createdByUserId` / client). pegII tokens require a resolved `tenantUserId` (`PEGII_PRINCIPAL_UNRESOLVED`). Definition-driven tasks have no awaiting run, so 3b's "act as the waiting Workflow's runtime account" doesn't apply. **→ Q2.**
6. **A cancelled cloud task already reads as `status: closed`** (`cloud-task.gateway.ts`: `closed = done || cancelled`). It closes through the same path, so `onClosed` signals waiting Workflows. A Workflow can't tell done from cancelled except by `reason`. **→ Q3.**
7. **The sweeper** (`lambda-task-sweeper.ts` `sweepTaskAwaits`):
   - It has three lanes: cleanup, cloud redelivery and the legacy poll.
   - A tick runs within a 4-minute budget at reserved concurrency 1.
   - The new lane runs **last, with its own cap**, so it can't starve the await lanes.

## Design (recommendations; Q1–Q4 below decide the open parts)

- **D1. `TaskDefinition` gains, by expand-only migration:**
  - `description`;
  - `appliesWhen` (Json, `FilterNode` or null = always);
  - `satisfiedWhen` (Json, `FilterNode` or null = explicit close only);
  - `dueBase` (a fact name, e.g. `delivery.planned`) + `dueOffsetDays`;
  - `priority`, `deepLink`, `createdByUserId`, `retiredAt`.
  - Versions are **immutable**: an edit writes `version + 1`. A `WorkItem` keeps its `definitionKey` + `definitionVersion` (**→ Q4**).
- **D2. The task fact catalog** (`packages/domain/src/tasks/facts.ts`) is typed and small, and served live at `GET /pegii/tasks/facts` so authors discover it (CLAUDE.md "SDK is the external product boundary").
  - **Cloud facts, cheap:**
    - `documents.<type>` (bool), from `Document`;
    - `driver.<actCode>.done` / `.eta`, from `ItineraryActFact`;
    - `tasks.<definitionKey>.status`, from sibling `WorkItem`s.
  - **Legacy facts,** one native read per order:
    - `pack|load|delivery|survey` `.planned|.actual` → `.actualSet`, `.daysUntilPlanned`, `.daysSinceActual`;
    - `moveType`, `shipmentStatus`.
  - Each fact is fail-closed: an unread source makes its facts `unknown`.
- **D3. Write-time validation:**
  - `validateFilterExpr` checks the shape.
  - A catalog check checks fact names and value types; an unknown fact is 400 `UNKNOWN_TASK_FACT`, mirroring integration rules' `analyzeRuleSet`.
- **D4. Creating a task:**
  - `create_task(order, definition="confirm-oa-services")` takes title, role, priority and due from the definition. Explicit arguments override.
  - A definition on a legacy-routed role is 400 `UNSUPPORTED_ON_LEGACY_STORE` (guardrail 2).
  - `appliesWhen` is evaluated at create time:
    - definitely `false` → 409 `TASK_NOT_APPLICABLE`, nothing created;
    - `unknown` → created, and the lane decides later.
  - An ad-hoc `satisfied_when=` is stored on the `WorkItem` (new `satisfiedWhen` Json column) and validated the same way.
- **D5. The sweeper lane (d) "re-evaluate":**
  - It works on open/blocked cloud `WorkItem`s that have an `appliesWhen` or `satisfiedWhen` (their own or their definition's).
  - It groups them by (tenant, order), as due by a new nullable `WorkItem.nextEvalAt`.
  - Per order it builds the cloud facts, then the legacy facts only if any predicate names one, then evaluates:
    - `satisfiedWhen` true → **done** through the gateway close (reason `auto: <definitionKey> satisfied`);
    - `appliesWhen` false → **cancelled** through the same path (reason `auto: no longer applies`);
    - unknown → leave it, and retry in 15 min.
  - Each order is re-evaluated no sooner than 15 min. A failed legacy read backs off 15 min.
  - Metrics go to `TASK_AWAIT_METRICS`-style counters, with a cap per tick.
  - **Not billable:** auto transitions are the platform's own work.
- **D6. Blocking:**
  - `block_task(task_id, reason)` → status `blocked`, `blockedAt`, `blockReason`, and a `notify()` of `task.blocked` to the owner (dispatcher / role, as 2b).
  - `unblock_task(task_id)` → `open`.
  - On a legacy id: 400 `UNSUPPORTED_ON_LEGACY_STORE`. Blocking twice is idempotent.
  - Cedar `BlockTask` goes to `workflow_runtime` and the office roles. Not billable.
- **D7. Cedar:**
  - `ManageTaskDefinitions` goes to `tenant_admin`, `operations_admin` and `workflow_developer` (authors publish definitions with the CLI).
  - Reading definitions is `ReadTask`.
  - Follow the parent plan's new-action checklist (actions.ts, cedar.schema.json, personas, OpenAPI, billable-actions, `authz-smoke.spec.ts`).
- **D8. SDK** (next free version, **0.71.0** if still free; main is on 0.70.0):
  - `create_task(definition=, satisfied_when=)`, `block_task`, `unblock_task`;
  - `list_task_definitions`, `get_task_definition`, `put_task_definition` (new version), `retire_task_definition`, `get_task_facts()`;
  - CLI `pegasus-workflows task-definitions …`;
  - MCP resource `pegasus://reference/task-facts` (live);
  - README, CHANGELOG, the testing harness `_MUTATIONS`, OpenAPI, and the authoring repo's `CLAUDE.md`.
- **D9.** `lib/prisma.ts`: move `TaskDefinition` out of the "no reader until 3c" list. `TaskDefinition` stays tenant-scoped.

## Open questions for Steve (Q1–Q4)

- **Q1. One PR or two?** Recommended: two.
  - **3c-1:** definitions CRUD + `definition=` + `block_task` + Cedar + SDK. Useful on its own, and low risk.
  - **3c-2:** the predicate evaluator, the fact catalog, the sweeper lane and `satisfied_when=`. This half is the risky one: tunnel load and auto-transitions.
- **Q2. Which principal makes the lane's legacy order reads?**
  - (a) **Recommended:** a per-tenant platform service account (`TenantUser`, `isServiceAccount`, role `task_sweeper`, Cedar `ReadOrder` only). It is created on first use. pegII sees it as the actor.
  - (b) The Workflow that created the task. That needs a new `WorkItem.createdByClientId`, and tasks created by a human have none.
  - (c) No legacy facts in 3c, cloud facts only. That pushes F3's pilot (actuals, ETA) to Phase 4.
- **Q3. How does an awaiting Workflow see a blocked or auto-cancelled task?**
  - Recommended:
    - cancelled stays `closed`, plus a new field `outcome: "done" | "cancelled"` on every task response (additive);
    - blocked does **not** wake `await_task`.
  - The alternative is a new reserved signal `pegasus.task_blocked` and `await_task(..., wake_on_blocked=True)`, which raises `TaskBlocked`.
- **Q4. Definition edited while tasks are open.** Recommended: **open tasks keep their version** (auditable, and it allows PDCA comparisons by version). The alternative is that they follow the latest version on the next evaluation.

## Steps

**3c-1 (this PR):** steps 1, 3, 4, 5, 7 and 8, **with no predicate fields at all.** A predicate that is stored but never evaluated would look broken to an author, so `appliesWhen`, `satisfiedWhen`, `dueBase`, the facts endpoint and lane (d) all arrive together in **3c-2**. In 3c-1 a definition's due date is `dueInDays` after the task is created.

- [x] 1. **(3c-1 part, done 2026-12-01)** Migration `20261201210719_task_definitions_fields` (expand-only): `TaskDefinition` gains `description`, `priority`, `dueInDays`, `createdByUserId`, `retiredAt`; it leaves the "no reader" list (`repositories/task-definition.repository.ts`). **3c-2 owes:** `appliesWhen` / `satisfiedWhen` / `dueBase` on `TaskDefinition`, and `WorkItem.satisfiedWhen` + `nextEvalAt`.
- [ ] 2. Domain: the definition types, the tri-state evaluator + tests (unknown propagation, every operator, missing facts), and the fact catalog + catalog validator.
- [x] 3. **(3c-1 part, done)** `handlers/task-definitions.ts`: GET list / GET one (`?version=`) / PUT (new version, or 200 `created: false` on the same content) / POST retire, mounted on the pegii runtime router before its catch-all. Cedar: `ReadTaskDefinition` (`workflow_runtime`, `workflow_developer`) and `ManageTaskDefinitions` (`workflow_developer`; `tenant_admin` implicitly). **Deviation:** reads use a new `ReadTaskDefinition` action, not `ReadTask`, because `workflow_developer` (the CLI author) lacks `ReadTask`. `operations_admin` is an empty placeholder persona, so it got nothing. **3c-2 owes:** `GET /pegii/tasks/facts`.
- [x] 4. **(3c-1 part, done)** `POST /tasks` `definition`: role / type / title / description / priority / due (today UTC + `dueInDays`) default from the latest live version; explicit fields win; key + version pinned on the `WorkItem`; 404 `TASK_DEFINITION_NOT_FOUND`; a legacy-routed role → 400 `UNSUPPORTED_ON_LEGACY_STORE`. **Idempotency:** with a definition, the dedup hash covers the request AS SENT (`TaskCreateInput.requestFingerprint`), so a retry still matches after the definition changes or the day rolls over. Every task response gains `outcome`, `blockedAt`, `blockReason`, `definitionKey`, `definitionVersion` (optional on `TaskRecord`, so the legacy gateway and fixtures were untouched). **3c-2 owes:** `satisfiedWhen`.
- [x] 5. **(done)** `POST /tasks/:id/block` `{reason}` / `unblock` (`BlockTask`: `workflow_runtime`; not billable). The WorkItem goes to status `blocked` (the wire keeps `status: "open"`). The first block notifies the assignee, else the owning role (`operations` → the operations roles), never the actor (`lib/cloud-task-block.ts`); re-block keeps `blockedAt`. Legacy id 400, closed 409 `TASK_CLOSED`. Office roles get `BlockTask` with the Phase 4 role queue (they have no task actions yet).
- [ ] 6. Sweeper lane (d) + its principal (Q2) + metrics + tests (bounded tick, unknown → no action, auto-done signals waiters).
- [x] 7. **(done)** SDK 0.71.0: `create_task(definition=)` (type/title now optional with one), `block_task` / `unblock_task`, `list_task_definitions` / `get_task_definition` / `put_task_definition` / `retire_task_definition`; CLI `task-definitions put|list|get|retire`; MCP reference, README, CHANGELOG, harness `_MUTATIONS` / `_READS` + parity; OpenAPI (definitions routes, block / unblock, the create body, the task shape). **Owed after merge:** tag `sdk-python-v0.71.0`, then the authoring repo's `CLAUDE.md` + pin. #1006 (open) takes 0.70.1; expect a CHANGELOG conflict if it lands first.
- [x] 8. **(done)** PATTERNS (idempotency over server-resolved defaults), the parent plan's Resume section.
- [x] 9. **(done 2026-12-01)** Gate: monorepo typecheck; api 5781 / domain 579; SDK 730; tenant-runner 167, temporal-worker 30, stdlib 11; ruff + eslint clean; coverage floors restored.

## Files

- `apps/api/prisma/schema.prisma` + a migration (expand-only)
- `packages/domain/src/tasks/{definitions,predicate,facts}.ts` (new) + tests
- `apps/api/src/handlers/pegii-runtime.ts` (task routes), `apps/api/src/handlers/task-definitions.ts` (new) or inside pegii-runtime
- `apps/api/src/gateways/cloud-task.gateway.ts` (definition create, block, outcome)
- `apps/api/src/lib/task-facts.ts` (new: builds facts per order)
- `apps/api/src/lambda-task-sweeper.ts` (lane d)
- `apps/api/src/authz/{actions.ts,cedar.schema.json}`, `policies/30-personas/*.cedar`, `lib/usage/billable-actions.ts`, `lib/openapi-spec.ts`, `lib/prisma.ts`
- `packages/workflows-sdk-python/**` (api.py, cli, mcp_server, testing, README, CHANGELOG, pyproject, uv.lock)
- `~/repos/pegasus-workflows/CLAUDE.md` (after the SDK publishes)
- `dolas/agents/project/{GOTCHAS,PATTERNS}.md`, `plans/todo/task-queue-and-activity-feed.md`

## Risks

- **Tunnel load:** each order with a legacy-fact predicate costs one native read per 15 min. The lane is capped per tick, and only orders with open definition tasks qualify.
- **A wrong auto-cancel** removes real work silently. Mitigations: the tri-state evaluator; reasons recorded on the row; the Activity feed for the owner (consider a `task.auto_cancelled` feed type).
- **`findOrderNativeById` reads the serialized Sale,** which can lag DB triggers (`del_actual`). A `satisfiedWhen` on an actual can therefore fire one cycle late. That is acceptable.
- **Hot files** shared with other streams: `schema.prisma`, the Cedar schema, the SDK version.
