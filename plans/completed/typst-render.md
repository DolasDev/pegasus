# Typst renderer: Phase 1 of document generation

**Branch:** `feat/typst-render`, worktree `../pegasus-typst-render`.
**Goal:** a sandboxed Typst render Lambda plus the e-sign stdlib and three platform
templates. Nothing calls it yet; the Phase 2 generation API will.

**Master plan:** `plans/todo/document-generation-typst.md` (PR #1019, docs, not yet
merged). It carries the design, the spike evidence and Phases 2-3. This file covers
**Phase 1 only**. The portal (`plans/todo/customer-portal.md`) is a separate, later
workstream.

## Kickoff decisions (2026-12-03)

- **K1** Code lives in `apps/api/src/document-render/`, with its own Lambda entry
  `apps/api/src/lambda-document-render.ts`. No new package.
- **K2** **No Prisma tables in Phase 1.** Nothing reads them yet; they arrive with the
  Phase 2 generate route, along with `Document` extensions (`sha256`,
  `templateVersionId`, `fields`).
- **K3** The render Lambda is pure compute. Template files and data come in, PDF bytes
  plus field metadata go out (sync invoke). It has **no DB secret, no S3, no
  network**: VPC isolated subnets only, no NAT, no endpoints, and a security group
  with no egress.
- **K4** The compile runs in a **child process** with a kill timer, because the spike
  showed `worker.terminate()` can't interrupt the native compile. Each render gets a
  fresh temp workspace that is deleted afterwards, and the child gets an empty
  environment plus a blackholed `*_PROXY`.
- **K5** The stdlib is workspace files (`pegasus/esign.typ`, `pegasus/doc.typ`),
  because `@pegasus/...` package names don't resolve.
- **K6** Legal wording is not written from recall. Statements Part 375 requires are
  drafted from the LII text of 375.213/.401/.403/.405 and flagged with a
  `draft-banner` until counsel review. The STB valuation / liability notices are
  `pending-text` placeholders. The bill of lading is a **layout fixture**.
- **K7** Fields carry a `signer` (`shipper` | `carrier`), because 375.401(h) requires
  both parties to sign an estimate. The portal shows only `shipper` fields.

## Findings while building (proved, not assumed)

- **Lambda image:** the bundled CJS handler loads the napi binding in
  `public.ecr.aws/lambda/nodejs:24`, re-executes itself as the child, renders in
  ~75 ms and kills the 3M-iteration loop at 10 s. `/tmp` is left clean. The **CDK
  synth asset itself** was run with `--network none` and gave the same result.
- **Network:** with network on, a computed `@preview` import still fails, because the
  child's `HTTPS_PROXY=http://127.0.0.1:9` blackholes it. With `--network none` it
  also fails. The binding has no package-cache or registry option.
- **Fonts:** the binding embeds Libertinus Serif, New Computer Modern and DejaVu Sans
  Mono. A missing font falls back **silently** (only an "unknown font family"
  warning), and dev machines also expose system fonts. The renderer turns that
  warning into `FONT_NOT_AVAILABLE` and checks embedded fonts against an allowlist.
  DejaVu Sans is vendored under its Bitstream Vera licence.
- **Determinism:** with an explicit `creationTimestamp`, the hash was identical across
  runs, minutes apart, and across separately built bundles.
- **Diagnostics:** `compiler.fetchDiagnostics(err)` gives 0-based line/character
  (mapped to 1-based). Runtime errors such as a missing dictionary key have no span.
- **Field positions:** checked against rasterized pages (pdfjs, 4 px/pt). The boxes
  sit on the recorded rectangles inline, in a grid, in a table, at page end and after
  a page break. Contract: points, top-left origin, 1-based page.
- **Memory:** at the function's 1024 MB (`docker --memory=1024m`), a content-heavy
  runaway (`#for i in range(3000000) [x ]`) was OOM-killed by the kernel about 2 s
  in, before the timeout. On Lambda that can kill the sandbox. Fix: a parent-side
  `/proc/<pid>/status` VmRSS watchdog, polled every 50 ms with a 512 MB cap, that
  kills the child and answers `MEMORY_LIMIT`. Re-run of the synth asset at
  1024 MB: memory bomb `MEMORY_LIMIT` at 0.75 s, CPU loop `TIMEOUT` at 10 s.
  `range(n)` materialises an array, so `range(2e9)` is a memory bomb too.
