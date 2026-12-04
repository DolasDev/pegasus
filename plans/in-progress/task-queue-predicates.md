# Task queues — Phase 3c-2: predicates, the fact catalog, and the sweeper lane

**Branch:** `feat/task-queue-predicates` (worktree `../pegasus-task-queue-predicates`)
**Parent plans:**

- `plans/completed/bc0b0cec-task-queue-definitions.md` holds the approved Design D1–D9 and Steve's Q1–Q4 (2026-12-01). 3c-1 shipped as #1011 with SDK 0.71.0.
- `plans/todo/task-queue-and-activity-feed.md` (TQ-D2, F2, F3).

**Goal:** A definition (or one task) says when its task **applies** and when it is **done**. The platform then completes or cancels cloud tasks on its own, from facts about the order, without polling legacy any more than the plan allows.
**Status:** DRAFT 2026-12-03, building on the approved 3c design. Two refinements are noted under "Deviations".

## Resume here (2026-12-03, steps 1–7 done)

- **Where:** worktree `../pegasus-task-queue-predicates`, branch `feat/task-queue-predicates`, rebased onto main `095fbecf`. Nothing is pushed and no PR exists.
- **Done and committed (steps 1–7):** domain predicate + fact catalog; API (migration `20261204000000_task_predicates` (renamed after the rebase so it sorts after #1023's portal migration), definition predicates, create snapshot + 409 `TASK_NOT_APPLICABLE` + replay-first, gateway `cancelTask`); sweeper lane (d) + `task_sweeper` account + metrics; the task row carries `appliesWhen` / `satisfiedWhen`; the public `GET /api/v1/task-facts`; SDK **0.75.0** (main took 0.73.0 in #1016 and 0.74.0 in #1023); docs.
- **Next:** step 8 (the full gate, the security pass on the real diff, `/workstream-finish`), then step 9.
- **Gotchas this session:**
  - Test runs rewrite the coverage floors: `git checkout -- apps/api/vitest.config.ts packages/domain/vitest.config.ts`.
  - `npm run build -w @pegasus/domain` touches `package-lock.json`: `git checkout -- package-lock.json`.
  - Never commit `apps/e2e/.env.test`.
  - Re-check main's SDK version just before landing.

## Scope

- **Cloud tasks only.** The sweeper never closes or cancels a legacy (MoveManager) task: closing one can fire `TriggerTasksUpdate` order writes.
- **In:**
  - `appliesWhen` / `satisfiedWhen` on `TaskDefinition`, and `satisfied_when=` on a single task;
  - a pure tri-state evaluator and a typed fact catalog in `packages/domain`;
  - `GET /api/v1/task-facts` (public);
  - sweeper lane (d);
  - a per-tenant `task_sweeper` service account;
  - SDK + discovery surfaces.
- **Out:**
  - overdue reminders, dispatcher re-assign, the replay 409 (all Phase 4);
  - the tenant-web definition editor and stdlib defaults (3d);
  - event-driven re-evaluation (`pegii.sale.saved` hints), which comes later. In 3c-2 the timer is the only trigger.

## Design

- **P1. Predicate format.**
  - The `lib/event-filter.ts` `FilterNode` shape, so tenants learn one language: `{path, op, value}` | `{all: [...]}` | `{any: [...]}`.
  - A port lives in `packages/domain/src/tasks/predicate.ts`: domain can't import `apps/api`.
  - A size cap applies (depth ≤ 4, ≤ 20 rules) so a stored predicate stays cheap.
  - **Operators are typed by the fact** (P4):
    - bool: `eq neq`;
    - number: `eq neq gt gte lt lte in nin`;
    - string / enum: `eq neq in nin contains`.
  - `exists` is **not allowed**: every fact is either a value or unknown (P2), so `exists` has no false case.
- **P2. Tri-state evaluation:** `evaluate(node, resolve) → true | false | 'unknown'`.
  - `resolve(path)` returns the fact's value, or `null` = **unknown**. A value is unknown when its source is unavailable (the order read failed, or the tenant has no site), and also when it is simply absent (no planned delivery date yet).
  - Any rule over an unknown value is unknown, for **every** operator. A missing date must never read as false: `appliesWhen: order.delivery.daysUntilPlanned lte 7` on an order with no plan would otherwise cancel the task permanently.
  - `all` is unknown unless some child is false; `any` is unknown unless some child is true. (Kleene logic.)
  - The sweeper acts **only** on a definite answer.
  - Facts are resolved per referenced path, never pre-built as an object, because document types are open-ended.
- **P3. Fact catalog (v1)**, served live by the public `GET /api/v1/task-facts` (see Deviations):
  - **`order.*`** (legacy; one native read per order, `findOrderNativeById`):
    - `order.<m>.plannedSet` / `actualSet` (bool), for `m` ∈ `survey pack load delivery`;
    - `order.<m>.daysUntilPlanned` / `daysSinceActual` (number, whole days, UTC);
    - `order.serviceStatus` (string).
    - Delivery = `KeyMoveDates.DelResidence`. Move type is not on the native read, so it is left out of v1.
  - **`documents.<type>`** (bool, **total**: true or false, never absent): an ACTIVE `Document` of that type on the order (`documentTypesByOrder`). "No BOL yet" is `documents.bol eq false`.
  - **`driver.<actCode>.done`** (bool, total): a `DONE` `ItineraryActFact` with that act code on the order.
  - **`tasks.<definitionKey>.status`** (enum, total: `none` | `open` | `blocked` | `done` | `cancelled`): the newest sibling cloud task on the same order made from that definition; `none` when there is no such task.
  - **Booleans are total** wherever their source was read (`order.<m>.actualSet` too). Numbers are null (unknown) when the date they derive from is missing.
  - Dates are derived numbers, so the existing ordered operators work (they are number-only). No date operators are added.
- **P4. Validation at write time.**
  - Shape: a domain validator mirroring `validateFilterExpr`.
  - Catalog: every path must match a catalog entry, and the value type must fit the fact type. Otherwise 400 `UNKNOWN_TASK_FACT` / `VALIDATION_ERROR`.
  - This applies to definition PUT and to `create_task(satisfied_when=)`.
- **P5. Snapshot on create.**
  - A task copies its effective predicates onto the `WorkItem`: the definition's `appliesWhen` / `satisfiedWhen`, with its own `satisfiedWhen` overriding the definition's.
  - It sets `nextEvalAt = now` when there is any predicate.
  - This _is_ Q4's version pinning: an edit never changes an open task. It also lets lane (d) find due tasks with one indexed query, with no join to definitions.
- **P6. Create-time `appliesWhen`.**
  - It is evaluated with the facts available to the caller: cloud facts, plus order facts read as the caller when a predicate names `order.*`.
  - Definitely false → 409 `TASK_NOT_APPLICABLE`, nothing created. Unknown → the task is created and the lane decides later.
  - **A `dedupKey` replay is answered first:** an existing row for the key returns the original task before `appliesWhen` runs, so a retry after the facts change doesn't turn into a 409.
  - The dedup hash covers `satisfiedWhen` (canonical JSON) for tasks without a definition; for tasks with one, the request fingerprint already covers it.
- **P6b. Definition no-op check.** `sameContent` compares predicates as canonical JSON (sorted keys). A change only to a predicate writes a new version; the same predicate with its keys reordered is a no-op.
- **P7. Lane (d) "re-evaluate"** runs last in the sweeper, with **its own reserved time** and its own caps.
  - **Time:** lanes (a)/(b) stop at budget − 60 s, so a slow legacy poll can't starve (d).
  - **Caps:** ≤ 200 cloud-only orders a tick (cheap), and separately ≤ 20 orders that need a tunnel read.
  - **Failures:** after one failed order read for a tenant, that tenant's remaining tunnel orders are deferred for this tick, so a down site costs one timeout, not twenty.
  - Due = open/blocked cloud `WorkItem`s with `nextEvalAt <= now`, grouped by (tenant, order), oldest first.
  - Per order: build the cloud facts, then read the order **only if** some due task's predicate names `order.*` **and** the tenant has a legacy store. Otherwise `order` is unavailable.
  - Per task:
    - `satisfiedWhen` true → **done** (reason `auto: satisfied`);
    - else `appliesWhen` false → **cancelled** (reason `auto: no longer applies`);
    - else → `nextEvalAt = now + 15 min`.
    - A failed order read → every task on that order is retried in 15 min (unknown, no action).
  - Satisfied wins over not-applicable: the work got done.
  - Transitions go through the cloud gateway's close paths, so a waiting Workflow gets `pegasus.task_closed` with `outcome`.
  - Not billable. Metrics are added to `SweepCounts` and `infra/lib/metrics.ts`.
- **P8. Principal for the order read (Q2).** A per-tenant `TenantUser`:
  - `isServiceAccount: true`, email `svc-task-sweeper@svc.invalid` (unique per tenant: `@@unique([tenantId, email])`), created on first use, found by (tenant, email).
  - User lists already hide service accounts (`repositories/users.ts`). `buildPegiiCaller` accepts it (a service account gets no company attribution).
  - It acts as the pegII token subject. **No API key and no roles:** it never calls the Pegasus API, so Cedar never evaluates it.
- **P9. Gateway.** The cloud gateway gains `cancelTask(id, reason)`, symmetric with `closeTask`: conditional on open/blocked, sets `cancelledAt` and `closeReason`, fires `onClosed`. It also gains a setter for `nextEvalAt`.
- **P10. SDK 0.75.0** (main took 0.73.0 in #1016 and 0.74.0 in #1023):
  - `put_task_definition(..., applies_when=, satisfied_when=)`;
  - `create_task(..., satisfied_when=)`;
  - `get_task_facts()`, also as a CLI command and an MCP resource;
  - README, CHANGELOG, harness, OpenAPI. The authoring repo gets only the version pin: its `CLAUDE.md` is not a discovery surface (project rule, 2026-12-03).

## Deviations from the approved 3c design (recorded for Steve)

- **P5 snapshot.** D1 put predicates on the definition only. Copying them onto each task is what Q4 ("open tasks keep their version") implies, and it removes the join.
- **Public fact catalog.** The approved design served the catalog as `GET /pegii/tasks/facts` behind `ReadTaskDefinition`. It is static platform data, not tenant data, so it is public at `GET /api/v1/task-facts`, like `GET /event-catalog`. That lets the MCP resource `pegasus://reference/task-facts` read it live without a key.
- **The task row carries its predicates.** `appliesWhen` / `satisfiedWhen` are on every task response (null on legacy), so an author can see what an open task is judged by. That includes `await_task`'s return and the `pegasus.task_closed` payload. `nextEvalAt` stays internal.
- **P8 roles.** Q2 said "Cedar `ReadOrder` only". The account gets **no** roles: it never authenticates to the API, so it needs no Cedar grant, and adding a `task_sweeper` role to `ROLE_OPTIONS` would put it in the UI role pickers and in `TASK_ROLES`. This is strictly less privilege.

## Steps

- [x] 1. Migration (expand-only):
  - `task_definitions.applies_when` / `satisfied_when` (jsonb, null);
  - `work_items.applies_when` / `satisfied_when` (jsonb, null) and `next_eval_at` (timestamptz, null) + an index (`next_eval_at`).
- [x] 2. Domain:
  - `tasks/predicate.ts` (types, validator with caps, tri-state evaluator);
  - `tasks/facts.ts` (catalog, path matcher + type check, fact derivation from a native order and cloud rows: pure);
  - exhaustive tests (unknown propagation for every node kind, every op, missing vs unavailable, catalog rejects).
- [x] 3. API:
  - definitions PUT accepts and validates both predicates, and the response carries them (same content = no-op still holds);
  - `GET /pegii/tasks/facts`;
  - `POST /pegii/tasks` `satisfiedWhen` + the snapshot + the create-time `appliesWhen` (P6) + 409.
- [x] 4. `lib/task-facts.ts`: build facts for (tenant, orders), with a cloud batch per tenant and an order read per order (P3, P7).
- [x] 5. Gateway `cancelTask` + `nextEvalAt`; the sweeper lane (d) + the `task_sweeper` account (P8) + metrics (api + infra) + tests:
  - satisfied → done, not-applicable → cancelled, unknown → deferred;
  - a failed read defers;
  - the cap and budget hold;
  - a legacy-free tenant never reads;
  - waiters are signalled.
- [x] 6. SDK + discovery surfaces + harness parity; OpenAPI.
- [x] 7. Docs: GOTCHAS/PATTERNS, the parent plan's Resume section.
- [ ] 8. Gate: typecheck, api / domain / infra / SDK / Python suites; the security pass on the real diff; land through `/workstream-finish`.
- [ ] 9. After merge: publish the SDK, bump the authoring repo's pin (no `CLAUDE.md` edit), and run a staging check on AVP Smoke (no legacy site, so it covers the negative case too):
  - (a) create task A with `satisfiedWhen: tasks.<B-key>.status eq "done"` and its sibling task B; close B from an Automation; the sweeper closes A within ~15 min (`outcome: done`);
  - (b) a task whose `satisfiedWhen` names `order.*` stays open: the order is unavailable, so the answer is unknown and nothing happens.

## Files

- `apps/api/prisma/schema.prisma` + a migration
- `packages/domain/src/tasks/{predicate,facts}.ts` + tests; `packages/domain/src/index.ts`
- `apps/api/src/handlers/{task-definitions,pegii-runtime}.ts`
- `apps/api/src/repositories/task-definition.repository.ts`
- `apps/api/src/gateways/{cloud-task.gateway,task.gateway}.ts`
- `apps/api/src/lib/task-facts.ts` (new), `apps/api/src/lib/task-sweeper-account.ts` (new)
- `apps/api/src/lambda-task-sweeper.ts` + tests
- `packages/infra/lib/metrics.ts` (+ test)
- `apps/api/src/lib/openapi-spec.ts`
- `packages/workflows-sdk-python/**`
- `dolas/agents/project/*`, `plans/todo/task-queue-and-activity-feed.md`

## Risks

- **A wrong auto-cancel removes real work silently.** Mitigations: tri-state evaluation (an outage is unknown, never false); the reason is stored on the row; a waiting Workflow sees `outcome: cancelled`. A feed notification on auto-cancel is a follow-up if Steve wants it.
- **Tunnel load:** one native read per due order per 15 min, ≤ 20 tunnel orders a tick (`EVAL_TUNNEL_ORDERS_PER_TICK`; 200 cloud-only), and only for orders whose tasks name `order.*`.
- **The native read can lag DB triggers** (`del_actual`), so an actual-based `satisfiedWhen` can fire one cycle late. That is acceptable.
- **Hot files:** `schema.prisma`, `lambda-task-sweeper.ts`, the SDK version.
