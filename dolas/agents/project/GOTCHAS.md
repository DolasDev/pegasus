# Gotchas and Environment Quirks

- **Local Integration Testing**: Vitest integration tests for API handlers require Docker to be running, as they spin up a local Postgres container.
- **Deployment Script Workflow**:
  - The deployment script (`bash packages/infra/deploy.sh`) performs a multi-step process for the full stack.
  - The `apps/admin` deployment requires two passes: one to provision the AWS infrastructure (to get the CloudFront URL) and a second pass to upload the Vite bundle after securely injecting `VITE_COGNITO_REDIRECT_URI`.
- **Apps Ports**: Running `npm run dev` in `apps/admin` explicitly binds to port `5174`, unlike generic Vite apps which default to `5173`.
- **Type Checking Strategy**: The system firmly enforces strict imports and avoids circular dependencies. Always verify architecture graph constraints with `madge` or `tsc --traceResolution` when modifying the domain model.
- **On-prem API reachability via WireGuard tunnel**: The cloud API → on-prem call path (`apps/api/src/handlers/onprem.ts` → `tunnelFetch` → tunnel-proxy Lambda → WG hub → tenant overlay IP `10.200.<o1>.<o2>:3000`) requires three on-prem-side conditions, none enforced by code:
  1. The on-prem Node server (`apps/api/src/server.ts`) must bind `0.0.0.0` (the default; verify the deployment's `HOST` env isn't overridden to `127.0.0.1`).
  2. The host firewall must allow inbound on `wg0` to the listen port (`ufw allow in on wg0` or equivalent).
  3. Plain HTTP is intentional — the WG tunnel provides confidentiality + peer auth, so cloud→onprem skips TLS by design (`ONPREM_TUNNEL_SCHEME` defaults to `http`). LAN-side TLS is a separate concern.
- **`POST /api/admin/tenants` returning `AUTHZ_ERROR` is opaque by design**: the response is a sanitized "Failed to provision the tenant authorization store" with no class hint, so the only way to distinguish bundling vs IAM vs AVP-eventual-consistency vs Cognito-introspection IAM is to read CloudWatch. Filter command (single line):

  ```
  aws logs filter-log-events --profile pegasus-staging --region us-east-1 --log-group-name <api-log-group> --start-time $(($(date +%s) - 600))000 --filter-pattern '"Failed to provision"' --query 'events[].message' --output text
  ```

  Known error shapes seen during the AVP foundation rollout (2026-05-03 to 2026-05-06), each with its fix commit:

  | CloudWatch error fragment                                                                                                                                                                                                                                                                                   | Class                      | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
  | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `ENOENT: ... open '/var/task/cedar.schema.json'` (or any `.cedar` path)                                                                                                                                                                                                                                     | Bundling                   | `5588b18` — `commandHooks.afterBundling` in `packages/infra/lib/stacks/api-stack.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
  | `ENOENT: ... cedar_wasm_bg.wasm`                                                                                                                                                                                                                                                                            | Bundling                   | `19c0798` — list `@cedar-policy/cedar-wasm` under `bundling.nodeModules`, not `externalModules`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
  | `AccessDeniedException: ... cognito-idp:DescribeUserPool` (or `ListUserPoolClients` / `DescribeUserPoolClient`)                                                                                                                                                                                             | IAM                        | `46fb673` / `cf36796` — the API Lambda role needs every `cognito-idp:Describe*UserPool*` and `ListUserPoolClients` action AVP `CreateIdentitySource` calls under the caller's credentials                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
  | `ResourceNotFoundException: Policy Store does not exist.` immediately after a successful `CreatePolicyStore`                                                                                                                                                                                                | AVP eventual consistency   | `02a2961` — `withConsistencyRetry` wrapper in `apps/api/src/lib/authz-provision.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
  | `ValidationException: PrincipalEntityType <T> cannot be defined in Entities` or `GroupEntityType <T> cannot be defined in Entities` from `IsAuthorizedWithToken`/`BatchIsAuthorizedWithToken`, **or** `tenant_admin` user receives empty `permissions: []` from `/me/permissions` despite policies existing | AVP token-RBAC unsupported | Plan `plans/completed/2026-05-XX-avp-attribute-based-policies.md` — AVP's Cognito identity source treats `cognito:groups` as a special claim: it can ONLY be projected into Group _parent entities_ (via `groupConfiguration`), and never onto the principal as a regular attribute. With `groupConfiguration` set, AVP synthesises Group entities with user-pool-prefixed IDs that don't match bare-named policy refs, AND it forbids the caller from supplying corrective `entities` of the principal/Group types via `IsAuthorizedWithToken`. The fix: skip `IsAuthorizedWithToken` entirely. Call `IsAuthorized` (no-token) directly with a manually-built `User + Group` entity hierarchy in `entities` — same shape the offline cedar-wasm path builds. The JWT is already verified by `middleware/jwt-auth.ts`, so AVP's token-signature check would be redundant. |

  Regression tests for the bundling and IAM classes live in `packages/infra/lib/stacks/__tests__/api-stack.test.ts` (IAM permission pin) and `api-stack.bundle.test.ts` (asset-content contract). The eventual-consistency class is logic-shaped and only exercised by an end-to-end call into AVP — see `plans/todo/avp-provisioning-regression-tests.md` item #3 for the proposed live-integration safety net.

- **CDK NodejsFunction bundling silently drops non-JS assets**: `apps/api/src/authz/load.ts` reads `cedar.schema.json` and the `policies/**/*.cedar` tree from `__dirname` at runtime (used both by AVP provisioning in `POST /api/admin/tenants` and by the offline cedar-wasm `/me/permissions` path). esbuild only bundles modules reachable through `import`/`require`, so without an explicit copy these files end up missing from the Lambda asset and tenant creation fails with `ENOENT: /var/task/cedar.schema.json`. Two prior incidents now: `cedar_wasm_bg.wasm` (fixed by listing the package under `nodeModules`) and the schema + policies (fixed via `bundling.commandHooks.afterBundling` in `packages/infra/lib/stacks/api-stack.ts`). **Pattern to repeat:** any new file the API reads from disk at runtime (config JSON, templates, additional Cedar/policy files) must be copied via the same `afterBundling` hook — bundling tests don't catch this because esbuild succeeds and the failure surfaces only when the runtime code path executes.
- **Staging E2E gate depends on a stable test admin**: The authenticated AVP smoke (`apps/e2e/tests/api/authz-smoke.spec.ts`) signs in as `e2e-admin@pegasus-test.invalid` against the staging Cognito tenant client and hits the staging tenant referenced by the `E2E_STAGING_TENANT_ID` repo variable. **Don't delete the user from staging Cognito or the corresponding `tenant_users` row from the staging DB.** If the GitHub secret `E2E_STAGING_ADMIN_PASSWORD` rotates, re-set the Cognito password permanently via `aws cognito-idp admin-set-user-password --permanent` (using the temporary-password reset flow would break the gate, since `USER_PASSWORD_AUTH` returns a `NEW_PASSWORD_REQUIRED` challenge). The gate also expects `custom:roles` to include `tenant_admin` — this is mirrored from the `tenant_users.role_names` column by the pre-token-generation Lambda, so a manual DB tweak is the recovery path if the role disappears.

## Security Overrides in Root package.json

The `overrides` section contains two categories of entries:

### React version unification (managed separately)

`react`, `react-dom`, `react-test-renderer`, `@types/react`, `@types/react-dom` — pinned to React 19.x across the monorepo.

### Security vulnerability overrides (audited 2026-04-05)

All of the following are required because transitive dependencies pull in vulnerable versions:

| Override                  | Pulled in by                                                 | Why needed                     |
| ------------------------- | ------------------------------------------------------------ | ------------------------------ |
| `handlebars >=4.7.9`      | ts-jest (mobile)                                             | Prototype pollution fix        |
| `flatted >=3.4.2`         | eslint -> flat-cache                                         | Pollution fix                  |
| `@xmldom/xmldom >=0.9.9`  | expo -> @expo/plist, xcode                                   | Misuse of entities fix         |
| `defu >=6.1.5`            | prisma -> c12                                                | Prototype pollution fix        |
| `undici >=7.24.0`         | jsdom (admin-web), expo (mobile)                             | Various HTTP handling fixes    |
| `path-to-regexp >=8.4.0`  | react-router-dom v5 (longhaul)                               | ReDoS fix                      |
| `picomatch >=4.0.4`       | tailwindcss -> chokidar, jest (mobile)                       | ReDoS fix                      |
| `rollup >=4.58.1`         | vite 5 (admin-web)                                           | DOM clobbering fix             |
| `yaml >=2.8.3`            | tailwindcss, aws-cdk-lib (overrides 1.x to 2.x), lint-staged | Various parsing fixes          |
| `minimatch >=3.1.4`       | aws-cdk-lib, eslint, stryker                                 | ReDoS fix                      |
| `brace-expansion >=2.0.3` | minimatch (transitive)                                       | ReDoS fix                      |
| `ajv >=8.18.0`            | aws-cdk-lib -> table, eslint, stryker                        | Prototype pollution fix        |
| `effect >=3.20.0`         | prisma -> @prisma/config                                     | Various fixes                  |
| `esbuild >=0.25.0`        | vite 5 (dev server vuln GHSA-67mh-4wv8-2f99)                 | Dev server request forgery fix |

Re-audit periodically with `npm audit` and `npm ls <pkg> --all`. Remove overrides when upstream deps update past the vulnerable versions.

## Sharp Bundling for Lambda

The converter Lambda uses `sharp` for image transcoding. Sharp ships a platform-specific prebuilt binary (~30MB). In the CDK `NodejsFunction` bundling config, sharp must be listed in `nodeModules` (not `externalModules`) so esbuild installs it into the bundle with its native binary. Using `externalModules: ['sharp']` would strip it entirely.

## Cedar-WASM Bundling for Lambda

`@cedar-policy/cedar-wasm/nodejs` reads `${__dirname}/cedar_wasm_bg.wasm` synchronously at module init via `require('fs').readFileSync`. esbuild bundles the JS but doesn't carry the `.wasm` asset — Lambda init then crashes with `ENOENT: no such file or directory, open '/var/task/cedar_wasm_bg.wasm'` and API Gateway returns a bare `{"message":"Internal Server Error"}` 500 (no `correlationId` envelope, because Hono's `onError` never gets to run).

In the CDK `NodejsFunction` bundling config, list the package under `nodeModules` (not `externalModules`) so CDK installs it as a real `node_modules` dep alongside the bundle, preserving the package layout the runtime read expects. Same shape as the sharp gotcha above. See `packages/infra/lib/stacks/api-stack.ts:196-205`.

Failure mode is silent against the staging E2E gate's path filter — if the next pushes to `main` only touch paths excluded from the api filter (e.g. `plans/`, `dolas/`), no fresh deploy fires and the gate doesn't re-run, so a red staging Lambda can sit broken indefinitely. PR #91 (cedar/AVP foundation) shipped broken on 2026-05-03 and was only caught two days later when a `packages/infra/**` change forced a full rebuild.

The safety net for this is the `pegasus-lambda-errors` CloudWatch alarm in `MonitoringStack` (per stage). It's deliberately tuned to "any error in 3 of the last 5 minutes" (`threshold: 0`, `evaluationPeriods: 5`, `datapointsToAlarm: 3`) rather than a per-minute count, so a low-traffic stage left broken by a path-filtered deploy still trips it within ~5 minutes regardless of deploy cadence.

## ssm:SendCommand IAM Statement Shape

`ssm:SendCommand` authorizes against **both** the document and the instance resource in the same call. Two pitfalls when scoping:

1. **AWS-managed documents have an empty account portion.** `AWS-RunShellScript`'s ARN is `arn:aws:ssm:<region>::document/AWS-RunShellScript` (note the `::`). Templating `${this.account}` into that ARN in CDK produces `arn:aws:ssm:<region>:<acct>:document/...` — a string IAM never sees on real calls — so the policy never matches and SendCommand fails closed with "no identity-based policy allows the ssm:SendCommand action".
2. **Tag conditions are evaluated per-resource.** Putting the document and the instance in the same `PolicyStatement` with `StringEquals: ssm:resourceTag/Name = ...` filters the statement out for the document side of the call (AWS-managed documents don't carry customer tags), so the call is denied even when the ARN is listed.

Correct shape — two statements: instance with the tag condition (the actual safety guarantee — restricts which target instance is allowed), document unconditionally. See `packages/infra/lib/stacks/api-stack.ts` `ssm:SendCommand` block, with a regression test in `__tests__/api-stack.test.ts` asserting the document statement has no `Condition`.

## pdfjs-dist in Node.js (Server-Side)

`pdfjs-dist` requires a canvas polyfill for server-side rendering. The converter Lambda uses `@napi-rs/canvas` for this. Import the legacy build (`pdfjs-dist/legacy/build/pdf.mjs`) — the standard build assumes browser APIs. The `page.render()` TypeScript types require a `canvas` property in `RenderParameters` but the server-side render works with just `canvasContext` + `viewport` — use `as any` on the render call.

## S3 Event Notification Prefix Filters

S3 event notification prefix filters only match from the start of the key. You cannot filter on a mid-key segment like `/original/`. The converter Lambda receives all `ObjectCreated` events on the documents bucket and filters for `/original/` in the handler code.

## Domain Types Over the Wire

Domain entities have `Date` fields (`createdAt`, `updatedAt`, `scheduledDate`) and branded IDs (`CustomerId`, `MoveId`). JSON serialization turns `Date` → `string` and branded IDs → plain `string`. If a frontend query is typed `apiFetch<Customer>`, TypeScript will claim `createdAt: Date` — but at runtime it's a string. Use `Serialized<T>` from `@pegasus/domain` instead.

## Per-Handler Catch Blocks (Anti-Pattern)

Historically, every API handler had `try { ... } catch { return 500 }`. This prevents `DomainError` from reaching `app.onError` (which routes it to 422), suppresses structured logging, and makes error paths untestable. These catch blocks should be removed — see `fix-handler-error-swallowing` plan.

## Mobile App Isolation

The mobile app (`apps/mobile`) historically did not import `@pegasus/api-http` or `@pegasus/domain`. It used raw `fetch()`, local `AsyncStorage` mock data, and its own type definitions. The `mobile-api-integration` plan addresses this convergence. Until it lands, do not assume mobile shares any code with the web apps beyond `@pegasus/theme`.

## Mobile Store Screenshots: Config Is Inlined at Bundle Time, and Metro Caches It

`apps/mobile/store-assets` captures listing screenshots by driving a real
`expo export --platform web` build. Expo inlines `process.env.EXPO_PUBLIC_*` into
the bundle **at transform time**, so:

- **A checkout with no `apps/mobile/.env` renders only the "Configuration Error"
  screen**, and every capture fails with `never reached "<text>"` — including
  screens whose copy you never touched. A fresh worktree is exactly that case.
  `npm run store:export` therefore bakes placeholder `EXPO_PUBLIC_*` values itself
  (every `/api/*` request is served from `fixtures/screens.json`, so the host never
  matters).
- **Metro's transform cache survives an env change.** Supplying the variables
  after an env-less export still produced a bundle with them unset, because
  `config.ts` came back from cache. `store:export` passes `--clear` for that
  reason — do not drop it to save a few seconds.
- **Diagnose from `FAILED-<screen>.png`**, which the capture writes next to the raw
  shots on any failure, and confirm inlining with
  `grep -c <expected-host> dist-web/_expo/static/js/web/entry-*.js`.

## Mobile Android: R8 Is Opt-In Under CNG

`apps/mobile/android/` is gitignored — EAS prebuilds it from `app.json` on every
build, so editing a local `build.gradle` changes nothing that ships. The generated
`build.gradle` reads `android.enableMinifyInReleaseBuilds` from gradle properties
and **defaults it to `false`**. Until the `expo-build-properties` plugin entry in
`app.json` set it, every release AAB shipped un-minified, and Play Console flagged
vcode 16 with "DEX code optimization … Obfuscation (1%)". Under 25% "may impact
your visibility and publishing capabilities".

- **Verify a config change by prebuilding into a scratch copy**
  (`npx expo prebuild --platform android --no-install`), then grep
  `android/gradle.properties`. Grep case-insensitively: the key is `…Minify…`.
- **`eas submit` does not upload `mapping.txt`.** Without it, Play vitals crash and
  ANR stacks show obfuscated class names. Download it from the EAS build artifacts
  and upload it in Play Console (App bundle explorer → Downloads).
- **R8 can strip classes that native modules reach only by reflection.** That
  fails at runtime, not at build time. If a release build crashes in a native
  module, add a keep rule via `expo-build-properties` `android.extraProguardRules`.
  Don't turn minify off.

## Betterleaks Secret Scanning

CI job `Secret Scanning (Betterleaks)` (`.github/workflows/ci.yml`) runs `betterleaks git .` over full history and fails the build on any finding.

**Allowlist location:** `.betterleaksignore` at repo root. Each entry is a fingerprint: `<commit-sha>:<file>:<rule-id>:<line>` — the narrowest scope the tool supports. No regex or path-wide suppression.

**Adding a new entry (false positive or rotated secret):**

1. Install locally: `curl -sSfL https://github.com/betterleaks/betterleaks/releases/download/v1.1.1/betterleaks_1.1.1_linux_x64.tar.gz | tar -xz betterleaks`
2. Reproduce: `./betterleaks git . --report-format json --report-path /tmp/bl.json`
3. Open `/tmp/bl.json`, find the offending finding, copy its `Fingerprint` field verbatim.
4. Append to `.betterleaksignore` under a comment block explaining the verdict (false positive / rotated / client-side identifier) and **why** it is safe.
5. Re-run `./betterleaks git .` — must exit 0 before pushing.

**A `.betterleaksignore` fingerprint only works for a finding already on `main`.** The fingerprint
is keyed on the commit SHA. `main` is squash-merged, so a finding introduced by a **not-yet-merged
PR** lives on the PR-branch commit; when the PR squash-merges, the lines are re-introduced under a
**new** SHA. A fingerprint pinned to the PR commit passes the PR check but the finding **resurfaces
on `main` under the squash SHA and fails there — wedging the merge queue.** You cannot predict the
squash SHA. (All existing `.betterleaksignore` entries reference commits already on `main` — they
came from the one-time historical triage, not from pre-merge PRs.)

**For a false positive introduced by a PR, use an inline allow-comment instead** — `// gitleaks:allow`
(TS/JS) or `# gitleaks:allow` (Python) on the same line as the value, ideally with a short reason.
It travels with the line through squash-merge, so it's SHA-independent; CI runs plain `betterleaks
git .` (no `--ignore-gitleaks-allow`), so it's honored. A _new_ commit adding the comment is not
enough: the original commit's patch stays flagged in the full-history scan. We never force-push, so
once the branch is pushed, put the cleaned-up work on a **new branch** from `origin/main`, open a
replacement PR, then close the old PR and delete its branch (the scan covers every pushed branch).
Keep the reason short: the SDK's `Ruff (SDK)` step (`ruff check .`,
line-length 100) will fail E501 on a long trailing comment. Note also that `generic-api-key` is
suppressed by stopwords — a fixture value containing `secret`/`token`/`example` won't be flagged at
all, so you often only need to comment the values that lack one.

**Docs count too, and placeholders are not safe.** A markdown example
`curl -H "Authorization: Bearer vnd_YOUR_KEY"` trips rule `curl-auth-header` (#651) — nothing <!-- gitleaks:allow -->
secret, check still red. In _user-facing_ docs prefer **rewriting the example** over an
allow-comment, since hoisting the key into a variable reads better anyway and stops matching:
`read -rs PEGASUS_KEY && export PEGASUS_KEY`, then `Bearer $PEGASUS_KEY`. Save `gitleaks:allow`
for code and fixtures where the literal has to stay — **including this very paragraph**, whose
example is allowed with a trailing `<!-- gitleaks:allow -->`. That is the markdown form: the tool
only looks for the literal string anywhere on the matched line, and an HTML comment renders as
nothing.

**A local full scan still reports the old finding until the old branch is gone — that is a stale
ref, not a failed fix.** `betterleaks git .` walks every reachable ref, including the old local
branch and its `origin/<branch>`. Check your own commits first with
`./betterleaks git . --log-opts=-3 -v`; the full scan clears once both refs are deleted
(`git fetch --prune` drops the remote-tracking one). `-v` prints File/Line/RuleID/Fingerprint
straight to stdout, which is usually quicker than the JSON report above — worth knowing because the CI log only ever prints `leaks found: N`, never
the finding itself.

**If you find a real, live secret:**

1. **Rotate first.** Revoke the credential at its source (AWS, Cognito, Airbrake, etc.) before touching git.
2. Remove the secret from HEAD in a new commit.
3. Add the historical fingerprint to `.betterleaksignore` with a `rotated YYYY-MM-DD` comment.
4. Do **not** rewrite history with BFG / git-filter-repo unless absolutely required — it breaks everyone's clones and needs team coordination. Rotation is the mitigation, not history rewrite.

**Never** blanket-allowlist a file, directory, or rule. Always fingerprint-scope.

**Two layers, on purpose.** GitHub native secret scanning + push protection is also
enabled (repo Settings → Security). It is complementary, not redundant: Betterleaks is
CI-time, full-history, pattern-based, with the custom `.betterleaksignore`; GitHub adds
provider-validated patterns and **push-time** blocking before a secret enters the
(world-readable, public repo) history. A push blocked by push protection can be bypassed
with a reason in the CLI output — same triage discipline as the Betterleaks runbook above.
The known Airbrake client key is dismissed in both (`.betterleaksignore:10-13` rationale).

### The scan is repo-wide, not PR-wide — someone else's branch can redden your PR

`betterleaks git .` scans **every ref the runner has**, and the job checks out with
`fetch-depth: 0` ("all history for all branches and tags"). So a finding on ANY pushed
branch fails the secret-scan job on EVERY open PR, including PRs that never touched the
file. Seen 2026-07-16: an `ing_`-prefixed fake token fixture on `feat/inbound-ingress`
(#450) failed the scan on the unrelated #451 four minutes after it was pushed, while
older PRs stayed green only because their checks had already run.

Do not quote a flagged literal into this file when writing one of these up — the scanner
reads documentation too, and a pasted example becomes finding number five.

Diagnose before assuming it is yours — the CI log prints only `leaks found: N`, not the
findings. Reproduce locally per the runbook above and read the `Commit` and `File` of each
finding; `git branch -a --contains <sha>` and `git merge-base --is-ancestor <sha> HEAD`
tell you whose it is in one step. If it is not on your branch, the fix belongs on the
branch that owns it — do not allowlist it from yours.

**Prefer an inline `// gitleaks:allow` comment to a fingerprint for a finding on an
unmerged branch.** Fingerprints are pinned to a **commit sha**, so a squash-merge (or any
rebase/force-push) changes the sha and the entry silently stops matching — the finding
then reappears on `main`. The inline comment travels with the content and survives both.
`gitleaks:allow` works because betterleaks is a gitleaks fork. #450 fixed its own fixture
this way, which cleared #451 with no change to #451 at all.

## Merge queue ejects a PR whose coverage floors were ratcheted before a parallel PR merged

`apps/api/vitest.config.ts` has `thresholds.autoUpdate: true`, which only ever RAISES a
floor — it never lowers one. So two PRs in flight that both move coverage will break each
other, and the second one through pays:

1. PR A ratchets floors up against the `main` it forked from (e.g. lines 91.03).
2. PR B merges first, adding code whose coverage sits below A's floors.
3. A's own branch checks stay **green** (they run on A's pre-B tree), so A looks ready and
   is queued — but the merge queue validates `main + A` on a `merge_group` ref, where the
   combined coverage (90.93) is under A's floor (91.03). The Test job fails and the queue
   **ejects A**, quietly: `gh pr checks` still shows every branch check passing, and
   `mergeStateStatus` reads `CLEAN`.

Symptom: a PR enters the queue (`AWAITING_CHECKS`), disappears from it minutes later
without merging, and auto-merge reads OFF. Seen twice on #451 on 2026-07-16.

Fix: merge `origin/main` into the branch, re-run `npx vitest run --coverage` from `apps/api`, and re-pin the
floors to the **measured** combined values. Verify they are still ≥ `main`'s floors — then
it is an honest ratchet, not a regression. (If a parallel PR added a migration, run
`npm run db:migrate` AND `npm run db:generate` from `apps/api` first, or the stale Prisma
client fails tests that pass on `main`.)

## SBOM Export (on demand, no recurring artifacts)

We deliberately do **not** attach CycloneDX/syft SBOMs to releases — ceremony with no
consumer today. For any ad-hoc "send us your SBOM" request, export GitHub's free
dependency-graph SBOM instead:

```
gh api repos/DolasDev/pegasus/dependency-graph/sbom > sbom.spdx.json
```

(Requires the repo dependency graph enabled — it is, alongside Dependabot alerts and the
`Dependency Review` PR check. If the command 404s, re-check Settings → Advanced Security.)

## The WireGuard VPC's DNS Firewall: fail-open is set by an API call, and the block is bypassable

`wireguard-stack.ts` blocks `saas-api.tmprl.cloud` (the Temporal Cloud Ops API) with a Route 53
Resolver DNS Firewall rule group associated with the whole VPC (durable-workflow Phase 3a). Three
things about it are not obvious:

- **Fail-open is not a CloudFormation property.** There is no `FirewallConfig` resource, so an
  `AwsCustomResource` (`VpcDnsFirewallFailOpen`) calls `UpdateFirewallConfig` with
  `FirewallFailOpen: ENABLED`. AWS's default is fail _closed_: a firewall fault would take down DNS
  for everything in the VPC, including the WireGuard hub and the longhaul MSSQL path. If that
  custom resource is ever removed, or the setting drifts, the VPC silently reverts to fail-closed.
  Check it with `aws route53resolver get-firewall-config --resource-id <vpc-id>`.
- **It is a speed bump, not a wall.** Runner egress is deliberately open (Resolved decision #2),
  so code that hard-codes the Ops API's IP skips DNS entirely. It exists to keep a leaked
  namespace-scoped key (whose mandatory account-level Read role can list the Cloud account's
  users) from being trivially usable from inside a tenant runner.
- **It covers the whole VPC**, not just runner subnets: the hub, private Lambdas and the stdlib
  worker cannot resolve the Ops API either. None of them need it. If something ever legitimately
  must call the Ops API (for example the planned `temporal-provisioner` Lambda), run it **outside**
  this VPC.

## WireGuard Hub: Manual Peer Break-Glass

The reconcile agent (`apps/vpn-agent`) is the source of truth for hub peer state — it polls the admin API and applies `wg set` every ~30s. If the agent is wedged (process down, API unreachable, kernel disagreeing with desired state) and a tenant needs the tunnel up _now_, you can add a peer manually:

```bash
# SSM into the hub
aws ssm start-session --target <hub-instance-id>
sudo wg set wg0 peer <tenant-pubkey> allowed-ips 10.200.<n>.2/32
sudo wg show wg0   # verify peer block is present
```

Caveats:

- **Non-persistent.** ASG instance replacement wipes this. Fix the agent before the next refresh.
- **Diagnose, don't paper over.** Check `journalctl -u pegasus-vpn-agent` and the `pegasus-wireguard-agent-down` / `pegasus-wireguard-eip-detached` / `pegasus-wireguard-peer-drift` alarms before reaching for this. Manual `wg set` is the _exception_, not the steady state.
- **Drop the manual entry once the agent is back.** It will already have re-added the peer from the database; remove your manual entry with `sudo wg set wg0 peer <pubkey> remove` if it's still there alongside the agent's version.

## Login: one Cognito login fires multiple PreTokenGeneration invocations

A single Cognito login is not one PreTokenGeneration call — it is several
(initial auth + silent token refresh + extra SPA token calls). Two consequences
that caused an intermittent "account has not been granted access" failure:

- **`AuthSession` must not be consumed on read.** `select-tenant` creates a
  short-lived `AuthSession` carrying the user's tenant pick. Pre-token previously
  `deleteMany`'d it on first read — so the second invocation (token refresh,
  which never has its own AuthSession) lost the pick. Sessions now expire only
  via their 10-minute `expiresAt`; pre-token sweeps expired rows but never
  deletes the one it just read. If you touch `pre-token.ts`, do not re-introduce
  a read-time delete.
- **Resolution is roster-only.** When there is no live AuthSession (every token
  refresh), pre-token resolves the tenant from the user's `tenant_users` roster
  (exactly one active row → use it; multiple → throw "session expired"; zero →
  "not granted access"). There is no email-domain fallback — the `email_domains`
  column was removed. A user belonging to multiple tenants cannot be auto-resolved
  on a bare token refresh and is told to sign in again rather than guessed at.
  The MoveManager desktop (from its in-app password sign-in release) refreshes
  silently anyway by calling `select-tenant`
  immediately before each refresh: the fresh `AuthSession` wins, exactly as at
  sign-in. Any other client that wants silent multi-tenant refresh must do the same.
  The mobile driver app does (`refreshSession` in `apps/mobile/src/auth/authService.ts`,
  from the mobile-session-refresh plan).

Cognito wraps any pre-token `throw` as `UserLambdaValidationException` with the
message `PreTokenGeneration failed with error <msg>.`. `unwrapPreTokenMessage`
in `packages/auth/src/cognito-client.ts` strips that wrapper (and Cognito's
appended period) so only the Lambda's own sentence reaches the login UI — keep
pre-token error strings user-ready.

## Password sign-in through the Hosted UI resolves a linked user to the WRONG tenant

Password login must call Cognito `InitiateAuth USER_PASSWORD_AUTH` directly (tenant-web:
`apps/tenant-web/src/auth/cognito.ts` via `packages/auth/src/cognito-client.ts`; the
MoveManager desktop: its in-app password form). **Never** route it through the Hosted UI's
own password page, even though that page works and looks the same.

Why: pre-token's `isFederatedSignIn` (`apps/api/src/cognito/pre-token.ts`) classifies a
sign-in by `triggerSource`. `InitiateAuth` yields `TokenGeneration_Authentication` →
native → the `select-tenant` pick wins. The Hosted UI yields `TokenGeneration_HostedAuth`
→ treated as federated whenever the account carries a linked identity
(`cognito/pre-sign-up.ts` links them) → the tenant comes from `identities[0]`'s provider.
For a user linked to another tenant's IdP, that is the wrong tenant, and the
AuthSession-disagreement check refuses it:
`PreTokenGeneration failed … session does not match the identity provider`.

Hit 2026-10-08 on the desktop's first QMM live sign-in: "Email and password" opened the
Hosted UI, the user's `identities[0]` was another tenant's Microsoft provider, and the
QMM pick was refused. Fix: the desktop app client allows `USER_PASSWORD_AUTH`
(`cognito-stack.ts`, pinned in `cognito-stack.test.ts`) and the desktop signs in in-app.
Unlinked users don't hit it, so a test account without a linked identity will not
reproduce it — test with a linked one.

## Ported longhaul CSS relies on browser-default headings that Tailwind Preflight strips

`apps/longhaul` had **no CSS reset**, so its components were authored against
browser-default heading metrics. tenant-web imports Tailwind v4 (`globals.css`),
whose Preflight resets `h1–h6` to `margin: 0; font-size/weight: inherit`. When a
longhaul component is ported into `driver-planning`, any layout that leaned on a
default heading size/margin silently breaks:

- The Trip Itinerary Gantt's fixed left card column uses `margin-top: 53px` to
  clear the `<h5>` date-header row. That 53px **is** the height a UA-default
  `<h5>` occupies at the feature's 14px base (`0.83em` text + `1.67em` block
  margins). Preflight collapsed the header to one text line, dropping the left
  column ~33px out of row-alignment with the Gantt rows.
- The `<h3>` "Trip Itinerary" rendered at body size/weight instead of bold 1.17em.

Fix pattern: **restore the UA-default heading metrics once, scoped to the whole
feature**, in `driver-planning/styles.css`:

```css
:where(.driver-planning-root) :where(h3) {
  font-size: 1.17em;
  font-weight: bold;
  margin: 1em 0;
}
/* …h2/h4/h5/h6 likewise; h1 keeps its existing explicit rule. */
```

