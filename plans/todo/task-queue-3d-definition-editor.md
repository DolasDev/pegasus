# Task queues — Phase 3d: definition editor + stdlib defaults (PARKED)

**Status:** PARKED by Steve 2026-12-07. Not designed yet; this is the scope and the questions to answer before a plan is written.
**Parent:** `plans/todo/task-queue-and-activity-feed.md` (Phase 3). Built on:

- 3c-1: `plans/completed/bc0b0cec-task-queue-definitions.md` (#1011);
- 3c-2: `plans/completed/28691b15-task-queue-predicates.md` (#1032);
- `plans/completed/58a7a4f2-task-sweeper-lane-d-fairness.md` (#1036).

## Scope

1. **A task-definition editor in tenant-web.** Today definitions are written only through the CLI (`pegasus-workflows task-definitions put`) or the SDK. The editor would:
   - list, create, edit (a new immutable version on each edit), retire and revive definitions;
   - edit their `appliesWhen` / `satisfiedWhen` predicates, driven by the public fact catalog `GET /api/v1/task-facts`;
   - show the version history.
2. **The routing UI is DONE:** the Task routing card in App Settings → Operations (#1001).
3. **A default longhaul Workflow in `workflows-stdlib`.** It is platform-published, with a starter set of task definitions tenants copy and customize. It answers long-running open question 4: what a tenant gets out of the box.

## Open questions (for Steve, before planning)

- **Q1. Who edits definitions?**
  - `ManageTaskDefinitions` today is `workflow_developer` + `tenant_admin`; `operations_admin` is an empty placeholder persona.
  - Should ops leads edit them, and if so through which role?
- **Q2. How are predicates edited?** A guided builder (fact picker → operator → value, from the catalog), raw JSON, or the builder with a JSON escape hatch?
- **Q3. Which default definitions?**
  - Candidates are the highest-volume NW legacy tasks measured 2026-11-14: CONFIRM ACTUALS WITH PVO, CONFIRM OA SERVICES, CHECK DELIVERY ETA (83% of overdue).
  - Which ones, and with which predicates?
- **Q4. Does the stdlib Workflow ship enabled** for new tenants, or do they opt in?

## Known constraints

- **Definitions are cloud-only.** A definition whose owning role routes to legacy can't create tasks (400 `UNSUPPORTED_ON_LEGACY_STORE`), so the editor should warn when a role isn't routed to Pegasus.
- **A put replaces the whole definition.** The editor must send every field, predicates included.
- **Predicates are three-valued.** An unknown fact never acts, so the editor should explain why `order.*` facts do nothing for a tenant without a MoveManager site.
- **Before NW uses `order.*` predicates at volume:** fairness inside the tunnel class is first come first served across tenants (#1036, out of scope there).
