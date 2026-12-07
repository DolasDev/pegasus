# Task sweeper lane (d): fair queues for tunnel and cloud-only orders

**Branch:** `fix/task-sweeper-lane-d-fairness` (worktree `../pegasus-task-sweeper-lane-d-fairness`)
**Parent:** `plans/completed/*-task-queue-predicates.md` (3c-2, #1032). That PR body's Review section recorded this as a follow-up that blocks the NW pilot.
**Status:** requested by Steve 2026-12-06 ("fix the tunnel-cap starvation follow-up").

## Problem

Lane (d) reads one window of due orders per tick: `groupBy (tenantId, orderNum)` over open/blocked WorkItems with `nextEvalAt <= now`, oldest first, `take` 220 (200 cloud-only + 20 tunnel).

- An order whose tasks name `order.*` needs a MoveManager (tunnel) read. Past the per-tick tunnel cap (20) it is skipped and **left due**, so it stays at the head of the window.
- Tunnel throughput is 20 per 5-minute tick, about 60 per 15 minutes. Once more than ~220 tunnel orders are due, the whole window is tunnel orders that can't be read this tick. Cloud-only orders behind them are **never reached**, for every tenant.

## Fix

1. **Classify each task at create.** Add `work_items.needs_order_facts boolean NOT NULL DEFAULT false`, set from the snapshotted predicates (`needsOrderFacts(taskPredicatePaths(...))`) in the cloud gateway's create.
   - Migration: expand-only. Backfill the existing due rows whose predicate text names `order.`.
   - Index: `(needs_order_facts, next_eval_at)`.
2. **Two windows per tick.**
   - The cloud-only window: `needsOrderFacts = false`, `take` = `EVAL_CLOUD_ORDERS_PER_TICK` (200).
   - The tunnel window: `needsOrderFacts = true`, `take` = `EVAL_TUNNEL_WINDOW` (100). Real order reads still stop at `EVAL_TUNNEL_ORDERS_PER_TICK` (20).
   - A tenant with no MoveManager site costs no read: its tasks evaluate as unknown and are deferred one interval, so they rotate out instead of holding window slots.
   - Process the cloud-only window first. It is cheap and can't be blocked by a slow site.
3. **Correctness doesn't depend on the flag.** Per order, the code still decides whether to read the order from the predicates themselves. A row the flag misclassifies (one created by the old code during the deploy window) is still evaluated correctly, and its read still counts against the tunnel cap.
4. **Within the tunnel class, FIFO holds.** Processed orders move to +15 min, capped ones stay at the head, so every tunnel order is eventually served. Latency grows with the backlog, but nothing starves.

## Steps

- [x] Migration + `schema.prisma` + the gateway sets the flag on create (+ a test).
- [x] Sweeper: two windows, cloud first; constants; tests:
  - more than 220 due tunnel orders no longer starve a cloud-only task;
  - a tenant with no site doesn't consume reads;
  - a misclassified row is still evaluated correctly.
- [x] Gate: typecheck, the api/infra suites, migration safety. Land through `/workstream-finish`. No SDK change.

## Result (2026-12-06)

- Migration `20261206014604_task_needs_order_facts`: an expand-only column, a backfill of the existing due rows whose predicates name `order.*`, and an index.
- The gateway sets the flag on create.
- The sweeper runs two windows (cloud-only 200, tunnel 100) with shared read counters. The new constant is `EVAL_TUNNEL_WINDOW`.
- **The regression test fails on main's sweeper and passes here.** A backlog of 250 old tunnel orders left the cloud-only task `open` on main; it closes here, with 20 reads and 80 tunnel orders capped.
  - Caveat: the first run against main's sweeper seeded nothing, because `EVAL_TUNNEL_WINDOW` didn't exist there (`undefined + 150` is NaN). It was re-run with only that constant added.
- Gate: typecheck; API 6038 and infra 478 tests pass.

## Out of scope

Per-tenant fairness inside the tunnel class (one tenant's backlog delays another's order reads, FIFO). Revisit if NW and a second site both use `order.*` at volume.
