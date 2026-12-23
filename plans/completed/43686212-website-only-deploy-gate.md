# Fix: a website-only deploy fails the staging E2E gate

**Branch:** fix/website-only-deploy-gate
**Status:** done 2026-12-23

## Problem

Deploy run 51456017589 (#1093, `apps/company-web` only) deployed staging, then failed in "Extract staging URLs" with `API_URL missing`, so prod was skipped. `cdk deploy <subset>` writes outputs only for the named stacks and their dependencies. A website-only deploy names CompanySiteStack and E2EStagingRoleStack, and neither brings in the API. (The role stack already brings in Cognito and the tenant site.)

## Fix

- [x] Add ApiStack to `envExtraStacks.staging` in `.github/deploy-manifest.json`, so every partial staging deploy writes the outputs the gate reads.
- [x] Test: for each component alone, the stacks deployed to staging (with dependencies) cover every stack the gate reads.
- [x] GOTCHAS entry.

The gate stays on for website-only deploys: it is what checks a release before prod.
