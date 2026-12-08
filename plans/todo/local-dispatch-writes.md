# Local Dispatch — writes (Phases 2 and 3)

**Status: PARKED (Steve, 2026-12-08)** — waiting on design feedback on the Phase 1 board. Don't
start Phase 2 until that feedback is in; it may change the board before any writes are added.

**Branch:** not started. **Goal:** let dispatchers edit a local job's needs (Phase 2) and then its
crew and equipment (Phase 3) from Operations → Local Dispatch, writing back to legacy MoveManager.

Phase 1 (the read-only board) shipped first; its plan — design, the measured prod facts, the step-0
findings — is `plans/completed/92c5c48e-local-dispatch-board.md`. Read it before starting; the legacy data
facts are also in `dolas/agents/project/GOTCHAS.md` → "Legacy local dispatch data: what is (and
isn't) filled in".

## Decisions so far (Steve, 2026-12-06/07)

- Needs write back to the legacy `*_req` columns (`trucks_req`, `trailers_req`, `drivers_req`,
  `helpers_req`) — not a Pegasus-side overlay — so MoveManager sees them too.
- Read-only shipped first; writes are separate PRs.

## Open before starting

- **Gate the writes on `LOCAL_DISPATCH_ROLES`, like the board** (Steve, 2026-12-08: "open it to
  local_dispatch too"). That is `hasLocalDispatchRole` in `lib/longhaul-read-scope`, not
  `hasOperationsRole`: `local_dispatch` is deliberately not an Operations role.
- **Order drawer for `local_dispatch`-only users:** off in Phase 1 (cards not clickable), because
  the drawer reads through `resolveOrderReadScope`, which grants every order to Operations roles
  only. Steve to decide whether that role should read orders (it would read all of them, not just
  local ones).
- Browser look at the deployed board on a real tenant (owed from Phase 1).

## Phase 2 — edit a job's needs → legacy `*_req`

- `PATCH /onprem/longhaul/local-dispatch/jobs/:id/needs`
  `{ needs: {trucks, trailers, drivers, helpers}, previous: {…same four, as the dispatcher saw them} }`
  (null ⇄ legacy 0).
- Pattern: `handlers/longhaul-cloud/_write-template.ts` — zod, `hasLocalDispatchRole` check (the existing
  dispatcher writes lack one — don't copy that gap), `resolveLonghaulUser` → `modified_by_code`.
- SQL: `UPDATE LocalDispatchJobs SET trucks_req=@t, trailers_req=@tr, drivers_req=@d, helpers_req=@h,
date_modified=CAST(GETDATE() AS date), modified_by_code=@by WHERE id=@id AND trucks_req=@oldT AND
trailers_req=@oldTr AND drivers_req=@oldD AND helpers_req=@oldH`; 0 rows → 409 (someone else changed
  them), then SELECT the row back. **Never** include `is_confirmed`/`is_final` (they fire
  `TriggerLocalDispatchUpdate`'s cascade into `sales`). **Not** `date_modified` as the guard: it is a
  DATE (midnight), so two same-day edits look identical — compare-and-set on the four old values.
- Before shipping: read `TriggerLocalDispatchUpdate`'s body per DB (`OBJECT_DEFINITION`) and confirm a
  needs-only UPDATE does nothing in it (it branches on `UPDATE(is_final)`/`UPDATE(is_confirmed)`).
- UI: inline edit of the needs on a job card; "not set" becomes a call to action.
- Only saved jobs; unsaved jobs get needs once Phase 3 can create rows.

## Phase 3 — assignment writes (needs its own plan)

Open questions to settle first: drag-and-drop library (none installed); keeping `employeetimesheets`
in step with slot changes (legacy never deletes rows; rows posted to payroll are locked except for
Wizard); slot limits (2 drivers, 10 helpers); creating rows for unsaved jobs; concurrency with the
desktop app (`date_modified` is date-only, so compare-and-set on the slot values themselves);
confirm/final rules from movemanager `Pegasus.Domain/Dispatch/LocalDispatchJobStatusRules.cs`.
Pegasus-side unavailability and crew templates (Postgres) belong here too.