- **SVG** is not accepted yet: external references are untested. Revisit in Phase 3.
- **Versions:** binding 0.7.0 = Typst 0.14.2 (`sys.version`). Both are returned with
  every render.

## Checklist

- [x] Container proof (Lambda Node 24 image): bundle, child re-exec, kill, cleanup.
- [x] Fonts vendored; missing font is a hard error; embedded-font allowlist.
- [x] Package fetch blocked without relying on the lint (proxy + no-network).
- [x] Determinism with explicit `creationTimestamp`.
- [x] Diagnostics with line/column.
- [x] Field-position contract checked against rasterized pages.
- [x] Unit tests: lint, compile (fields, determinism, diagnostics, fonts, sandbox
      read), render via a real child (timeout kill, package refusal, crash paths,
      limits), runChild in-process, handler, templates + `money()`.
- [x] Templates: `rights-receipt`, `estimate` (binding / non-binding,
      weight / volume), `bill-of-lading` layout fixture; each with `sample.json`.
- [x] Exact-pinned dependency + root `devDependencies` edge + note.
- [x] CDK: `DocumentRenderFunction` in DocumentsStack (isolated VPC, SG with no
      egress, no grants, assets copied by `afterBundling`); stack tests; real
      `cdk synth` bundling; asset run offline in the Lambda image.
- [x] Memory watchdog (`MEMORY_LIMIT`), proven at 1024 MB in the Lambda image.
- [x] Typecheck + lint.
- [x] `npm test` (full suite). Second run 16/16 green. In the first run:
  - `@pegasus/mobile` jest failed and one api vitest worker exited unexpectedly;
  - both suites then passed alone (mobile 664 tests, api 367 files);
  - **neither cause is identified**, and neither recurred in 16 later render-test runs.
  - The one real flake found was mine: `render.test.ts` listed the shared `/tmp` while
    other files rendered concurrently. Fixed with a private `tmpRoot` per test, then
    8/8 green.
  - The coverage `autoUpdate` edits to `apps/api` and `packages/domain`
    `vitest.config.ts` were restored, not committed.
- [ ] Visual review of the three PDFs with Steve (PNGs shared in the PR thread).
      **Carried to Phase 2**, where the templates first render real orders: no record
      of the review happening.
- [x] Staging smoke after merge (2026-12-04), `pegasus-staging-documents-DocumentRenderFunction…`:
  - `rights-receipt` with `sample.json`: `ok`, 1 page, 51,482-byte PDF 1.7, three
    shipper fields (initials, signature, date), typst 0.14.2. The PDF was checked
    by eye.
  - the 3M loop: `MEMORY_LIMIT` (512 MB watchdog) in 3.4 s, a clean result rather
    than a function error.
  - computed `"@preview/" + …`: refused by lint (`LINT_FAILED`).
  - lint-evading `"@pre" + "view/" + …`: `COMPILE_FAILED` "failed to download
    package (error sending request …)" in 0.9 s, which confirms there is no egress.

## Deferred (with reason)

- **veraPDF PDF/A conformance check in CI:** needs a JVM tool in CI. Tracked for
  Phase 2, where generated PDFs are first stored.
- **Sample FMCSA URLs** in `rights-receipt/sample.json` are illustrative and not
  verified. Phase 2's real data supplies them.

## Files

- New: `apps/api/src/document-render/` (`contract.ts`, `lint.ts`, `compile.ts`,
  `child.ts`, `child-entry.ts`, `render.ts`, `assets.ts`, `templates.ts` + tests);
  `apps/api/src/document-render/assets/` (`fonts/` DejaVu Sans + licence,
  `stdlib/pegasus/{esign,doc}.typ`, `templates/{rights-receipt,estimate,bill-of-lading}/`);
  `apps/api/src/lambda-document-render.ts` + test.
- Modified: `apps/api/package.json`, root `package.json`, `package-lock.json`,
  `packages/infra/lib/stacks/documents-stack.ts` + its test.
- Side effects: a new native dependency (~51 MB binary in the render Lambda's asset
  only); a new VPC `pegasus-document-render-vpc` (10.30.0.0/16, isolated subnets, no
  NAT, ENIs only).

## Not applicable

- E2E (Playwright): no API route or UI in Phase 1.
