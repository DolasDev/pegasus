# Scope the automation-steps tests to their own tenant

Branch: `fix/step-echo-test-scope`
Goal: stop `automation-steps.test.ts` breaking `workflow-executions.test.ts` when both run at once.

## Cause (reproduced twice on 2026-12-30)

`apps/api/src/handlers/automation-steps.test.ts` looks up `workflow.findFirstOrThrow({ where: { name: 'step_echo' } })` with no tenant. `workflow-executions.test.ts` also seeds a `step_echo`. When both files run against the shared database, the lookup can return the other file's workflow and attach five runs to it. That file's `wipe()` deletes runs by its own tenant, so those five survive and deleting the workflow fails with `workflow_executions_workflow_id_fkey`.
If the foreign workflow is not executable, the 429 test itself fails instead (201).

Test-only. The app's own name lookups are limited to the tenant (or GLOBAL).

## Steps

- [x] Reproduce first: put another tenant's `step_echo` in the 429 test, so it fails every time (red)
- [x] Add `tenantId: tenant.id` to the workflow lookup (green)
- [x] Same mistake in the same file: scope the `stepKey` count (423 test) and the `FAILED` lookup (failed-start test), each with another tenant's row that makes it fail first
- [x] Both files together 12 times, all pass; full suite runs on push
- [ ] PR, merge on Steve's word

## Files

- `apps/api/src/handlers/automation-steps.test.ts` (only file changed, plus this plan)

## Risks

No app code changes. A merge still runs the normal release. E2E not applicable: no endpoint or UI changes.
