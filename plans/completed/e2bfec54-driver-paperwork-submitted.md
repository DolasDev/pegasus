# Driver "paperwork submitted" → financial coordinator's MoveManager task → "Received"

**Branch:** `feat/driver-paperwork-submitted` (pegasus), plus a small `movemanager` change on `dev`.

**Goal:** a driver says, from a shipment's Documents tab, that they've submitted its paperwork
(through a van line portal, email or another way). The move's financial coordinator gets a
MoveManager task. When they mark it complete, the driver is told the paperwork was received.

## Decisions (Steve, 2026-12-02/03)

1. Use the legacy (MoveManager) task system. The financial coordinator works only in MoveManager.
2. Assignee = `sales.fc_id`. No usable FC → the move's dispatcher (`sales.operations_id`).
3. The task is due the same day.
4. v1 reports **Received** only. Problems go back to the driver by phone or move chat.
5. Add the task type to MoveManager's `ApiTaskTypes` allowlist (merged into `dev`).
6. Pilot: NW. Skip the live `fc_id` check (the dispatcher fallback covers it).
7. No polling. MoveManager emits `Task.Completed` through its outbox (NW's relay is running), only
   for tasks Pegasus created. No backup poll: a lost event leaves the submission waiting (accepted).

## Facts this rests on (movemanager source, read 2026-12-02)

- `sales.fc_id` (smallint per the code's type comments; not checked on a live database), name copied
  into `fc_name`. Same salesman code space as `operations_id`. UI "F/C" / "Finance Coord #".
- pegII `POST /orders/{n}/tasks`: `taskType` (allowlist: only `Pulse Follow-Up` today), `title`,
  `description` (→ `note`), `dueDate` (required), `assigneeCode` (→ `task_coord_id`; a code that
  isn't a `salesman.code` → 400 `UNKNOWN_ASSIGNEE`), `idempotencyKey`. Inserts a `USRDEF` row.
- Every task route only needs a cloud-issued token (`RequireAuthorization`), so any TenantUser works.
- Desktop "Due By … me" filters on `task_coord_id`: the assignee sees it in their normal list.
- Completion: `was_completed='Y'`, `completed_time`, `completed_by` (can be 0). No outcome, no reopen.
  No "completed since" feed in pegII.
- Outbox: the desktop already writes `Sale.Saved` rows to `dbo.Outbox` (`SaleOutboxWriter`, best
  effort, own connection). The site relay publishes them to the integration EventBridge bus, and
  `lambda-integration-event-map` turns `Task.Completed` into the DomainEvent `pegii.task.completed`.
- Desktop completion (Mark Complete, edit form, actual date) all save through the task data-access
  save; pegII's close is `ApiTaskRepository` close. Those are the two hook points.

## Design

**MoveManager (`movemanager`, `dev`):**

- `ApiTaskTypes`: add `PaperworkSubmitted = "Paperwork Submitted"`, with its test.
- `TaskOutboxWriter` (modelled on `SaleOutboxWriter`): when a task goes from not done to done and it
  has a `pegasus_api_task_meta` row, write a `Task.Completed` outbox row: taskId, orderNum, taskType,
  completedAt, completedByCode, completedByName, source (`desktop` | `api`). Best effort, never fails
  the save. Called from the desktop task save and from pegII's close.
- `GET /version` advertises a new capability `pegii.tasks.paperwork.v1` (the type and the event ship
  in the same build), so Pegasus can tell which sites have them.
- Commit only these files (the `dev` checkout has an unrelated modified file).

**API (pegasus):**

- Postgres `PaperworkSubmission` (additive migration): tenantId, orderNum, tenantUserId and
  crewMemberId (the driver), clientKey (unique per tenant), method (`portal` | `email` | `other`),
  note (≤ 500), legacyTaskId, assigneeCode, assigneeKind (`fc` | `dispatcher`), assigneeName,
  status (`pending` | `submitted` | `received`), submittedAt, receivedAt, receivedByCode,
  receivedByName.
- Enabled only when the tenant setting `operations.driverPaperworkSubmit` is on (default OFF) AND the
  site advertises `pegii.tasks.paperwork.v1`. `/me/driver` carries the result as
  `driverPaperworkEnabled`, so an un-updated site never shows the button.
- `POST /api/v1/onprem/longhaul/driver/shipments/:orderNum/paperwork` `{ clientKey, method, note? }`:
  - the driver's own identity, and the actual-weight ownership rule (`driverOwnsOrder`);
  - while the order already has an open (`pending`/`submitted`) submission, answer it rather than
    making a second task. The same `clientKey` returns the same row, so a retried tap is harmless;
  - one read: `fc_id, fc_name, operations_id, operations_name` from `sales`;
  - assignee: the FC; if it's empty or pegII answers `UNKNOWN_ASSIGNEE`, the dispatcher; if neither,
    409 `NO_PAPERWORK_ASSIGNEE` with "This order has no financial coordinator or dispatcher. Contact
    the office.";
  - row inserted as `pending`, then the task created (type `Paperwork Submitted`, title "Paperwork
    submitted, order N", due today in the tenant's timezone, description = driver, method, note and
    time, idempotencyKey = the row id), then `submitted` and the event
    `shipment.paperwork_submitted` `{orderNum, method, driverId, assigneeKind, taskId}`;
  - pegII calls act as the driver's own TenantUser (`buildPegiiCaller`). No Cedar change: this is a
    driver route with its own ownership check, not `/pegii/tasks`.
- `GET …/shipments/:orderNum/paperwork`: the latest submission, for the screen.
- Event handling: `lambda-integration-event-map`, for `pegii.task.completed`, in the same transaction
  as its DomainEvent: find the `submitted` PaperworkSubmission with that legacyTaskId, mark it
  `received` (who and when from the payload; code 0 or no name → "the office"), and send the driver a
  `paperwork.received` notification (push + Activity by their preference). No match → nothing (other
  Pegasus-created tasks). A duplicate delivery is already deduped by the inbox ledger.

**Mobile:** Documents tab gets a "Paperwork submitted" button and a sheet (method, optional note,
confirm). Status: "Submitted <time>, waiting for <FC name>", "Received by <name>, <date>". "Submit
again" after Received, or once a submission has waited 24 hours (a new task; covers a lost event). The `paperwork.received`
Activity row and push open the shipment.

**Tenant-web:** the setting toggle in Settings → App → Operations, next to actual weight.

**SDK / discovery:** both events are registered in `domain-events.ts` with entries in
`lib/event-catalog.ts`. Since #1014 the SDK, MCP and CLI read events from the live
`GET /event-catalog`, so the events need no SDK code. But four surfaces said `"Pulse Follow-Up"` is
the only legacy task type (SDK README, MCP guide, `create_task` docstring, OpenAPI) and so did the
authoring repo's CLAUDE.md: all updated, SDK **0.72.1** (docs only), tag and publish after merge.

## Tests

- API: handler (flag off, capability missing, not owner, FC, FC rejected → dispatcher, neither,
  pegII down, retry with the same key, open submission reused, event emitted), event mapper
  (`pegii.task.completed` → received + notify, completedBy 0, unknown task ignored, duplicate),
  migration, `/me/driver` flag.
- Mobile: Documents tab states, the sheet, the Activity row. Tenant-web: settings card.
- MoveManager: allowlist, capability and `TaskOutboxWriter` tests (only API-created tasks, only on
  the not-done → done change, never throws).

## Verification limit

No staging tenant has a MoveManager site, so the full create → complete → Received loop can only be
proven on a production tenant's site. Pilot: NW, with the setting on for NW only, after NW's site
and the coordinator's desktop are on the new MoveManager build.

## Status (2026-12-03)

Implemented on both sides.

- **Pegasus** (`feat/driver-paperwork-submitted`): API 5877 tests, mobile 664, tenant-web 174
  files, domain 595 (coverage floors kept); typecheck, lint, prettier clean. The paperwork route
  and the completion are integration-tested against Postgres with the legacy SQL, the site probe and
  the MoveManager task store mocked.
- **MoveManager** (`feat/paperwork-task-completed`, worktree `~/repos/movemanager-paperwork`, off
  `origin/dev` 9710c08c): `ApiTaskTypes.PaperworkSubmitted`, capability `pegii.tasks.paperwork.v1`,
  catalogue-only `Task.Completed`, `TaskCompletedOutbox` (C#, written in `ApiTaskRepository.Close`'s
  transaction) and `TaskOutboxWriter.vb` hooked into `IO.Task.Write` / `WriteList`. net8 suites:
  Infrastructure 562 and Api 306 pass, with the SQL Server tests run against a local SQL Server 2022.
  The VB writer compiles for net48 (warnings as errors; a planted error fails it), and a net8
  harness ran it against SQL Server 2022: one event per completed cloud task, none for an open task,
  a desktop task (`created_by_api = 0`), a repeat, or a site without the sidecar and outbox tables;
  never throws. Its payload is byte-identical to the C# writer's, pinned in
  `TaskCompletedOutboxTests`.
- **Found in implementation:** the desktop's API-mode task provider posts to a route the site doesn't
  map, so tasks only save through the direct-SQL DAL; `IO.Task.Write` is the one desktop choke point.
  "Created by Pegasus" is `created_by_api = 1`: a cloud close of a desktop task adds a meta row with 0.

**Not verified:** the `IO_Task.vb` hook compiles only inside the full net48 DAL (Windows build). No
real NW database, desktop, relay or device has run any of it.

**Landed:** MoveManager `e5655b3e` pushed to `dev` (and `feat/paperwork-task-completed`) on
2026-12-03 without a Windows build; Steve accepted the risk that the `IO_Task.vb` hook doesn't compile.

## Owed after merge

The first Windows/alpha build of `dev` (confirms the `IO_Task.vb` hook compiles); NW's site and the
coordinators' desktops on that build; SDK 0.72.1 tag; an admin ticks the setting for NW; the store
build (on hold); the first real create → complete → Received on NW.
