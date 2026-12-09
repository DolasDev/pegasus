# Driver order memos — mobile "Memos" tab

**Branch:** `feat/driver-order-memos` (worktree `driver-order-memos`, via `/workstream-start feat driver-order-memos <this file>`)
**Goal:** On the mobile shipment (order) screen, add a **Memos** tab where a driver writes a pegII order memo to one of the order's three coordinators and sees the memos drivers have sent on that order, with their acknowledged status.

## Decisions (Steve, 2026-12-09)

- **Visibility = driver memos only.** The tab lists memos sent **from the app** on this order (any driver's), never the order's other pegII memos (Billing/Claims/internal notes are never shown). Nothing in legacy `dbo.memos` marks a row as app-sent, so Pegasus keeps its own record (`DriverMemo`) and the list comes from that record. Each row is then refreshed against `dbo.memos` by `memo_id` for `acknowledged` / deleted.
- **Memo type = driver picks** from the site's own list (`GET /api/v1/pegii/memo-types`, labels differ per company). Required field.
- **Subject = automatic:** `DRIVER MEMO - <driver display name>` (truncated to 150; the site stores it uppercased). The driver only writes the message. This is how the office sees who wrote it: a driver has no MoveManager employee code, so the site signs `who_called` = `PEGASUS`, `created_by` = 0.
- **Recipients = the three assignable parties on `sales`:**
  | role key                                                                                                                                                                                                                                                                                                                                             | label in app                 | column (code / name)                |
  | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ----------------------------------- |
  | `ops`                                                                                                                                                                                                                                                                                                                                                | Ops coordinator              | `operations_id` / `operations_name` |
  | `cs`                                                                                                                                                                                                                                                                                                                                                 | Customer service coordinator | `coordinator_id` / `coordinator`    |
  | `finance`                                                                                                                                                                                                                                                                                                                                            | Finance coordinator          | `fc_id` / `fc_name`                 |
  | The app sends the **role key only**; the server resolves it to `personCode` from `sales` at write time. A raw `personCode` is never accepted from the client. A party with code null/0 is shown disabled ("Not assigned"). `operations_id` = ops coordinator (confirmed by Steve 2026-12-09; driver-paperwork.ts's "dispatcher" is the same person). |
- **Gating:** tenant opt-in `operations.driverMemos` (default OFF) **AND** the site advertising `pegii.memos.v1`. Surfaced as `memosEnabled` on `/me/driver`, like `paperworkEnabled`. The tab is hidden when it's false.
- **No domain event, no SDK change in v1.** Driver longhaul routes aren't in OpenAPI (paperwork isn't either), so no discovery surface is touched. Adding an event later means also updating the event catalog and the SDK.
- **The existing `POST /api/v1/pegii/orders/:orderId/memos`** (integration route, Cedar `WriteOrderMemo`) is left untouched. The driver routes call `MemoGateway.createMemo` directly after their own ownership check, as paperwork does with the task gateway.

## How it works

**`GET /api/v1/onprem/longhaul/driver/shipments/:orderNum/memos`**

1. Return 404 `DRIVER_MEMOS_DISABLED`-style when the feature is off (mirror the paperwork code/status), and run `driverOwnsOrder` (lib/longhaul-order-ownership) as paperwork does.
2. `recipients`: read `sales` through `executeSql`: `SELECT TOP (1) coordinator_id, coordinator, operations_id, operations_name, fc_id, fc_name FROM sales WHERE order_num = @orderNum` → `[{role, label, name, assigned}]`.
3. `memoTypes`: `MemoGateway.listMemoTypes()` (cache per tenant for 10 minutes in process; it's static per site).
4. `memos`: `DriverMemo` rows for (tenant, orderNum), newest first, take 50. For rows with a `legacyMemoId`, run one `executeSql` `SELECT memo_id, memo_status FROM memos WHERE memo_id IN (...)` (parameterized list) → `acknowledged` (`memo_status <> 'N'`, confirm against `ApiMemoRepository.ReadOne`'s mapping) and `deletedInMoveManager` (id missing). If the SQL read fails, return the rows with status `unknown` rather than failing the tab.

**`POST …/memos`** body `{ clientKey, recipient: 'ops'|'cs'|'finance', memoType: 1-7, text (1–1000, trimmed) }`, strict Zod.

1. Gate and ownership, as for GET.
2. Idempotency: a `(tenantId, clientKey)` row that already exists → return it (200). A `pending` row resumes with the same `idempotencyKey` (= `drvmemo:<row id>`) so the site never gets two memos for one tap. This is the paperwork pattern.
3. Resolve the recipient from `sales` (domain `resolveMemoRecipient`). Unassigned → 422 `RECIPIENT_NOT_ASSIGNED`.
4. Insert the `DriverMemo` row as `pending` → `createMemo(orderNum, { memoType, subject, text, personCode, idempotencyKey })` (nextDate omitted, so it defaults to the site's today and lands in "Memos I need to acknowledge" today) → mark it `sent` with `legacyMemoId`. Site 400s pass through with their code. `MEMO_TEXT_TRIGGERS_REJECTION` → 422 with a readable message ("MoveManager won't accept a memo containing the word 'rejected'"). A failure leaves the row `failed` with `errorCode`.
5. 201 with the row.

## Data

New Prisma model `DriverMemo` (`driver_memos`) + migration:
`id, tenantId, orderNum, tenantUserId, longhaulDriverId?, driverName, clientKey (varchar 64), recipientRole (varchar 16), personCode Int, personName?, memoType Int, memoTypeLabel?, subject (varchar 150), text (varchar 1000), status (pending|sent|failed enum DriverMemoStatus), legacyMemoId Int?, errorCode?, sentAt?, createdAt, updatedAt`; `@@unique([tenantId, clientKey])`, `@@index([tenantId, orderNum, createdAt])`. RLS / tenant scoping exactly as `PaperworkSubmission` (check its migration for the policy lines).

## Checklist

### Domain (`packages/domain`), TDD

- [x] `src/driver-memos/index.ts`: `DRIVER_MEMO_RECIPIENTS`, `resolveMemoRecipient(people, role)`, `memoRecipientsFromOrder(people)`, `driverMemoSubject(name)` (150 cap), `driverMemoTextBlocker(text)` (empty, over 1000, contains `rejected` case-insensitively, matching the site's rule: verify against movemanager `ApiMemoRules`), `isMemoAcknowledged(status)`.
- [x] `src/driver-memos/__tests__/driver-memos.test.ts`
- [x] export from `src/index.ts`

### API (`apps/api`)

- [x] `prisma/schema.prisma` + `prisma/migrations/<ts>_driver_memos/migration.sql` (**hot file**)
- [x] `src/lib/app-settings.ts`: `operations.driverMemos` + `isDriverMemosEnabled`
- [x] `src/lib/driver-memos.ts`: `readOrderCoordinators`, `readMemoStatuses`, `siteMemosReady` (capability probe with the same 60 s failed-probe cache as `sitePaperworkReady`), memo-types cache
- [x] `src/handlers/longhaul-cloud/driver-shipment-memos.ts` (GET + POST) + `.test.ts`
- [x] `src/app.ts`: two routes next to the paperwork ones
- [x] `src/handlers/me.ts`: `memosEnabled` on `/me/driver` + test
- [x] Integration test against local Postgres for idempotency/resume — in driver-shipment-memos.test.ts (17 tests)

### Tenant web

- [x] `src/api/queries/app-settings.ts`: `driverMemos`
- [x] `src/features/settings/app/DriverMemos/index.tsx` + test, registered where `DriverPaperwork` is

### Mobile (`apps/mobile`)

- [x] `src/services/memoService.ts` + test: `getMemos(orderNum)`, `sendMemo(orderNum, body)` (clientKey per compose, reused on retry)
- [x] `src/components/memos/MemosTab.tsx` + test: list (date, recipient name/role, type label, message, Sent / Acknowledged / Sending / Failed badge), empty state, and a compose sheet: recipient segmented control (unassigned disabled), memo-type picker, message box with a 1000-character counter and an inline warning on "rejected", Send.
- [x] `app/shipment/[orderNum].tsx`: `'memos'` tab (after Documents), shown only when `memosEnabled`; `?tab=memos` deep link via `initialTab`
- [x] wherever `paperworkEnabled` is read from `/me/driver`: also read `memosEnabled`

### Docs and closeout

- [x] `dolas/agents/project/DECISIONS.md`: driver memos visibility + recipient-by-role decisions
- [x] `GOTCHAS.md`: the site signs app memos `PEGASUS` (no employee code), and the subject carries the driver's name
- [x] Full gate: typecheck 15/15, lint 10/10, `npm test` 16/16 PASS (2026-12-09, after review fixes)
- [ ] `/workstream-finish` → PR through the merge queue (await Steve's go to commit/push)

## Risks and side effects

- **Hot files:** `schema.prisma`, `app.ts`. Rebase on `origin/main` before finishing if another stream touches them.
- **A mobile release is needed** for drivers to see the tab (EAS). The API ships dark: the flag defaults off.
- **Per-tenant enable** (NW first) is a follow-up after a staging check. The site must run a movemanager build with `pegii.memos.v1` (NW pulse Phase 7).
- The `memo_status` value that means "acknowledged" must match the desktop's (verify in movemanager before coding `isMemoAcknowledged`).
- `executeSql` `IN (...)` with a variable list: build numbered params (`@id0…@idN`), never interpolate values.

## Out of scope (v1)

Push notification to the driver when a memo is acknowledged; replies/threads; showing non-driver memos; a domain event / SDK surface; editing or deleting a sent memo.

## Status

Shipped via `/workstream-finish` (2026-12-09).

## Implementation notes (2026-12-09)

- Acknowledged = `memo_status` 'Y' (movemanager ApiMemoRepository). "rejected" check = case-insensitive substring (ApiMemoRules).
- GET lists `sent` rows (any driver) + the caller's own `pending` rows; `failed` rows are kept for audit, not listed.
- A site 4xx (`PEGII_API_HTTP_ERROR`) marks the row `failed` (final for that clientKey); anything else leaves it `pending` → 502, retry resumes with `drvmemo:<row id>`.
- Mobile: the "Documents" tab reads "Docs" ONLY when the Memos tab is shown (five tabs); tenants without memos see no change.
- Local driver name comes from `crews.employee_first/last` by `crews.employee_id` (TenantUser.localDriverEmployeeId is a crews id, not a salesman code).
- The caller's own `pending` rows drop off the list after 10 min (DRIVER_MEMO_PENDING_STALE_MS); never relabelled failed (the memo may exist in MoveManager).
- Owed after merge: mobile release (EAS), per-tenant enable (NW first) after a staging check, a look at the tab on a real phone.