The `:where()` wrapper zeroes specificity to (0,0,0): the rules still beat
Preflight (unlayered always wins over Tailwind's `@layer base`) but lose to
every component heading rule — explicit styles (`Lane .title`, `ConfirmDialog
.title`) and margin overrides (`.tripContainer h3`, `.activityCreationContainer
h3`) alike — so nothing downstream has to fight them. This covers every bare
`<hN>` in the feature at once (Gantt date header, Expandable, filter modals,
empty-states, AppGuard error, Notes, PendingTrips). The same block also restores
`<p>` margins (`:where(p) { margin: 1em 0 }`) — Preflight zeroes those too and
the AppGuard/ErrorBoundary/Notes paragraphs lost their spacing. Do NOT retune
the Gantt's 53px magic number — the restored `<h5>` margin is what gives the
header its height.

Audited the rest of the feature for the same Preflight class: `<table>`
(`components/Table`), `<ul>`/`<li>` (`components/Autocomplete`) are all
explicitly classed → unaffected. longhaul had **no** global `a` rule, so bare
`<a onClick>` (href-less, e.g. PendingTrips Save/edit) render identically in
both apps — no fix needed; only `ErrorBoundary`'s `<a href="mailto:">` loses its
default underline (cosmetic, left as-is to avoid diverging from the reference). Separately, the feature also lost its `font-family` (longhaul forced
`Open Sans` on `body`/`*`); it's now declared on `.driver-planning-root` and the
font is bundled via `@fontsource/open-sans` (400/700) imported in
`DriverPlanningLayout.tsx`. Verified by `Trip/index.test.tsx` (card-count ===
gantt-row-count alignment invariant) + a WEB_URL-gated visual spec
`apps/e2e/tests/browser/trip-date-container.spec.ts`.

## Turbo strict env mode hides job env vars from tasks

Turbo 2 runs tasks in `strict` env mode: a var set at the CI job level (or in
your shell) is **invisible** to the task unless declared in `turbo.json`
(`tasks.<task>.env` / `globalEnv` / `passThroughEnv`). This was the actual
mechanism of the api test suite's silent-skip hole — ci.yml set `DATABASE_URL`
at the job level, turbo stripped it, vitest's global setup saw it unset and
skipped all 12 DB-backed suites green. `CI` itself IS passed through (turbo's
built-in allowlist), which is why the fail-fast guard could fire. When a task
"can't see" an env var that's clearly set, check `turbo.json` env declarations
before debugging anything else.

## Advisory CI pre-flights must fail only on their precise signal

Two Wave-1 deploy pre-flights initially failed runs on the wrong signals:
AccessDenied (missing IAM grant) and an AWS endpoint connect-hang (transient
GitHub-runner network incident, 2026-06-10 ~23:00–23:40 UTC — also broke the
e2e staging gate with raw `ConnectTimeoutError`s) were both classified as
"stale secret ARN". Pattern: an advisory check greps for its ONE true positive
(`ResourceNotFoundException`) and warns-and-continues on everything else, with
`--cli-connect-timeout/--cli-read-timeout` + `AWS_MAX_ATTEMPTS` so a hung
endpoint can't eat the job timeout (one hang burned 18 min). Related: ECS
`rolloutState` flips to COMPLETED asynchronously _after_ `aws ecs wait
services-stable` returns — poll it (≤2 min), never one-shot read it.

## VPN agent: dev has no /pegasus/wireguard/agent/apikey param

Only staging/prod hub user-data hard-fails on the missing apikey param; dev
predates the AgentKeyBootstrap hardening and intentionally has no param (dev
publishes succeeded without it for months). The publish pre-flight is scoped
`env-name != 'dev'` — don't "fix" dev by creating the param or un-scoping the
check without also deploying WireGuardStack's hardened user-data there.

## GitHub deploy roles are CDK-managed in dolas-infra

`pegasus-github-actions-deploy-{staging,prod}` (and their inline policies) come
from `dolas-infra:lib/pegasus/constructs/pegasus-github-oidc-role.ts` — never
patch their IAM out-of-band; add grants there and deploy dolas-infra. Pending
grant as of 2026-06-11: `secretsmanager:DescribeSecret` on `pegasus/*` (arms
the temporal secret-ARN pre-flight, currently warn-only).

## Two different "redirect URIs" in the SSO setup

When a tenant registers Pegasus at an external OIDC IdP, the callback to
whitelist there is the **Cognito hosted-UI endpoint**
`{cognito.domain}/oauth2/idpresponse` — NOT the app's
`config.cognito.redirectUri` (`…/login/callback`), which is only registered in
Cognito's own app client. SAML equivalents: ACS = `{domain}/saml2/idpresponse`,
SP entity ID = `urn:amazon:cognito:sp:{userPoolId}`. The tenant-web SSO form
(`apps/tenant-web/src/routes/sso-config.tsx`, `IdpSetupHints`) surfaces the
correct values per environment from `/config.json`.

## Lockfile regeneration can nest packages that CDK bundling needs root-hoisted

CDK `NodejsFunction` `nodeModules: [...]` staging writes a one-dep package.json
next to a copy of the monorepo `package-lock.json` and runs `npm ci` — which
only resolves entries at the lock's ROOT `node_modules/` path. Dependabot's
lock regeneration (PR #235) nested `sharp` (+`@img/*`) and
`@cedar-policy/cedar-wasm` under `apps/api/node_modules/`, so api-stack's
bundle test failed locally (cedar) and the documents-stack sharp Lambda broke
the real deploy (`EUSAGE: Missing: sharp@x from lock file`) — there is NO
bundle test for the sharp Lambda. Spot-hoisting lock entries is whack-a-mole;
the fix is `rm -rf node_modules apps/*/node_modules packages/*/node_modules
package-lock.json && npm install` (Node 24) to restore npm's maximal hoisting,
then the full gate. Same PR also taught: a stale nested `hono` copy breaks
`@hono/swagger-ui` typings (targeted `npm dedupe hono`), and react-native's
jest-preset pins `jest-environment-node@^29`, incompatible with jest ≥ 30.4's
runtime (`clearMocksOnScope`) — apps/mobile overrides `testEnvironment` with a
local equivalent env (`apps/mobile/jest.environment.js`) resolving its own
jest-30-matched copy.

## Adding middleware to a Hono route widens `c.req.param()` to `string | undefined`

`ssoHandler.delete('/providers/:id', async (c) => …)` types `c.req.param('id')`
as `string` — Hono infers it from the path literal. Inserting a middleware
(`ssoHandler.delete('/providers/:id', requirePermission(...), async (c) => …)`)
degrades that inference and it becomes `string | undefined`, which under
`exactOptionalPropertyTypes: true` fails against Prisma's
`WhereUniqueInput` (`TS2375`) — so gating an existing `:id` route with
`requirePermission` breaks typecheck at the _db call_, several lines away from
the edit, with an error that reads like a Prisma problem rather than a routing
one. The established fix is `users.ts`'s idiom: `c.req.param('id') ?? ''`. The
fallback is unreachable (the route only matches with an `:id` present); it
exists purely to restore the type. Handlers that already had a `validator`
middleware are unaffected — their inference was degraded to begin with.

## Ported longhaul `calc(100vw - …)` widths overflow tenant-web's column; `overflow-x: clip` then clips right-pinned children off-screen

The driver-planning feature is a lift-and-shift of the standalone `apps/longhaul`
app, whose full-viewport layout hard-codes widths like
`.tripContainer { width: calc(100vw - 90px) }` (viewport minus a 90px rail).
Inside tenant-web the feature renders in AppShell's content **column**, which is
narrower than `100vw - …` (there's a sidebar + padding), so the element overflows
its parent to the right. That was merely ugly until commit `400bb69` added
`.driver-planning-root { position: relative; overflow-x: clip }` (to hide the
off-screen `ShipmentDetail` slide) — the clip now chops that over-wide right
edge. Any child pinned to it with `position: absolute; right: N` (the Trip-detail
`.noteContainer` / `[data-target="trip-notes"]` Notes panel) is carried past the
clip boundary and disappears, while still present in the DOM. Fix is to size the
ported container to its actual column (`width: 100%`) and let inner-content
overflow scroll within the Lane (`overflow: auto`) instead of blowing out the
box. When porting more longhaul screens, treat every `100vw`-relative width as
suspect. Regression guard: `apps/e2e/tests/browser/trip-notes-visibility.spec.ts`
asserts (geometry, no screenshot) that the Notes panel's right edge stays within
`.driver-planning-root` and `.tripContainer` is no wider than it.

## `useRouter().state.location.pathname` is NOT reactive — and the dev server masks the bug

Reading the current path off the router instance —
`const router = useRouter(); const pathname = router.state.location.pathname` — does
**not** subscribe the component to router updates (`useRouter()` is a plain context read
of a stable instance whose `.state` mutates in place). A layout-level component that does
this (whose `<Outlet>` swaps the page without re-invoking the parent) will not re-render
on client-side navigation, so anything derived from `pathname` — e.g. active-link
highlighting — freezes at the value from first render. This bit the sidebar submenus
(Operations / App Settings `NavGroup` children in `components/AppShell.tsx`), the App
Settings in-page rail (`features/settings/app/AppSettingsLayout.tsx`), and the
shell/shell-free toggle (`routes/__root.tsx`). Fix: subscribe reactively —
`const pathname = useRouterState({ select: (s) => s.location.pathname })` — or use
`<Link>`'s built-in active state (`activeProps` / `data-status`).

**The trap that makes this expensive to diagnose:** it does NOT reproduce under
`vite --mode e2e` (dev). React Fast Refresh keeps an HMR client connected and re-renders
the whole route tree on navigation, which incidentally re-runs the non-reactive read with
a fresh value — so the highlight appears to work in dev. It only manifests in a real build
(`vite build` + `vite preview`), where nothing forces the parent to re-render. When
verifying a router-reactivity fix, drive a PRODUCTION build via `vite preview`, not the
dev server, and prove navigation stayed client-side (a `window` sentinel set after load
survives). Regression coverage lives in `src/__tests__/AppShell.test.tsx` (mocks
`useRouterState` with a mutable pathname); note a mocked router is inherently reactive, so
the unit test guards the match logic, not the reactivity — the preview-build check is the
reactivity proof.

## A new public (no-login) tenant-web route gets the staff sidebar unless you exempt it

Hanging a route off `rootRoute` instead of `authLayout` removes the sign-in check, **not**
the staff shell: `RootLayout` (`routes/__root.tsx`) wraps every path in `AppShell` except
those `isShellFree` lists. `/f`, `/c` and `/portal` all shipped without being listed, so
customers saw the staff sidebar and, on a phone, a card 70px wide. Page-level tests render
the page alone and cannot see this. When adding a public route, add its prefix to
`isShellFree` **and** to `isPublicPath` (`features/support/context.ts`, which keeps link
tokens out of support threads), and add the path to `src/__tests__/RootLayout.test.tsx`.

## A CDK deploy silently wipes every tenant's SSO — CFN resets `SupportedIdentityProviders`

Changing **any** property of the tenant `AWS::Cognito::UserPoolClient` in
`packages/infra/lib/stacks/cognito-stack.ts` — a callback URL, a logout URL, a token
TTL — makes CloudFormation rewrite the resource, which resets
`SupportedIdentityProviders` to the template's value (`['COGNITO']`). Every tenant's
federated login dies at once, with no deploy failure and nothing in the API logs.

The symptom is deliberately undiagnosable from the outside: Cognito still accepts
`/oauth2/authorize` and still redirects to the IdP, the user authenticates
successfully at Microsoft, and only the **callback** fails — a bare `400` at
`https://<domain>/error?code=…&state=…` with no `error_description`. No Lambda
trigger fires (the rejection precedes pre-sign-up/pre-token), so the trigger log
groups are silent and look healthy.

This hit prod on 2026-07-21: PR #494 added `/login/signed-out` logout URLs, CFN reset
the list at 20:57 UTC, and SSO was dead for ~22h until the drift was traced through
CloudTrail (`UpdateUserPoolClient` by `AWSCloudFormation` with
`supportedIdentityProviders: ['COGNITO']`).

**There is no template-side fix.** Tenant IdP names are chosen at runtime so IaC can
never pre-declare the list, and `addPropertyDeletionOverride` does not help either:
`UpdateUserPoolClient` documents that "if you don't provide a value for an attribute,
Amazon Cognito sets it to its default value", so omitting the property produces the
same reset. Upstream: aws-cloudformation/cloudformation-coverage-roadmap#676.

**The recovery lives in the application.** `POST /auth/resolve-tenants` calls
`reconcileTenantAppClientFromEnv` (`apps/api/src/lib/cognito-app-client.ts`), which
re-adds every `isEnabled` provider from the DB. That endpoint is the last server-side
hop in the SSO flow — the SPA builds the `/oauth2/authorize` URL client-side at
`apps/tenant-web/src/auth/cognito.ts:90` — so the first user to type their email
after a deploy repairs it for everyone, before any redirect. `GET /providers` (the
SSO settings page) reconciles too, as a second path. Both are additive-only: the pool
is shared across tenants, so another tenant's providers must never be stripped.

**Diagnosing it fast:** compare the live client against the DB —
`aws cognito-idp describe-user-pool-client --user-pool-id <pool> --client-id <tenant client> --query 'UserPoolClient.SupportedIdentityProviders'`.
If it reads `["COGNITO"]` while tenants have providers enabled, this is it. The
gzipped `state` param in the `/error` URL base64url-decodes to JSON naming the pool,
the IdP, the client id and the callback — decode it before theorizing.

**There are TWO clients to keep right now (cloud identity I4, 2026-10-06):** the
MoveManager desktop signs in through its own `desktop-app-client`. It is a separate
CFN resource, so it drifts separately, and SSO IdPs must be listed on it too, or
desktop SSO fails the same undiagnosable way. Every IdP path covers both clients:
create (best-effort on the desktop client), delete (both required before the IdP
goes), `GET /providers` and `resolve-tenants` reconcile. When diagnosing, check both
ids. The mobile client has never carried tenant IdPs.

**The CI guard:** `cognito-stack.test.ts` → "existing app clients are frozen" pins
the admin/tenant/mobile client properties in a snapshot and asserts exactly four
clients. If it fails, you edited an existing client. Undo it, or update the snapshot
only after planning and verifying the SSO repair. A new need gets a **new** client.

## Adding a built-in DOMAIN_EVENT_TYPE breaks four exact-list assertions

`DOMAIN_EVENT_TYPES` in `apps/api/src/lib/domain-events.ts` is a public contract,
and several tests assert its **exact** contents rather than membership. Adding a
type (e.g. `feedback.submitted` for the feedback feature, #feedback-requests) fails
these until each is updated:

- `src/lib/__tests__/domain-events.test.ts` — the "exposes exactly the … event
  types" assertion (`toEqual` the literal list).
- `src/handlers/me.test.ts` + `src/lib/authz.test.ts` — the viewer/tenant_user
  permission-list assertions, if the new feature ALSO adds a read action to the
  `20-viewer.cedar` baseline (feedback added `ReadFeedbackForms` there).

Separately, any new **m2m GET route** must be added to `lib/openapi-spec.ts` or the
`openapi-spec.coverage.test.ts` fails — and a path with both a GET and a POST must
declare **both verbs under one `paths` key**, or the later object literal clobbers
the earlier (duplicate-key, last-wins) and the GET silently vanishes from the spec.

A new handler that reads the **unscoped base `db`** (the pre-tenant, token-resolved
pattern — `feedback-public.ts` mirrors `ingress.ts`) must be allowlisted in
`src/__tests__/db-access-guard.test.ts`. The opaque bearer/capability-token
mint+hash+timing-safe-compare now lives once in `lib/opaque-token.ts`; reuse it
(ingress + feedback both do) rather than re-hashing inline.

## `v_longhaul_states` is keyed by `id`, NOT `geo_code` — join on geo_code and rows fan out

The shipments list showed the same shipment twice on the Operations Planning screen.
Cause: `buildBaseSql` in `apps/api/src/handlers/longhaul-cloud/shipments-list.ts`
reached the origin/destination state rows with
`LEFT JOIN v_longhaul_states AS os ON <view>.shipper_state = os.geo_code`. `geo_code`
is not a key — every state row sharing that code multiplied the shipment row.

This was the **only** geo_code join in the repo; every other site joins on the `id`
key (`longhaul-trip-fetch.ts`, `trips-list.ts`, `driver-planning.ts`). The shipments
view has no state_id column, so it can't use the key — the fix was to stop joining
at all and run the zone predicates as `EXISTS (SELECT 1 FROM v_longhaul_states …)`,
which asks the same question without multiplying rows.

Two related traps in the same query family:

- **`sales` is 1:1 with a shipment by convention only.** `shipments-write.ts` guards
  its INSERT with `IF NOT EXISTS`, but no constraint enforces it. Read it through
  `OUTER APPLY (SELECT TOP (1) …)`, never a bare `LEFT JOIN`.
- **A join that projects nothing can still duplicate.** `buildShipmentBundleSql` in
  `lib/longhaul-trip-fetch.ts` joined `sales` while selecting only `s.*` — pure
  fan-out, zero value, and it duplicated a trip's shipments (and their Gantt rows).

Downstream code assumes one row per order everywhere — the enrichment maps are keyed
by `order_num` and the planning list uses `key={shipment.order_num}` — so
`dedupeByOrderNum` backstops the (tenant-owned, un-owned-by-us) view itself and warns
when it fires.

## Gantt date columns must be keyed by UTC calendar day, not by timestamp

Adding a planned date on the trip screen rendered the same date as two columns.
`parseActivities` built the column list as a `Set` of full ISO timestamps, while the
header renders `formatDateShort(day)` with `timeZone: 'UTC'` — so two values on the
same UTC day but different times-of-day were two Set entries with one visible label.

The values genuinely disagree on time-of-day: an activity's `planned_start`, its
ETA/actual dates, the shipment's pegged `plan_pack`/`plan_load`/`plan_del`, and the
`addDays` day-walk all come from different legacy columns. `getPegDates` compares
them with `sameDayCheck` (calendar-day granularity), then the pegged value — carrying
the _shipment_ row's time-of-day — was pushed into `days` next to the activity's own.
That's why the duplicate appeared exactly when a planned date was added.

`toUtcDayKey` (`features/driver-planning/utils/date.ts`) is now the one key. Both
`parseActivities` and `ActivityGantt.getOffset` use it. Two follow-on bugs died with
it: `getOffset` was an exact string match whose `-1` fallback silently parked bars in
column 0, and `addDays` (local-time `setDate`) shifts the UTC time-of-day by an hour
across a DST boundary. Note `sameDayCheck` compares in **local** time while the label
and the key are **UTC** — deliberate, since changing `sameDayCheck` would move the
drift-detection semantics.

## A sync read of a lazily-warmed module cache reports "no data" as "no such thing"

`GET /api/v1/integrations` listed only the two built-in code overlays
(`demo_partner`, `allied_status`) for every tenant, both badged unpublished — no
Weichert, no Sirva ADE. Nothing was wrong with the data: every real integration was
published in `integration_configs`.

The list enumerated `listIntegrationIds()`, which is **synchronous** and therefore
reports whatever the module-level GLOBAL overlay cache (`registry.ts`) happens to
hold. That cache is warmed only by `refreshRegistryOverlay` (after a publish, in
that one container) or by `loadRegistryOverlayIfStale`, whose sole caller was
`resolveIntegrationDefinition` — and only on its `tenantId === null`
(platform-scoped m2m key) branch. A Lambda container serving browser traffic
therefore read a permanently-null map and truthfully reported the code baseline as
the whole world.

Two lessons, both general:

- **A lazily-warmed cache needs a warm call on _every_ read path, not just the one
  it was written for.** Grep the warm function's call sites before trusting a
  sync accessor that reads it. Runtime validation was fine throughout, because
  `validate.ts` goes through `findActiveForScope` and never consults the cache —
  which is exactly why the bug survived: the engine worked, only the _inventory_
  of what exists was wrong.
- **Enumeration and resolution are different questions.** `findActiveForScope`
  resolves tenant-over-GLOBAL-over-built-in correctly for an id you already have,
  but nothing enumerated TENANT-visibility ids at all (the overlay is built from
  `listActiveGlobal` alone), so a tenant could not see an integration it had
  published itself. `listIntegrationIdsForScope` + `listIntegrationSummaries`
  (`integration-validation/summaries.ts`) are now the one read model behind all
  three list endpoints.

Test lesson: `list.test.ts` mocked `listIntegrationIds`/`getIntegrationDefinition`,
so it asserted the handler faithfully rendered whatever the registry returned — a
test that _cannot_ observe an id-set regression. The regression test that matters is
DB-backed (`summaries.test.ts`): publish under a new-partner id, assert the sync
accessor does **not** know it, then assert the endpoint lists it anyway.

## A GLOBAL config row published by one test file poisons every other file's reads of that integration

_Hit and fixed 2026-07-29 while shipping the floor `factDocs` change. Kept because the shape recurs: any test that publishes a
`GLOBAL` integration config is publishing it for the whole process pool._

`apps/api` test files run in parallel workers against ONE Postgres. Between its
`beforeAll` and `afterAll`, `src/integration-validation/resolve-tenant-config.test.ts`
publishes a **GLOBAL** `demo_partner` config whose mapping is deliberately degenerate
(`{serviceOrderNumber: 'Global.Source'}`, so the winning overlay is observable) and
calls `refreshRegistryOverlay(db)`. Any test in another file that resolves
`demo_partner` in that window gets that overlay — the canonical comes back nearly
empty and the assertion fails with a wall of `structural-contract` issues on fields
the input clearly had.

Reproduce (pre-existing on a clean `main`; ~2/10 for the whole directory, ~5/8 for the
pair):

    npx vitest run src/handlers/integration-validation/map-to-external.test.ts src/integration-validation/resolve-tenant-config.test.ts

Symptom to recognize: `map-to-external.test.ts` / `validate.test.ts` failing with
`expected { external: {}, valid: false } to match object { valid: true }` and
`Invalid input: expected string, received undefined` on `serviceOrderNumber`,
`supplierContactName`, … — i.e. the mapping produced nothing, which no code change to
the facts/floors can cause. Re-running usually goes green, which is exactly why it is
worth writing down: it is **not** the change under test.

It is not a retry candidate: re-running is what hides it. The fix was to give the
writing file an integration id nobody else reads from the DB — it now overlays
`allied_status` (a built-in overlay on the same `shipment_status_update` floor, read
only by `floor-overlay.test.ts`, which mocks Prisma) instead of `demo_partner`. The
pair went 5/8 failing → 0/10, the whole directory 2/10 → 0/6.

The general rule: **a GLOBAL row has no tenant scope**, so a test publishing one is
publishing it for every concurrently-running file. Overlay an integration id whose
runtime behavior no other DB-backed test asserts, and clean up in `afterAll`.

## A summed field name that isn't a column silently writes 0 — and overwrites good data

_Found 2026-08-06 from a user report that "Total Actual Weight" showed 0 on the Trip
screen. Fifth instance of the drifted-field-name class (#569/#570/#571/#575), and the
first where the wrong name caused a **write** rather than a blank cell._

`computeTripSummary` (`apps/api/src/lib/longhaul-cloud-trip-summary.ts`) summed
`total_actual_wt`, counted super-VIPs via `supervip`, and read the state ids off
nested `origin_state`/`destination_state` objects. None of those is a column on
`v_longhaul_shipments_v2`. Each resolved to `undefined`, and `Number(undefined) || 0`
is a perfectly quiet `0`. The results are then **persisted** by `SUMMARY_UPDATE_SQL`,
so every activity save, trip save, and `/trips/:id/summary` call wrote 0/0/null over
correct legacy values. 337 NWI trips (4,289,839 lbs) were zeroed before it was caught.

The real columns (verified against prod `INFORMATION_SCHEMA`):

| read as                 | actually                                                      |
| ----------------------- | ------------------------------------------------------------- |
| `total_actual_wt`       | `weight` (int, ordinal 46 — the pair to `total_est_wt` at 45) |
| `supervip`              | `idc_break` (same as #571)                                    |
| `origin_state.state_id` | `shipper_state` → `v_longhaul_states.geo_code` → `.id`        |

Three things made this survive review for months:

1. **A confident comment asserting the opposite.** The file header claimed the on-prem
   app also computed 0 here and that the port was "faithfully replicating a quirk". It
   was not: prod trip 16575 stores `total_actual_lbs = 7900 = 2480 + 1540 + 3880`, the
   `weight` of its three load shipments. A comment explaining why a value is wrong is
   not evidence that it should be — check it against the database.
2. **A test that pinned the bug.** `expect(s.total_actual_lbs).toBe(0) // absent on the
view` locked in the broken behavior, so the fix looked like a regression.
3. **`Record<string, unknown>` on the row type**, which makes every typo legal — the
   exact reason `@pegasus/longhaul-contracts` exists. The summary path simply never
   adopted it. It does now: `SummaryShipmentRow` extends `LonghaulShipmentViewRow` and
   `sumShipmentField` takes a `LonghaulShipmentViewColumn`, so a bad name is a compile
   error.

Also worth knowing: **`TripMaster.total_actual_lbs` is `bigint`, which the `mssql`
driver returns as a string.** `"0"` is truthy, so the UI's `trip.total_actual_lbs ||
'N/A'` rendered a literal `0` rather than the `N/A` a numeric 0 would have produced.
When a numeric column's fallback behaves oddly in the browser, check whether it is
bigint before assuming the value is wrong.

Repair for already-zeroed rows: `scripts/backfill-trip-summary-actuals.ts` (dry run by
default, `--apply` to write). It only fills columns that are currently empty — a stored
non-empty value always wins — so it is safe to re-run, but the code fix must be
deployed first or the next save re-zeroes the repaired trips.

## The same cold registry overlay bit a second time — outbound `call_external` 404'd 2 runs in 3

_sdk-feedback 0038, filed 2026-08-10 against a **blocking** Weichert delivery failure._
Read "A sync read of a lazily-warmed module cache reports 'no data' as 'no such thing'"
above first — this is that same `registry.ts` overlay, on a different read path, found
eleven weeks later. Fixing the _list_ plane did not fix the _outbound_ plane, and
nothing made that obvious.

The symptom was the confusing part. The same workflow, same input, seconds apart:

```
run 1: 404 Unknown integration 'weichert'
run 2: 404 Unknown integration 'weichert'
run 3: OK http=200
```

…while `get_integration_config('weichert')`, `validate`, and `map_to_external` all
resolved that id perfectly, every time, from both tenants. A 404 that says _the
integration does not exist_ alongside three planes that clearly know it does sends you
to check the config, the publish, the tenant overlay, the id spelling. None of that is
where it lives.

Both outbound handlers gated on the **synchronous** `getIntegrationDefinition`, whose
overlay is warmed only by the four config-mutation handlers (publish / fork / rollback
/ delete). On horizontally-scaled Lambda a publish warms **one** container. Every other
container falls through to the built-in `REGISTRY` — which by definition has no entry
for a config-only integration, since being authorable without a code entry is the whole
point of sdk-feedback 0020. Which container the load balancer picked decided whether
the call worked.

What generalizes:

- **A cache-hit rate that depends on the load balancer looks like flakiness, not like a
  bug.** A retry "fixes" it by landing on a warm container; a dry run exercises the
  capture path and passes; more instances make it worse; every deploy resets it. Every
  one of those signals reads as transient.
- **`loadRegistryOverlayIfStale` existed for exactly this, and its docstring said so —
  and nothing called it.** A TTL mechanism nobody invokes is not a mechanism. If the
  correct use of an accessor is "call this other thing first," the split itself is the
  defect: `getIntegrationDefinition` _looks_ total.
- **Two planes answering the same question differently is the bug, before any symptom
  appears.** validate/map resolved per request against the DB; outbound read process
  memory. Both outbound handlers now use `resolveIntegrationDefinition` too, so the
  planes agree by construction — and the outbound plane picked up TENANT-scoped
  configs, which it had silently ignored all along.

Cost: up to two extra `findFirst`s per outbound call, the same ones `/validate` and
`/map-to-external` have always paid.

Regression guard: `apps/api/src/handlers/integration-outbound-config-only.test.ts`. It
deliberately does **not** mock the registry — the sibling suites do, which is precisely
why they could never have caught this. It asserts `getIntegrationDefinition(id)` is
still `undefined` while the handler resolves the id anyway; that assertion is the exact
expression the old gate used, so it is the proof rather than a proxy for it.

---

## `app.route('/api/v1', …)` twice: a sub-app mount claims the whole prefix's middleware

`app.ts` mounts two routers on the same `/api/v1` prefix — `m2mV1` (dual-auth:
Cognito sessions **plus** `vnd_` vendor keys) first, then `v1` (session-only,
`tenantMiddleware`). Inside `m2mV1`, `pegiiRuntimeHandler` is mounted at `/pegii`
and does `pegiiRuntimeHandler.use('*', dualAuthMiddleware)`.

Hono's `.route()` **merges** the sub-app's routes into the parent router. That `use('*')`
therefore registers as a middleware matching `/api/v1/pegii/*` on the parent — for
every path under the prefix, including ones the sub-app has no handler for. So a new
**session** route added at `/api/v1/pegii/reports/...` would still run the m2m
`dualAuthMiddleware` on its way to the `v1` handler, even though `pegiiRuntimeHandler`
itself never matches it. The route would work, sometimes, with auth semantics nobody
wrote down.

Nothing warns you. There is no shadowing error, no duplicate-route diagnostic; the
request simply picks up a middleware from a router you were not editing.

What generalizes:

- **A path prefix is owned by whichever sub-app mounted it first, middleware included.**
  Before adding a route under an existing prefix, check whether some other router
  already `use('*')`s it — `grep "route('/<prefix>'" apps/api/src/app.ts`.
- **Mirroring an upstream path is not worth inheriting the wrong auth.** The pegII
  reports bridge (`handlers/pegii-reports.ts`) is served at `/api/v1/pegii-reports/...`
  while calling upstream's `/api/v1/pegii/reports/...` verbatim from inside the gateway.
  The one-character difference in the prefix is the whole isolation.
- The same trap applies to `/onprem`, `/settings` and `/integrations`, all of which
  already have more than one router contributing routes.

### The same split, from the caller's side: a `vnd_` key reaches `m2mV1` and nothing else

The consequence nobody writes down until it bites: **an API key can only reach routes mounted
on `m2mV1`.** Everything on `v1` sits behind `tenantMiddleware` and requires a Cognito session,
so a `vnd_` key is rejected there outright. This is a **router split, not a permissions gap** —
no combination of roles widens it, because the request never reaches an authorization check.

Reachable with a key (given the matching Cedar action): `/api/v1/runtime/{customers,quotes,moves,invoices}`,
`/orders`, `/events`, `/event-types`, `/pegii/*`, `/workflows`, `/sms`, `/integration-*`, `/blobs`,
`/feedback-*`. **Not** reachable by any key: everything else on `v1` — notably the whole
Operations → Planning surface (`/api/v1/onprem/longhaul/*`: shipments, trips, drivers, filter
reference data), plus `/reporting`, `/documents` and `/dashboard/pegii`.

Assuming otherwise is an easy and expensive mistake: the AI-assistant Phase 0 plan (#651) budgeted
for an ops admin exploring the planning data with a read-only `reporting` key, which cannot work at
all. **Before promising any surface to a key-authenticated caller, confirm the route is mounted on
`m2mV1`** — `grep -n "m2mV1.route\|m2mV1.get" apps/api/src/app.ts`. If it isn't, the options are
mounting a deliberate `/runtime`-style read mirror (see `handlers/runtime-reads.ts`, which exists
for exactly this reason) or using a Cognito principal instead. Widening a Cedar policy is never
the fix.

**And a `vnd_` key on a route that doesn't exist is told its credentials are bad.** A key that
authenticates on `m2mV1` but matches no handler there falls through to `v1`, whose
`tenantMiddleware` answers `401 "Invalid or unverifiable token"`. So "no such route" and "bad key"
look identical from the client. sdk-feedback 0044 needed a known-good route and an invented one as
controls just to prove a pegII order-write route was missing. `/pegii/*` now ends with a terminal
`.all('*')` 404 after dual auth (`handlers/pegii-runtime.ts`, pinned by
`__tests__/pegii-unmatched-route.test.ts`).

- **The safe fix is one terminal catch-all per m2m sub-router**, and only where no `v1` route
  shares that sub-prefix.
- **Never put a catch-all on `m2mV1` itself.** It shares the `/api/v1` mount, so it would swallow
  every Cognito route.
- **Never teach `tenantMiddleware` to verify API keys.** That puts a key lookup on the session
  plane, the class of change behind #447/#526.
- Other m2m sub-routers still have the old behaviour. If you see the `401` on a valid key, check
  whether the route exists before you debug the key.

## Two predicates on ONE column: Planning's `move_type` filter vs the `Is_Trip_Planning` whitelist

> **Resolved — kept as the worked example behind the rule at the end of this section.**
> The whitelist no longer exists; everything before "#685 removed the whitelist entirely" is
> the history that produced the rule. Line references are deliberately omitted: the code they
> pointed at is gone, and a stale line number is how this bug kept getting misread.

Filtering Operations → Planning by move type **INTERNATIONAL** returned zero shipments —
for every date range, zone and tenant. `move_type` has no column of its own: it filtered
`import_export`, which was also the column the `Is_Trip_Planning` predicate ANDed its
per-client eligibility whitelist onto. Selecting a code outside that whitelist produced an
unsatisfiable conjunction:

```sql
import_export IN ('Z') AND import_export IN ('H','HA','M','A','SS')
```

#615 added `'Z'` to NWI's `importExportTypes` and declined the general fix. **RESOLVED in
#628**: measuring the blast radius settled it. NWI's lookup holds **16** codes and the
whitelist covered **6** — the other **10 were unsatisfiable**, and they carry 27,718 of the
43,614 planning-eligible rows in prod (64%), the largest single bucket being ORIGIN SERVICE
ONLY at 16,507. Widening the whitelist to cover them was therefore off the table: the same
predicate gates the **default unfiltered** list, which would have gone ~15.9k → ~43.6k rows.

#628 therefore made an explicit `move_type` selection **suppress** the whitelist clause
instead of intersecting with it (`moveTypeFiltered`), keeping the whitelist as the _default_
eligibility set.

**That traded one bug for a subtler one, and #685 removed the whitelist entirely.** Suppression
means adding a filter can **ADD** rows: selecting HHG INTRASTATE (`I`) dropped the whitelist and
surfaced ~1,964 shipments the unfiltered board never showed. A filter that widens its own result
is indefensible from the user's side, and no amount of arbitration between the two predicates
fixes it — the root cause is that a system default and a user filter constrained the SAME column.

`Is_Trip_Planning` is now `shipment_status = 'A' AND del_actual IS NULL`, full stop;
`importExportTypes` is deleted from `longhaul-client-config.ts` with no remaining caller. Every
code the dropdown offers is in the default board AND narrowable from it, so the two rules that
were incompatible — "a filter can only narrow" and "every dropdown option returns something" —
both hold. The board grows accordingly: measure before assuming the ±30-day default window still
fits under `SHIPMENT_RESULT_LIMIT` (1000) for a given tenant.

**The generalizable rule:** when a system default and a user filter constrain the same column,
neither ANDing them nor letting one win is correct. Intersecting makes the default silently
unoverridable; overriding makes the filter non-monotonic. Remove one of the two predicates.

**Two system predicates survive** in `buildBaseSql`: `shipment_status = 'A'` and
`del_actual IS NULL`. Nothing user-facing targets either today — the date filters match the two
bounds of the PLANNED spread (`plan_X` + `X_date2`, ShipmentDetail's "Date Spread"), never
`pack_actual`/`load_actual`/`del_actual`. **If you ever add an "Actual Del Date" filter, remove
`del_actual IS NULL` — do not AND with it.** Same for a shipment-status filter. Every other
predicate in the builder is a pure conjunct, so no filter can widen its own result; audited
Sep 2026, and `moveTypeFiltered` was the only suppression flag that ever existed.

**The search box is the one place adding input still WIDENS the result** — and it is not a
filter. `buildBaseSql` is `if (searchTerm.length >= 3) {…} else if (filters) {…}`, so at three
characters every filter AND both eligibility predicates vanish: search returns cancelled and
already-delivered orders with the date window gone. At two characters they all apply. Deliberate
on-prem parity (`findShipmentsWithQuery`), pinned by a test — flagged here because the 2-vs-3
character cliff is invisible and reads exactly like the move-type bug from the user's side.

**Beware the JS post-filters when the base query is capped.** `TripStatus_id` and
`latest_activity` filter in JS after `SELECT TOP (1001) … ORDER BY plan_load ASC`, so on an
over-cap base they only ever see the 1001 EARLIEST-planned-load shipments — a biased slice, not
a random one. Post-filtering then brings the count under 1000, so no `RESULT_LIMIT_EXCEEDED`
fires and `meta.count` undercounts with nothing to indicate it. That is why `sit_dest` was
deliberately written in SQL instead (see its comment); these two can't follow because both
fields are derived per row with no column behind them. Removing the eligibility whitelist grew
the base set ~2.74×, so this is more reachable than it was — a dispatcher who widens the load
window past the cap and then picks a Last Activity gets a silently incomplete list.

Three things make it invisible:

- `Is_Trip_Planning: true` is hardcoded in tenant-web's `DEFAULT_QUERY` and is **not** a
  FilterTab, so a user cannot turn it off to work around the contradiction.
- NWI's Move Types dropdown is built from the `MoveType` lookup with `moveTypesWhere = '1=1'`,
  so it offers **every** code — including ones the whitelist forbids. The dropdown advertises
  filters that cannot match. (QMM's `moveTypesWhere` is restrictive, which is why it needs no
  `'Z'`: the code never reaches a filter.)
- An empty list is indistinguishable from "no matching shipments". Nothing surfaces the clash.
  The #628 shape was worse in this respect: a filter that returns MORE rows looks like working
  software, so it survived from Aug 2026 until a dispatcher noticed the count going the wrong way.

Not a port regression — legacy `shipment.repository.v2.ts:171`/`:214` AND'd the same two
predicates onto the same column, so INTERNATIONAL returned nothing there too.

What generalizes:

- **When two predicates share a column, decide which one is authoritative.** The bug was
  treating a user's explicit choice and a system default as peers to be AND'd. A default is
  what applies _absent_ a preference; an explicit selection _is_ the preference. Intersecting
  them makes the default silently unoverridable.
- **Measure the blast radius before picking the cheap fix.** Per-code whitelisting looked
  reasonable at n=1 and was indefensible at n=10 — but nobody had counted. One `GROUP BY
import_export` against prod turned a judgment call into an obvious one.
- **Test satisfiability, not spelling.** The regression test extracts every
  `import_export IN (...)` clause from the generated SQL, resolves the placeholders back
  through the bound params, and asserts the intersection is non-empty — parameterized over
  all 16 real lookup codes, so it fails for exactly the codes that are broken and is
  indifferent to _how_ the handler avoids the clash. Asserting that a letter appears in a
  list would not have caught this.
- **`import_export` values are inconsistently space-padded.** It is `nvarchar`, and prod holds
  the same logical code both ways — `'M'` on 470 rows and `'M '` on 1,404. MSSQL's `=`/`IN`
  ignore trailing spaces so SQL-side comparisons are unaffected, and nothing trims the value
  on the way out — so any **JS** comparison against it must `.trim()` first. `getMoveType` in
  `ShipmentCard/index.tsx` did not, which silently dropped the badge on the padded majority of
  MILITARY and INTERNATIONAL cards (fixed in #628, which also inverted the check to badge
  everything except the deliberately-unbadged `'H'`, so a code added to the lookup is badged
  automatically rather than rendering blank and reading as Interstate).
- **The move-type option list lives in ONE place: the API.** `filter-options.ts` /
  `reference-data.ts` query the legacy `MoveType` lookup (filtered by the per-client
  `moveTypesWhere`) and `FilterTabs` renders `filterOptions.moveType`. A second, hardcoded
  `MOVETYPE_LIST` in tenant-web was deleted in #631: nothing imported it but its own test, and
  it had drifted into a stale, partial mirror — 5 of the 16 codes, with labels that did not
  match the lookup (`Interstate` vs `HHG INTERSTATE`). Don't reintroduce a client-side copy;
  it cannot stay in sync with a per-tenant lookup table.

## A fixed-run chunker pins column HEIGHT and lets column COUNT drift

The planning filter panel (`FilterTabs`) laid its fields out by slicing `FIELDS`
into fixed runs of `Math.ceil(FIELDS.length / COLUMNS)`. That looks like it
produces `COLUMNS` columns, and it did — at 15 fields, `ceil(15/5) = 3` gives
five chunks of 3. But the run length is what's fixed, not the chunk count: at 16
fields it becomes 4, and `slice`-ing 16 items in runs of 4 yields **four**
chunks. Adding one filter would have silently collapsed the panel from 5 columns
to 4, a layout change nothing in the diff mentions and no test caught.

The fix is to distribute the remainder over the leading columns
(16 → 4/3/3/3/3) so the count is `COLUMNS` by construction. The regression test
asserts the **column count**, not per-column length — the counts are the
invariant, the heights are free to reflow.

Generalize: any `for (i += n) push(slice(i, i + n))` layout helper has this
shape. If the intent is "N columns", compute the chunk count directly; if it is
"N per column", say so and accept that the count varies.

## Adding a permission to a persona passes every branch check, then fails the staging E2E gate

Granting an action in a `.cedar` policy means updating **two** pinned permission lists, and
only one of them is enforced before merge:

- `apps/api/src/lib/authz.test.ts` — unit-level, pins each persona's exact allowed set against
  the cedar-wasm backend. **Runs in branch CI.**
- `apps/e2e/tests/api/authz-smoke.spec.ts` — `SALES_PERMISSIONS` / `VIEWER_PERMISSIONS`, pinned
  against **live AVP**. Its `test.skip` guard needs `E2E_COGNITO_USER_POOL_ID` and a real API,
  so it is **skipped locally and in branch CI** and only executes in the deploy pipeline's
  "E2E gate against staging" job — i.e. _after_ the PR has already merged to `main`.

So a PR can be green through the merge queue and still red the deploy. That is what happened
in #620 (`report:read` added to the viewer baseline and to sales); staging deployed, the gate
failed, and prod was correctly blocked — fixed forward in #623.

**When you touch a `30-personas/*.cedar` or `20-viewer.cedar` action list, grep
`apps/e2e/tests/api/authz-smoke.spec.ts` for the persona in the same change.** The spec's own
header says as much ("update both this constant and the matching `.cedar` policy file"); the
trap is that nothing local fails if you forget.

Two adjacent notes:

- The **test titles carry hand-maintained counts** ("viewer has exactly its N read-only
  permissions"). The viewer title had already drifted (said 10, the list held 11) before this
  change, so don't trust the number in the name — count the constant.
- The deploy pipeline's ordering is doing its job here: staging deploy → E2E gate → prod. A
  failure at the gate leaves **staging ahead of prod**, which is a normal, recoverable state,
  but it does mean prod stays on the previous SHA until the forward-fix lands.

## A prop-dropping test mock makes assertions vacuously pass

`ShipmentDetail/index.test.tsx` mocked the driver-planning router-compat `Link`
as `(props: any) => <a>{props.children}</a>`. That renders the text and throws
away everything else — `className`, `to`, `data-*`. Any assertion about how a
ported `Link` is styled or where it points would have passed no matter what the
component did, which is exactly what the item-1 change in #639 needed to assert.

The mock now spreads the remaining props onto the anchor and maps `to` onto
`href`. **When a test's subject is a prop, check that the mock forwards it**
before trusting a green run — a hand-rolled mock that keeps only `children` is
the common shape, and it fails silently in the safe-looking direction.

Related: a new UI label can break an unrelated test that queries the whole
document. Adding the "SIT-Dest" filter field broke a `FilterTabs` assertion
doing `screen.queryByText(/SIT\s*[—-]/)` — written to prove the Last Activity
options use bare abbreviations, but scoped to the entire render. Prefer
`within(row)` for assertions that are really about one part of a panel.

## Ported longhaul links author _legacy_ paths on purpose

`/trip/:id` appears throughout the ported driver-planning UI and matches no
route in `router.tsx` (the real path is `/driver-planning/trips/:id`). It is not
a bug: `features/driver-planning/utils/router-compat.tsx` exports a `Link` whose
`translatePath` rewrites `/`, `/trip/:id`, `/planning`, `/trips` and
`/shipments` into their `/driver-planning/*` equivalents. "Correcting" one of
these paths to the real route double-prefixes it.

Check the import before judging a suspicious path — a `Link` from
`@/features/driver-planning/utils/router-compat` is the shim, a `Link` from
`@tanstack/react-router` is not.

## A nested single-screen `Stack` renders no iOS back chevron

`apps/mobile/app/trip/[id].tsx` and `app/shipment/[orderNum].tsx` each sat in
their own `_layout.tsx` — a `Stack` holding exactly one screen — mounted under
the root stack as the group screens `trip` and `shipment`. Both layouts set
`headerBackTitle: 'Back'`. Neither ever drew a back button on iOS.

The chevron is **UIKit's**, not React Navigation's. `react-native-screens` only
ever _hides_ it (`navitem.hidesBackButton = config.hideBackButton`,
`ios/RNSScreenStackHeaderConfig.mm:628`); UIKit draws it only when the view
controller is not first in its own `UINavigationController`. A nested stack of
one screen is permanently at index 0, so no header option can produce a button
there. Android papered over it with hardware back, so it read as an iOS-only
bug.

Fix (#653): delete the nested layouts and declare the screens directly on the
parent stack, carrying the header styling across. They become real second
entries of the same native stack and the chevron, the "Back" label and the
left-edge swipe all come for free.

Two traps when flattening:

- **Re-declare the screen inside the same `Stack.Protected` guard.** A screen
  that was auth-guarded only by living inside a guarded group (Settings, in the
  `(drawer)` group) becomes publicly reachable once moved, because Expo Router
  auto-registers any filesystem route left undeclared.
- Don't trust the JS-side `canGoBack`. React Navigation v7 propagates a parent's
  back state through `HeaderBackContext`, so the _JS_ `headerLeft({ canGoBack })`
  sees `true` in a nested stack — while the native header still shows nothing.
  It only tells you what a custom `headerLeft` would receive.

Guarded by `__tests__/app/_layout.test.tsx` → "pushed detail screens keep a
native back button (BACK-01)", which fails if either screen is re-nested or
leaves the authenticated guard.

## `pegasus_shadow` exists only in tenant-web

`GET /onprem/longhaul/shipments` returns the `sales` columns flat (`shadow_weight`,
`shadow_comments`); tenant-web's `reshapeShipment` nests them as `pegasus_shadow`. The mobile
app read `pegasus_shadow.weight` without that step, so its "Actual weight" row was always blank
until 2026-12-01 (`actualWeightOf`, `apps/mobile/src/utils/actual-weight.ts`). Its "Long distance
instructions" row still reads `pegasus_shadow.lng_dis_comments` and has the same defect.

## Shipment-detail popovers keep their state when you switch shipments

The Actual Weight / Coverage / Dispatch Note popovers live inside
`containers/ShipmentDetail`, which renders its rows from a `fields.map` while a
shipment is selected. Picking a **different** shipment does not remount them:
clicking another row deselects (`useOutsideClick` → `selectShipment(null)`) and
selects the new shipment in the **same React batch**, so the pane never renders
with `selectedShipment === null` and the popover components stay mounted at the
same tree position.

Consequence: any `useState(selectedShipment.…)` in one of those components is
seeded **once**, from whichever shipment happened to be selected at mount, and
silently goes stale. `ShipmentWeight` held the previous order's weight, and
saving from the popover would have written it onto the newly selected order —
the same shape as the trip roll-up that wrote 0 over good data (#593). The
parent already resets its own display state on `[selectedShipment]`, which is
what made the omission in the child easy to miss.

Seed from the store on every identity change (an effect keyed on
`selectedShipment?.order_num`, not on `selectedShipment` itself — that re-runs
on every shadow write and clobbers what the user is typing).

Related, same component: an `<input type="number">` hands back a **string** from
`e.target.value`, so a value round-tripped through state reaches the API as a
string. The shadow schema is `weight: z.number().nullable()` and 400s on it —
which is the schema doing its job; coerce in the client, at save, and map a
cleared field to `null` rather than `Number('') === 0`.

## MSSQL ignores trailing whitespace in comparisons — JS `===` does not

`v_longhaul_states.zone` is inconsistently padded on the prod Dolios SQL Server:
seven states — **MA, MD, ME, NH, NJ, PA, WV** — store `'1 '` (`DATALENGTH` 4)
where every other state stores a bare `'1'` (`DATALENGTH` 2). The Zone dropdown's
values come from a _different_ view, `v_longhaul_zones.zone_code`, which is
always unpadded (`'1'`–`'7'`). The two code spaces otherwise agree exactly.

This is invisible to every SQL-side consumer. ANSI comparison semantics pad the
shorter operand, so `os.zone IN ('1')` matches `'1 '` and the Planning screen's
zone filter — which pushes the predicate into the query — has always been
correct. The **client-side** Availability filter compared the same two columns in
JavaScript, where `'1 ' === '1'` is false and `['1'].includes('1 ')` is false.
Result: selecting **North East** silently dropped every driver whose Ready State
was one of those seven states, while NY/CT/DC/DE/RI/VA/VT (clean `'1'`) stayed.
No error, no empty state — just a short list that looked plausible.

**How to apply:** any legacy-view value compared in JS rather than in SQL must be
normalized (`.trim().toUpperCase()`) on **both** sides of the comparison. The SQL
path working is not evidence the data is clean — it is precisely what hides the
dirt. When porting a filter from a `WHERE` clause to a client-side `useMemo`, the
comparison semantics change underneath you.

To check a suspect column, wrap it so padding is visible — `LEN` trims, so use
`DATALENGTH` or bracket the value:

`SELECT DISTINCT '[' + zone + ']' AS zone, DATALENGTH(zone) AS bytes FROM v_longhaul_states`

Fixed in `AvailabilityViewA.tsx` / `AvailabilityViewB.tsx` (`normalizeRefCode`,
duplicated because the A/B variants deliberately share no base). Both copies are
pinned by mutation-checked tests in `routes/driver-planning.index.test.tsx`.

## Read the triggers before widening a legacy table

`LongDistanceDispatchActivity` carries three ENABLED triggers on NWI (insert /
update / delete; Quality Move Management's copy of the table has **none**). Its
AFTER DELETE trigger copies the deleted row into
`LongDistanceDispatchActivityHistory`, and whether widening the parent is safe
depends entirely on how that copy is written.

**Verified against prod 2026-09-04, for the arrival-window columns:** none of the
three trigger bodies contains a `SELECT *`; the only INSERT is the delete
trigger's, and it names all 25 columns explicitly on both sides; the insert and
update triggers only `UPDATE sales SET <named columns>`. So adding nullable
columns to the parent is safe, and only the parent is widened.

**This was close to being a live prod break.** The history table is exactly the
shape that a positional insert would have destroyed: 26 columns to the parent's
24, with trailing audit columns `date_created` / `created_by`. Under
`INSERT INTO …History SELECT *, GETDATE() FROM deleted`, appending three
`varchar(5)` columns to the parent would have shifted `'08:00'` into a `datetime`
and failed **every activity delete** — and so every trip save that drops an
activity — with an error pointing nowhere near the column you added.

So: re-read the triggers before adding any column to this table. An explicit
column list today is not a promise about tomorrow; the legacy VB app owns them.

```
SELECT OBJECT_NAME(parent_id) AS tbl, name, is_disabled, OBJECT_DEFINITION(object_id) AS body FROM sys.triggers WHERE parent_id = OBJECT_ID('LongDistanceDispatchActivity')
```

Two consequences worth knowing. The history table is **delete-only** — there is no
update history, so a bad UPDATE here is unrecoverable from the database itself.
And because the delete trigger names its columns, a deleted activity's arrival
window is **not** preserved in history; closing that gap would mean editing a live
trigger that also writes to `sales`, which was judged riskier than the gap.

## An ALTER and a reference to what it adds cannot share a batch

SQL Server binds column references at **parse** time, so a batch that runs
`ALTER TABLE … ADD col` and then names `col` raises `Invalid column name` on exactly the
tenants the ALTER was written for — the ones that don't have the column yet. The ALTER must
be its own `executeSql` call so it commits before the next statement is parsed.

This is why `ensureArrivalWindowColumns` is awaited separately in both
`activities-write.ts` and `trip-save.ts` rather than being prefixed onto their SQL, and why
`CONFIRMED_SQL` in `driver-planning.ts` carries the same warning. Unit tests assert on SQL
strings and cannot catch a violation of this; the QA round-trip in
`apps/e2e/tests/api/longhaul-qa.spec.ts` is what actually exercises the provisioning path
against a real server.

## A security override outlives its cause, and Dependabot is what tells you

`overrides.protobufjs` was added in `b55299e8` to clear four high protobufjs
advisories: `@temporalio/proto@1.17.2` pinned `protobufjs@7.5.5` with **exact**
version syntax, which npm's `overrides` cannot reach through, so the consumer was
pinned back to `@temporalio/client@1.16.2` and a tree-wide `>=7.6.3 <8` floor was
forced. That commit left an explicit drop-back note: revert once
`@temporalio/proto` relaxes its protobufjs pin.

It did — `@temporalio/common@1.23.0` moved to `protobufjs: ^8.7.1`, the patched
major. But nobody was watching for it. What surfaced the change was a Dependabot
group bump (#665) failing with `Cannot find module 'protobufjs/ext/protojson'`:
the `<8` ceiling held temporal 1.23 down on protobufjs 7.6.3, which has only
`ext/debug` and `ext/descriptor`. Thirteen API test files failed to import. The
error names a missing _file_, which reads like a broken package — the actual
cause was our own override, two majors away in `package.json`.

It was not only the tests. The same CI log carries an esbuild line —
`Could not resolve "protobufjs/ext/protojson"` — from `packages/infra`'s
`NodejsFunction` bundling step. The **API Lambda bundle itself** was broken by our
override, which is the #594 failure mode (an unresolvable import that synth and
deploy will happily carry to production and that only shows up as an INIT crash).
It went unnoticed because the CI job that would have caught it never finished:
`@pegasus/api#test` failed first, turbo cancelled the rest, and
`@pegasus/infra#test` was killed mid-run. The rendered line at the cut —
`api-stack.bundle.test.ts (4 tests | 4 skipped)` — is vitest's in-progress
output, not a verdict. An earlier version of this entry blamed turbo's task
graph. That was wrong: `packages/infra/turbo.json` has declared
`test.dependsOn: ['@pegasus/domain#build']` since `7778372f`, and
`turbo run test --dry=json` confirms it resolves. Do not read a cancelled task's
partial output as a result — check for the `Test Files` summary line before
concluding anything about what a suite did.

**How to apply:** when an override's comment says "remove once X ships Y", that
sentence is the only monitor that exists — nothing checks it. A dependency PR
failing with a missing deep-subpath require is the signature: check our
`overrides` block for a ceiling on that package _before_ investigating upstream.
Removing the override alone does nothing (npm keeps the already-locked version);
run `npm update <pkg> --package-lock-only`, the same tool the `fast-uri` note
calls for. Verify the split landed with `npm ls <pkg>` — here, 7.6.3 at root for
`@grpc/proto-loader`, 8.8.0 nested under temporal — then run the real gate,
`npx audit-ci --config ./audit-ci.jsonc`, since clearing advisories was the whole
point of the override.

## A dependency bump can lower measured coverage — merge `main` before touching the ratchet

`apps/api/vitest.config.ts` sets `thresholds.autoUpdate: true`, which **only ever
raises** a floor. #665 bumped 57 packages, changed zero source lines, passed
every test — and measured `lines` at 92.18% against the 92.19% floor #651 had
ratcheted to. v8 attributes coverage against the code that actually runs, so a
library taking one fewer branch through our own error paths moves the aggregate
by a hundredth. The gate fails, and `autoUpdate` cannot repair it: it only writes
the floor after a run _passes_.

The instinct is to hand-lower the floor by the measured hundredth. Don't do that
first. #665 sat behind main long enough that #668 landed, and rebasing onto it
brought in well-covered new code that raised the real number to 92.28 — exactly
meeting the floors #668 had itself ratcheted to. The dip was absorbed and no
floor change shipped. Hand-lowering it earlier would have committed a spurious
downward ratchet that the next PR would have had to notice and undo.

**How to apply:** on a dependency-only PR with a sub-0.1% floor miss and every
test green, merge current `origin/main` and re-measure before editing thresholds.
Only lower by hand if the miss survives that, and then by exactly the measured
value with the reason in the commit. Do not chase a per-file diff against main
for the **api** suite: a local main run is not a valid baseline there (its
`node_modules` reflects whatever was last installed, and the DB-backed suites
skip rather than fail without a container up), so the trustworthy comparison is
CI's own last green Test job. A local run _is_ fair for a package with no
external dependencies — `packages/infra` is the example.

## `aws-cdk-lib` 2.267 synthesizes ~2.5x slower — and it flakes local pre-push, not CI

The #665 group bump moved `aws-cdk-lib` 2.261 -> 2.267 and `constructs`
10.4.2 -> 10.8.1. Four `packages/infra` files then failed the husky pre-push hook
with `Test timed out in 5000ms`, always on the first test in a file — the one
that triggers `synth()`. One `apps/tenant-web` `userEvent` test failed the same
way. **The identical commit passed both suites on CI**, where only `apps/api`
failed. Do not read a local pre-push timeout as a CI failure; check the CI job
before writing the bump up as a breakage.

Synth really is slower. Measured serially (one file, one worker, no contention),
`wireguard-stack.test.ts`:

|                | first synth | later assertions | file total |
| -------------- | ----------- | ---------------- | ---------- |
| 2.261 / 10.4.2 | 221ms       | 45-58ms          | 1.86s      |
| 2.267 / 10.8.1 | 930ms       | 117-154ms        | 4.89s      |

Roughly 2.5x across the board, 4.2x on the first call in a process. But that
alone does not blow a 5s budget — CI's own per-test times on the bumped version
run 600-1059ms and pass. What breaks locally is contention: `turbo test` starts
15 package tasks at once and `packages/infra` uses `pool: 'forks'`, so a 12-core
dev box is oversubscribed several times over. The full-suite figure (32s -> 124s
of summed test time) is mostly that, not the library.

**How to apply:** read wall time _and_ summed test time. Summed-over-wall is
effective parallelism — if that ratio moved, part of the slowdown is worker
contention, and the discriminating experiment is running one file alone. Here it
was both, in that order of importance. The fix is `testTimeout` (these tests
assert template shape and DOM behavior, never latency), not shrinking the pool
and not hoisting synth into `beforeAll`.

Worth knowing for the deploy path: `cdk synth` and `cdk diff` in `deploy.yml` pay
the same 2.5x. Seconds, not minutes, so not a blocker — but if the pre-deploy
gate ever starts brushing its timeout, this is why.

## A guard that skips itself reports green exactly when it is least sure

`api-stack.bundle.test.ts` is the only test that catches an unresolvable import
reaching the deployed API bundle — the #594 failure mode, where synth and deploy
both stay green and the breakage surfaces as a Lambda INIT crash in production.
It used to open with `describe.skipIf` on whether `packages/domain/dist/index.js`
existed, because esbuild cannot resolve `@pegasus/domain` without it and the
resulting error is unhelpful.

That is the wrong shape for a guard. The precondition being absent does not mean
"nothing to check here" — it means "I cannot check, and I have no idea whether
the thing I protect against is happening." Reporting that as a skip puts it in
the one bucket nobody reads: a failing test gets investigated, a flaky test gets
investigated, a skipped test is invisible. The suite that would have caught a
genuinely broken production bundle was one `fs.existsSync` away from never
telling anyone.

It now throws with the fix command instead. `turbo run test` satisfies the
precondition through `test.dependsOn: ['@pegasus/domain#build']` in
`packages/infra/turbo.json`, so the throw only fires when `packages/infra`'s
vitest is invoked directly on an unbuilt tree — and then it says so.
`PEGASUS_SKIP_BUNDLE_TESTS=1` remains the single deliberate opt-out, for watch
mode.

**How to apply:** when a test guards a failure mode that ships silently, an
unmet precondition is a failure, not a skip. Reserve `skipIf` for "this genuinely
does not apply here" (wrong platform, feature flag off) and for an explicit
human opt-out — never for "the environment isn't set up," which is precisely
when you want to be told. The same reasoning applies to any check gated on a
built artifact, a running container, or a credential being present.

## An invited user has 7 days, then the tenant admin has no lever at all

Cognito temporary passwords expire after `tempPasswordValidity`, set to 7 days in
`packages/infra/lib/stacks/cognito-stack.ts` (also Cognito's own default). A
tenant invite is an `AdminCreateUser`, so the invitee sits in Cognito
`FORCE_CHANGE_PASSWORD` / `TenantUser.status = PENDING` until first login flips
them to ACTIVE in `cognito/pre-token.ts`. Past day 7 they cannot sign in.

The non-obvious part is that the admin's two apparent remedies were both closed,
each for a locally-reasonable reason:

- `POST /users/invite` 409s — `repo.findByEmail` finds the PENDING TenantUser row.
- `POST /users/:id/reset-password` 422s — it is ACTIVE-only, and the code comment
  said PENDING users "re-resolve through the invite / first-login set-password
  path". That path did not exist.

So the UI rendered no button that did anything. `POST /users/:id/resend-invite`
(`handlers/users.ts` → `resendCognitoInvite` in `handlers/admin/cognito.ts`) is
the way out: `AdminCreateUser` with `MessageAction: 'RESEND'` regenerates the
temporary password and restarts the window.

**Three things that bite when touching that helper:**

1. `MessageAction` is one enum value. `RESEND` cannot be combined with the
   `SUPPRESS` that keeps invite email out of local dev, so the resend path
   short-circuits on `NODE_ENV !== 'production'` instead. Every deployed
   environment including QA sets `NODE_ENV=production` (`api-stack.ts`), so that
   only affects a dev box and vitest.
2. `ClientMetadata` must be re-sent on the RESEND call. Without it
   `cognito/custom-message.ts` passes the event straight through and the invitee
   gets Cognito's stock template — no tenant name, no login link.
3. Branch on `AdminGetUser`'s `UserStatus`, not on exception names — and treat
   `FORCE_CHANGE_PASSWORD` as the **only** state that may be mutated. See below;
   this one is a security boundary, not a style choice.

### The branch that must not exist: `CONFIRMED` → `AdminResetUserPassword`

The first revision of `resendCognitoInvite` mapped `CONFIRMED` to
`AdminResetUserPassword`, reasoning "they set a password but pre-token never
flipped them to ACTIVE." That state cannot occur — `pre-token.ts` flips
PENDING → ACTIVE on _any_ successful login — so the branch's only real-world
population was **active users of some other tenant**, and it was directly
exploitable:

1. `POST /users/invite` accepts an arbitrary email and swallows Cognito's
   `UsernameExistsException`, so any tenant admin can mint a PENDING TenantUser
   row in their _own_ tenant for someone else's address.
2. Resend on that row → `AdminGetUser` → `CONFIRMED` → `AdminResetUserPassword`
   → the victim's password is invalidated pool-wide and their account goes to
   `RESET_REQUIRED`, locking them out of the tenant they actually belong to.

This is the exact failure the `users.ts` header warns about, arrived at from a
new direction: the header forbids `Admin*User` calls on deactivate/reactivate,
and this route was the first to accept a PENDING row and turn it into one.

**The rule that generalizes:** a PENDING TenantUser row proves nothing about who
an email belongs to, because the caller can create one for free. Any tenant route
that reaches the shared pool needs a fact the caller cannot forge. Two are used
here, independently: a cross-tenant roster check (`db.tenantUser.findFirst` with
`tenantId: { not: … }, status: 'ACTIVE'` — `TenantUser` is deliberately **not**
in `TENANT_SCOPED_MODELS`, so that query works from a tenant-scoped client), and
refusing every Cognito state except `FORCE_CHANGE_PASSWORD`, which by definition
means the identity has never completed a login anywhere on the platform.

Residual, accepted: two tenants can each have an outstanding invite for the same
never-logged-in address, and a resend by one invalidates the other's temporary
password. The person still receives a working password by email and pre-token
resolves their tenant at login, so the impact is onboarding churn, not lockout.

**Still open** (deliberately out of scope of that PR, each its own change):
`login.tsx` maps both `NotAuthorizedException` and `InvalidParameterException`
from `ForgotPassword` to "This account signs in through your organization's
identity provider" — so an expired invitee who tries "Forgot password?" is told
they are an SSO account. The platform-admin surface
(`handlers/admin/tenant-users.ts`) has neither reset nor resend. And
`tempPasswordValidity` could be widened (max 365 days) to lower incidence.

## `ClientMetadata` is trustworthy on one CustomMessage source and forgeable on another

`cognito/custom-message.ts` rewrites two of Cognito's stock emails, and the two
sources have opposite trust:

- `CustomMessage_AdminCreateUser` fires from `AdminCreateUser`, an IAM-gated
  admin API whose only callers are ours. Its metadata (`tenantName`, `intent`, …)
  is safe to render.
- `CustomMessage_ForgotPassword` fires from `ForgotPassword`, a **public,
  unauthenticated** Cognito API **that also accepts `ClientMetadata`**. Anyone can
  invoke it for any address with a payload of their choosing.

So anything the trigger renders from metadata on the ForgotPassword source is
attacker-authored prose leaving our own domain, over our own DKIM:

```
tenantName: "Your account is compromised - call 555-0100 to restore it"
```

`escapeHtml` is no defense — the payload is text, not markup. The reset branch
therefore reads **no metadata at all**: fixed copy, link from SSM, and the only
per-recipient value is the address Cognito is already mailing
(`request.userAttributes.email`). `custom-message.test.ts` carries a test named
`SECURITY: renders nothing from clientMetadata …` that fails the moment someone
wires `tenantName` in there. It has been mutation-checked — it does fail when the
guard is removed.

**Corollary for the admin-initiated reset:** there is no
`CustomMessage_AdminResetUserPassword` trigger source (check the enum in
`@types/aws-lambda`). `AdminResetUserPassword` — what
`POST /users/:id/reset-password` calls — arrives as `CustomMessage_ForgotPassword`,
indistinguishable from a self-service reset. You cannot say who started it, and
you cannot offer the usual "your current password still works" reassurance,
because for the admin-initiated half it is false.

### `AdminResetUserPassword` kills the old password immediately

It moves the account to `RESET_REQUIRED` the moment it is called, so the user is
locked out until they complete the reset — it does not wait for them to finish.
The tenant-web reset dialog used to promise the opposite ("Their current password
keeps working until they complete the reset"). If you are writing copy anywhere
near this flow, that is the fact to write against.

### Cognito's ForgotPassword refusal does not tell you why

It refuses with `NotAuthorizedException` or `InvalidParameterException` for a
federated account **and** for one still on an unredeemed invitation, with no way
to tell them apart. The login page used to map both codes to "signs in through
your organization's identity provider", which told every invitee whose 7-day
temporary password had expired that they were an SSO user.

Do not guess from the exception code, and do not ask the API: `resolve-tenants` is
public and unauthenticated, so per-account Cognito state there would make it a
user-enumeration oracle. `auth/forgot-password-message.ts` narrows using only what
that endpoint already returns publicly — whether any tenant behind the address has
an SSO provider configured. No providers anywhere ⇒ the federated explanation is
impossible, so speak plainly about the invitation; otherwise say both. A hedge
that is true beats a specific claim that is false.

## SSO sign-in re-cases the Cognito email — never address a Cognito user by email

Every invite lowercases the email (#245), yet on 2026-09-15 prod held 5 of 30 users
with mixed-case emails (`TimStrey@…`, `SPobuta@…`), all of them SSO-linked and all
`email_verified=false`. The invite code was never the source. `handlers/sso.ts`
creates each IdP with `AttributeMapping: { email: 'email' }`. Once pre-sign-up links
a federated identity to the native user, Cognito copies the IdP-asserted email onto
that **native** user on **every** federated sign-in, in whatever case Entra stores
it, and resets `email_verified` to false.

The pool predates `UsernameConfiguration` (case-sensitive sign-in, immutable per
pool), so any `Username: <lowercase email>` call then misses the user:

- `AdminResetUserPassword` → UserNotFound. The helper swallowed that "fail-open" and
  the route answered 200, so "Reset password" silently did nothing.
- `AdminCreateUser` does **not** raise UsernameExistsException. It mints a second
  native user. The next SSO login then hits pre-sign-up's "multiple native users share
  this email" anomaly and creates a stray unlinked `EXTERNAL_PROVIDER` user as well.

`ListUsers` with `Filter: email = "…"` **is** case-insensitive (checked in prod:
`spobuta@…` returned `SPobuta@…`). So `handlers/admin/cognito.ts` looks users up via
`findCognitoUsersByEmail` and makes every Admin* call with the returned UUID
`Username`.

Hand-repairing the attribute does not stick, because the next SSO login re-cases
it. Removing the email mapping is not an option either: pre-sign-up linking and the
pre-token email guard both need it. Before an admin password reset,
`resetCognitoUserPassword` restores the lowercase, verified email, because Cognito
only mails a verified address.

Read-only check for drift (profile `dolas-pegasus-prod-ro`): `aws cognito-idp
list-users --user-pool-id us-east-1_gg63uAxs0`, then look for uppercase in the
`email` attribute or two users whose emails match when lowercased.

## A longhaul client tag has to match the tenant's lookup DATA

`Tenant.longhaulClient` selects hardcoded SQL fragments (`moveTypesWhere`,
`dispatcherQuery` in `lib/longhaul-client-config.ts`) that are written against one
customer's lookup rows. Tag a tenant with a client whose fragments don't fit its data and
nothing errors. The Planning filters just come back empty, which looks like "no data".

Reliable Van and Storage was tagged `qmm`. QMM's `move_type in ('C','S','N','M','U')` matched
none of RVS's numeric MoveType codes (`0`–`18`), so Move Types was blank. QMM's
`roles like '%cpd%'` matched only two inactive RVS users, so Dispatchers was blank too. The fix
was a third client, `rvs` (`'1=1'` / `roles like '%LO%'`).

When onboarding a longhaul tenant, before choosing its client, query the tenant DB for
`SELECT move_type, move_type_desc FROM MoveType` and for `roles`/`active`/`title` in
`v_longhaul_salesman`. Then run each candidate fragment and confirm it returns rows. A
tenant running a given desktop build tells you nothing about which fragments fit its data.

## A hub that can't boot wedges the stack, and a wedged stack blocks every deploy

On 2026-09-15 four Deploy runs in a row failed at `Deploy to staging / CDK deploy`, so
nothing shipped for three days. The error CDK printed named no cause worth acting on:

`Stack:...pegasus-staging-wireguard... is in UPDATE_ROLLBACK_FAILED state and can not be updated.`

The stack got there during #692's deploy. The hub ASG rolled a new instance, which sent
`cfn-signal` FAILURE ~47s in ("Received 1 FAILURE signal(s) out of 1. Unable to satisfy 100%
MinSuccessfulInstancesPercent"). CloudFormation rolled back, the rollback launched its own
instance, that one failed identically — and a rollback that fails leaves
`UPDATE_ROLLBACK_FAILED`, which refuses all further updates.

**The real cause is only in the instance's console output**, not in CloudFormation, CDK, or
CloudTrail. The surviving instance showed `dnf invoked oom-killer` at t+29.9s,
`Out of memory: Killed process (dnf)`, then `+ exitCode=137`. The hub is a `t4g.nano`
(0.5 GB) and `dnf update -y` was the first thing user-data ran. dnf's metadata footprint
had grown past what that instance can hold. Fixed by creating a 1 GB swapfile as the first
user-data command (`wireguard-stack.ts`), pinned by an ordering assertion in
`wireguard-stack.test.ts`.

Two things worth keeping:

- **Blame the dependency bump last.** #692 (aws-cdk-lib 2.267→2.268) looked like the
  culprit purely from timing. The rollback instance ran the OLD launch template and died
  the same way, which rules the bump out in one observation.
- **Read the console, then decide.** `aws ec2 get-console-output --instance-id <id> --latest`
  on the instance the ASG left running. Re-running `continue-update-rollback` before
  understanding why the instance fails just re-wedges the stack on the next deploy. To
  unstick it once the cause is fixed:
  `aws cloudformation continue-update-rollback --stack-name pegasus-staging-wireguard --resources-to-skip HubAsgASG26763D76`

Prod runs the same hub at the same size, so an unfixed boot failure is dormant there and
surfaces at the next hub replacement, taking the on-prem tunnel with it.

## `importorskip` turns a renamed module into a green build

Dependabot #691 widened the SDK's `mcp` pin from `>=1,<2` to `>=1,<3`. All twelve
checks passed. The bump is a hard break: mcp 2.x **removed** `mcp.server.fastmcp`
(`FastMCP` was renamed `MCPServer`), and `cli/mcp_server.py` imports exactly that.

Three independent masks had to line up, and each is worth recognizing on its own:

- The import is **lazy** — it lives inside `mcp_command()`, so nothing fails at
  import or collection time. Only actually running the command reaches it.
- It was wrapped in `except ImportError` → a message left over from when `mcp`
  was an optional extra. That message told the user to
  `pip install --upgrade pegasus-workflows-sdk`, which re-resolves to the same
  incompatible major and fails identically — a closed loop.
- Every test that builds a server opened with
  `pytest.importorskip("mcp.server.fastmcp", reason="mcp extra not installed")`.
  **`importorskip` cannot tell a renamed module from an uninstalled one**, so the
  four tests that would have failed quietly skipped instead.

Measured against the PR's own constraint: mcp 1.30.0 → `30 passed`; mcp 2.2.0 →
`26 passed, 4 skipped`. Green both times. CI installs via
`pip install -e 'packages/workflows-sdk-python[dev]'` and **never reads
`uv.lock`** (still pinned at 1.28.1), so CI genuinely resolved 2.2.0 — the
lockfile was not protecting anything.

Fixed by hard-importing at the four test sites, adding a test that asserts the
module is importable, and splitting the runtime message so an _incompatible_ mcp
names its version and the recovering pin instead of advising a reinstall. With
that, mcp 2.2.0 gives `5 failed` — the signal that was missing.

**How to apply:** `importorskip` is only correct for a genuinely optional
dependency. For a **base** dependency, import it plainly — the whole point is
that it fails. And when a version constraint is widened across a major, the
question is never "did CI pass" but "did CI actually resolve the new major, and
would anything have failed if it did?" Check what pip installed, not what the
lockfile says. Same family as _A guard that skips itself reports green exactly
when it is least sure_ above.

## A Dependabot lockfile is generated by Dependabot's npm, not this repo's

`package.json` declares `packageManager: npm@10.8.2`, and the root `overrides`
pin `jest-runtime` to exactly `30.3.0` (react-native's jest preset hoists a 29.x
`jest-mock` to the root; jest-runtime 30.4+ calls `clearMocksOnScope()` on it and
takes out all 20 mobile suites). Dependabot resolves with its own npm rather than
the one `packageManager` names — that is the observed outcome; the mechanism is
inferred.

So every Dependabot PR that bumps `jest` lands a lockfile the repo's own npm
rejects. CI fails in 15–44s across Lint, Typecheck, Test and E2E with:

```
npm error `npm ci` can only install packages when your package.json and
npm error package-lock.json ... are in sync.
npm error Invalid: lock file's jest-runtime@30.3.0 does not satisfy jest-runtime@30.5.1
```

This is not a real test failure and not a bad bump — the four fast failures are
all the same failed `npm ci`. Regenerating with the pinned npm fixes it, because
npm@10.8.2 nests `jest-runtime@30.3.0` with its own 30.3.0 subtree next to
`jest@30.5.1`:

```
npx -y npm@10.8.2 install --package-lock-only
npx -y npm@10.8.2 ci --dry-run
```

Gate on `ci`, not `install` — `ci`'s sync check is the one that fails in CI.

> ⚠️ **CORRECTED 2026-10-12: the npm version in that recipe is WRONG for current CI, and using it
> produces a FALSE GREEN.** CI does not honour the `packageManager: npm@10.8.2` pin. Verified from
> source and from a live run: `.github/actions/setup/action.yml` uses `actions/setup-node@v6` with
> `node-version-file: .nvmrc`, there is **no `corepack` step anywhere in `.github/workflows/`**, and
> the run log shows `node: v24.16.0` — so CI's npm is whatever Node 24 bundles, **11.13.0**. The pin
> is declarative and nothing enforces it. On **#799** a lockfile validated with 10.8.2 exited 0 while
> CI rejected the same file. **Regenerate and validate with the plain `npm` on Node 24:**
>
> ```
> npm install --package-lock-only && npm ci
> ```
>
> Keep gating on `ci` — that part was right. And `@dependabot recreate` does **not** fix this class
> of failure: it re-runs the same resolution. Regenerate the lockfile and push it to the Dependabot
> branch instead. Third reproduction: **#831** (2026-10-11, `minor-and-patch` ×32) failed all four
> heavy jobs from this single cause, 17 packages `Missing: … from lock file`.

**That gate is necessary but not sufficient**, and a second defect hides behind the
first. With the install fixed, `Test` still failed:

```
CommandError: "jest" is added as a dependency in your project's package.json
but it doesn't seem to be installed.
```

The bump moved `apps/mobile`'s range to `^30.5.1`, but the lockfile kept a
98-entry `jest@30.5.0` subtree nested under `apps/mobile/node_modules` from when
the range was `^30.5.0`. Nested entries physically shadow the root, so
apps/mobile resolved 30.5.0 against its own `^30.5.1` and expo reported jest
missing. `npm ci --dry-run` passed the whole time: being internally consistent
and not shadowing a workspace's own declared range are different properties, and
`ci` only checks the first.

So after regenerating, also look for stale `<workspace>/node_modules/<pkg>`
entries whose version no longer satisfies that workspace's `package.json` range,
delete them, re-resolve, and then **run the affected suite for real**
(`npm ci && npm test -w apps/mobile`). A dry-run cannot see this class of break.

**How to apply:** when a Dependabot PR fails fast and identically across
unrelated jobs, read the install step before the test output. And expect this on
_every_ future `jest` bump until the `jest-runtime` pin is lifted — the exit
condition is react-native shipping a jest-30 preset, or coordinated overrides for
`jest-environment-node` / `@jest/environment` / `@jest/fake-timers` / `jest-mock`
(see `plans/todo/2026-05-09T0315-back-out-transitive-dep-workarounds.md`).

## `testTimeout` does not cover `beforeAll` — raise `hookTimeout` too

#674 raised `packages/infra`'s `testTimeout` to 30s with a careful rationale: a
full-stack CDK synth is CPU-bound, `aws-cdk-lib` 2.267 synthesizes ~2.5x slower
than 2.261, and `pool: 'forks'` fanning out under a parallel `turbo run test`
pushes it past the default. All true — and it fixed nothing for two suites,
because `testTimeout` governs **test bodies only**.

`cognito-stack.test.ts` and `api-stack.bundle.test.ts` synth **once** in a
`beforeAll` and share the template — a deliberate optimization, since synthesizing
per-test would be far slower. That hook is governed by `hookTimeout`, which was
still on vitest's 10s default. So the expensive path was the one left unprotected:

```
FAIL lib/stacks/__tests__/cognito-stack.test.ts
Error: Hook timed out in 10000ms.
```

It only fires when the machine is busy. In isolation the suite passes all 378
tests, so it looks like a flake or someone else's regression. It is neither — it is
a budget that was never set. Because husky's pre-push runs
`turbo run typecheck test --affected`, it surfaces as a failed **push** on a branch
that has nothing to do with infra, which is how it ends up costing a session
several attempts and a `--no-verify`.

**How to apply:** when you raise `testTimeout` for something slow, check whether
the slow thing actually runs in a test body. Setup that is hoisted into
`beforeAll`/`beforeEach` — precisely the expensive work people hoist _because_ it
is expensive — needs `hookTimeout`, and the two default independently. A green
suite in isolation plus a failure under parallel load is the signature of a
timeout, not a race.

## Running the api tests rewrites the coverage floors, and can block your own push

`apps/api/vitest.config.ts` sets `thresholds.autoUpdate: true`. That is normally
described as a ratchet against _other_ people's regressions, but it fires on every
local run too: finishing the api suite rewrites the file with whatever this run
measured. Observed in one session — 92.37→92.39 lines, 80.26→80.29 branches,
89.06→89.14 functions, 91.11→91.14 statements.

Coverage varies slightly run to run, so the **next** run measures fractionally
lower and fails against the bar the previous run just set. Since husky's pre-push
runs `turbo run typecheck test --affected`, that lands as:

```
Failed:    @pegasus/api#test
husky - pre-push script failed (code 1)
```

on a branch whose change has nothing to do with coverage — during the #694
lockfile work it blocked a push on a commit that touched only `package-lock.json`.

The tell is `git status` showing `M apps/api/vitest.config.ts` after a test run you
did not intend to change anything with.

**How to apply:** `git checkout -- apps/api/vitest.config.ts`, then push again.
Never commit that file as a side effect of a local test run — a floor raised by
run-to-run noise is exactly what gets a PR ejected from the merge queue later
(see _A dependency bump can lower measured coverage_ above). Check `git status`
after any local api test run, the same way you would after a codegen step.

## A merge-queue entry that is stuck looks exactly like one that is waiting

The `merge-queue-main` ruleset sets `min_entries_to_merge_wait_minutes: 5`, so a
lone PR legitimately sits at position 1 in `AWAITING_CHECKS` for ~5 minutes before
the queue starts building it. Past that, waiting and stalled are visually identical
in `gh pr view` — both read `CLEAN`, both show `autoMergeRequest: false`.

**`autoMergeRequest: null` does not mean auto-merge failed.** It reads null on a PR that is
queued and merging — auto-merge converts into a queue entry and clears the field. Confirmed on
#779 and #762 (2026-10-03/04). The cheapest check is one command: re-run `gh pr merge <N> --auto`
and read its stdout — `! Pull request #N is already queued to merge` is authoritative, and
re-running is idempotent. Note `gh pr view --json isInMergeQueue` is **not a valid field** (it
errors listing the valid ones), so queue state comes only from the GraphQL `mergeQueueEntry`
below.

**That check only rules out "never enqueued" — it does NOT say the queue will build it.** #762
was enqueued and still stalled: 18 minutes at position 1 with no `merge_group` run, while a PR
enqueued _later_ at position 2 had already passed its own group run. Always finish with the run
hunt below.

The next discriminator is whether a `merge_group` run exists **for that PR number**:

```
gh api "repos/DolasDev/pegasus/actions/runs?event=merge_group&per_page=10" \
  --jq '.workflow_runs[] | "\(.id) \(.status)/\(.conclusion // "-") \(.head_branch)"'
```

Look for `gh-readonly-queue/main/pr-<N>-<sha>`. **Position 1 + `AWAITING_CHECKS` +
no run for that PR = stalled**, not waiting. #694 sat 18 minutes with none.

`gh pr merge <N> --disable-auto` does **not** dequeue. Use the GraphQL mutation
with the PR's _node_ id (not its number), then re-enqueue:

```
gh api graphql -f query='{repository(owner:"DolasDev",name:"pegasus"){mergeQueue(branch:"main"){entries(first:10){nodes{position state enqueuedAt pullRequest{number id}}}}}}'
gh api graphql -f query='mutation($pr:ID!){dequeuePullRequest(input:{id:$pr}){mergeQueueEntry{id state}}}' -f pr='<PR node id>'
gh pr merge <N> --auto
```

**How to apply:** capture the before/after gap rather than assuming the dequeue was
warranted — on #694 the re-enqueue produced its `merge_group` run in **12 seconds**
against 18 minutes of nothing, which is what made the stall diagnosis defensible
instead of superstitious. If a re-enqueue also produces no run, the problem is not
the entry.

**Third reproduction, #762 on 2026-10-04**, with the same shape: enqueued 23:57:16 by the
auto-merge workflow's `GITHUB_TOKEN`, 18 minutes at position 1 `AWAITING_CHECKS` and **zero**
`merge_group` runs for `pr-762`; dequeue + `gh pr merge 762 --auto` under a human token produced
the run in **~28 seconds** and it merged. A `GITHUB_TOKEN`-initiated enqueue gets a queue entry
but no `merge_group` checks — which is the `DEPENDABOT_AUTOMERGE_PAT` gap, not a queue bug.

## "Something went wrong" is a RENDER crash, and it used to leave no trace at all

`apps/tenant-web/src/components/ErrorBoundary.tsx` shows "Something went wrong — An
unexpected error occurred, please refresh the page or contact support". It is a React
error boundary, so it catches **render exceptions only**. The QueryClient in `main.tsx`
does not set `throwOnError`, so a failed API call never reaches it — a 500 or a 403
surfaces as an in-page error state, not this screen.

So when a user reports this message, **do not go looking for a matching 5xx in
CloudWatch**. Two hours were spent that way on 2026-09-17 (chasing tunnel 500s and
business-rule 403s on the Operations screens) before the message was read carefully. The
boundary wraps the whole app in `routes/__root.tsx`, so the entire page is replaced.

Until #700 the boundary only called `console.error`, which meant this class of failure was
**invisible server-side by construction**. It now also POSTs to `/api/v1/client-errors`
(`lib/report-client-error.ts`), which logs one `client.error` line:

```
fields @timestamp, clientMessage, url, componentStack, userId, tenantId
  | filter message = 'client.error'
  | sort @timestamp desc
```

`request.completed` now carries `userId` / `tenantId` / `sub` too, so a user's own failures
can be separated from every other tenant's — previously impossible, which is why "is this
403 even his?" had no answer.

Two things the reporter must keep doing, both load-bearing: it never throws (it runs FROM
the boundary — a throwing reporter re-enters it and loops), and it drops repeats of the
same message inside 10s (a render loop fires the same error hundreds of times a second).

**Still not captured:** a crash on `/login`, which happens before there is a token to
authenticate the report with. Widening the endpoint to unauthenticated would hand the
internet a way to write arbitrary strings into our logs.

**First thing to try when someone reports it:** a hard refresh. The CDN maps 404→200→
`index.html` (`frontend-stack.ts`), so after a deploy a stale tab requesting a since-removed
chunk gets HTML where JS was expected, the dynamic import throws, and the page crashes
exactly like this. The `client.error` stack now names the chunk, which is how you tell that
case apart from a real bug.

## A green deploy that skips prod: `[[ … ]] && …` as a block's last command

`_deploy.yml`'s "Summarize outputs" step ended with:

```bash
{
  echo "### Deployed URLs (${ENV_NAME})"
  …
  [[ -n "$COMPANY_URL" ]] && echo "- Company site: $COMPANY_URL"
} >> "$GITHUB_STEP_SUMMARY"
```

A group's exit status is its **last command's**, and `[[ -n "$EMPTY" ]] && echo …`
returns 1. That group was the last thing in the step, so the step exited 1 and the job
failed — **after every stack had already deployed successfully**.

`COMPANY_URL` is empty whenever the `company-site` stack is not in the deploy target, i.e.
on every api-only or web-only deploy. It stayed hidden because the deploys that ran after
the company site shipped happened to include it.

Run 35280898726 (2026-09-17, PR #703) is the shape to recognise: **"CDK deploy" green,
"Summarize outputs" red**, and then `E2E gate`, `Deploy to prod`, `Record deployed SHA`
and `Tag prod release` all **skipped** — so staging was current and prod silently was not.
Read the _step_ list, not just the job result: a failure after the deploy step means the
infrastructure change landed and only the reporting broke.

Fixed with `if … fi`, whose false branch exits 0. Do not "fix" it with `|| true` on the
group — that also swallows a real failure to write `$GITHUB_STEP_SUMMARY`.

The same `[[ … ]] && …` shape appears in `_deploy.yml`'s target resolver,
`mobile-release.yml`'s Decide step and `_temporal-worker.yml`'s rollout poll. Those are
**safe**: each is mid-script, and `set -e` does not abort when the failing command is the
left side of an `&&` list. Only last-in-block occurrences can fail a step, so that is the
thing to grep for.

## A grep that matches nothing is not evidence: the shell's `grep` is ugrep with `-I`

`grep` in this environment is a **shell function** wrapping Claude Code's bundled ugrep with
`-G --ignore-files --hidden -I …`. The `-I` is "skip binary files", and ugrep calls a file
binary as soon as it contains a NUL byte.

**All three** of `packages/domain-reference/tools/`'s generators hold literal NUL bytes, written
directly into template strings as a sort separator — `generate-glossary.ts` and
`generate-catalog.ts`. So every `grep` of either TypeScript file returns **nothing, with exit 0**
— not an error, not a warning, just silence that is indistinguishable from "no match". `file`
reports them as `data`; `sed`, `node` and `tsc` all read them perfectly.

**No count is given here on purpose**, because the last one went stale: this entry used to say
"four literal NUL bytes" in `generate-glossary.ts` alone and that it had been fixed at the source.
Measured 2026-10-03, neither half held — the file still has NULs, `generate-catalog.ts` has one and
was never named, and `tests/conformance/documents.test.ts` had one that nobody had recorded. Name
the files and re-measure; do not trust a number in prose:
`python3 -c "import pathlib,sys; [print(p) for p in pathlib.Path('packages/domain-reference').rglob('*.ts') if p.read_bytes().count(b'\\0')]"`

This is the concrete cause of the class of failure the domain-reference plan warns about —
"two of my own tamper attempts silently matched nothing, which looks exactly like a working
gate". A tamper check, a guard script, or a `grep -q` gate over such a file is a **permanent
false green**.

- **When a negative grep result is load-bearing** — proving a string is absent, confirming a
  tamper landed, gating on a pattern — use **`/usr/bin/grep -a`** (`-a` forces text mode) and
  not the wrapper.
- `/usr/bin/grep` without `-a` is only half a fix: it prints `binary file matches` and
  suppresses the matching lines.
- **The escaping was partial.** This bullet used to say the NULs had been fixed at the source in
  `generate-glossary.ts` (escaped, with the runtime string and the generated glossary
  byte-identical). Whatever landed, the file still holds NULs today — so treat "fixed" claims about
  NULs as needing the re-measure above, not as settled.
- No CI job greps either generator, so this is local-tooling only — worth checking if one ever does.
- **`tests/conformance/documents.test.ts` no longer has one.** Its NUL was the `phrase ?? '\0'`
  never-matching sentinel inside the [SD §4.7.3] disclosure assertion; the cleanup round's A2
  rewrote that assertion to handle `undefined` explicitly, so plain `grep` works on that file
  again. Any file can still acquire a NUL the same way.

## A generator that emits `*emphasis*` breaks its own prettier fixed point

`packages/domain-reference/tools/generate-glossary.ts` writes markdown, and the pre-commit hook
runs `prettier --write` over what it wrote. Prettier normalises markdown emphasis to `_x_`, so a
blurb containing `*and*` makes the generated file **not a fixed point**: the staleness gate compares
the generator's output against the committed file and passes, then the hook rewrites the committed
file, and the next run of the gate fails on a change nobody made.

- In any generated markdown, write `_x_`, never `*x*`. Same class of trap as
  `JSON.stringify(x, null, 2)` not being a fixed point because prettier collapses short arrays.
- The check is one command and it is worth running before every commit that touches a generator:
  `npx prettier --check docs/domain-reference packages/domain-reference`.
  It is clean over both trees with **no exception** as of the cleanup round's A1, which formatted
  `packages/domain-reference/alloy/run.mjs` — the file that had made the rounds since A7 write
  "prettier clean except…" in their verification notes.

### And `_x_` plus "no markdown tables" is still not enough — two more ways it breaks

`generate-context-map.ts` (2026-10-05) emits no table and uses no `*emphasis*` of its own, and it
still failed `prettier --check` twice. Both causes are the same shape: **markdown the generator did
not author, pasted in from source text it read.**

- **A citation whose own text wraps.** A docstring may wrap a citation across a line break —
  `[A1\n * §Cross-area]` — and a reader that keeps the spelling verbatim hands the renderer a link
  label containing a newline. That splits its own bullet in two and prettier re-indents the orphan as
  a continuation. Collapse whitespace in anything you interpolate into a link label or a list item.
- **An emphasis run cut in half.** Taking "the rest of the line" out of a wrapped comment can take
  `**bold` and leave `bold**` behind. Prettier balances the stray `*` and rewrites the file the
  generator just wrote.

**And the obvious repair over-reaches.** Stripping `_` along with `*` turned `NOT_COMPLETED` into
`NOTCOMPLETED`. An intra-word underscore is **not** emphasis in markdown and never needed removing;
strip `*` and backticks, keep `_`.

## A gate on a generated file must read the generator, not the file on disk

`context-map.test.ts` (2026-10-05) shipped two gates holding the context map's refusal to publish a
DDD integration-pattern label. Both read the **committed** `.md` with `readFileSync`. Tampering the
**generator** to leak `shared kernel` into a row and running the suite fired only the staleness check:
the substantive gate read a file the tamper had not touched, and passed.

- A staleness gate plus a content gate that both read the committed file is **one** gate wearing two
  names. The content gate has to call `generate…()`.
- This is the third shape of the same defect in this package — A6 found a gate that passes a
  half-tamper, A7 reproduced it, the cleanup round fixed it. The tell is always the same: **tamper the
  thing the gate is nominally about and check that gate fires, not just its neighbour.**
- What a gate over generated prose genuinely cannot hold is the **wording**. Spell the sentence once as
  an exported constant, have the gate read that constant, and say in the test that rewording is
  deliberate and fires only staleness — no gate in that package reads prose for sense.

## The owed ledger was blind to an owed _vocabulary_ for the model's whole life

`generate-glossary.ts`'s owed ledger read two spellings out of the AST — the `owed(name, owedTo)`
constructor and the `Owed<Name, Owner>` type — and **not** `OwedCode<'x'>`, which is a brand rather
than an object. So `catalog/index.json` and the glossary both reported 21 owed values and **zero owed
vocabularies**, while four closed enums (`reasonCode`, `roleClass`, `unitOfMeasure`,
`identityScheme`) had no members at all. The gap is the exact failure the ledger exists to prevent:
"a reference model that cannot say **how much** is undecided invites a reader to assume the answer is
'not much'".

It surfaced only because landing A4 was _supposed_ to make the inventory shrink and did not. Fixed
with `owedVocabulariesFromCode`, a glossary section and an `owed.vocabularies` field.

**The general lesson:** when a change is supposed to move a generated count, check the count. A
ledger that reads the AST reads the spellings someone thought of, and a new construct is invisible to
it rather than an error.

## JSON Schema cannot carry a per-code obligation — publish it as data

`Reason.remedy` and `Reason.attribution.party` are optional on the record, and A4's vocabulary makes
them **required for specific codes** (`PARTY_ABSENT` must carry a remedy; every `PARTY`-scope code
must name a party). No JSON Schema keyword expresses "required when `code` is one of these", short of
splitting the union into a branch per obligation — which changes the published shape.

So the obligations are published as **data**, in `catalog/index.json`'s `reasons` block, with a note
saying the schema is more permissive than the vocabulary. If a document claims a consumer can read
something from a generated artifact, **open the artifact and check** — `A4 §0` made that claim before
anything emitted it, which is a disclosure defect in the document that introduces the disclosure
rule.

## A count written in prose must be **gated or deleted** — the ungated copies rot

`catalog/index.json`'s generated owed note read _"the authority rows, 19 of 31 of which are owed"_
beside a generated `counts.authorityRows` of **14**. Two more copies of the same numbers were stale
in `published-event-catalog.md` §2.4 and `docs/domain-reference/README.md`, plus a fourth in
`A4-execution-events.md` §7, and `src/outcomes.ts` said "Twenty-three members" of a 24-member enum.

**The interesting part is which copy did _not_ rot.** `published-event-catalog.md` §5 carries the
same five counts and stayed correct across two releases, because
`tests/conformance/catalog.test.ts` parses them out of that section and compares them with
`collectOwedInventory()`.

So the rule is not "write the number once" — a gated copy earns its place, and prose that says
"14 of 31" is more useful to a reader than prose that says "see `counts.authorityRows`". The rule is
**gate it or delete it**, and the same trap bit a tamper test that asserted
`/exactly the 23 members of REASON_CODES/` as a literal where the loader derives it from
`REASON_CODES.length`.

## The test suite knows things the prose does not — read it before writing about a record

A1's first draft said the model "already has the fields" for a cancellation's requestor: the actor on
`assertedBy`, the requestor on `reasons[].attribution`. `[SD §2.3]` invariant 2 **forbids**
`reasons[]` at `outcome = COMPLETED`, so on a cancellation that succeeded — the ordinary case — the
field does not exist. `tests/scenarios/cancelled-after-packing-before-loading.test.ts` had already
asserted exactly that, as a block literally titled `FINDING:`, months earlier.

Nothing in the prose layer would have caught it, because the two sections that collide
(`[SD §4.7.2e]` item 2 and `[SD §2.3]` invariant 2) are thousands of lines apart and neither is
wrong on its own. **Before writing a claim about what a record can carry, grep
`packages/domain-reference/tests/` for the type and read what is already asserted about it.**

## `new-worktree.sh` derives the Postgres port from the slug, and slugs collide

The port is `5433 + (sum of the slug's character ordinals) % 60`. `area-a1` hashes to **5433**, which
the long-lived `domain-reference` worktree already holds, so provisioning fails **after** creating
the git worktree and branch — leaving partial state that `scripts/rm-worktree.sh <slug>` cleans up.
Pick a different slug rather than tearing down another workstream's container; agents are barred from
removing worktrees they did not create.

## An `Exact<>` gate that IS assigned can still be a tautology (A2, PR #724)

`packages/domain-reference/src/primitives.ts` exports
`Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never`, used to make a
hand-written table fail to compile when the vocabulary it is keyed on gains or loses a member.

**A5 (PR #723) found the first trap:** `export type X = Exact<A, B>` on its own is a **comment** — an
alias evaluating to `never` reports nothing. The convention is `const _x: X = true` on the next line,
and that assignment is the whole gate.

**A2 found the next one: the assignment does not always repair it.** An
`Exact<keyof typeof TABLE, MEMBERS>` where `TABLE` is declared as a **mapped type** over `MEMBERS` —

```ts
const TABLE: { readonly [M in Members]: Verdict } = { ... }
export type TableIsTotal = Exact<keyof typeof TABLE, Members> // can NEVER be `never`
const _t: TableIsTotal = true // ...so this is `1 === 1`
```

— **can never fail**, because `keyof` a mapped type **is** its own key set by construction. Assigned
or not, it asserts nothing.

The mapped type was already the gate, and tampering proves it bites both ways:

| Tamper                                        | `tsc`                                                      |
| --------------------------------------------- | ---------------------------------------------------------- |
| A new enum member with no row in the table    | `TS2741: Property '…' is missing in type`                  |
| A row for a member the enum no longer carries | `TS2353: Object literal may only specify known properties` |

**Rule:** an `Exact` earns its place only between two things declared **independently** — a
hand-written `as const` table versus the vocabulary it mirrors, as at `src/catalog.ts:51`,
`src/data.ts:281`, `src/assertions.ts:209` and `src/rules/authority.ts:1019`. Between a mapped type
and its own key set there is nothing to drift, and a decorative assertion beside a gate that already
bites is **worse than nothing**: it tells the next reader the coverage is checked twice.

**Both halves of this were found only by tampering.** A passing build proves neither. Tamper every
new compile-time gate and watch it fail before leaving it green.

**[A8 §9 item 3] (2026-10-09) found the third trap, and it is the one that bites when the thing being
refused is a FIELD rather than a vocabulary member.** `Exact<>` over an **object shape** does not
refuse an added **optional** property:

```ts
interface AssertedBy {
  readonly party: PartyId
  readonly role: RoleName
}
export type ShapeIsExact = Exact<AssertedBy, { readonly party: PartyId; readonly role: RoleName }>
const _s: ShapeIsExact = true // still compiles after adding `partyClass?: 'person' | 'organisation'`
```

Both assignability directions survive: the wider type is assignable to the narrower (extra
properties are fine between object types), and the narrower is assignable to the wider because the
new member is **optional**. `exactOptionalPropertyTypes` does not help — it constrains the value a
present optional may take, not whether the key exists. The tamper passed, and only running it said
so.

**The fix is to gate the key set, and to keep the shape comparison beside it:**

```ts
export type GrainIsNotOnTheEnvelope = Exact<keyof AssertedBy, 'party' | 'role'>   // catches additions
export type IsExactlyAPartyAndARole = Exact<AssertedBy, { … }>                     // catches widening `party` off its brand
```

`keyof` **does** see optional keys, so the first fires on `partyClass?`; the second is what fires
when `party: PartyId` becomes `party: string`, which the first cannot see. Two gates, each with its
own tamper run. Live at `packages/domain-reference/src/rules/authority.ts`
(`AsserterGrainIsNotOnTheEnvelope`, `AsserterIsExactlyAPartyAndARole`).

**And the companion edge usually needs a different file.** A refusal of a **field** cannot see a new
**enum member** — adding `'person'` to `AGGREGATE_KINDS` leaves `AssertedBy` untouched — so that half
lives in a `tests/conformance/*-refuses.ts` file as `@ts-expect-error` directives that go unused
(`TS2578`) the day the member lands. `packages/domain-reference/tests/conformance/party-grain-refuses.ts`
is the worked example.

## …and the other half: gate a recorded gap only when the gap has an edge the types can see

The entry above says when an `Exact` is worthless. A6 (`docs/domain-reference/analysis/A6-documents-evidence.md` §9)
supplies the positive case and the boundary, because the model now carries three constants that record
a gap and only **one** of them should be a gate:

| Constant                                    | Held by                                   | Why                                                                                            |
| ------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `CONDITION_BY_OMISSION_IS_NOT_EXPRESSIBLE`  | `Exact<CaptureMethod, …the seven names…>` | Its claim is **false the moment `CAPTURE_METHODS` gains a member** — an edge `tsc` can see     |
| `DOCUMENT_STATE_IS_NOT_COMPUTABLE`          | a plain `= true`                          | False only when a fact class is **minted**, which already touches three files and a test table |
| `SHIPMENT_BOUNDARY_STAGE_IS_NOT_COMPUTABLE` | a plain `= true`                          | Same                                                                                           |

**Rule:** gate it when the gap has an edge the types can see, and **say why in the docstring when it
does not**. Do not copy the `= true` pattern reflexively — ask first whether the claim has an edge.

## A refusal is not held by asserting the refused thing is absent from a list you wrote

A6's first draft "held" its central refusal (the published `EvidenceRef` union must not gain an
`inboundMessage` branch) with two vitest assertions that **could not fail**:

```ts
const kinds: readonly string[] = ['document', 'assertion']
expect(kinds).not.toContain('inboundMessage') // reads EvidenceRef not at all
expect(handWrittenFixture.evidence).toBeUndefined() // reads a fixture the test wrote
```

Both passed for the same reason the tautological `Exact` above passed: nothing independent was
compared. The fix is the house pattern — a `tests/conformance/*-refuses.ts` file whose
`@ts-expect-error` directives go **unused** (`TS2578`) when the illegal state becomes legal. Widening
the union reports both directives unused and the package stops compiling.

**And one mechanical trap inside that fix.** `@ts-expect-error` suppresses errors on **one** line, and
an inline union literal with a wrong discriminant reports on a **different property** than the one you
expect — an `EvidenceRef` literal with `kind: 'inboundMessage'` reports on its `ref`, not its `kind`.
A directive written above the literal therefore sits above the wrong line. **Name the value first and
annotate the assignment**, so the one error lands on the one line the directive covers:

```ts
const asIngestSpellsIt = { kind: 'inboundMessage', ref: inboundMessageRef('x') } as const
// @ts-expect-error — not a branch of the published union
const refused: EvidenceRef = asIngestSpellsIt
```

## A global oldest-first outbox drain + an infinite "park" = one tenant starves the rest

**Symptom (prod 2026-09-24):** a tenant's RingCentral messages sat `PENDING` with `attempts = 0` for
50+ minutes while the forwarder ran green every 5 minutes, logging `sent: 0, parked: 100`.

**Cause:** `listPendingForwards` took the 100 globally oldest-due outbox rows. 1,467 rows belonged to
a tenant with no `mssqlConnectionString` (captured by a since-deleted RingCentral connection). Each
run parked all 100 for +5 min without spending an attempt — correct for an outage, but they never
leave the queue, so they cycled forever and every other tenant waited a full ~75-min cycle.

**Fix (`fix/ringcentral-forward-skip-unconfigured`):** filter unconfigured tenants out at the query,
cap the drain per tenant, and stop calling a tenant's executor once it is unreachable within a run.
**General rule:** any outbox whose "retry later" state never exhausts needs per-tenant fairness —
a green cron with `sent: 0` is the tell.

## A rate limit that stamps the outbox row is a silent drop

**Symptom (prod 2026-10-28):** six inbound texts arrived in one sync. `nw_pulse_reply` ran for five.
The sixth `sms.received` event showed `dispatched_at` set, with no execution and no alert.

**Cause:** the trigger dispatcher treated `CONCURRENCY_LIMIT` (5 tenant-runner runs active) like a
failed start: skip the run, stamp the event. That made the cap a hard limit on events per tick, not a
delay. Any burst over 5 lost its tail.

**Fix (`fix/trigger-concurrency-defer`):** the cap now returns `CAPPED` and the event stays
undispatched (`CONCURRENCY_DEFERRED`). The park must not reintroduce the starvation above, so it
uses both guards from that entry:

- **Query-level exclusion.** `findTenantsAtRunnerConcurrencyCap` returns the tenants at the cap,
  and the query leaves out their events younger than 24 h.
- **A bound.** An event still capped after 24 h is stamped as dropped (`CONCURRENCY_DROPPED`,
  error log). The bound sits under the 72 h purge of `messages.body`. The event's own payload copy
  is safe while parked, because the purge only touches dispatched events.

Query exclusion alone wasn't enough. A tenant one run _under_ the cap isn't excluded, so its 100
oldest parked events filled the batch, one fired, and every other tenant waited that tick. The
dispatcher also tripped the `pegasus-domain-event-dispatch-backlog` alarm. So a full pass that newly
parks a tenant re-queries without it, up to 3 passes per tick. An in-tick set also keeps a burst to
one rejected start. **General rule:** for each outbox skip
reason, ask "is this _failed_ or _not yet_?" A stamp is only right for _failed_.

## The concurrency cap is only correct with ONE trigger dispatcher

`startWorkflowExecution` checks the 5-run TENANT_RUNNER cap by **counting** QUEUED/RUNNING runs,
then inserts. Nothing reserves the slot, so two dispatchers running at once can each count 4,
each start one, and leave the tenant at 6. While the dispatcher ran only on the 1-minute
EventBridge rule this never came up. Once capture and finished runs started **kicking** it
asynchronously (`lib/trigger-dispatch-kick.ts`), overlap became normal.

The fix is `reservedConcurrentExecutions: 1` on `DispatchWorkflowTriggersFunction` (`api-stack.ts`).
A kick that lands mid-tick is throttled, and Lambda's async retry redelivers it moments later.
Its `EventInvokeConfig` (`retryAttempts: 0`, `maxEventAge: 60 s`) drops a kick that waited a whole
minute: the next scheduled tick does the same work. **Don't remove the reservation** without
first making the cap check atomic, for example with a reservation row or an advisory lock taken
around the count and insert. The manual `POST /workflows/:id/run` path still has the old small
race, which is unchanged.

Also: **await** a fire-and-forget invoke on Lambda. An un-awaited promise is frozen when the handler
returns, so the `InvokeCommand` may never be sent. Bound it with a timeout instead (the kick helper
races a 2 s timer and aborts the SDK call).

## RingCentral FSync silently caps at 250 records

**Symptom (prod 2026-09-25):** a tenant connected with a 90-day backfill window; exactly 250 messages
arrived in the first minute and nothing older, although RingCentral held 5,100 SMS for the window.

**Cause:** `GET …/message-sync?syncType=FSync&dateFrom=…` returns at most 250 records, newest first,
with `syncInfo.olderRecordsExist: true`. There is no page parameter; the next call must be ISync. The
original capture treated the FSync page as the whole backfill.

**Fix (`fix/ringcentral-backfill-pagination`):** keep FSync for the sync token, then page
`…/message-store` (`perPage=1000`, `dateTo` = oldest FSync record) with resumable progress on the
cursor. **General rule:** check every RingCentral "full" response for a truncation flag
(`olderRecordsExist`, `navigation.nextPage`) before trusting its size.

## An `Owed<>` marker's `owedTo` is a published schema `const`, not a comment

**Symptom (domain-reference A7, 2026-09-28):** correcting `chargeValue`'s owner from `A11` to
`A7 / A12` — a one-word fix to a piece of the model's own bookkeeping, in a value the model
explicitly does not publish — turned out to be a **wire change**, and moved `CATALOG_VERSION`
`0.5.0` → `0.6.0`. The round's actual decisions moved nothing.

**Cause:** `tools/generate-catalog.ts` renders `Owed<Name, Owner>` with **both** type parameters as
`const` subschemas, on the captured _and_ the queried face. So a producer emitting the old `owedTo`
string is rejected by the new schema. The reasoning had gone the other way first — an owed marker's
owner _feels_ internal, and the two preceding rounds (A2, A6) had both shipped with empty schema
diffs — and only `git diff` over `catalog/*.schema.json` said otherwise.

**General rules, both from `[catalog §5]`:**

- **Read the emitted `$defs` before classifying any change.** "A compatibility classification argued
  from which fields feel published is a classification waiting to be wrong." This is now the third
  time it has changed an answer, after `keySideRole` at A8 and the two non-bumps at A2 and A6.
- **The published schema and the data table differ in _both_ directions.** A6 found a narrower
  `context` list in `data/canonical-subjects.json` that reaches no consumer; A7 found a docstring-ish
  string that reaches every consumer. Neither direction is the default.

Classified `repointedOwedOwner` at `[catalog §2.3]` — additive, because `owedTo` carries no domain
content and sits inside a branch the wire already marks undecided. Two gaps recorded there and not
closed: `[catalog §2.3]` has **no rule for a breaking change while pre-1.0**, and **every future
owner-correction will cost a bump** for the same reason this one did.

## npm overrides: two mechanics that look identical to success until they aren't

Both found on 2026-09-29 while clearing the dependency-alert backlog. The repo's `//overrides`
notes already carried half of each rule; this records the other half.

### 1. Deleting a lockfile key PRUNES the package — it does not re-resolve it

The gotcha the override notes repeat most often is "editing `overrides` alone does nothing — npm
caches the old resolution, so delete the `*/node_modules/<pkg>` keys from `package-lock.json`
first." That is **only true when the goal is collapsing duplicate nested copies** (the `hono`,
`prisma`, `@prisma/client` entries — there, deletion forces npm to re-hoist).

When the goal is **raising one copy's version floor**, deletion does the opposite. Deleting
`node_modules/protobufjs` and `node_modules/qs`, then `npm install`, printed
`added 7 packages, removed 27 packages` and left `npm ls protobufjs` reporting `(empty)` — npm
took the missing key as "this package is not needed" and pruned it, breaking `@grpc/proto-loader`
and `typed-rest-client` outright. The `fast-uri` note already says this ("deleting the lock key
just prunes the package entirely"); it just wasn't stated as the general rule.

**Rule:** raising a floor → `npm update <pkg> --package-lock-only`, then `npm install`.
Collapsing duplicate copies → delete the keys. Either way, confirm with `npm ls <pkg>` that the
version actually moved, and finish with a real `npm ci` (exit 0), which is what CI runs — an
`install` can succeed against a lockfile `ci` rejects.

### 2. A nested override matches a DIRECT child only, not a subtree

`"@react-navigation/core": { "nanoid": ">=3.3.17 <4" }` works because `nanoid` is a direct
dependency of `@react-navigation/core`. Copying that shape for a different package silently did
nothing: `"@react-navigation/core": { "decode-uri-component": ">=0.5.0" }` resolved
`decode-uri-component@0.2.2` unchanged, because the real path is
`@react-navigation/core > query-string@7.1.3 > decode-uri-component` — a **grandchild**. npm's
nested form names a dependency _path_, so a grandchild needs the intermediate spelled out:
`{"@react-navigation/core": {"query-string": {"decode-uri-component": "..."}}}`.

**Rule:** before parent-scoping an override, run `npm ls <pkg> --all` and scope to the package
that _directly_ declares it. A no-op override is indistinguishable from a working one except by
`npm ls`.

### 3. "The fix version exists" is not the same as "the fix is installable"

Three of the alerts in that backlog had a published patch that could not be used, each for a
reason only visible by reading the consumer:

- **decode-uri-component 0.5.0** is ESM-only (`"type": "module"`, one `export default`), but both
  vulnerable copies sit under the CJS `query-string@7.1.3`, which does
  `const decodeComponent = require('decode-uri-component')`. Under Node 24 that `require()`
  returns `{__esModule, default}` and the call site dies with `decodeComponent is not a function`.
  Same shape as the nanoid-4 trap the `nanoid` override note documents.
- **image-size 2.0.3** dropped file-path input from its main entry (it moved to an async
  `fromFile`), but `metro@0.83.7` passes a path string at `src/Assets.js:177`. It throws
  `TypeError: The "list" argument must be an instance of ... ArrayBufferView`.
- **uuid 11.1.1** is a fix for a bug in `v3`/`v5`/`v6` _when a `buf` argument is passed_. Both
  vulnerable consumers (`exceljs`, `xcode`) call only `v4()` with no arguments, so the patch would
  cost three-to-four forced majors to fix a path neither one executes.

**Rule:** a two-minute probe settles this where an hour of reasoning does not — `npm i <pkg>@<fix>`
in a scratch dir and call it the way the consumer does. Record the finding in `audit-ci.jsonc`
with the call site (`file:line`) so the next reader does not re-derive it.

## `optional-auth.test.ts` times out under a parallel `turbo test` — flake, not a failure

**Symptom (2026-09-29):** `@pegasus/api#test` fails only under a full-tree
`turbo run typecheck test` (which is what the `.husky/pre-push` hook runs across 16 packages),
with exactly one failure:

```
FAIL src/__tests__/optional-auth.test.ts > SKIP_AUTH mode >
     bypasses auth and returns 200 on /api/v1 routes when SKIP_AUTH=true
Error: Test timed out in 15000ms.
```

Same tree passed twice and failed twice, so it is load-sensitive, not a regression.
`turbo test --filter=@pegasus/api` alone passes every time.

**Cause:** the suite is fully mocked — `../db`, `../lib/prisma` and `jose` are all `vi.mock`ed, so
there is no I/O to be slow. What is slow is `await import('../app')`: the file calls
`vi.resetModules()` in `beforeEach` because SKIP_AUTH is read at module-evaluation time, so each
test re-imports and re-transforms the **entire** API module graph. The failing test is the
**first** of the three; the other two then run in ~1s each off the warm transform cache. Under a
full-tree run every workspace's vitest workers are competing for the same cores, and that first
cold import crosses the 15s default `testTimeout`.

**What to do:** re-running is legitimate here (a diagnosed flake, not a red pipeline). The real
fix is a per-test timeout on that first case — `it('…', async () => {…}, 30_000)` — since the cost
it pays is transform time that the other two do not. Note `testTimeout` covers test **bodies**
only; if this ever moves into a hook it needs `hookTimeout` instead (see #701).

**Fixed (2026-10-03, cloud identity I1):** the app's module graph grew (JWKS + company
settings), and the flake spread to every file that cold-imports the app (`health`, `openapi`,
`optional-auth`, `server`): 5 failures, then 2, on consecutive pre-push runs. Each of those files
now sets `vi.setConfig({ testTimeout: 60_000 })` at module scope. Any new test file that does
`await import('../app')` (or imports `../server`) needs the same line.

## `tenant-picker.test.tsx` TENANT-03 times out in CI only — and ejects PRs from the merge queue

**Symptom (2026-09-29):** `@pegasus/mobile#test` fails in CI with

```
FAIL __tests__/app/(auth)/tenant-picker.test.tsx (29.3 s)
  ● TenantPickerScreen › calls selectTenant … when a company is tapped (TENANT-03)
    thrown: "Exceeded timeout of 15000 ms for a test."
```

Hit 3 of 4 runs on one PR, including a `merge_group` run — which means it does not merely fail a
PR check, it **ejects the PR from the merge queue** (`removed_from_merge_queue` by
`github-merge-queue[bot]`). **Diagnosing a queue ejection starts in the wrong place by default:**
the failing run is not among the PR's own checks. Find it with `gh run list --event merge_group`
and look for the `gh-readonly-queue/main/pr-<N>-<base>` branch.

**Does not reproduce locally.** The full suite passes 3/3 in ~1s per run
(`cd apps/mobile && npx jest --forceExit`), so a fix cannot be verified off-runner.

**Diagnosis:** the test is fully mocked — no network, no storage. It hangs inside

```tsx
await act(async () => {
  fireEvent.press(getByText('Acme Moving Co'))
})
```

`fireEvent.press` is synchronous and RNTL already wraps it in `act`; the outer **async** `act`
then drives React's async work loop, which competes with `VirtualizedList`'s real ~50ms
`_updateCellsToRender` batching timers. The run log carries the matching "An update to
VirtualizedList inside a test was not wrapped in act(…)" warning with a stack ending at
`Timeout._onTimeout`. On a saturated 2-core runner each drain cycle waits on a real timer and the
loop outlives jest's 15s default.

**Likely fix, UNVERIFIED:** drop the outer async `act` and use the documented RNTL idiom —
`fireEvent.press(...)` then `await waitFor(() => expect(mockSelectTenant).toHaveBeenCalledWith(…))`.
`waitFor` polls with a bounded timeout instead of draining VirtualizedList's timer loop. **Three**
tests share the pattern — lines 59, 70 and 90 of a 6-test file, counted 2026-10-05; an earlier
version of this entry and of the plan both said "four", which was wrong. Recorded rather than
applied, because it cannot be reproduced locally — it needs its own PR and several real CI runs to
confirm.

**Update 2026-10-03 — the leaked timer was real, and it was in a DIFFERENT FILE.** A later run
added "A worker process has failed to exit gracefully and has been force exited … Active timers
can also cause this", and the natural reading was that TENANT-03 itself leaked. It does not.
`jest --detectOpenHandles` (no `--forceExit`) reported exactly **one** open handle in the whole
22-suite mobile run, reproducibly, and it was
`src/components/__tests__/Dashboard.snapshot.test.tsx` — a `shows loading state initially` test
whose mock resolved through a real `setTimeout(…, 1000)` while the test asserted synchronously
and returned, leaving the timer pending and its worker unable to exit. `tenant-picker.test.tsx`
on its own is clean: 6/6, no handles. Fixed by mocking with a promise that never settles, which
is all a loading-state assertion needs.

Two lessons worth more than the fix:

- **A force-exit warning names the worker, not the test you suspect.** The only way to attribute
  it is `--detectOpenHandles` across the whole suite; `npm run test:handles` in `apps/mobile` now
  does exactly that, since the `test` script's `--forceExit` will keep hiding the next one.
- **The leak and the TENANT-03 timeout are still separate claims.** Removing the handle removes
  the force-exit warning; it is NOT proof the timeout goes away. #775's `testTimeout: 45000` is
  what addresses the timeout, and the `waitFor` rewrite above is still unapplied and still
  unverified. Do not retire it on the strength of this.

**Note the CI `Test` job runs `turbo run test` with no `--affected` and no filter**, so the mobile
suite runs on every code PR and in every merge-queue group. This flake is reachable from a change
that touches nothing in `apps/mobile` — a dependency-only PR hit it.

## `delete arr[i]` inside an RTK reducer writes `undefined`, it does not leave a hole

Immer's array `deleteProperty` trap is `set(prop, undefined)`. So `delete draft.list[i]` produces
an explicit `undefined` element, which `.map` visits (it only skips real holes). The driver-planning
`addActivity` reducer did this to `extraActivities`, so reopening the "+" menu after adding one
activity threw `Cannot read properties of undefined (reading 'activityType')` and dropped the whole
planning page into the root ErrorBoundary. Latent since the April port; surfaced once
`reportClientError` (2026-09-17) made client crashes visible (NWI trip 16992, 2026-09-29).
Use `splice`. The old reducer test _asserted_ the `undefined` slot, so it guarded the bug.

**Finding client crashes:** the ErrorBoundary POSTs to `/api/v1/client-errors`; search the prod
`pegasus-prod-api-ApiLogGroup*` for `"client.error"`. Each event includes the message, stack and page URL.

---

## `vitest` is green while `tsc` is red, and a brand-new test file is where it bites

**Discovered:** A9 round, `packages/domain-reference` (PR #746).

`vitest run` transpiles and does **not** typecheck. A new conformance test file shipped green with
six `strictNullChecks` errors in it — `match[2]` and `registry.split(...)[1]` are `string |
undefined` under `noUncheckedIndexedAccess`, and every one of them happened to be non-null at
runtime, so the suite passed.

**Rule: run `npm run typecheck` after _every_ test edit, not once at the end of the round.** The
window where the two disagree is exactly the window where you believe the new gate works.

Related, same package: the pre-commit hook runs `eslint --fix` + `prettier --write`, so **verify
after the hook, not before**.

---

## The domain-reference drift guard reads `` `type: X` `` in prose as a record-type claim

**Discovered:** A9 round (PR #746).

`packages/domain-reference/tests/conformance/documents.test.ts` scans every `.md` under
`analysis/` and flags, in both directions, any **unqualified** `type` followed by `=` or `:` and an
identifier inside a code span — that is the documents' own type-naming form, and the guard exists so
a document cannot name a record type the vocabulary does not have.

It has a false positive that is easy to hit and easy to misread as a broken test: prose quoting
**someone else's** schema. Writing that an OpenAPI field is `` `type: string` `` makes the guard
report `string` as "a record type named by a document and absent from the vocabulary".

**Fix: reword rather than widen the guard.** "a bare string with `x-nullable: true`" says the same
thing and keeps the guard narrow. Qualifying the span (`Foo.type: string`) also works — "unqualified"
is load-bearing in the guard's rule, which is how `Location.type = warehouse` stays out of it.

---

## A company-site-only deploy failed to bundle the Cognito Lambdas

CDK synthesizes the **whole app** on every deploy and esbuild-bundles every `NodejsFunction` in it,
even when `TARGET` names only `CompanySiteStack`. `@pegasus/domain` resolves through
`main: ./dist/index.js`, so its `dist/` must exist. `_deploy.yml`'s Turbo build added
`--filter=@pegasus/api^...` only when `deploy-api` was true. A company-web-only push (#761,
run 37026172891, 2026-10-02) selected no filters, skipped the build, and failed in "CDK deploy"
with `Could not resolve "@pegasus/domain"` from `apps/api/src/cognito/pre-token.ts`.
The api deps are now built on every deploy. Before #761 no deploy had been company-web-only, so
nothing had exercised that path. The site still went live because the next deploy (#710) ran
`--all`.

**Second half, #1093 (run 51456017589, 2026-12-23):** the next company-web-only push got past the
bundle, then failed the staging E2E gate with `API_URL missing`. `cdk deploy <subset>` writes outputs
only for the named stacks and their dependencies, and nothing in that subset reached ApiStack. It is
now in `envExtraStacks.staging`, and `deploy-manifest.test.ts` checks every component on its own
against the stacks the gate reads.

## A RingCentral MMS is `type: 'SMS'` — filtering on type never excludes it

**Symptom (prod 2026-09-25):** picture messages reached on-prem as their caption only; the image was
silently gone — no error, no skip log. 30 of 5,100 messages in 90 days (all inbound).

**Cause:** RingCentral files MMS under `messageType=SMS`. The text is in `subject` (and repeated as
a `Text` part); each file is an `attachments[]` part with `type: 'MmsAttachment'`. The normalizer
read only `subject`. **General rule:** when a vendor record has a parts/attachments array, decide
explicitly what happens to every part type — "we only handle SMS" is not a filter the API enforces.

## Under `SKIP_AUTH`, a `vnd_` key is a human — the local e2e cannot test M2M identity

`dualAuthMiddleware` checks `SKIP_AUTH === 'true'` **before** it looks at the bearer, so the
local Playwright API (which runs with `SKIP_AUTH=true`) turns every caller, a seeded `vnd_`
key included, into the synthetic `tenant_admin` with `apiClient` unset. The request
succeeds, so a spec that depends on M2M identity (the usage meter, `apiClient`-scoped logic,
workflow attribution) fails quietly: the close returns 200 and no usage row appears. Prove
M2M behavior in an `apps/api` integration test that drives the real `m2mV1` router with
`SKIP_AUTH` unset, `AUTHZ_OFFLINE=true` and a real DB
(`src/__tests__/usage-meter.integration.test.ts` is the template).

## Outbound integration handlers answer 200 when the PARTNER failed

`deliver-to-external` and `call-external` return HTTP 200 with `data.delivered` /
`data.ok` carrying the partner's `response.ok`. Anything that judges success by `c.res.status`
(a meter, a metric, a retry policy) must read those fields instead. Also, `call-external`
GETs run **live under `run --dry-run`** (only mutations are captured client-side), so a GET
reaching the API is not proof of a real run.

## `node ../../node_modules/.bin/<tool>` requires the ROOT to own the tool

The repo invokes its dev tools by path — `node ../../node_modules/.bin/prisma`,
`.../playwright`, `.../vite`, `node node_modules/.bin/turbo` — about forty call sites across
`.github/workflows/`, `apps/e2e/global-setup.ts` and `apps/e2e/playwright.config.ts`. The
`node` prefix is deliberate: a restored `node_modules` cache loses the exec bit on `.bin`
shims, which is why `.github/actions/setup/action.yml` re-`chmod +x`es them.

The unwritten precondition is that the tool actually lands in the **root** `node_modules`.
That is not automatic for a package only workspaces declare — it is a hoisting outcome, and
hoisting changes under you:

- **prisma** (2026-07): two workspaces declared the same range, npm installed a private copy
  in each instead of hoisting, and nothing linked `.bin/prisma`. Remedy: pin one version so
  it hoists — see the `prisma` entry in `//overrides`.
- **tsx** (#762, 2026-10-02): four workspaces (api, e2e, infra, vpn-agent) declared one range
  and it hoisted by luck for months. Then a group bump nested **vite 8.3.1** under admin-web
  and tenant-web while root stayed on 8.3.0, and arborist filled the root `tsx` slot with
  vite 8.3.0's **optional peer** (`optional: true, peer: true`) instead. npm does not install
  an optional peer nothing depends on, so `node_modules/.bin/tsx` was never linked and E2E
  died on `Cannot find module '<root>/node_modules/.bin/tsx'` — identically on #759 and #762,
  not a flake. Remedy: a real root dependency edge (`tsx` in root `devDependencies`), which
  root already needed anyway for `npm run create-admin-user`.

- **sharp** (#762 again, 2026-10-04 — the same evening, a second consumer). `packages/infra`'s
  DocumentsStack lists `sharp` under CDK `bundling.nodeModules`, and `NodejsFunction` implements
  that by writing a temp package.json, copying the project's **root** lockfile beside it, and
  running `npm ci` — which only resolves packages the lockfile holds at the root. sharp had
  hoisted by luck too; once the bump moved apps/api and apps/mobile to `^0.35.5`, root
  `@emnapi/runtime@1.11.0` could not satisfy sharp 0.35.5's `1.11.3`, so npm nested a copy under
  each workspace and left no root entry. **Staging Deploy failed on
  `npm ci … Missing: sharp@0.35.5 from lock file` while every PR check was green**, because
  bundling runs only at deploy time. Remedy: a root `devDependencies` edge on sharp, which also
  lifts root `@emnapi/runtime` to 1.11.3. **A plain `npm install --package-lock-only` does NOT
  re-hoist it** — only the root edge does; that was checked both ways.

Rule: **if a root script, a `.bin`-by-path call site, or a CDK `bundling.nodeModules` list needs
a package, declare that package in the root `package.json`.** Verified in isolation — a root
`devDependencies` entry always yields `node_modules/.bin/<tool>` and a root lockfile entry; a
package reachable only as an _optional_ peer is not installed at all, so it yields nothing. Keep
the root range equal to the workspaces' or arborist nests theirs beside it (root `^4.23.13`
against workspaces at `^4.23.15` gave one root copy **plus four nested ones** — the bin link is
restored, but it is four wasted copies).

**The `nodeModules` case now has a PR-time gate**, because the tsx case taught the rule and the
sharp case proved nothing was enforcing it:
`packages/infra/lib/stacks/__tests__/cdk-node-modules-root-resolvable.test.ts` scans every
`nodeModules: [...]` in `packages/infra/lib` and asserts each package has a root
`node_modules/<pkg>` lockfile entry. It is static (no synth, milliseconds), it fails red against
the actual #762 lockfile, and it asserts its own scanner still finds the known call sites — a
guard whose regex quietly stops matching would otherwise pass by checking nothing. The other
three entries today (`@napi-rs/canvas`, `@cedar-policy/cedar-wasm`, `expo-server-sdk`) are
root-resolvable **by luck, not by declaration**, so they are the next instances of this bug; the
gate is what will catch them.

## A `grep -v node_modules` filter deletes every hit you were looking for

Hunting the `.bin`-by-path call sites above, `grep -rn 'node_modules/\.bin' … | grep -v
node_modules` returned a short, reassuring list — and it had silently dropped **every**
match, because the matched lines all contain `node_modules` by construction. The pipeline was
filtering out exactly its own signal. It hid `apps/e2e/global-setup.ts` and ~30 workflow lines,
and a narrower `grep -v '/node_modules/'` hid the `../../node_modules/.bin/prisma` call too.
Use `git grep` when you want tracked files only — it needs no exclusion filter and cannot
develop this fault. Same class as "a CI poll filter that matches nothing is a false green":
when a filter's job is to remove noise, confirm it did not remove the subject.

## `Extract<keyof typeof module, 'Name'>` cannot see a type-only export

The house pattern for holding an absence at compile time is `CustodyIsNotAFactClass`:

```ts
type XIsNotAY = Extract<RecordType, 'custody'> extends never ? true : never
const _x: XIsNotAY = true
```

That one is sound, and the reason is easy to miss: `RecordType` is derived from `RECORD_TYPES`, a
**runtime array**. The same shape written over a module is a **permanent false green**:

```ts
import * as model from '../../src/index'
// Looks like it refuses three primitives. Refuses nothing.
type Unadopted =
  Extract<keyof typeof model, 'LocalDate' | 'LocalDateRange' | 'ZonedInstant'> extends never
    ? true
    : never
```

`keyof typeof module` enumerates the module's **value** namespace. A `export type Foo = …` or
`export interface Foo` lives in the type namespace and is not `keyof`-able, so the `Extract` is
always `never` and the assertion always passes. Found 2026-10-05 in
`packages/domain-reference/tests/conformance/time-value-shape-refuses.ts`, by tampering: adding
`export type LocalDateRange = { from: string; to: string }` to `src/primitives.ts` and watching
`tsc` stay silent.

**The absence of a TYPE needs a reader, not a type.** The fix is a test that reads `src/` as text and
asserts no file matches `export (type|interface) <Name>\b` —
`packages/domain-reference/tests/conformance/time-value-shape.test.ts` is the worked example, and it
does fail when tampered the same way. A **value** absence (an array member, an enum member) is still
fine at the type level.

## A prose gate whose scope includes prose about its own finding closes on that prose

A conformance test that reads a markdown document for a declaration must be scoped to the thing that
**declares**, not to the section or paragraph that contains it. Twice on 2026-10-05, in
`packages/domain-reference/tests/conformance/documents.test.ts`:

- A gate for "every prose alias the code carries, `[SD §4.7]` declares" was drafted over the whole of
  §4.7 and **passed** — because note 5's own new paragraph _about_ the one undeclared alias names it.
  Fixed by reading only the `_(…)_` parentheticals in §4.7.1's table's first column.
- A gate for "note 4 quotes every `boundBy` member" was drafted over note 4's paragraph and
  **passed** — because the sentence explaining the gate names the two members the list was missing.
  Fixed by regexing the slash-separated enumeration after `A8 §4.3's:` and nothing else.

This is the cleanup round's lesson one level out: scoping a gate is **half** the fix, and the half
that matters is scoping it to the declaring surface. The corollary is uncomfortable and worth
stating: **a document may have to describe a finding without spelling the token**, so that the
document does not become evidence against its own gate. Say that it is doing so, and why, where it
does it.

## A generic `NOT_FOUND` code cannot be a skip signal

`apps/api/src/app.ts` `app.notFound` answers every unmatched route with `404 {code:
'NOT_FOUND'}`. A handler that also uses `NOT_FOUND` for a _business_ outcome ("this tenant has
no SMS channel") produces a response a client can't tell apart from a misroute, a stale
deploy, or a route that was never mounted. An Automation that skipped on it would turn a real
outage into a quiet COMPLETED. `/sms/send` now returns `SMS_NOT_CONNECTED` for this case, and
the SDK raises `SmsChannelNotConnected` only on that code. When a client is meant to _act on_
an error, give it a specific code. Generic codes are for failures nobody should handle.

## `turbo` ≥ 2.11 writes itself into `AGENTS.md` when it detects an agent

Noticed 2026-10-04 when `AGENTS.md` turned up modified in a worktree nobody had touched — and
again two commits later, after it had been reverted. `turbo` 2.11.5 (arrived with the #762 bump
from 2.10.12) maintains a managed block in the **repo-root `AGENTS.md`**:

```
<!-- BEGIN:turborepo-agent-rules -->
# This is NOT the Turborepo you know
… resolve the `turbo` package from this file's directory or relevant workspace …
<!-- END:turborepo-agent-rules -->
```

**The trigger is an env-var check, not a heuristic.** Strings in the platform binary
(`node_modules/@turbo/linux-64/bin/turbo`) give the list: `CLAUDECODE`, `CLAUDE_CODE`,
`CURSOR_TRACE_ID`, `AUGMENT_AGENT`, `OPENCODE_CLIENT`, `REPL_ID`, `AI_AGENT`, plus a `/opt/.devin`
path probe. **Claude Code sets `CLAUDECODE=1`**, so every agent session that ran any repo-scoped
`turbo` command (`turbo run test` included) found `AGENTS.md` dirty through no action of its own.
A human running `turbo` in a plain shell never sees it.

Measured in a throwaway repo on turbo 2.11.5, with a control:

| config / env                              | `AGENTS.md`                    |
| ----------------------------------------- | ------------------------------ |
| no agent env vars                         | not created                    |
| `CLAUDECODE=1`                            | **created**, one managed block |
| `CLAUDECODE=1` + `"agentGuidance": false` | not created                    |

Why it matters beyond noise: it is a **tracked, team-wide instructions file going dirty by
itself**, so a `git add -A` commits it silently — which happened once in this repo and had to be
amended out. Deleting the block does not stick either; turbo re-adds it on the next qualifying
command. Only the config key stops it, and it does **not** remove an already-committed block.

**Resolved by `"agentGuidance": false` in the root `turbo.json`.** The advice in the block was
legitimate, so it is kept in our own words in `AGENTS.md` ("Turborepo: check the installed
version's own docs") rather than surrendering the file — the bundled `docs/` and `schema.json`
inside the installed package really are the right source, and `turbo docs "<query>"` searches the
version-matched set.

Two smaller traps found doing this:

- **`turbo.json` rejects `//<name>` comment keys** — `Found an unknown key '//agentGuidance'`,
  which fails the whole parse. It accepts a bare `//` key and wants it **first**. That is _not_
  the `//<name>` convention `package.json` uses (npm ignores unknown keys; turbo validates them).
- **A turbo.json parse failure also produces no `AGENTS.md`**, so "no block appeared" is not
  evidence the opt-out works. The first version of this experiment proved nothing for that exact
  reason; it needed a same-config control with the key removed. Same family as the
  "a filter that matches nothing is a false green" entries above.

Finally, the version you think is installed may not be: the primary checkout had
`node_modules/turbo` at **2.9.18 (dated Jul 22)** while the lockfile said **2.11.5**, because it
had not been reinstalled since the bump. Fresh worktrees got 2.11.5 and the behavior; the primary
checkout did not. Check `node -p "require('turbo/package.json').version"` before concluding turbo
does or does not do something.

## Temporal Cloud Ops: async mutations, a token shown once, and no VPC

Found building the 3b.1 provisioner (`apps/api/src/lib/temporal-cloud-ops.ts`,
`lib/temporal-provisioner.ts`), 2026-10-05.

- **Every mutation is asynchronous.** Each one returns an `async_operation` that
  you poll (`GET /cloud/operations/{id}`, honouring `check_duration`). There is a
  cap of **10 concurrent async operations per account**, and staging and prod
  share the account. Don't fan out.
- **`async_operation_id` is Temporal's idempotency key — unique per
  OPERATION, not per step.** Retrying a step that ended `STATE_FAILED` with the
  same id replays the failure, and reusing an id for a _different_ operation
  is a **409** ("async_operation_id … was already used by a different
  operation"). The provisioner first used one id per step per run, so the
  second key delete in a run failed (Step 9, 2026-10-13: deprovision deleted
  the current key, then 409'd on the previous one). Its ids are now a per-run
  nonce plus a per-run counter, and the test fake rejects reuse. It makes each
  step idempotent by
  **checking Cloud state first** (`getNamespace`, `findServiceAccountByName`,
  and the key ids on the row).
- **An API key's `token` is returned once**, in the `POST /cloud/api-keys`
  response. Store it (KMS-encrypted) before any other call that can fail. A key
  whose token was lost can't be recovered, and the provisioner can't find it
  either (next bullet): mint a new one and leave the orphan to the namespace
  delete. Nobody holds its token.
- **The provisioner can't LIST a tenant account's keys.**
  `GET /cloud/api-keys?owner_id=<tenant SA>` returns **403** "only global
  admins or namespace admins may list API keys for other users", even for a
  scoped account on a namespace the provisioner created and long after it was
  created (Step 9 run 1, 2026-10-13: it failed every provision at the key
  step). Create, **get by id** and **delete by id** all work (verified live).
  Deleting the namespace **cascades** to its scoped account and that
  account's keys (both read 404 afterwards). So track keys by the ids the
  create calls return; `listApiKeys` was removed. The Stage B guardrail probe
  missed this because its cleanup ignored the listing's status, and its
  "gone" checks counted 403 as gone. Fixed, but the lesson generalises:
  **a cleanup that deletes "whatever the list returned" passes silently on a
  refused list.**
- **A Lambda killed by its timeout runs no `catch`.** A status-only guard
  (`PROVISIONING`) would wedge the row forever. `TenantTemporalNamespace` has a
  `leaseExpiresAt` instead, and the provisioner's async invoke has
  `retryAttempts: 0` (the lease would make Lambda's retries skip anyway).
- **A new key's permissions land per API, not all at once.** In the 3b
  guardrail probe (2026-10-12, run 1), a fresh namespace-scoped key passed
  DescribeNamespace while DescribeWorkflowExecution and PollWorkflowTaskQueue
  were still PERMISSION_DENIED. "DescribeNamespace works" is not "ready":
  `lib/temporal-namespace-readiness.ts` also checks DescribeWorkflowExecution
  (NOT_FOUND counts as authorized) and a short-deadline poll. Any probe's
  control must reach 6/6 before its refusals mean anything.
- **`tcld apikey create --si <service account>` returns `apiKeyId`, not `id`.**
  It's a `CreateServiceAccountAPIKeyResponse`; a user key's response has `id`.
- **Cloud refuses an API key that expires in under 24 h**
  (`400 expiry must be after <now+24h>`), so a throwaway test key lives a day.
- **A service-account key can mint a key for its own service account** (and
  delete it), and `GET /cloud/api-keys` with it lists **only** that account's
  keys, each with `spec.ownerId` and `spec.expiryTime` (verified 2026-10-12).
  That's what lets the provisioner rotate itself and find its own account id.
  The REST bodies come back lowerCamel (`apiKeys`, `nextPageToken`); the
  client's `field()` reads both cases. `tcld apikey list` shows **no owner**,
  but `tcld apikey get -i <id>` has `.owner.ownerId`.
- **The platform key is baked in at deploy time.** CloudFormation resolves
  `pegasus/<env>/temporal-cloud`'s `apiKey` into a plaintext env var on the API,
  reconcile and dispatcher Lambdas, and ECS injects it at task start. A
  `PutSecretValue` alone changes nothing until a redeploy and new tasks. The
  provisioner's own key is different: it's read on every invocation, so a
  write takes effect on the next run.
- **The provisioner must not be in the WireGuard VPC.** 3a's DNS Firewall makes
  `saas-api.tmprl.cloud` NXDOMAIN there. API-stack Lambdas aren't VPC-attached,
  and an infra test pins that.
- **The HTML API docs are JS-rendered** (`saas-api.tmprl.cloud/docs/httpapi.html`
  fetches as an empty shell). The source of truth is `temporalio/api-cloud`:
  `cloudservice/v1/service.proto` for the HTTP bindings and
  `request_response.proto` for the bodies. Pin `temporal-cloud-api-version` to
  its `VERSION` file (`v0.23.0` at the time). Note that `GetServiceAccounts`
  returns its repeated field as `service_account` (singular).
- **The `_deploy.yml` secret pre-flight greps every `arn:aws:secretsmanager:`
  literal in `packages/infra/bin/app.ts`, comments included**, and fails the
  deploy on a NotFound. Never write an example ARN in a comment there, and add
  an ARN only once its secret exists.

## Tenant namespace routing (3b.2): five traps found building it

Found in `feat/tenant-temporal-routing`, 2026-10-15. All are pinned by tests.

- **`READY` was the provisioner's word for "has a live key".** Rotation
  (`findDueForRotation`), the expiry gauge (`earliestReadyKeyExpiry`), the
  retire-previous-key and discard-pending-key sweeps, and the admin rotate route
  all filtered on `status: 'READY'`. Adding `ACTIVE` without widening them would
  have silently stopped rotating exactly the keys in use. They now share
  `KEY_HOLDING_STATUSES`; a new status must be added there deliberately.
- **`ListTasks { startedBy: tenantId }` is family-blind.** `startedBy` is the
  36-char tenant id, so it can't carry the task-definition family. Without the
  `DescribeTasks` family filter in `ensureTenantRunner`, a legacy runner idling
  out after a cutover reports ALREADY_RUNNING and blocks the scoped launch for
  up to its 10-minute idle window.
- **Orphaned QUEUED rows never close.** The start path deliberately leaves the
  row of a raced `REJECT_DUPLICATE` start QUEUED forever, and the reconciler
  only looks at RUNNING rows. A drain that counts every QUEUED row could wedge
  for good, so `countOpenTenantRunnerExecutions` ignores QUEUED rows older than
  30 minutes, and curated (STDLIB) rows, which are never refused.
- **A trigger can hit `TENANT_MIGRATING` mid-tick** (the tenant flipped after
  the event query ran). Stamping that event would lose it, so the dispatcher
  leaves the whole event undispatched; the deterministic-id pre-check absorbs
  the triggers that already fired.
- **`advanceNamespaceMigrations` is cross-tenant**, and vitest runs files in
  parallel against one database: a cutover test would flip another suite's
  DRAINING rows. Tests pass `{ tenantIds }`; production passes nothing.

## A nested `playwright` shadows the runner — never `npx playwright` in `apps/e2e`

A dependency of `apps/e2e` that brings its own `playwright` gets it installed at
`apps/e2e/node_modules/playwright`, so **anything resolving the binary from that directory gets
that copy as the runner** while the specs still `import from '@playwright/test'` at the root's
stable version. `@playwright/mcp` and its **prerelease** `playwright` were the instance that bit
us — see the resolution at the end of this entry — but the hazard belongs to the directory, not to
that package. The mismatch does not announce itself as a version problem:

```
Error: Playwright Test did not expect test.describe() to be called here.
Error: test.skip() can only be called inside test, describe block or fixture
Error: No tests found
```

Root `node_modules/.bin/playwright` is linked from `@playwright/test` **itself**, so runner and
library can never disagree there. **Always invoke it as
`node ../../node_modules/.bin/playwright`** — the same convention as every other tool in this repo
(see the `.bin`-by-path entry above). Bare `playwright` in an `apps/e2e` npm script hits the shadow
too, because npm puts that workspace's `.bin` first on `PATH`.

Broke the **staging E2E gate** on 2026-10-04 after #762 bumped the prerelease to
1.64.0-alpha (fixed in **#784**). Note which invocations survived and why: the PR-level E2E job
uses the `.bin` path and stayed green; only the one step that used `npx` failed. `install:browsers`
was shadowed as well — worse than a failure there, since it would fetch a Chromium build for a
version nothing runs. Reproduced off-runner in one command each:

```
cd apps/e2e && E2E_TARGET=remote E2E_API_BASE_URL=https://example.invalid \
  npx playwright test --list                          # 21 error lines, "No tests found", 0 tests
  node ../../node_modules/.bin/playwright test --list  # 10 tests in 4 files
```

**How close it came to being invisible:** a 0-test run that exited 0 would have read as a pass and
auto-promoted to the prod deploy job. The gate's `E2E_MIN_EXECUTED_TESTS` skip-guard is the only
thing standing between that and a bad release — here Playwright exited 1 first, so the guard was
not needed. Do not remove that floor.

The repo already knew this for **imports** —
`apps/mobile/store-assets/scripts/capture-screens.mjs` has long carried a comment explaining why it
takes `chromium` from `@playwright/test` rather than bare `playwright` — and had simply never
applied the same rule to the **commands**. Rules written for one call-site shape do not transfer
themselves.

**Resolved in #819 — the dependency is gone.** `.claude/settings.json` launches the MCP server as
`npx @playwright/mcp@latest`, so declaring it in `apps/e2e/package.json` bought nothing and its only
observable effect was this shadowing; every bump re-dragged a prerelease runner into the tree.
Dropping it is a 48-line lockfile deletion with no behaviour change, and the proof is positional
rather than a passing suite: `apps/e2e/node_modules/.bin/` **no longer exists at all**, and
`cd apps/e2e && npx --no-install playwright --version` now prints `1.63.0` instead of the alpha.

**But keep invoking it by path anyway.** That is what makes the next such dependency a non-event,
and the next one will arrive without announcing itself — `@playwright/mcp` was a devDependency
nobody thought of as a `playwright` provider either. Note also what the lockfile shows after the
removal: there is **no root `node_modules/playwright`**. The runner comes from
`node_modules/@playwright/test/node_modules/playwright` via the root `.bin` link, so
`require('playwright/...')` does not resolve from `apps/e2e` and is not supposed to.

## Watching a fresh PR's CI: three ways `gh` reports "nothing" when something is wrong

**Symptom (2026-10-06, #804).** Seconds after pushing the branch and running `gh pr create`:

```
$ gh pr checks 804 --watch
no checks reported on the 'chore/dr-roleclass' branch     # exits 0

$ gh run list --branch chore/dr-roleclass --limit 10 --json ...
[]
```

Both false. Three distinct causes, and **the first guess was wrong** — these were traced, not inferred.

**1. The runs did not exist yet, and `--watch` exits 0 on that.** For roughly the first 30–60s after
`gh pr create`, no workflow run has been created and `gh pr view --json statusCheckRollup` is `[]`.
`--watch` does not wait for checks to _appear_; it returns immediately and **exits 0**. A pipeline that
reads that as "CI passed" will merge a PR nothing has run against. Thirty seconds later the same
commands showed `CI | pull_request | queued`.

**2. `gh run list --branch main` is reliably STALE — reproducibly, not as a one-off.** On 2026-10-06 it
returned runs from **2026-09-23** while the repo-wide `gh run list` showed that day's runs carrying
`headBranch: main`. Re-checked minutes later: same stale answer. Cause not established; what is
established is that the result is not usable. **This is the dangerous shape — not empty, plausibly
_short_, so nothing looks wrong.** It is how you would conclude "no deploy run exists for my merge
commit".

**3. `headBranch` for a CodeQL run IS `refs/pull/<N>/head`.** This is the narrower real hazard and it is
specific to the `dynamic` event: `pull_request`-event runs (`CI`, `Dependency Review`,
`Dependabot Auto-Merge`) do carry the branch name, so `--branch <feature>` finds those — but it misses
the PR's CodeQL run, which is a required context. On `main`, CodeQL's `headBranch` is `main` as usual.

**How to work:**

- **List without `--branch` and filter on `headSha` yourself.** Get the SHA from `git rev-parse HEAD`
  (pre-merge) or `gh pr view <N> --json mergeCommit` (post-merge). Never pad a short hash to 40 chars.
- **An instant `--watch` is an alarm, not a pass.** Re-query after a beat; if a watcher finds nothing to
  watch, make it say so rather than fall through to the success branch.
- For the merge queue, query GraphQL — `repository.mergeQueue(branch:"main").entries` gives
  `position` / `state` / `pullRequest.number`. Note `mergeStateStatus: CLEAN` with
  `autoMergeRequest: null` is the **normal** shape for a queued PR, not a failed enqueue.
- Same class as "a `grep -v node_modules` filter deletes every hit you were looking for" above, and as
  the `skipping` ambiguity: **when a filter's job is to narrow, confirm it did not narrow away the
  subject.**

## Two `WebFetch` reads that agree with each other are not a source — parse the bytes

**Symptom (2026-10-06, #804).** A decision rested on what one public page (X12 element 98 on
stedi.com) does and does not contain. I fetched it with `WebFetch` twice, with different prompts. The
two answers **agreed with each other and were wrong on both numbers that mattered**: they reported
**829** code values and said the page carries **no** per-code definitions.

```bash
curl -sL -o el98.html https://www.stedi.com/edi/x12-004010/element/98
# ~15 lines of re.findall over the <tr><td> rows:
#   1312 code values, 161 of them carrying a definition sentence
```

**Why it reads as corroboration and isn't.** `WebFetch` answers via a small fast model. Two runs over
one page share the model and nearly the prompt, so they fail the same way — agreement measures
consistency, not accuracy, and the second answer adds no information while feeling like a check.

**The asymmetry that matters: a summarizer's negative is much weaker than a grep.** #804's whole
decision rested on _absences_ — no class axis, no non-party member, no household-goods role in 1312
codes. "I did not see one" from a summarizer is not evidence of absence. Its positive claims were
wrong too: five of the codes eventually quoted in the capture (`B2`, `8F`, `X2`, `R1`, `QD`) carry
exactly the definition sentences it said did not exist.

**How to work:**

- Use `WebFetch` to **orient** — is the page there, roughly what shape. Do not quote a figure, a code,
  or an absence from it.
- When a number or a negative is load-bearing: `curl -sL` into the scratchpad, parse it, and **retain
  the bytes**. For corpus material that means `docs/domain-reference/sources/<id>/local/` (gitignored)
  with sha256 + URL in `registry.yaml`, so it is re-obtainable without being redistributed — which is
  the half `src:uncefact-mmt-rdm` lacked.
- **Record the method beside the figure.** The capture notes in #804 carry a "How it was read" section
  saying the summarizers were wrong and what replaced them; that section is why the numbers in it can
  be trusted.
- Do not run a second fetch to check a first one. Run a parse.

## A red `Dependabot Updates` run is usually Dependabot declining, not Dependabot broken

**Symptom (2026-10-05 → 10-07).** `Dependabot Updates` showed only failures for two days, each
annotated "Dependabot encountered an error performing the update". That, plus a critical advisory
with no Dependabot PR, was read as "the dependency safety net is down" and written into the CI resume
plan as its highest-consequence item. It was not down.

**Reading the log.** `gh run view <id> --log` and `--log-failed` print **zero lines** for a Dependabot
service run. The job log is reachable directly:

```bash
job=$(gh api repos/DolasDev/pegasus/actions/runs/<run-id>/jobs --jq '.jobs[0].id')
gh api repos/DolasDev/pegasus/actions/jobs/$job/logs | grep -a -A8 -E 'Errors|conflicting dependenc'
```

Logs expire; an old one returns an XML `BlobNotFound` with HTTP 404.

**What the errors meant.** Each red run was a **security** job (title `… for <pkg>`) for one alert it
could not satisfy — `security_update_not_possible` (a parent's range blocks the fix: `mermaid requires
katex@^0.16.47`; or the copy is bundled in another package) or `NoChangeError` (npm would not
re-resolve). Version-update runs were green throughout. A red security run is the expected outcome
for every alert this repo allowlists in `audit-ci.jsonc`; it repeats on each push to `main` while the
alert stays open.

**Why the critical advisory had no PR.** GitHub had not raised an alert yet. Advisory → alert lag
measured over 30 alerts: **median ~24h**, sometimes weeks. `audit-ci` uses npm's advisory endpoint and
saw it the same afternoon. **Dependabot is not an early warning for a same-day advisory, ever** —
the local `audit-ci` run before enqueuing is.

**How to apply:** before calling Dependabot broken, read one failed job's log and check whether any
**version-update** run failed. If only `for <pkg>` security runs are red, the cause is the advisory,
not the service — triage the alert (fix, or dismiss with a reason).

### Addendum 2026-10-23: a TRANSITIVE-only vulnerable package can never be fixed by these jobs

The entry above says a red security run means "triage the alert". This is _which_ triage, and why it
is always manual here. Dependabot's security job definition on this repo reads
`"allowed-updates":[{"dependency-type":"direct","update-type":"all"}]` with
`"update-subdependencies":false` — and `.github/dependabot.yml` has **no `allow:` key at all**, so
that is GitHub's default for security updates, not a local choice. Consequence: if the vulnerable
copy is not reachable from a _direct_ manifest edge, the job cannot fix it, and it fails in one of
two shapes seen the same day on #883:

- **`security_update_not_possible`** — the package is exact-pinned by an ancestor. `@vitest/mocker`
  was pinned by `vitest@4.1.11`, which was itself held by `@vitest/coverage-v8@4.1.11`'s **exact
  peer** `vitest@4.1.11`. A two-level chain; neither link can move alone. The log's
  `conflicting-dependencies` pointed `@vitest/mocker` at **itself** with `top_level_ancestors: []`,
  so the log names the symptom and not the cause — do not expect it to name the ancestor.
- **`NoChangeError: No files were updated!`** — there is no direct edge at all. The vulnerable `hono`
  was the **root** copy, which existed only to satisfy the hoisted `@hono/*` peers; the one direct
  edge (`apps/api`, `^4.13.13`) was already patched in its own nested copy. The job found nothing to
  edit and crashed.

**Two things that follow, both of which cost time on 2026-10-22:**

1. **An override that PERMITS the patched version cannot be the blocker.** Check that before
   suspecting your own `overrides` block your own security fixes — it is one `semver.satisfies`
   call. `hono`'s `>=4.13.3 <5` already allowed the patched 4.13.11+, and `vite`'s `>=8.3.3 <9`
   already satisfied `@vitest/mocker@4.1.12`'s peer `^6||^7||^8`. Both were exonerated by arithmetic
   before any install ran. A whole re-diagnosis was built on the opposite assumption and was wrong.
2. **A range that permits a fix is not a floor that pulls it.** `vitest` was declared `^4.1.11` in
   14 manifests, which already allows 4.1.12, which is exactly why `npm update vitest` reported
   "up to date" and changed nothing. Raising the declared floors is what moves the tree _and_ what
   makes it durable against the next `npm install`.

**And nothing in CI will escalate any of this.** The `audit-ci` gate is `"high": true`, all three npm
alerts were **medium**, and the fourth was **pip** (`certifi`), which the npm gate does not see. The
daily audit stayed green while four alerts sat open. They are visible only via
`gh api repos/DolasDev/pegasus/dependabot/alerts?state=open` — worth running by hand periodically,
because no job does it for you.

### Addendum 2026-11-03: `@dependabot recreate` does NOT fix an `npm ci` lockfile desync — and this repo already knew

Three Dependabot PRs were failing with four jobs each dying inside
`.github/actions/setup`. The install log gives the class away:

```
npm error code EUSAGE
`npm ci` can only install packages when your package.json and package-lock.json ... are in sync.
npm error Missing: aws-cdk@2.1147.0 from lock file
```

`@dependabot recreate` was fired at #884, #886 and #907 to clear it. **It did not
work, and the repo's own notes say so in as many words** — the lockfile-rejection
write-up has carried "**`@dependabot recreate` does NOT fix this class**" since #786,
because recreate re-runs the _same_ resolution and lands the _same_ lockfile. #886 and
#907 came back with the identical `Missing:` error on new heads. The lesson is not
about Dependabot; it is that a remembered **diagnosis** was reused while the
accompanying **prescription** went unread. Read both halves of a known finding.

The documented fix is to regenerate locally with the npm CI actually runs (plain `npm`
on Node 24, i.e. npm 11.x — **not** the declarative `packageManager` pin, which is a
false green) and push onto the Dependabot branch:

```
npm ci --dry-run                 # must FAIL first, reproducing CI
npm install --package-lock-only
npm ci --dry-run                 # must exit 0
```

Then check for nested `<workspace>/node_modules/<pkg>` entries that shadow a
workspace's own declared range — `--dry-run` cannot see that second defect.

**#884 is a separate, real failure, not this class.** Its recreate _did_ clear the
EUSAGE, and exposed:

```
npm error path .../apps/api
npm error command sh -c prisma generate
npm error sh: 1: prisma: not found
```

`apps/api`'s `postinstall` is a bare `prisma generate` that relies on PATH. A
7.10.0 → 7.10.1 **patch** forked the tree: the lockfile ends up with
`node_modules/prisma@7.10.0` (required by nothing) _plus_
`apps/api/node_modules/prisma@7.10.1`. That is the tree-reshuffle shape
`.github/dependabot.yml`'s own comments document for the prisma group (#383, #665).
It is **not** the `.bin`-by-path/root-ownership class of #762/#779 — that one is
_permission denied_, this one is _not found_. Different symptom, different cause;
resist filing it under the nearest familiar heading.

### Addendum 2026-11-03: a `@dependabot recreate` comment can be silently dropped

#886's first `@dependabot recreate` produced **no `Dependabot Updates` run at all**,
while the prisma, hono and cedar comments posted in the same batch all ran within
seconds. No error, no reply, no run — the PR head simply never moved. Re-issuing the
identical comment ~9 minutes later worked. So after commenting, verify a run actually
appeared rather than assuming the comment took:

```
gh run list --workflow "Dependabot Updates" --limit 10 \
  --json createdAt,status,conclusion,displayTitle
```

Related: a long-running recreate is **not** a zombie. `updatedAt` on an `in_progress`
run does not tick — it is written on completion — so a start timestamp that looks
hours old proves nothing. A 24-package group recreate legitimately takes 10–20
minutes, and posting a second `recreate` over a running one is the thing most likely
to actually confuse it.

### Addendum 2026-11-03: `gh run view --log` can return ZERO lines; the raw API still works

Reading a failed job with `gh run view --job <id> --log` (and `--log-failed`) returned
an **empty result, exit code 0** for several runs from 1–2 days earlier — not an
error, just nothing. Read as "no errors in the log", that is a false green of exactly
the kind `feedback_poll_filter_empty_output_false_green` warns about. The REST
endpoint served the same logs fine:

```
gh api repos/DolasDev/pegasus/actions/jobs/<job-id>/logs
```

Treat an empty log as a failed read, not a clean one, and retry via the API before
concluding anything about the job.

### Addendum 2026-11-04: #884 — an orphan duplicate makes npm install NEITHER copy, and the `prisma` hoisting pin finally stopped working

One Dependabot PR, **three** distinct failures stacked on top of each other, each only
visible after the previous one was fixed. Worth reading end to end before touching a
prisma lockfile again.

#### Failure 1 — the orphan duplicate: `npm ci` installs NEITHER prisma

Dependabot's lockfile carried two prisma entries:

```
node_modules/prisma            7.10.0   dev=true   <- required by NOTHING
apps/api/node_modules/prisma   7.10.1              <- the real one
```

Only `apps/api` declares prisma. With both entries present npm's reifier installs
**neither** — the prisma CLI tarball is never even fetched. From the failing run's
`~/.npm/_logs/*-debug-0.log`: every scoped `@prisma/*` 7.10.1 tarball is fetched, and

```
$ grep -E 'registry\.npmjs\.org/prisma/-/' <debug log>
NONE
```

so no `.bin/prisma` exists anywhere and `apps/api`'s `postinstall: prisma generate`
dies with `npm error code 127` / `sh: 1: prisma: not found`. All four fast CI jobs
fail inside `.github/actions/setup`.

**Every usual tell points the wrong way here:**

- `npm ci --dry-run` **exits 0** — the lockfile is internally consistent and the
  failure is in a lifecycle script, which `--dry-run` never runs. A passing dry-run is
  NOT evidence there is nothing to fix. (This is where the recipe for the EUSAGE
  desync class — #694/#799/#886/#907, "the dry-run must FAIL first" — does not apply.)
- `npm ci --ignore-scripts` **also exits 0**, silently omitting the package.
- The lockfile entry carries `bin: {"prisma": "build/index.js"}`, so reading the
  lockfile suggests the bin must exist. It does not.
- `@dependabot recreate` cannot fix it — same resolution, same result. Second
  independent confirmation of that rule after #886/#907.

#### Failure 2 — the `prisma` override pin stopped being able to hoist

`npm install --package-lock-only` drops the orphan, and then prisma lives ONLY at
`apps/api/node_modules/prisma`. Locally that looks perfect: full `npm ci` exit 0, bin
linked, client generated, `turbo run typecheck lint build` 32/32, `turbo run test`
16/16 with 4764 api tests green. CI still went red:

```
Error: Cannot find module '/home/runner/work/pegasus/pegasus/node_modules/.bin/prisma'
```

because **nine call sites** run `node ../../node_modules/.bin/prisma <cmd>` from
`apps/api` — three steps in `ci.yml`, four in `_deploy.yml` (including the migrate
job that only runs after merge), plus `apps/e2e/global-setup.ts`. None of them is a
turbo task, which is exactly why a fully green local `turbo run ...` proved nothing.
**A green `turbo run` is not a green CI**; the prisma steps are workflow steps that
sit outside turbo entirely.

The root `//overrides` entry for prisma used to guarantee the root copy: one range
across apps/api + apps/e2e made them dedupe and hoist. At 7.10.1 that stops working,
because the conflict moves INSIDE prisma's own subtree —
`prisma > @prisma/dev@0.24.17` wants `@prisma/get-platform@7.2.0` while
`prisma > @prisma/engines@7.10.1` wants `@prisma/get-platform@7.10.1`. npm hoists
`@prisma/dev` and pushes the whole prisma subtree down into `apps/api/node_modules`.
No range can fix that, so the remedy moved to a root `devDependencies` edge — the
`tsx`/`sharp` shape from #762/#779, root-resolvable by DECLARATION rather than luck.

Two gotchas while doing that:

- npm refuses an override for a package the root also declares directly:
  `npm error EOVERRIDE Override for prisma@^7.10.1 conflicts with direct dependency`.
  The `"."` key has to come out of the override when the edge goes in. The nested
  `mysql2` key stays — that one is a security floor.
- `@prisma/client` needs the SAME treatment, for a different reason. `prisma generate`
  runs from `apps/api` and writes the client next to whichever `@prisma/client`
  resolves from there; `apps/e2e/global-setup.ts` imports `@prisma/client` from
  `apps/e2e`. A private copy per workspace means apps/e2e gets an UNGENERATED client,
  and **nothing in `turbo run test` notices because e2e is a separate task.**

#### Failure 3 — an uncapped override floated a transitive MAJOR

`npm install --package-lock-only` re-resolves everything, not just prisma. The root
override `"effect": ">=3.20.0"` had no ceiling, so effect went 3.22.1 → **4.1.2**, and
every prisma command died with:

```
Failed to load config file "<repo>/apps/api" as a TypeScript/JavaScript module.
Error: TypeError: Cannot read properties of undefined (reading 'right')
```

`@prisma/config` pins effect at an EXACT `3.20.0`; the override is what lifts it off
that pin, and uncapped it lifts it straight over a major rewrite. Note the error names
neither effect nor the override — in CI it surfaces only as a red
`postinstall: prisma generate`. Fixed by `">=3.20.0 <4"`, the same `<9` ceiling shape
the `vite` entry already uses. **Audit every unbounded `>=` override before a
regeneration**: a bare floor is a licence for the next `npm install` to take a major.

#### The recipe that actually worked

```
# with the npm CI uses — read it off the failing job's banner:
#   node: v24.16.0 / npm: 11.13.0.  The packageManager: npm@10.8.2 pin is enforced by nothing.
npm install --package-lock-only
npm ci                        # FULL ci, exit 0 — a dry-run proves nothing in this class
cd apps/api && node ../../node_modules/.bin/prisma generate     # the literal CI step
cd apps/e2e && node -e "new (require('@prisma/client').PrismaClient)()"   # the literal e2e step
npx turbo run typecheck lint build && npx turbo run test
```

Integrity check on the lockfile: 11 keys removed, 3 added, 2367 -> 2356, and the
prisma family ends up at exactly `main`'s root shape one patch version up. Watch for
collateral: this regeneration also pruned root `fast-check`/`pure-rand` while effect
was briefly on 4.x (effect 3.x depends on fast-check; 4.x does not) — a removal that
looks like damage and is really a knock-on of the override drift above.

## NW's own database already runs a Weichert integration over the fields `update_order` writes

`update_order` (`PATCH /api/v1/pegii/orders/:id`, SDK 0.49.0) writes `Survey.SerivceStatus` →
`sales.whse_remarks5` and `Survey.APIShipmentStatus` → `sales.special2`. On **pegNW**, those two
columns are not idle: a database-resident Weichert integration owns them. It was found by reading
`sys.triggers` on prod (read-only, 2026-10-09) before the endpoint was written:

- **`TriggerSalesUpdate` derives both columns:**
  - On `del_actual`: `Delivered`/`Completed`, or `In Progress`/`In Process`/`In Storage`.
  - On `sit_in_actual`.
  - On `doc3`/`total_estimate`: `Submitted`.
  - On `shipment_status = 'C'`: `Cancelled`.
- **It sends them to Weichert.** It enqueues `weichert-milestone2` rows in
  `pegasus_broadcast_events`, copying both columns. Something on-prem drains that table: 1,108
  Weichert events in the 30 days to 2026-10-09, none left `NEW`.
- **Weichert's replies write them back:** `TriggerPegasusWeichertResponsesInsert`.

So a cloud write to those columns on NW is overwritten by the next date change, and it changes
what the **legacy** pipeline sends to Weichert next. The endpoint itself is safe: the only trigger
effect of a status-only UPDATE is one `dispatch_log` audit row per changed column, stamped
`labor_names = '1001'` (PEGASUS GENERATED) where that employee exists. pegQMM has no references to
either column, and pegQMM has no employee 1001.

**How to apply:** don't let a workflow declare `WriteOrder` to write these fields for NW (e.g.
un-stubbing `weichert-milestone-update`'s `write_statuses_to_pegii`) until a cutover plan retires
the in-DB pipeline. For any new writable field, or any new site, read that site's triggers first:
the movemanager plan `plans/completed/2d5714c9-order-status-write.md` has the queries and the
read-only executor recipe. Reliable (pegRVS) was unreachable on 2026-10-09 and is still unread.
Also, `Survey.ShipmentStatus` does not exist in the native order. Mappings that read it (Weichert's
`shipmentStatus`) have always resolved to `null`.

---

## An enumeration can have a home a `grep` for the member name will not find

**Discovered 2026-10-08**, minting the `party` aggregate kind (`packages/domain-reference`,
catalog `0.6.4`).

Adding one member to a closed `as const` enum in `src/` looked like a one-line change, and the
planning pass enumerated every place the enum's _ordinal_ was written down. It missed the place the
enum's _membership_ is written down a second time: **`data/canonical-subjects.json` carries
`families.anyAggregate.members` as a hand-written copy of `AGGREGATE_KINDS`**, and
`loadCanonicalSubjects` compares the two as a **set**.

A `grep` for the new member's name cannot find that file, because the member is not in it yet — that
is the whole failure mode. What found it was the suite:

```
DataDefect: canonical-subjects.families.members.anyAggregate.members:
  is [order, …, externallyPerformedLeg]
  where SUBJECT_FAMILIES.anyAggregate is [order, …, externallyPerformedLeg, party]
```

**Why that message mattered more than the failure.** It names the **set difference**, so the fix was
one read rather than a debugging session. It also took `vocabulary.test.ts` down at _file load_ and
failed eleven cases in `data-tables.test.ts` behind it — sixteen failures, one cause. A gate that
printed only "expected 14, got 15" would have cost an hour.

**How to apply:** before adding a member to any closed vocabulary in `packages/domain-reference/src`,
grep `packages/domain-reference/data/` for a sibling member's name, not the new one. If a data file
lists the members, it is a second home and the loader is comparing them. The same rule generalises
past this repo: **a hand-written copy of a closed set is invisible to a search for what is missing
from it** — search for what is already there.

---

## Replacing a count with a comparison: right fix, and verify the reason before writing it down

**Same round.** `data-tables.test.ts` asserted
`expect(admissibleSubjectKinds(table, 'identity')).toHaveLength(14)`. The new member made it 15 and
the gate went red — a count standing in for "the whole enum", which dates on contact. Replacing it
with `toEqual([...AGGREGATE_KINDS])` is correct and is the house rule (prefer a gate that enumerates
or compares over one that counts).

**What is worth recording is the claim that did not survive.** The write-up was about to say the
count _also_ "passes a half-tamper" — drop one member while adding another and 15 − 1 = 14, so the
length assertion would pass a silently broken family. Running the tamper refuted it: the data-table
loader's set comparison (above) throws **upstream of every assertion in that file**, so the
half-tamper never reaches the count at all. The count was never what held that claim.

**How to apply:** tamper first, then name the tamper's shape. "This gate would pass a half-tamper" is
a claim about _which_ gate holds a property, and in a suite with layered loaders the answer is often
a gate you were not looking at. Fix the dating count anyway — just do not credit it with catching
something.

## A closure gate that greps the item's name fires on its own fix — triage by TENSE

Closing an owed item means sweeping every site that cites it, and the obvious gate is
`grep "item N"` → expect nothing. It does not work, because **the fix itself cites the item**: a
closed entry should say which round closed it, and a round that deletes that citation to get its
gate green has thrown away the only breadcrumb back to the argument.

`[A8 §9 item 11]` hit this on the first run of its own gate. Four `owedTo` strings in
`packages/domain-reference/data/authority-table.json` cited the item; all four were rewritten to say
it was closed; the gate still failed, naming all four.

The working gate reads the **tense**, not the phrase. That file's own convention already encoded it
— every resolved-but-not-a-role designation opens `"Not owed — …"` — so the defect is "cites the
item **and** does not open with `Not owed`":

```ts
owedTo.includes('item 11') && !owedTo.startsWith('Not owed')
```

**How to apply:** when closing an owed item, find the project's existing marker for _settled_ and
gate on `cites-the-item AND NOT settled`. If there is no such marker, mint one before the sweep, not
during it. Related: the party round's lesson that sweeping the _phrase_ you rewrote is not sweeping
the _item_ you closed — these are the two halves of the same mistake, and this one is the half that
bites after you have done the sweep correctly.

## Prose listing a type's members rots, and it rots by being copied

`AuthoritativeHolder` in `packages/domain-reference/src/rules/authority.ts` has **nine** members. Its
own docstring described it as a union of four, naming `custodyHolder`, `legAuthoritativeAsserter`,
`keySideRole` and `awardedRole`. That four-name list had been copied into
`docs/domain-reference/analysis/A8-authority-skeleton.md` twice, into a completed plan record, and
into **all four** `owedTo` strings in `data/authority-table.json` — six live sites asserting a
four-member union against a nine-member type, and two of the omitted members (`schemeIssuer`,
`performingRole`) were load-bearing in the very argument the list was being used to make.

The same docstring also mis-grouped `performingRole` with `owedRole` as "members that record a gap
in the role vocabulary". The module already distinguished them and the distinction was the point:
`owedRole` carries an `Owed<>` payload because a _name_ is missing, while `performingRole` is bare
because _no name would do_. Reading the first as the second is what filed a relation as a vocabulary
debt for five releases.

**How to apply:** do not enumerate a type's members in prose that a reader might rely on. Where the
list has to exist, make it a gate — `Exact<T['kind'], 'a' | 'b' | …>` with its assignment beside it,
left side derived from the type and right side written by hand so it is not a tautology. Deleting the
prose list is usually better than extending it. And when a docstring _groups_ two members, check the
grouping against the values actually in use before trusting it.

## `src:nmfta-ebol` and `src:weichert-supplier-api` have no `captured/` either

The domain-reference evidence grade turns on whether a source has a `captured/` directory —
`docs/domain-reference/sources/<id>/captured/`. The previously recorded list of sources _without_ one
(`src:dp3-400ng`, `src:dtr-part-iv`, `src:dp3-tender-of-service`, `src:sirva-ade`) is incomplete.
Also secondary: **`src:nmfta-ebol`** and **`src:weichert-supplier-api`**.

`nmfta-ebol` is the one to watch, because `sources/registry.yaml` lists `files:` for it with sha256
hashes and `retrieved: 2026-09-17`, so it _reads_ as captured — but `local/` is not in the repo, and
its `analysis.md` cites line numbers (`:1308`) into bytes nothing here can re-read. A registry entry
with hashes is a record that bytes were once retrieved, **not** evidence they are available now.

And `src:stedi-x12-reference`'s `captured/` holds a single **notes** file, not the raw bytes — so
"has a `captured/` directory" and "the bytes are there to parse" are two different questions.

**How to apply:** `ls docs/domain-reference/sources/<id>/` before grading a citation, and when the
grade is load-bearing, grep the bytes. Two of this round's four witnesses turned out secondary, which
changed how a new member had to be disclosed in `[A8 §10]` — but the one primary witness was
verifiable in-bytes, and checking that is what let the member be minted at all rather than refused.

### SUPERSEDED 2026-10-11 by a declared field — and two things above are now known to be wrong

`registry.yaml` now carries **`retention:`**, declared per source and gated, with the schema and the
reasoning in its header block. Read that, not this. Two corrections, both of which this section's own
framing caused:

1. **"The evidence grade turns on whether a source has a `captured/` directory" conflates two
   axes.** `evidence_grade` is already a defined term in this corpus — rubric **S4**
   (`rubric.md:152`), the grade of **our reading**: `A` full spec read, `B` partial, `C` secondhand.
   It is recorded in each `analysis.md`'s front matter and has nothing to do with `captured/`. What
   `captured/` bears on is **retention** — the _reader's_ recourse. They are independent, and the
   pairing that manufactures false confidence is a high S4 on a poor retention:
   `src:dp3-tender-of-service` is `evidence_grade: A` **and** `analysis-only`, so the model read the
   whole document and nobody can open it. Four of the twelve sources the authority table cites are
   that shape.
2. **`src:dp3-400ng` is not secondary and not analysis-only.** It is `local-only`: its bytes are
   real and its own registry ref says where — _"PRIMARY CHECKOUT ONLY (gitignored); absent from this
   worktree"_. Grading the model's **most-cited source** (223 citations) as having no bytes is the
   `src:sirva-ade` error in reverse — that one was under-graded by reading "no `captured/` here" as
   "bytes not retained", and this one by reading "not in git" as "never existed".

**And `captured/` is a worse signal than this section says — it is wrong in _three_ directions, for
3 of the 9 directories that have one.** Measured 2026-10-11: two hold **our own notes** with the raw
page gitignored (`src:stedi-x12-reference` — already noted above — and `src:x12-212-trailer-manifest`,
which was **not**, and has the identical shape); and `src:atlas-world-group-api`'s holds a README
whose first line is `# Atlas reference-data captures — EMPTY` plus one file that says of itself _"NOT
a capture … Derived entirely from the committed OpenAPI documents"_, while its real bytes are 24
OpenAPI documents elsewhere **in this repo**. So the directory's existence proves nothing in either
direction, which is why the state is now **declared rather than inferred** and a conformance gate
holds the declaration to what the filesystem can actually prove.

**The lasting lesson, which is not about this field:** a per-**source** state is a floor, never a
guarantee. `src:dcsa` has 125 captured files and still lost a cited sub-spec, which is how five
citations came to rest on bytes that exist nowhere. **Grade the citation, not the source** — the
per-citation grain is owed and is not done.

## A Markdown file the pre-commit hook reformats will not match a scripted edit afterwards

Already recorded for prettier generally; the domain-reference instance is worth naming because its
analysis documents are both long and heavily scripted. Prettier rewrites `*x*` → `_x_` among others,
so an exact-match Python replace composed before a prettier run stops matching after it. In this
round the safe pattern was: address table rows by **anchor text** rather than line number, insert
with Python, then let the hook reformat — and never compose a second scripted edit against a file
state you have not re-read.

## `GITHUB_TOKEN` enqueues a PR the merge queue will never build

**The rule:** actions taken with `GITHUB_TOKEN` do not trigger workflows. Under a merge queue that
is not a nuisance, it is a **silent stall**: the enqueue succeeds, the entry appears at position 1,
and **no `merge_group` run is ever created**. The entry then holds the head of an `ALLGREEN` queue
until `check_response_timeout_minutes: 60` drops it — blocking every other stream for an hour, for
nothing.

Eight reproductions before the cause was pinned: #645, #656, #387, #657, #709, #710, #762, #799.
The two that were measured are the whole argument:

| PR   | bot-enqueued, no run for | after dequeue + non-`GITHUB_TOKEN` re-enqueue |
| ---- | ------------------------ | --------------------------------------------- |
| #762 | 18 min                   | **~28 s**                                     |
| #799 | 21 min                   | **~5 s**                                      |

#799 rules out the alternatives: `pr-798`'s group run had succeeded minutes earlier and Actions was
`operational`, so neither queue contention nor an outage explains it.

**Fix (#826): mint a GitHub App installation token.** An App installation token is _not_
`GITHUB_TOKEN` and does trigger workflows. `dependabot-auto-merge.yml`'s `enqueue` job now resolves
`steps.app-token.outputs.token || secrets.DEPENDABOT_AUTOMERGE_PAT || secrets.GITHUB_TOKEN`.

**Four things that are easy to get wrong here, in descending order of how silently they fail:**

1. **The secret store.** `enqueue` is triggered by `workflow_run` / `workflow_dispatch` — neither is
   a Dependabot event — so it reads **Actions** secrets. GitHub's separate **Dependabot** secret
   store is visible only to `pull_request`-from-dependabot runs. A credential named for Dependabot
   invites being filed there, and if it is, the `||` chain falls through with **no error at all**.
2. **The `||` chain hides its own degradation.** That is why the step now _names the identity it is
   acting as_ and emits a `::warning::` when it lands on `GITHUB_TOKEN`. Without that line, "the
   stall is back" has no visible cause. The warning (rather than a failure) covers only the
   never-configured case — the long-standing status quo. A **configured-but-broken** App fails the
   mint step hard, with no `continue-on-error`, because falling back there would enqueue a PR the
   queue never builds and block the head of an ALLGREEN queue for 60 minutes: strictly worse than
   not enqueuing. Gracefully degrading is not automatically the safe choice — ask what the degraded
   path _does_ to everyone else.
3. **`app-id` is DEPRECATED in `actions/create-github-app-token@v3`** — use `client-id`. The App
   settings page shows both, adjacent, and the deprecated one is the one that reads as obvious.
4. **Identity cannot be probed with `gh api user`.** An installation token gets "Resource not
   accessible by integration" there, and `GITHUB_TOKEN` _is_ an installation token — so the probe
   fails for exactly the two cases it would need to distinguish. Derive it from the mint step's own
   `app-slug` output instead, with the `vars`/`secrets`-set booleans passed in as env.

**Gating a step on configuration that may not exist yet:** gate on a `vars.*` value, not a
`secrets.*` one — `vars` is available in a step-level `if:` and a bare `secrets` reference there is
not reliable. A skipped step's outputs are empty strings, which is what lets the `||` chain fall
through and makes the whole thing safe to merge _before_ the credential exists.

**Bookkeeping lesson that outlives this fix:** "auto-merge was enabled" and "the queue will actually
build it" are independent claims. Confirm the second with a `merge_group` run **for that PR number**
before recording a PR as healthy — see the merge-queue runbook for why the first claim's usual
signature lies.

## A resume plan that says "the working tree is clean" may BE the uncommitted change

A handoff checkpoint in `plans/in-progress/domain-reference-a8-item4.md` opened with **"Uncommitted
work: None — the working tree is clean"** and prescribed, as its next action:

```bash
git checkout chore/parked-dr
git reset --hard origin/main      # "safe ONLY after the line above printed"
```

**The sentence asserting the clean tree was itself the only unstaged change in the repo** — 176 lines
of checkpoint written into that plan file and never committed. `git status` showed it before anything
was touched; following the plan literally would have destroyed it.

This is structural rather than careless, so expect it in **every** handoff plan: a session writes its
checkpoint into a plan file as its last act, so "the tree is clean" is true of the moment _before_
the sentence was written and false by the time anyone reads it. **A sentence cannot describe its own
file.**

Note the safety check did not help. It verified the _commit_ was reachable from a new branch, which
was true and irrelevant — the commit was never what was at risk. **A safety check must gate the
thing the destructive step can actually eat.**

**How to apply:**

- `git status` before believing any plan about the working tree. A plan records intent and
  measurement; it is not a witness to current state.
- **To re-point a branch you are not on, use `git branch -f <branch> <ref>`.** No checkout, so
  nothing in the tree is at risk. `reset --hard` is almost never the right tool for re-parking a
  branch, and it is the only step in a re-park sequence that can destroy work.
- **`git checkout -b <new>` carries a dirty tree across** to the new branch. Branch the dirty work
  off first, then re-point the branch it was sitting on. That is what saved the checkpoint.
- **Commit before running a destructive experiment.** A later tamper in the same session was
  reverted with `git checkout <file>`, which restores from the _index_ — and because the work was
  unstaged, it reverted to `HEAD` and discarded an hour of edits. Recoverable only because the
  edits had been scripted. Stage or commit first; `git checkout` is not an undo for unstaged work.

## A checking spec that enumerates by hand is blind to the rows nobody wrote

**Discovered:** the `alloy` round, `packages/domain-reference` (PR #837), 2026-10-12.

`alloy/subject-admission.als` transcribes [SD §4.7.1]'s fact-class table by hand — one
`one sig T_x extends Type {} { family = F_y }` per class — and had fallen **three classes and one
whole family** behind `ASSERTION_TYPES` (34 in the vocabulary, 31 in the spec; `documentIssuance`
absent since catalog 0.6.2, `survey` and `estimate` since [A10] added them at 0.7.1). Every Alloy
command came back green the whole time.

**Why the model checker could not see it.** Command S1 is
`assert … { all t: Type | isADeclaredFamily[t.family] }`. A universal quantifier is **silent about
the atoms nobody declared** — the hole was in the quantifier's _domain_, not in anything it could
refute. The same shape bites any checker over a hand-written enumeration: a test that iterates a
list, a schema that validates named fields, a `switch` with no exhaustiveness check. **The tool
proves things about what you wrote down, and says nothing about what you forgot to.**

A stale spec is therefore worse than no spec, because its green is indistinguishable from a real
green and three rounds of review read past it.

**How to apply:** when a verification artefact restates a list that lives in code, add a **text
gate** comparing the two in **both directions** — not another assertion inside the same artefact,
which inherits the same blind spot. `packages/domain-reference/tests/conformance/alloy-vocabulary.test.ts`
is the worked example: it parses the `.als` as text under vitest, so it needs no JVM and runs in
every `Test` job — the analyzer itself now runs in CI too, but only in a path-filtered job that a
vocabulary change does not trigger. It checks the types, each type's declared family, the
family-function declarations, `isADeclaredFamily`'s members, and — because the spec spells the count
into the assertion's own name — that the count word tracks the list. Two details that matter:

- **Assert that the parse succeeded.** The gate compares its parsed row count against the raw
  `^one sig T_` line count. A line the pattern stops matching would otherwise drop out of _both_
  directions and leave the gate green on a file it had stopped reading.
- **Do not normalise lossily.** `weight.net` is spelled `T_weightNet` because Alloy has no dotted
  identifiers; stripping dots and lower-casing _both_ sides is the obvious move and it makes
  `T_Survey` and `T_WEIGHTNET` conforming. Apply the rule **forwards** and compare case-sensitively,
  since the names are the thing being checked.
- **Check the neighbours too.** The gate also asserts `custody.als` and `cardinality.als` still
  enumerate **no** types, so a list added to either of them is a failure rather than a silent gap in
  coverage.

See also "Prose listing a type's members rots, and it rots by being copied" — same family of defect,
but that one rots in documentation a reader trusts, and this one rots inside the tool you were
trusting to catch it.

## `node` cannot run `packages/domain-reference/src/*.ts` directly — measure from inside vitest

The package's internal imports are **extensionless** (`from './ids'`), so Node 24's type-stripping
runs the file and then dies on `ERR_MODULE_NOT_FOUND` — an ad-hoc `node measure.ts` that imports
`src/vocabulary.ts` to count something cannot work, even though `npm run catalog` and the other
generators in `tools/` run under plain `node`. (They resolve because they are _inside_ the package's
own resolution, not because the imports are complete.)

Measure from inside **vitest**, which resolves them. And note that vitest's default reporter
**swallows `console.log`** from a passing test, so a probe test prints nothing: write the measurement
as an `expect` and read it out of the failure message. The best version of this is to write the real
gate first and run it red — the red output _is_ the measurement, and it doubles as a tamper against
a genuine defect rather than a synthetic one.

## NW's legacy driver/trip columns are emptier than their names say — measure before you sum

Found building the mobile driver dashboard (`GET /me/driver/metrics`, 2026-10-15) against Nelson
Westerberg prod via mssql-executor. Each one would have shipped a plausible-looking wrong number:

- **`TripMaster.actual_last_day` and `finalized_date` are never filled** (0 of 1,234 Finalized trips in
  6 months). Only `planned_last_day` is — "completed this week" uses `COALESCE(actual_last_day, planned_last_day)`.
- **`settlementmaster.settle_status` is always `P` at NW** (12,697 of 12,697 in a year): NW posts straight
  through, so "Draft + Working" is permanently $0.
- **`settlementmaster.transfer_date IS NULL` is not "awaiting payout" on its own** — ~100k rows back to 2016
  were never stamped (driver 75 alone: 2,843 rows / $1.23M). Every real transfer lands within 8 weeks, so
  pending is bounded to entries in the last 90 days.
- **`driverytdsummary.end_balance` is unused (0); the month-end is `monthend_bal`** (= next month's
  `begin_balance` for 786/786 drivers). Month 13 is a per-year bucket, all zeros.
- **`v_longhaul_drivers` reads `driverall`, not `drivers`**: `NWSUB` drivers are `crews` rows with no `drivers`
  row, so anything keyed on `drivers` (escrow/retainer) is absent for them.

The ad-hoc read pattern: Admin profile → `pegasus/prod/database-url` → the tenant's `mssql_connection_string` →
`aws lambda invoke` the `MssqlExecutorFn` with `{connectionString, sql}`. Keep the connection string in a
`umask 077` file and delete it after; never echo it.

## `Date.parse` accepts impossible calendar dates — round-trip to validate a `YYYY-MM-DD`

`Date.parse('2026-02-30T00:00:00Z')` is not `NaN` in V8: it rolls over to March 2. So a zod `.refine((v) => !Number.isNaN(Date.parse(v)))` accepts February 30th. Validate a calendar day by round-tripping it instead: `new Date(t).toISOString().slice(0, 10) === v`. The pegII order-search query (`handlers/pegii-runtime.ts`, `isoDay`) does this, and a test pins `2026-02-30`.

## Local dispatch crew lives in `LocalDispatchJobs`, NOT the `LocalDispatchJob{Drivers,Helpers,Master}` tables

movemanager has two sets of local-dispatch tables. The live one is **`LocalDispatchJobs`**: `order_num`,
`driver_id1-2`, `helper_id1-10`. Its ids are **`crews.employee_id`**, not `crews.id`. The normalized
`LocalDispatchJobMaster` / `LocalDispatchJobDrivers` / `LocalDispatchJobHelpers` (and `LocalDispatchJobsDetail`)
were filled once by a conversion script, and the app never writes them, so they look right but are stale.
`IO_LocalDispatchJobNew.Write` is broken, and only a test form calls it. Source trace: `plans/todo/move-chat.md`, D2.

**Crew number ≠ driver number is tenant-specific.** At NW, `driverall` joins `crews.employee_id = drivers.driver_id`,
so one number is one person. At QMM (`driverall` = `drivers` only), most local drivers have no `drivers` row, and
2 of 30 overlapping numbers name **different people** (prod check, 2026-10-19). Never treat a longhaul `driver_id`
and a `crews.employee_id` as the same person without an explicit mapping on the cloud `TenantUser`.

## `TenantUser` is NOT auto-scoped by the tenant Prisma client

`c.get('db')` filters only the models in `TENANT_SCOPED_MODELS`, and `TenantUser`
isn't one (it's read by the tenant middleware itself;
`prisma-tenant-isolation.test.ts` lists it as acknowledged). So
`c.get('db').tenantUser.findMany({ where: { status: 'ACTIVE' } })` returns
**every tenant's** users. Move chat's mention list did exactly this until a
two-tenant integration test caught it. Always put `tenantId` in a `TenantUser`
predicate.

Known pre-existing instance (not fixed here): `handlers/notifications.ts`
validates the target user with `{ where: { id: userId } }`.

## `estimated_date` is the ETA, not the activity's day — no-ETA types never have one

`LongDistanceDispatchActivity.estimated_date` is only set for activity types whose
`Longhaul_ActivityType.isHasETA = 1`. On NW, origin-side work (PACK, LOAD, XPU,
R19I) is `isHasETA = 0`: 13,831 of 13,897 PACKs and 14,176 of 14,235 LOADs had a
NULL `estimated_date` (measured on prod 2026-10-20). The Services board (formerly
Dispatch Activities) bounded its date range on `estimated_date` alone, so those types
never appeared at all. That was reported as "not all activity types are showing".
The scheduled day is `COALESCE(estimated_date, planned_start)`, the same fallback
the Gantt's ArrivalWindowField uses. It is a point date, so it does not bring back
the overlap trap in #619/#622 (an inverted `planned_end`). Any new activity-level
query that filters or sorts "by date" should use this coalesce.

## Porting a tenant-web hook to `apps/mobile`: `document` guards never pause, and `/me/permissions` has no envelope

Two traps hit while porting move chat (Phase 3) from tenant-web to the driver app,
and neither shows up in jest — Node 24 has a global `crypto.randomUUID`, Hermes
doesn't, and jest never runs a real background transition:

- **`document.hidden` / `visibilitychange` have no RN equivalent.** A guard like
  `typeof document !== 'undefined' && document.hidden` doesn't crash on a phone; it
  is just always false, so a 3 s poll keeps running while the app is backgrounded.
  Use `AppState.currentState === 'active'` and `AppState.addEventListener('change')`
  (see `apps/mobile/src/chat/useChatThread.ts`). Likewise use `expo-crypto`'s
  `randomUUID()`, never the global (the #542 outage).
- **`GET /api/v1/me/permissions` returns a bare object**, not `{ data }`. The
  shared `@pegasus/api-http` client returns `json.data`, so the mobile app reads it
  as `undefined` without an error. The driver app gets its TenantUser id from
  `GET /api/v1/me/driver` (`userId`, added for chat) instead.

## `SKIP_AUTH`'s `userId` (`skip-auth-user`) has no `TenantUser` row

`middleware/skip-auth.ts` sets `userId = 'skip-auth-user'` and hands out the
**base** client, but nothing seeds a `TenantUser` with that id. A route that
writes a row with an FK to `tenant_users` (labor's `CrewLink`, chat's member
rows) therefore 500s on a foreign-key violation under SKIP_AUTH, including in the
local e2e API mode. Exercise such routes in the API's Vitest integration suite
(real router + `createTenantDb` + real TenantUser rows), not in a `@local-only`
Playwright spec. The alternative is to seed that user in e2e global setup first.

## A failed Prisma migration rolls back whole — data migrations included

A `migration.sql` is sent as one multi-statement query, so Postgres runs it in
one implicit transaction. When the geo data migration (`*_geo_places_data`) hit
a duplicate key halfway (GeoNames lists some Canadian FSAs twice), **nothing**
was left behind, and `prisma migrate resolve --rolled-back` said it had "never
been applied". Fix the generator, regenerate, and run `migrate dev` again. There
are no partial rows to clean up.

## `@pegasus/domain` resolves to a gitignored `dist/` — mobile aliases it to source

`packages/theme` and `packages/api-http` point `main` at `src/index.ts`, but
`packages/domain`'s `main` is `./dist/index.js`, its `tsc` output, which is
gitignored. On a dev machine `dist/` usually exists (a turbo build made it), so
importing `@pegasus/domain` from the Expo app bundles fine locally and then
fails on an EAS build machine, where nothing builds it. The Labor module is the
first mobile code to import domain, so `apps/mobile/metro.config.js` maps
`@pegasus/domain` to `packages/domain/src/index.ts` in `resolveRequest`, for
every platform. That mirrors the `moduleNameMapper` in `jest.config.js`. To
prove resolution, **move `packages/domain/dist` aside and run
`npx expo export --platform android`**; a passing bundle with `dist/` present
proves nothing.

## A local dispatch job's `services` is a concatenation, and the tenant DBs have no `STRING_SPLIT`

`LocalDispatchJobs.services` is space-separated act codes, but repeats are MIRRORED
(`PACK R19I R19I PACK`, `RDEL SITOUT RDEL`) — it is two lists joined, not a count, so de-duplicate
per job. Hand-typed codes outside movemanager's generator exist (QMM: `WHSE` on 283 jobs in 90 days,
`MILE`, `MEET`). The job's own location columns are ~never filled (NW 7 %, QMM/RVS 0 %), so the
place has to come from `sales`. There is **no actual date on a job**: `is_final = 'Y'` is what fires
`TriggerLocalDispatchUpdate` to stamp `sales.*_actual = service_date` for every token in the
string — so never set `is_final` to complete ONE act. And `STRING_SPLIT` fails with
`Invalid object name` on NW, QMM and RVS (compatibility level < 130): split in JS. Prod check
2026-10-25, re-runnable per tenant with `scripts/probe-local-dispatch-jobs.ts`.

## Two driver read scopes: ORDER reads admit local jobs, TRIP reads stay longhaul-only

`apps/api/src/lib/longhaul-read-scope.ts` has two resolvers. `resolveLonghaulReadScope` (one
longhaul id) scopes the TRIP reads — trips list/detail, driver planning, rejected trips, the
activities list — so a local-only driver gets `none` there: a local job has no trip. Since 2026-11,
`resolveOrderReadScope` (both ids, each nullable) scopes the ORDER reads behind the mobile shipment
screen — `/onprem/longhaul/shipments` (EXISTS on a longhaul activity, OR the order-assigned rule
`orderAssignedTo` from `lib/itinerary/order-assigned.ts`, OR an active `LocalDispatchJobs` row) and labor `GET /orders/:orderNum/activities` (local-only ⇒ `[]`). A new order-level read must
use the order scope or a local item's shipment screen breaks; a new trip read must NOT. Two traps:
a `null` longhaul id compared with `activityOwnerDriverId()` (also `null` for an unowned activity)
matches — guard it; and an empty predicate list must become `1 = 0`, never "no filter". Mobile
`useTrips().driverId` is still the longhaul id only (`localDriverId` beside it), so "no driver
linked" for the itinerary comes from its own 403 `DRIVER_NOT_MAPPED`.

## RingCentral 400s are not all "stale sync token" — and a green deploy is not a fired event

`sms.received` shipped (#730) and deployed green, yet prod had **zero** of them for a month. v1
`message-sync` ISync was sent with `messageType=SMS`. RingCentral rejects any filter on ISync
(`400 InvalidParameter / CMN-101`, `parameterName: "messageType"`), and `isSyncTokenInvalid` treated
every 400 as a stale token. So every run silently fell back to FSync, which by design never emits
(and re-armed a 90-day backfill each time). Unit tests mocked RC, so the contract error was invisible.
Now: ISync carries only `syncType` + `syncToken`, non-SMS records are dropped in code, and only a 400
naming `syncToken` (or naming nothing) counts as stale. Related RC facts, both probed on prod 2026-10-28:

- Webhook `deliveryMode.verificationToken` must be **≤ 32 chars**. 48 is rejected with CMN-101, and
  RC's OpenAPI spec documents no limit. The renew cron had failed every hour since go-live, so no
  subscription existed and capture ran only on the 15-min sync.
- Message Threads can be turned off per extension: `403 CMN-428`. A subscription that includes the
  threads filter is still created, but RC silently drops that filter.
- The RC Lambdas log to **custom-named** groups (`pegasus-prod-api-RingCentralSyncLogGroup…`), not
  `/aws/lambda/<fn>`. Read `LoggingConfig.LogGroup` from `get-function-configuration`.

Verify a new event type by **counting rows in `domain_events`** on prod, not by the deploy going green.

## The offline harness and the tenant runner must give activities the same context

`pegasus_workflows.testing.run_activity` runs an activity inside Temporal's `ActivityEnvironment`.
The tenant runner's subprocess driver called the activity bare. So `activity.info()` passed every
test, then raised `RuntimeError: Not in activity context` on the first dry run (external authoring
feedback, 2026-10-28). The driver now uses the same `ActivityEnvironment`
(`subprocess_driver._activity_environment`), with the same synthetic ids as its `workflow.info()`
stand-in. Whenever the driver patches or stubs a Temporal primitive, the harness has to match it, or
a green test means nothing about the runner.

## Every published version is its own workflow row — count the current one

`listForTenant` returns every non-retired `(name, version)` row, GLOBAL included. Anything that sums
across them (the requirements summary, the Configs page "keys still needed") reports what a
**superseded** version declared: NW saw weichert v0.4.0's `SEND_*` secrets as missing long after
v0.5.0 dropped them. Use `lib/workflow-current-version.ts`. A row is current if it is the newest
semver of its `(owner tenant, name)`, or if one of the caller's enabled triggers still runs it.

## "Office" is `branches.branch_id`, and a local job has TWO of them

The legacy schema DOES have an office dimension. #688 shipped a disabled Office
placeholder on a "no branch anywhere" claim that was never checked against a
live DB. `v_longhaul_shipments_v2.branch` is `sales.branch`, the order's managing
branch: nvarchar(2), filled on all but 41 of about 199k NW orders. Every tenant
has a `branches` table (`branch_id`, `branch_name`, `branch_active`; names are
space-padded on NW/RVS; NW `09` is inactive).

`LocalDispatchJobs` carries `managing_branch_id` AND `service_branch_id`. They
differ on about half the jobs (NW 1,132 of 2,093; QMM 1,184 of 2,096 over 90
days). The Services board matches local jobs on the SERVICE branch, which is
what legacy Local Dispatch filters on, and longhaul activities on the order's
branch, which is what the legacy CPnD Sales browse filters on. NW's
`service_branch_id` is nvarchar(3) where QMM/RVS have (2). The bound-string
`IN` works because MSSQL ignores trailing spaces, but a JS `===` against it
would not.

Before calling a legacy dimension absent, query `INFORMATION_SCHEMA.COLUMNS`
on a prod tenant through the MssqlExecutor (the recipe is in
`scripts/verify-longhaul-view-columns.ts`). Grepping this repo is not enough:
the views are provisioned from movemanager.

## A local job's times are never NULL — midnight is "not set", and there are two windows

Every `LocalDispatchJobs` time column is a `datetime2` on `1900-01-01`, and an unset one is stored as
**`00:00`**, not NULL: `eta_minimum = 00:00` with `eta_maximum = 00:00 + eta_win_minutes` means "no
ETA" (NW 195/1952 jobs, QMM 523/1407, RVS 3/686 in −90..+30 days; no ETA anywhere falls 1–5 am).
Reading it as a time shows drivers "Arrive 00:00 – 01:00". A job also carries TWO windows
(movemanager `LocalDispatchJobMaster.vb` Schedule): the dispatcher **ETA** (`eta_minimum` →
`eta_maximum`, emailed to the customer as "Arrival Time") and the crew **job window** (`start_time`
→ `end_time` = start + `minutes`, a single time on almost every job). The itinerary uses the ETA when
set and the job window otherwise (`lib/itinerary/local-job-tokens.ts` `localArrivalWindow`).

## `sales.driver_id` is a longhaul id, a crew-id COPY, or nothing — the name says which

QMM and RVS never write `LongDistanceDispatchActivity`; for QMM the order's own `sales.driver_id`
is the ONLY record of the longhaul driver (1,229 of 1,505 orders with one, −180..+60 days). But
`TriggerLocalDispatchUpdate` copies a confirmed local job's `driver_id1` (CREW space) into that same
column, and ids collide across the two spaces (NW: 3,127 of 3,471 valid in both). The itinerary's
order-assigned source (`lib/itinerary/order-assigned.ts`) therefore reads it only when the order has
no activity rows, it is not a local job's driver on the order, AND `sales.driver_name`
(`LAST, FIRST # phone`) matches that id's `v_longhaul_drivers` name (`LAST, FIRST` / `LAST, FIRST
(id)`), compared upper-case without spaces. The view's `driver_name` / `driver_id` are sales' own
(checked: 420/420 QMM, 964/964 NW). QMM's id 66666 is "Tor Crew, Local Toronto" — a crew-pool
pseudo-driver, not a person. Full audit: `plans/completed/af79576b-order-assigned-source.md`.

## `TriggerLocalDispatchUpdate` fires on EVERY job update — its work is gated by `IF UPDATE(col)`

Read from `sys.sql_modules` on NW and QMM (2026-11-03): the `LocalDispatchJobs` trigger is `FOR
UPDATE`, but every cascade sits under `IF UPDATE(is_final)` (stamps `sales.*_actual` for each token
in `services`, logs "Local Marked Final") or `IF UPDATE(is_confirmed)` (copies `driver_id1` into
`sales.driver_id` / `load_driver`, inserts `CrewServices` rows, logs "Local Marked Confirmed"). So an
UPDATE whose SET list names only `eta_minimum` / `eta_maximum` / `eta_win_minutes` cascades nothing.
Two traps: `IF UPDATE(col)` is TRUE when the column is merely in the SET list, even unchanged — never
write a full row back; and `sales` has its own large `TriggerSalesUpdate` (118 KB on NW), so any
`sales` write needs the same reading first. Pegasus writes neither today: the driver's ETA / done
are act facts (`lib/itinerary/act-facts.ts`).

## `toHaveBeenCalledWith(db, …)` with the real Prisma client overflows the stack

Found in `chore/retire-legacy-tenant-runner`, 2026-11-03. In an integration test
(real `db` from `../../db`), asserting a spy was called with the Prisma client
itself (`expect(spy).toHaveBeenCalledWith(db, tenantId)`) fails with
`RangeError: Maximum call stack size exceeded` and no diff: vitest's deep
equality walks the client's proxy. Match it with `expect.anything()` instead.

## A deployed tenant-runner run needs an ACTIVE namespace — there is no shared runner

Found in `chore/retire-legacy-tenant-runner`, 2026-11-03. Since the legacy
runner's retirement, a tenant-runner Automation in staging or prod runs only in
its tenant's own namespace. A tenant without one gets 409
`TENANT_NAMESPACE_PROVISIONING` for a few minutes after its first publish (the
publish requests it). Tests and local dev differ on purpose: with
`TEMPORAL_PROVISIONER_FUNCTION_NAME` unset the start path still uses the shared
namespace and launches no runner. A test that sets the variable switches the
gate on; unset it afterwards.

## A pinned Temporal start needs a version that has polled ONCE — not one polling now

Found in `feat/durable-workflows-3c`, 2026-11-05 (server source + a dev-server
test, `apps/tenant-runner/tests/test_workflow_worker_e2e.py`). A start with a
pinned `versioningOverride` is refused with `FailedPrecondition` ("Pinned
version '<deployment>:<build>' is not present in task queue") until a worker of
that build has polled the queue at least once. Membership lives in the task
queue's persisted user data, so once it's there a pinned start is accepted
with **zero** pollers (it waits in the backlog). So durable Workflows only
need a worker to poll once per published version (finalize launches the
runner); a runner that idle-exits doesn't break the next start. Worker
Deployment Versioning is off in the dev server by default: pass
`--dynamic-config-value system.enableDeploymentVersions=true` (plus the
`frontend.workerVersioning*APIs` keys) or the worker's `deployment_config` is
rejected at poll.

**Confirmed on Temporal Cloud** in the 3c staging acceptance (2026-11-06): after
the runner idle-exited with no open Workflows, a start of the same version was
accepted on the first try (`plans/todo/durable-workflows-3c-followups.md`,
Acceptance log).

## SDK < 0.57.0: `pegasus-workflows run <name>` starts the OLDEST visible version

Found in the 3c staging acceptance, 2026-11-06. With several versions of a name
published, a bare `run accept_3c` resolved `accept_3c@0.1.0` right after
`0.2.0` was pushed: `_find_workflow` in
`packages/workflows-sdk-python/pegasus_workflows/cli/run.py` sorted candidates
by `createdAt` ascending and took the first (`schedule` shares it). The server
pins exactly what it was asked for, so nothing errored — you just ran the old
build. **Fixed in 0.57.0:** a bare name is refused (exit 2) when several
versions are visible, and the error lists them. An older installed CLI still
has the bug, so scripts should pass `name@version` regardless.

## `PR_SET_DUMPABLE = 0` does not survive `execve` — each subprocess sets its own

Found in `feat/durable-workflows-3c`, 2026-11-05. The tenant runner shim makes
itself non-dumpable (`hardening.py`), but the kernel resets the flag to 1 on
`execve()` of an ordinary binary, so a child that holds a secret (the
durable-Workflow worker driver holds the tenant's Temporal key) must call
`prctl(PR_SET_DUMPABLE, 0)` itself, before reading the secret.
`workflow_worker_driver.py` does, and exits 5 if it can't.

## The mobile app in a browser: stale `.env`, a native-only import, and prod CORS

Found in `fix/mobile-web-dev`, 2026-11-05. Three separate failures stack when
running `apps/mobile` on Expo web, and each looks like the whole problem:

- **`Cannot read properties of undefined (reading 'getEnforcing')`** —
  `react-native-document-scanner-plugin` runs `TurboModuleRegistry.getEnforcing`
  at module scope and has no web build. `metro.config.js` now aliases
  `metro/document-scanner.web.js` for every web bundle (it used to be gated on
  `PEGASUS_STORE_CAPTURE=1`, so only the store-screenshot export got it).
- **"Server error looking up your account"** — `apps/mobile/.env` is
  gitignored and hand-maintained, so it drifts; one still pointed at the
  pre-split account's API Gateway, which 500s on `resolve-tenants`. A phone
  build works because release builds regenerate `.env` from SSM. Run
  `npm run env:prod` (same script the release action uses).
- **CORS preflight blocked** — the deployed API only allows its own web origins.
  Phones don't enforce CORS, so "works on the phone" proves nothing here. Use
  `npm run dev:web`: the app calls Metro's own origin and Metro forwards `/api/*`
  (`metro/api-proxy.js`). Don't widen prod CORS for a dev loop.

## The Workflow worker driver exits with `os._exit` on purpose — a Temporal core thread can segfault `Py_Finalize`

Found in the 3c staging acceptance, 2026-11-06/07. A runner stop while a durable
Workflow was open made the worker subprocess (`workflow_worker_driver.py`) exit
**-11** ~40 ms after the shutdown line — 3 of 4 tries on Temporal Cloud, never
against the dev server. `faulthandler` showed it:

```
Fatal Python error: Segmentation fault
Thread 0x00007fd6f9c7c340 (most recent call first):
  <no Python frame>
Extension modules: google._upb._message (total: 1)
```

"Thread", not "Current thread": the fault is on a NON-Python (native Temporal
core) thread, and the only Python thread has no frame left — the interpreter
was already finalizing after `asyncio.run` returned. The drain itself had
finished, so the driver now flushes stdout/stderr and calls `os._exit(code)`
instead of `sys.exit` — don't "tidy" that back. Not the signal: ECS SIGTERMs
only PID 1, and the runner sends the child the same shutdown line as an
idle-exit. A one-off clean stop proves nothing here (it's a race) — judge a
fix over several stops with a worker that has been up a few minutes.

## AI assistant inference: every round complete, strict alternation, and Bedrock drops what it doesn't know

The assistant's tool loop (`apps/api/src/assistant/loop.ts`) is our own, over a
one-round seam (`lib/inference/types.ts`) with Converse and Anthropic adapters
(plans/*/assistant-converse.md). Three traps, each pinned by a test:

- **Every round must be a complete request.** The loop used to be
  `@anthropic-ai/sdk` 1.8's `toolRunner`, which by default opens a _server-held
  thread_. Its later rounds sent only the new `tool_result` plus
  `previous_message_id`, with no system prompt, tools or history, and Bedrock
  has no thread to continue. That is why the runner was replaced (2026-11-10:
  `thread: false`; 2026-11-21: own loop). If an SDK helper ever comes back,
  re-check this. `loop.test.ts` asserts round 2 carries all three messages.
- **Converse demands strict user/assistant alternation, starting with a user
  message.** The Anthropic API quietly merged same-role runs. A failed turn
  leaves a stored question with no stored answer, so `historyFromTurns` merges
  runs and drops a trailing unanswered question. Blank text blocks are rejected
  too, and the adapter drops them.
- **Smithy clients silently drop request members they don't know.** An
  `@aws-sdk/client-bedrock-runtime` older than a field such as `cachePoint`,
  `toolResult.status` or `cachePoint.ttl` sends the request without it. There is
  no error, just no cache reads. `@aws-sdk/*` is external in the Lambda bundle
  (resolved from the runtime), so this client is pinned with `apiBundling.nodeModules`
  instead. `api-stack.bundle.test.ts` asserts the asset ships its own copy. Bump its
  floor in that test when you rely on a newer field.

## A Temporal query with no worker HANGS ~29 s, and a raising query handler looks like "not registered"

Probed against a dev server (2026-11-14, `temporalio` server via
`WorkflowEnvironment.start_local`, `@temporalio/client` from `apps/api`) while
building `POST /workflow-executions/:id/query`:

- **No poller is not a fast failure.** A query on a task queue with no worker
  waits ~29–30 s, then fails with gRPC 4 `query timed out before a worker could
process it` (a queue that never had a poller) or gRPC 9 `no poller seen for
task queue recently` (a worker that left). That is longer than API Gateway's
  29 s, and the tenant runner idle-exits, so a query route MUST bound it itself:
  `client.connection.withDeadline(Date.now() + 8000, () => handle.query(…))`.
  It then fails at ~7–8 s as a `ServiceError` whose `cause` is gRPC 1
  (CANCELLED) or 9. `handlers/workflow-executions.ts` maps codes 1/4/9 to 503
  `WORKFLOW_WORKER_STARTING` and wakes the runner alongside the query, not after.
- **`QueryNotRegisteredError` means "the query failed", not only "unknown
  name".** The TS client reports a query handler that RAISED (gRPC
  INVALID_ARGUMENT) with that same class; the message is the handler's. Map
  the class to "query failed + message", never to "not declared". (Our route
  refuses undeclared names itself, from the manifest's `queries`.)
- A probe that runs the TS client with a blocking `subprocess.run` inside the
  Python worker's event loop starves the worker, so every query "times out".
  Use `asyncio.create_subprocess_exec`.

## An activity that never heartbeats never hears its cancel — and `TRY_CANCEL` hides that

Found in the staging acceptance of #963 (2026-11-16). The terminate cascade
cancelled step Automation `8bd2d8e1`, and Temporal's history showed
`WorkflowExecutionCancelRequested` → `ActivityTaskCancelRequested` →
`WorkflowExecutionCanceled`, all within 30 ms. The tenant subprocess then slept
its full 300 s, and the runner wrote the row back as **COMPLETED**.

- Temporal hands a running activity its cancel **only in a heartbeat
  response**. The tenant runner's one Automation activity
  (`run_tenant_entry_point`) had no `heartbeat_timeout` and never heartbeated,
  so no cancel ever reached it, whoever sent it: the tenant-web Cancel button,
  `run_automation`'s step cancel, or a terminate cascade.
- The default activity cancellation type, `TRY_CANCEL`, lets the **workflow**
  close CANCELLED immediately without waiting for the activity. So Temporal
  looked right while the code ran on. A cancel test that only checks the
  workflow's status cannot catch this. Check that the code stopped (the
  `cleaned_up` flag in `tests/test_proxy_cancel_e2e.py`).
- Fixed in `fix/automation-cancel-stops-code`: the proxy schedules the activity
  with `heartbeat_timeout=20 s` + `WAIT_CANCELLATION_COMPLETED`, the activity
  heartbeats every 5 s, and the executor SIGTERMs (then SIGKILLs) the subprocess
  and PATCHes CANCELLED. A worker shutdown is told apart with
  `activity.is_worker_shutdown()` and is not PATCHed (#958's rule).
- Cancel latency is bounded by the SDK's heartbeat throttle,
  `0.8 × heartbeat_timeout` (16 s here), not by the heartbeat interval.

## Every RingCentral token mint is a new session, and RingCentral keeps only ~5 per user per app

- RingCentral allows about **5 live sessions per user per app** and revokes the
  **oldest** when a new one is minted. Every `jwt-bearer` exchange is a new
  session. The cap is per user + app, so the cloud and the legacy movemanager
  desktops evict each other when they share an app's credentials.
- The RingCentral crons (sync 15 m, renew 1 h, health check 30 m) and the
  capture worker are a **cold start on every run**, so a per-container
  in-memory token cache never helps them. In Nov 2026 NW's one connection
  minted ~190 sessions/day. movemanager reuses one shared token for ~30 min with
  no 401 recovery, so NW desktop users got `401 OAU-213 "Token not found"`.
- Fixed in `fix/ringcentral-shared-token`: one KMS-encrypted token row per
  connection (`ringcentral_access_tokens`), mints serialized by
  `pg_advisory_xact_lock`. A 401 compare-and-deletes only the token that
  failed (so a newer token isn't thrown away, which would cost another mint),
  then retries once (`withRingCentralToken`). The health check probes with the
  shared token instead of minting.
- Rules for new RingCentral code: go through `withRingCentralToken` or
  `acquireAccessToken`, never `exchangeJwtForToken` directly. Any new Lambda
  that calls RingCentral needs `WORKFLOW_TOKEN_KMS_KEY_ID` + `grantEncryptDecrypt`
  (an infra test enforces it). Without them it silently mints per container.
- Measure in prod with the `ringcentral token` log line (`outcome`:
  `l1_hit | l2_hit | l2_hit_after_lock | mint | mint_unshared`).

## `plans/*/x.md` inside a `/** */` comment ends the comment

Code cites plans as `plans/*/<name>.md` so the citation survives a plan moving
between `todo/`, `in-progress/` and `completed/`. Inside a JSDoc block, the `*/`
in that path closes the comment, and the rest of the line becomes code: oxc
(vitest) fails with "Expected a semicolon", and tsc errors far from the cause.
Hit twice in one PR (the assistant-converse plan, PR 2). Put the citation in a
`//` comment, or name the plan without the glob ("the assistant-converse plan").

## Prisma 7 `migrate dev` no longer regenerates the client

Before Prisma 7, `prisma migrate dev` ran `prisma generate` after applying. It
doesn't any more. After `npm run db:migrate` adds a model, tsc reports
`Property 'workItem' does not exist on type 'PrismaClient'` and
`Module '"@prisma/client"' has no exported member 'WorkItem'`, although the
migration applied fine. Run `npm run db:generate` from `apps/api` after every
`db:migrate` (seen in task queue Phase 3a, 2026-11-21).

## Driver ETA submission is an OPT-IN tenant setting — enabling it is a rollout step

`operations.driverEtaSubmission` (App Settings → Operations → Driver ETAs) is off
unless explicitly `true` (`isDriverEtaEnabled`, apps/api/src/lib/app-settings.ts).
Both driver ETA write routes (`PATCH /onprem/longhaul/driver/activities/:id/eta`,
`PUT /onprem/longhaul/me/itinerary/acts/eta`) answer `403 DRIVER_ETA_DISABLED`
when it is off; itinerary "mark done" is NOT gated. Driver ETAs pre-date the
setting, so a tenant that was already using them (NW) loses them on deploy
until an admin ticks the box. The mobile app learns the flag from
`GET /me/driver` → `driverEtaEnabled`; the trip screen sits outside the
drawer's `TripsProvider` and fetches `/me/driver` itself.

## A Lambda Function URL with `cors` + Hono's `cors()` = a duplicated Allow-Origin

Function URL CORS is not a substitute for the function's own headers; Lambda
adds its copy on top of whatever the function returns. The assistant Function
URL had a `cors` block, and the Hono app (same bundle as the API) stamps
`Access-Control-Allow-Origin` from `CORS_ALLOWED_ORIGINS`. So every real
response carried the header twice. Browsers reject that even when both values
match ("contains multiple values … but only one is allowed"), and every
staging `/chat` was blocked. Unit tests and synth can't see it. Only a real
response can: `curl -s -D - -o /dev/null -H 'Origin: <spa>' <url>/api/v1/assistant/models | grep -i access-control`.
Preflight looked fine, because Lambda answers `OPTIONS` itself and never calls
the function. Fix: no `cors` on the Function URL, and let Hono own CORS. With
no URL CORS, `OPTIONS` reaches the function.

## Mobile: an `AppState` listener never fires on a cold start

Drivers reported being "logged in but nothing works" a day after signing in
(fixed 2026-11-24, the mobile-session-refresh plan). The only expiry check lived
in an `AppState` `change` listener. A cold start (the OS killed the app
overnight) publishes the stored session without any `change` event, so the
8-hour ID token was restored as-is and every request 401'd. Nothing reacted to
the 401s, and both sign-in paths had dropped the 30-day refresh token.

The rules now:

- Any check that must hold when the app opens runs in the **restore** path, not
  only on foreground.
- The refresh token lives in its own SecureStore key (`pegasus_refresh`).
- A 401 goes through `@pegasus/api-http`'s `onUnauthorized` hook, which
  refreshes once (single-flight) and retries once.
- Only a _rejected_ refresh signs the driver out. A network failure keeps the
  session (`isRefreshRejected`).
- Don't "fix" this by lengthening Cognito token lifetimes. The ID token caps at
  one day, and a `UserPoolClient` edit wipes tenant IdPs (#518).

## Mobile OS permissions: never prompt from background code; trust `status`, not `granted`

- **iOS shows a permission prompt once; Android 13+ shows `POST_NOTIFICATIONS`
  until two denials.** Code that runs on every foreground must only _check_.
  `registerForPush` used to call `requestPermissionsAsync` on every resume,
  which re-showed Android's dialog until the denial became permanent. Prompts
  now go through `enableNotifications` / `requestPermission`, called only from
  a tap (`src/services/permissions.ts`, PR for mobile-permission-nudges).
- **expo-notifications on Android 13+ can return `granted: true` with
  `status: 'denied'`.** That means the runtime permission is held but the app's
  notifications are switched off in App info
  (`NotificationPermissionsModule.kt`). Reading `granted` says "fine". Read
  `status`. Re-asking can't fix it: Settings only.
- **On Android ≤12, `canAskAgain` mirrors `areNotificationsEnabled`.** So
  notifications switched off there are `blocked`, never `askable`.
- **The document scanner needs a camera permission only on iOS.** VisionKit
  needs one and the plugin never checks it. Android's ML Kit scanner runs in
  Play services, and "Choose file" is the system picker, so there is no
  storage permission. Android does have `CAMERA` since chat photos, but only
  Take photo in chat may ask for it: `getPermission('camera')` is real on both
  platforms, so keep the scanner's check and the Settings row iOS-only.
- **expo-image-picker 55 misdescribes photos.** On Android with `quality < 1` it
  re-encodes but still reports the ORIGINAL name, type and size, and writes JPEG
  bytes into `.webp`/`.gif` files. With `quality: 1` it copies a HEIC into a file
  named `.jpeg`. On iOS a library HEIC stays HEIC at any quality unless
  `preferredAssetRepresentationMode` is `Compatible`. An S3 upload signs the
  length and type, so read both from the file (`src/chat/pickFiles.ts`).
- **On Android the re-encoded photo keeps its EXIF tags, GPS included**, if the
  camera app wrote them. Chat clears the GPS part (`src/chat/photoLocation.ts`).
  Any new way to send a photo must do the same.
- **`launchCameraAsync` needs `WRITE_EXTERNAL_STORAGE` before Android 10**, which
  we block, so Take photo is hidden there.
- **Jest: `expect(element).toBeNull()` inside `waitFor` can take 9 s**, because
  each failed try prints the whole element tree. `toHaveLength` prints it too.
  Compare a plain value: `expect(queryAllByText(…).length).toBe(0)`.
- **Jest: mutating `Device.isDevice` from a test doesn't always reach the
  module under test** (each module may get its own interop copy). Use a getter
  mock: `jest.mock('expo-device', () => ({ get isDevice() { return mockIsDevice } }))`.
- **A `DeviceToken` row no longer means "this phone can show pushes."** The app
  registers its token even with notifications off, reporting `pushPermission`.
  Anything that picks push targets must go through `listActiveTokensForUser`,
  which skips `ASKABLE`/`BLOCKED`. A new `deviceToken.findMany` for delivery that
  filters only on `isActive` would push to phones that drop it, and still count
  the push as sent.
- **The Android manifest is cleaned through `app.json` → `blockedPermissions`,
  not by removing entries from `permissions`.** Plugins and libraries re-add what
  they want (expo-image-picker added `RECORD_AUDIO`). A permission that is only
  in a library's own manifest doesn't show in the introspected config, so list
  the ones we rely on, such as `CAMERA`, in `permissions`. Check the
  result with
  `npx expo config --type introspect --json` → `_internal.modResults.android.manifest`.
  Don't set image-picker `cameraPermission: false`: it DELETES
  `NSCameraUsageDescription`, which the iOS VisionKit scanner needs.

## `run_automation`'s first step can race the run's own Temporal id

A manual run's row gets its `temporalWorkflowId` from `markStarted`, which runs
only AFTER Temporal's start call returns. A Workflow whose first step is an
activity calling the platform with `activity.info().workflow_id` can arrive
before that stamp. `automation-steps` looks the parent up by that id alone and
answers 404 `PARENT_NOT_OPEN`, which the SDK treats as final, so the step fails
with `AutomationStepFailed`. It is rare (the stamp is milliseconds behind) and
**not fixed** there. `POST /pegii/tasks/:id/await` (task queue 3b) avoids it: the
default id is `wf/<tenant>/<name>/<executionId>`, so it also matches that
execution id on a row whose id is still null (same tenant, the caller's
workflow, open). Keyed `wfl/…` and trigger ids are written at insert. Copy that
fallback (`findAwaitingRun` in `handlers/pegii-runtime.ts`) into any new route a
Workflow's activity calls.

## A cross-tenant sweeper in a shared test database touches other suites' rows

Vitest runs test files in parallel against ONE Postgres. A sweeper that runs on
the root client across every tenant (by design in prod) will deliver, abandon
and re-date rows that another file's test seeded. Both files then fail, but only
when run together. `lambda-task-sweeper.ts` takes `onlyTenantIds` to restrict
every lane, and its tests always pass their own tenants. Give any new
cross-tenant cron the same option, and run its tests beside the suites that
seed the same tables.

## `$queryRaw` is banned outside an allowlist — design around joins with no FK

`src/__tests__/db-access-guard.test.ts` permits raw SQL only in `app.ts` (the
health check) and the RingCentral advisory lock, and any addition needs a
security review. A join across tables with no Prisma relation (e.g. `TaskAwait.taskId` →
`WorkItem.id`, which can't be an FK because the id is shared with the legacy
store) has to be two queries: read the batch, then the rows by
`(tenantId, id IN …)`. To keep such a batch from starving, give the rows a
"next check" timestamp and push the not-ready ones back, the way the task
sweeper's cloud lane does.

## Temporal Python: a workflow-side exception must subclass `ApplicationError`

Raising a plain `Exception` from workflow code (not an activity) does not fail
the Workflow. It fails the WORKFLOW TASK, which Temporal retries forever, so the
run hangs, retrying. Errors an SDK helper raises inside a Workflow
(`AutomationStepFailed`, `TaskAwaitTimeout`, `TaskAwaitRefused`) are
`ApplicationError` subclasses with `non_retryable=True`. Also:
`@pegasus_workflow` already applies `workflow.defn`. Stacking both raises
`ValueError: Class already contains workflow definition`. Test Workflows go in
their own module (`tests/_await_workflows.py`) so the sandbox can import them
without the test file's httpx and pytest.

## The api-stack bundle guard covers only the API and assistant bundles

`api-stack.bundle.test.ts` builds the API and assistant Lambdas. The cron
Lambdas (reconciler, dispatcher, task sweeper, …) are never bundled by a test,
so a broken import in one surfaces at deploy. For a new cron, bundle its entry
by hand:
`npx esbuild apps/api/src/<entry>.ts --bundle --platform=node --target=node24 --external:@aws-sdk/* --outfile=<tmp>`.
Then diff its `process.env` reads and `@aws-sdk/*` clients against the stack's
env and grants, because a missing env var on a cron fails quietly. The guard
itself throws, rather than skipping, when `packages/domain/dist` is missing; run
`npx turbo run build --filter=@pegasus/domain` first in a fresh worktree.

## The SDK's CI job does not require a Temporal dev server

`tenant-runner`'s CI pytest sets `PEGASUS_REQUIRE_TEMPORAL_DEV_SERVER=1`, so
its dev-server tests fail rather than skip. The SDK job does NOT, so the SDK's
`WorkflowEnvironment.start_local()` tests (e.g. `test_await_task.py`) would skip
silently if the download failed in CI. Anything that must be gated belongs in
the tenant-runner suite, which already pins the built-in activities, or needs
the flag added to the SDK job. Pushes touching the CI workflow directory have been blocked by
the gh token's missing `workflow` scope.

## SNS rejects a `Subject` with a line break, a control character, or 100+ characters

`PublishCommand`'s `Subject` (the email subject line) must be one line with no
control characters and under 100 characters, or SNS answers `InvalidParameter`
and **nothing** is delivered. A tenant name or user text with a newline silently
drops the alert. The current Publish API reference allows UTF-8; some older SDK
docs (Java, Ruby v2) still say ASCII only. `lib/support-alert.ts` collapses
whitespace, strips control characters and caps the length; its test pins that.

## `SKIP_AUTH` acts as `skip-auth-user`, which has no `tenant_users` row

Local dev and the local e2e run (`SKIP_AUTH=true`) set `userId = 'skip-auth-user'`,
but no `TenantUser` has that id, so any write with an FK to `tenant_users` (a
support thread, a chat message) fails with a 500 under SKIP_AUTH. The synthesised
`db` is also the **base** client, not the tenant-scoped one. A spec that needs such
a write seeds the row itself and removes it only if it created it
(`apps/e2e/tests/api/support.spec.ts`).

## `new-worktree.sh` treats a worktree whose path STARTS WITH the new one as existing

`scripts/new-worktree.sh` checks for an existing worktree with
`grep -qF "worktree $WORKTREE_PATH"` on `git worktree list --porcelain`, an
unanchored substring match. With `../pegasus-support-channel-plan` present,
`new-worktree.sh feat support-channel` printed "already exists — reusing it",
created nothing, and `workstream-start.sh` then failed with "Expected worktree …
but it does not exist". Until the grep is anchored (`-x` on the whole line), pick
a slug that isn't a prefix of an existing worktree's directory, or remove the
other worktree first.

## A `notify()` deep link needs `type` INSIDE `data`, not just `input.type`

The web Activity feed (`apps/tenant-web/src/features/activity/link.ts`) and the
phone app (`apps/mobile/src/services/pushNotifications.ts`) choose the screen
from `data.type`, the push payload contract. `notify()` stores `input.type` in
the row's own `type` column but copies only `input.data` into `data`, so a
notification whose `data` lacks `type` gets no click-through on either client,
and nothing fails. Support replies shipped that way in #992, and the Phase 1b PR
added `type: 'support.reply'`. Put `type` in `data` for every new notification
type, and pin it in the handler's test.

## A Temporal activity that hits `schedule_to_close_timeout` while retrying fails with its LAST error, not a `TimeoutError`

When the next retry would land past an activity's `schedule_to_close_timeout`,
Temporal fails the activity with the last attempt's error (e.g. a
`PegasusApiError` 503) and `ActivityError.retry_state == RetryState.TIMEOUT`.
`ActivityError.cause` is a `TimeoutError` only when an attempt itself was
running at the deadline. `await_task(..., timeout=X)` mapped only the
`TimeoutError` cause to `TaskAwaitTimeout`, so a store that stayed down failed
the whole Workflow (SDK 0.69.1 fix). Check `retry_state` too. Don't treat
"any non-refusal cause" as a timeout: that also catches cancellation.

## `resolveLonghaulUser` 422s every `vnd_` key — its M2M branch is unreachable

`m2m-app-auth` sets `userId` to the key's service account, and the resolver takes its M2M branch
only when `userId` is absent. Its callers sit behind Cognito-only `v1` today, so the branch is dead
code. An API-key route that writes legacy MSSQL should gate on `requirePermission`, read
`tenant.mssqlConnectionString` through `c.get('db')`, stamp `updated_by` NULL and log the caller.
Precedent: `handlers/driver-ratings.ts`.

## An Availability edit writes back the rating the row was mounted with

`AvailabilityViewA`'s `DriverRow` seeds its form once (`useState(initialForm)`) and every save sends
every field. After a refetch the row DISPLAYS the new rating, but the next edit to notes, date, WGS,
etc. PATCHes the old one back. So `PUT /driver-ratings` values can be reverted by a screen opened
before the feed ran. Accepted, not a pending fix (2026-11-30). A fix would need the PATCH to preserve an absent `rating` and
the screen to send `rating` only when edited.

## `beforeEach(() => mock.mockReset())` calls the mock again after every test

Vitest runs a function returned from `beforeEach` as that test's teardown. `mockReset()` returns the
mock, so an expression-bodied arrow hands the mock back and Vitest calls it after the test. A mock
that rejects then fails the test with its own error ("Error: down", pointing at the
`mockImplementation`), and one returning a never-settling promise times out the hook. Use braces:
`beforeEach(() => { mock.mockReset() })`. Found writing `EventTypeSelect`'s tests (2026-12-02).

## A new built-in event needs an entry in `lib/event-catalog.ts`

`DOMAIN_EVENT_TYPES` / `INTEGRATION_EVENT_TYPES` name the events; `lib/event-catalog.ts` documents
them (description + payload schema) for `GET /api/v1/event-catalog`, the SDK, MCP and tenant-web.
A name without an entry fails typecheck (`satisfies`). Add a `checkEventPayload` assertion to the
emit site's test so a later payload change without a schema change fails a test.

## Typst: missing fonts fall back silently, `@preview` imports download, and a compile can't be interrupted

- **Missing font.** It is only an "unknown font family" warning, and the PDF quietly
  uses Libertinus Serif. Dev machines also see their system fonts, which the Lambda
  doesn't have. `compile.ts` turns the warning into `FONT_NOT_AVAILABLE` and
  checks the PDF's embedded fonts against an allowlist.
- **Package imports.** `#import "@preview/..."` downloads from packages.typst.org,
  including a computed spec (`"@pre" + "view/..."`), which no lint can see. What stops
  it is no network plus the blackholed proxy env (`render.ts`). The binding has no
  cache or registry option.
- **No compile time limit.** `worker.terminate()` doesn't return while the native
  compile runs. Only SIGKILL on a child process bounds it.
- **No memory limit either.** At 1024 MB a content-heavy loop was OOM-killed about 2 s
  in, before any timeout. `render.ts` polls the child's VmRSS and kills it at
  512 MB (`MEMORY_LIMIT`). `range(n)` builds the whole array, so a "CPU-only" test
  loop must use nested small ranges.
- **Diagnostic spans.** `takeError().shortDiagnostics` has `range: null`. Call
  `compiler.fetchDiagnostics(err)` for 0-based line and character.
- **Testing the child.** Tests spawn it from source with
  `node --import tsx child-entry.ts`. The Lambda re-executes its own bundle with
  `CHILD_FLAG`. Child code is only covered through the in-process `runChild(io)`
  tests.

## A client-supplied IP is not evidence: read API Gateway's `requestContext`

`x-forwarded-for` is whatever the caller sent, prefixed to the real hop. Where an IP is
evidence (the portal audit trail behind e-sign certificates), read
`c.env.requestContext.http.sourceIp` (hono/aws-lambda puts the event context on
`c.env`). Fall back to the header only for local runs; see `clientIp()` in
`handlers/portal-public.ts`.

## A routine `npm install` can quietly re-resolve the split `hono` copies

Until #1020 (2026-12-03) the lockfile held `hono` 4.13.13 at the root and 4.13.16
under `apps/api`: the split the root `package.json` note warns about. A plain
`npm install` on that branch re-resolved both to one 4.13.23. That is the intended
state, but it shipped inside an unrelated PR without being mentioned. When a
lockfile diff shows a package you didn't touch, name it in the PR.

## Pin a new `@aws-sdk/client-*` to the version the others use

`npm install @aws-sdk/client-x` takes the latest 3.x and pulls a second set of
`@aws-sdk/core` / `@smithy/*` packages beside the ones the other clients use (19 extra
packages here). Install with the exact version the existing clients resolve to (e.g.
`@3.1161.0`), then confirm the lockfile adds only the one package.

## The api Lambda's environment is at the 4 KB limit

Lambda caps a function's environment at 4 KB, measured as the serialized JSON of
names plus values. Staging's `ApiFunction` was at 3904 bytes when #1023 added four
portal vars, and the merge's Deploy failed at **4118 bytes** (`UPDATE_FAILED ...
exceeded the 4KB limit`). Unit and CDK tests can't catch this, because the values are
tokens until deploy. #1023's follow-up dropped two of those vars, which left about
100 bytes of headroom.

`addApiEnvironment` also copies every var to the assistant and support-triage
functions. Before adding one:

- reuse a value that's already set;
- or put a fixed value in code as a constant;
- or read it from Secrets Manager or SSM at runtime.

The Temporal platform key (426 bytes, once baked in as plaintext) moved to a runtime
read from `TEMPORAL_CLOUD_SECRET_ARN` in the next PR, freeing ~330 bytes. `DATABASE_URL`
and `WORKFLOW_BROKER_SECRET` followed: the api functions get `<VAR>_SECRET_ID` (the
secret's name) and `apps/api/src/lib/runtime-secrets.ts` loads the value into
`process.env` before the first event (~120 bytes freed). To add another secret, add its
var to `RUNTIME_SECRET_VARS` and pass `<VAR>_SECRET_ID` plus `grantRead` in CDK; never
`unsafeUnwrap()` into the api env. Every other Lambda built from apps/api (crons, queue
workers, the Cognito triggers, the document converter, the integration-event mapper)
followed too: each awaits `ensureRuntimeSecrets()` first thing in its handler, and the
Cognito triggers create their Prisma client lazily (pre-sign-up only after its
native-sign-up early return, so a Secrets Manager failure never blocks an invite). An
infra test fails if any stack calls `unsafeUnwrap()`. A NEW Lambda entry point must
await `ensureRuntimeSecrets()` (or `prepareRuntime()`) before touching `db`, or it
throws "DATABASE_URL environment variable is not set".
Measure the live size with:

    aws lambda get-function-configuration ... --query Environment.Variables | python3 -c "import json,sys;print(len(json.dumps(json.load(sys.stdin),separators=(',',':'))))"

Five master switches that had been on in staging and prod for months were retired
(~175 bytes): `FEEDBACK_ENABLED`, `CREW_LEADER_LINK_ENABLED`, `REPORTING_ENABLED`,
`INTEGRATION_CONFIG_PUBLISH_ENABLED`, `OUTBOUND_OAUTH_SHARED_CACHE_ENABLED`. When a
staging-only switch reaches prod and has stayed on, retire it the same way: delete the
check, the CDK prop and the env var.

## Invokers target a Lambda's `live` alias, never the function

CloudFormation updates a function's configuration and its code in two calls, about six
seconds apart (CloudTrail on prod: UpdateFunctionConfiguration 02:34:42,
UpdateFunctionCode 02:34:48). In between, `$LATEST` runs the old code against the new
config. When #1033 swapped `DATABASE_URL` for `DATABASE_URL_SECRET_ID`, the busy
functions each threw "DATABASE_URL environment variable is not set" once, mid-deploy.

So every in-stack invoker targets `liveAlias(fn)` (`packages/infra/lib/live-alias.ts`):
a version snapshots code + config after both updates, and the alias moves to it in one
step. Covered: EventBridge schedules, SQS event-source mappings, the HTTP API
integration, the Cognito triggers, the S3 converter notification and the
`*_FUNCTION_NAME` env vars for Lambda-to-Lambda invokes. Rules:

- Wire a new invoker to `liveAlias(fn)`; `lambda-live-alias.test.ts` synthesizes the
  staging and prod apps and fails on any invoker that names a function directly.
- Set `retryAttempts` / `maxEventAge` in the function's props. They are per qualifier;
  `liveAlias()` copies them onto the alias, or async invokes of the alias would fall
  back to 2 retries / 6 h.
- Keep `grantInvoke` on the function: it covers the function and `:*`, so moving a
  caller to the alias changes no policy and old code calling the bare name still works.
- A console or CLI edit to a function's env or code no longer reaches callers: they
  run the published version the alias points at, until a deploy publishes a new one.
- When an invoker moves to the alias, its invoke permission is replaced in the same
  deploy. Order the invoker after the permission where you can (the HTTP API
  integration depends on its permission). Where the permission names the invoker
  (EventBridge rules, the user pool), CloudFormation must create it after the
  invoker: the #1037 migration covered the pool with temporary account-wide grants
  (removed in the follow-up), and each schedule firing in its ~30 s gap was dropped
  (1-2 ticks per env, not retried).

Not covered (cross-stack, an alias would change an imported export): the document render
function, the WireGuard tunnel proxy and MSSQL executor, and the assistant's Function URL
(exported to the tenant frontend stack; moving it to an alias mints a new hostname).
Those still have the six-second window; avoid removing an env var their old code needs
in the same deploy that adds its replacement.

## A task predicate's unknown is never false

Task predicates (`packages/domain/src/tasks/predicate.ts`) are three-valued: a fact whose source
could not be read, or that has no value yet (no planned date), is `unknown`, and so is every rule
over it, for every operator. Don't add an `exists` operator or a default that turns a missing value
into `false`: `appliesWhen: daysUntilPlanned lte 7` on an order with no plan would then cancel the
task for good. The sweeper acts only on a definite `true` / `false`.

## Legacy local dispatch data: what is (and isn't) filled in

Measured read-only on prod NW, QMM and RVS, 2026-12-06/07 (Operations → Local Dispatch,
`plans/completed/92c5c48e-local-dispatch-board.md`). Before building on a `LocalDispatchJobs` or `crews`
column, check it here:

- **Needs (`trucks_req`, `helpers_req`, …) are mostly 0 = "not set".** QMM never sets them; NW on
  ~40% of jobs, RVS ~10%. The sale's survey estimates (`sales.est_men`, `sales.trucks`) are 0 at NW and
  QMM too. Never treat 0 as "needs none", and never call an unset need "short".
- **`start_time` is a default, not a time**: 08:00 on 93–100% of jobs; `minutes` (duration) is almost
  never set. The arrival window (`eta_minimum`/`eta_maximum`, a 1900-01-01 datetime; 00:00 = unset)
  is the real time of day.
- **Jobs are saved 1–7 days ahead.** Beyond ~2 days most of a day's work is not yet a row; the
  legacy `sp_GetLocalDispatchJobsDateRange(@from, @to, @agencyCode)` lists the orders (SELECT-only on
  all three DBs, bodies differ per DB; QMM's handles sister agencies). It costs ~2–3 s **per agency
  code** on QMM, so all nine QMM codes in one batch exceed the executor's 15 s — call it per office.
- **`*_desc` slot names are always filled when the id/code is**, so job reads need no `crews` join.
- **`crew_class` and `is_local_drv` are unreliable**: at QMM 35 people driving jobs aren't
  `is_local_drv='Y'`, and many helpers have a blank class. A crew list filtered on either misses people
  (`listLocalDrivers` does filter on `is_local_drv`).
- **`date_modified` is a DATE (midnight), not a timestamp** — it can't serve as an optimistic
  concurrency token for a write; two edits on the same day look identical.
- **Vehicle `exp_date` / `ins_date` are stale**: RVS's active trucks show insurance expired in 2022.
  Don't warn from them.
- `crews.branch_id`, `vehicles.branch_id` and `LocalDispatchJobs.service_branch_id` all use
  `branches.branch_id` codes (char-padded on some tenants — trim). `branches.agency_code` is padded
  on RVS (`'20130    '`).
- **The Local Dispatch board admits `local_dispatch`, which is NOT an Operations role.** It is gated
  on `LOCAL_DISPATCH_ROLES` (`hasLocalDispatchRole`), and only the board's endpoints and route use
  it. Don't "simplify" by adding `local_dispatch` to `OPERATIONS_ROLES`: that list also grants
  `kind: 'all'` longhaul/order read scope, task routing and every other Operations screen. In the
  Operations nav, every child except Local Dispatch carries `roles: OPERATIONS_ROLES`;
  Availability and Shipments have no route guard, so a child without it would show them to a
  local-dispatch-only user.

## pdf.js 6 frees a document through its loading task

`PDFDocumentProxy` has no `destroy()` in pdfjs-dist 6; keep the `getDocument(...)`
loading task and call `task.destroy()` (apps/tenant-web PdfPages, the api's stamp
test). Calling it on the document is a TypeError at runtime and a TS error.

## An Object Lock upload needs a checksum-algorithm header, not just the checksum

S3 refuses a PutObject to an Object Lock bucket without `Content-MD5` or
`x-amz-sdk-checksum-algorithm` (PutObject API reference). With SDK v3 pass
`ChecksumAlgorithm: 'SHA256'` alongside your own `ChecksumSHA256`. Setting
`ObjectLockMode`/`ObjectLockRetainUntilDate` on the put also needs
`s3:PutObjectRetention` (apps/api/src/lib/esign/deps.ts).

## A Typst `box` inherits the surrounding alignment; pin e-sign labels with `place`

A field box placed in `grid(align: horizon)` centres its flowed content, so the stdlib's
"Initials" label drifted to mid-box and the signed copy's stamp (which keeps only the top
11pt clear, `LABEL_STRIP_PT` in document-render/stamp.ts) drew over it. Staging smoke,
2026-12-07. The stdlib now uses `place(top + left, ...)` for the label, and stamp.test.ts
checks every labelled field's baseline sits in the top strip. Anything the stamp's geometry
assumes about a box must be `place`d, not flowed.

Also: in a pdf.js + @napi-rs/canvas test, install the canvas's `Path2D`/`DOMMatrix`/
`ImageData` globals _before_ importing pdf.js, or rendering throws "Value is none of these
types `String`, `Path`".

## A lazily-added MSSQL column can't be named in a batch that may run before it exists

SQL Server resolves column names when the batch compiles: deferred name resolution covers a
missing TABLE, not a missing COLUMN on an existing one. `trips-write.ts` `STATUS_WRITE_SQL` runs
under `XACT_ABORT` and clears `DriverConfirmedAvailability` on trip confirm. Naming the
`driver_reported_*` columns there directly would fail to compile on a tenant whose table
predates them, and roll back the trip's status change with it. They are cleared through
`sp_executesql` behind `IF COL_LENGTH(...) IS NOT NULL`, which compiles only when the column is
there, in the same transaction. Checked against SQL Server 2022 (both shapes of the table). The
other way, an ensure-schema call in its OWN `executeSql` before the statement, is what
`driver-ready-report.ts` and `driver-planning.ts` use, but it costs a round trip.

## Mobile builds older than the `submit-eta` rule treat any unknown To Do target as "Mark done"

`app/(drawer)/todo.tsx` used to send every task whose target wasn't `upload-document` to
`ItineraryService.setDone`. A new task kind reaching such a build would MARK THE ACT DONE on
tap, a silent wrong write to the driver's record. That is why `submit-eta` is gated on the
client sending `?supports=enter-eta` (see PATTERNS → "A new driver To Do target"). Those
builds stay on drivers' phones until they update, so never send a new target unconditionally.

Also: `SITIN` is in the itinerary's `STORAGE_CODES`, so a SIT-in act has `kind: 'storage'` and
`isDriverAct` rejects it, even though a driver may set its ETA. `submit-eta` matches longhaul
acts by code (`DRIVER_ETA_ACTIVITY_CODES`) instead.

## A memo written from the driver app is signed PEGASUS in MoveManager

The site's `POST /api/v1/pegii/orders/{n}/memos` sets `who_called` from the cloud token's
employee code and falls back to `PEGASUS` (`created_by` 0). A driver's TenantUser has no
MoveManager employee code, so every driver memo shows as from PEGASUS. The driver's name is
carried in the subject instead (`DRIVER MEMO - <name>`, from `v_longhaul_drivers`, else the
local driver's `salesman` row, else the login email). Also: the site refuses any memo text
containing "rejected" in any case (400 `MEMO_TEXT_TRIGGERS_REJECTION`; a `memos` trigger
would otherwise raise an "ESTIMATE REJECTED" memo). The app and API check it first.

## The trip dispatcher reaches `sales` only through the trip save; a mismatch is often deliberate

The trip's dispatcher should show on each order as `sales.operations_id` / `operations_name`
(MoveManager's "Operations" party). The DB trigger that once did this, `TriggerTripMasterUpdate`,
is DISABLED on NW (since 2023-01), so `planDispatcherCascade` (`lib/longhaul-trip-save.ts`) is
the only path. Before fix/trip-dispatcher-cascade it stamped only on a dispatcher CHANGE to an
existing trip, so a trip created with its dispatcher (`POST /trips`) never reached `sales`
(NW orders 491172 / 491535).

Don't "fix" this by stamping every mismatched order on every save. Over 180 days on NW, 222 of
345 mismatches were the trip dispatcher deliberately handing a loaded order to someone else (or
to CPD 9000) in MoveManager. `TriggerSalesUpdate` logs every `operations_id` change to
`dispatch_log` (`description = 'OP ID'`, old/new code, `username` = who). That log is the only
history of the column (`TableChanges` is empty), and it is how to tell a hand-off from a miss.
Also note that `TriggerSalesUpdate` resets `operations_id` to the origin zone's dispatcher on any
`load_date` / `origin_zone` update, but only while `sales.transportation = 0`. That column holds
the trip id once the order is on a trip.

## The driver app can't read `capabilities` — `/me/permissions` has no `{ data }` envelope

`GET /api/v1/me/permissions` returns `{ roles, permissions, capabilities, userId }` bare, and the
mobile `getApiClient().fetch` unwraps `json.data`, so it reads `undefined`. The app therefore
has no capability flags. Mobile Help (support channel) gates on the feature's own list call
instead (`src/support/SupportContext.tsx`): 200 → show, 404 `NOT_FOUND` (`SUPPORT_ENABLED` off)
→ hide, a failure that never succeeded → hide. Use the same probe for any other
`SUPPORT_ENABLED`-style deployment flag the driver app needs, or move the flag onto
`/me/driver`. Don't wrap `/me/permissions`: tenant-web reads it bare.

## Never put a `transform` on an inverted FlatList's `ListEmptyComponent`

VirtualizedList already composes its inversion style onto `ListEmptyComponent` (and onto header
and footer), so the empty state comes out upright on its own. That inversion differs by platform:
`scaleY: -1` on iOS, `scale: -1` (both axes) on Android. A `transform` on the empty component's
own style replaces the composed one; it isn't merged with it. The driver chat's
`transform: [{ scaleY: -1 }]` "flip it back" was therefore a no-op on iOS and left the text
mirrored left-to-right on Android. `src/components/__tests__/ChatThreadView.test.tsx` renders
under both `Platform.OS` values (via `jest.isolateModules`, because VirtualizedList reads the
platform at module load) and multiplies every flip between the list and the text.

## Prisma `mode: 'insensitive'` never matches a `DOMAIN\user` Windows username

On Postgres, Prisma compiles `{ equals: x, mode: 'insensitive' }` to `ILIKE`, where `\` is the
escape character. A `legacyWindowsUsername` like `CORP\pplanner` therefore never matches itself
(`'corp\PPLANNER' ILIKE 'CORP\pplanner'` is false), and the lookup silently finds nobody. Match
these case-insensitively in JS (`lib/trip-planner-user.ts`) or with `lower(a) = lower(b)` in SQL.
`lib/longhaul-cloud-user.ts` is safe only because it compares in MSSQL
(`LOWER(win_username) = LOWER(@u)`). Found by the driver trip accept integration tests.

## HEIC photos never get a thumbnail: our sharp build can't decode HEVC (2026-12-22)

`lib/document-transcode.ts` lists `image/heic` as transcodable, and its test checks only that list. With a real
HEVC-coded file the converter marks both variants FAILED: "Support for this compression format has not been built in:
HEVC". So HEIC uploads in **Documents** have no preview either (not fixed). Chat shows HEIC as a file to download
(`chatAttachmentKind`); clients that can should send JPEG.

## Zod 4: `z.object({ x: z.unknown() })` rejects a body without `x` (2026-12-22)

In Zod 3 a missing `z.unknown()` key passed. In Zod 4 the key is required, so the caller gets a generic validation
error instead of the handler's own check. Write `z.unknown().optional()` when the key may be left out.

## Local E2E can't test roles on dual-auth routes

With `SKIP_AUTH=true` (how the local E2E API runs), `dualAuthMiddleware` signs every caller in as an
admin before it looks at the Authorization header. A seeded `vnd_` key with a narrow role therefore
gets 200 where production answers 403. Routes mounted on `m2mAppAuthMiddleware` directly (orders,
events) do honor the key. Test who may call a dual-auth route in `apps/api/src/lib/authz.test.ts`.

## A Playwright filter that matches the worktree's folder name runs the whole suite

`playwright test warehouse` matches on the full file path. In a worktree called
`pegasus-warehouse-map-web` every spec matches, so the whole suite runs. Filter by the spec's path
(`tests/browser/warehouse-map`). Also, `.claude/settings.json` denies `exec` and `kill`, so a server
command written as `exec node ...` is refused while plain `node ...` runs.

## Mobile: a Modal's buttons ignore the first tap when the screen's ScrollView lacks `keyboardShouldPersistTaps`

React Native's responder capture follows the React tree, so a `<Modal>` rendered inside a screen's
`<ScrollView>` is still that ScrollView's descendant. With the default (`never`) and the keyboard up, the
screen's ScrollView claims any tap that isn't on a text input and only closes the keyboard, so Cancel looks
dead. `"handled"` on the modal's own ScrollView doesn't help: the ancestor captures first. Put
`keyboardShouldPersistTaps="handled"` on the **screen's** ScrollView, or render the modal outside it.
`fireEvent.press` skips the responder system, so tests can only assert the prop.

## NW driver settlements and debits: what the rows really look like (measured 2026-12-30)

Read-only counts on NW prod over 12 months (12,832 settlements, 40,940 debits, 121 drivers). Other companies are
unchecked; repeat this before one turns on `operations.driverPayDetail`.

- **Never filter debits on `active`.** Many are not `'Y'` (nearly all advances), yet they count in the balance.
- **Negative rows are normal:** 738 settlements (6%). Keep the sign; don't clamp or `ABS`.
- **`gross_due_driver - retainage_amt = net_due_driver`** on every row.
- **An order can have several drivers** (1,648 did), each with their own rows. Always filter by `driver_id`.
- **A driver can have several settlements on one order** (2,189 of 6,908 orders), so an order number isn't a key.
- **Dates have gaps:** delivery date is on 60% of settlements and load date on 83%. Order number is on escrow debits
  only.
- **`screen_code` alone can't label a debit** (`M` covers 25 expense codes), and `drvexpensecodes` is kept per company.
