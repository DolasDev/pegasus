# Fix CodeQL #41 in the DriverConfirmedAvailability schema test

**Branch:** `fix/codeql-schema-test-regex`
**Goal:** Close code-scanning alert #41 (`js/incomplete-sanitization`, high), which #1048 introduced.

The alert is at `apps/api/src/handlers/longhaul-cloud/driver-confirmed-availability-schema.test.ts:22`. That line builds a
`RegExp` from a column type and escapes only `(` and `)`. It's test-only with fixed inputs, so it isn't exploitable,
but it's open on `main`. Approved by Steve 2026-12-09.

## Checklist

- [x] Rewrite the "adds %s to an existing table only when missing" case. Collapse the SQL's whitespace, then
      `toContain` the exact `IF COL_LENGTH(...) IS NULL ALTER TABLE ... ADD <col> <type> NULL;` line. No regex
      is built from a string. The case asserts the same thing.
- [x] Prove the test still bites: remove one ALTER line locally, see the case fail, then restore it.
- [x] Run the api tests for the file, plus typecheck. Commit, PR, queue. Confirm alert #41 closes after the merge.

## Files

- `apps/api/src/handlers/longhaul-cloud/driver-confirmed-availability-schema.test.ts` (test only; no production code).

## Risks

None at runtime. The only risk is a weaker assertion; the bite check covers that.
