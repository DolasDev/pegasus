# Document generation: Typst templates rendered by Pegasus, authorable through the SDK

> **Status 2026-12-04: APPROVED; Phase 1 SHIPPED** (#1020, the sandboxed render Lambda; staging smoke passed; plan archived to `plans/completed/typst-render.md`). **Phase 2a SHIPPED** (#1034, SDK 0.76.0; generate API + stored documents; plan `plans/completed/document-generation-api.md`). **Phase 2b (e-sign) BUILT** on `feat/esign` (`plans/completed/esign.md`), PR pending; staging smoke and counsel review owed.
> Plan branch: `docs/customer-portal-plans`. Each phase gets its own `feat/` worktree
> (`scripts/new-worktree.sh feat <slug>`).
> Sibling plan: `plans/todo/customer-portal.md`. That plan's e-signing needs Phases 1-2 here.

**Goal:** Pegasus generates its own customer documents, starting with the estimate, the
"Your Rights and Responsibilities" receipt and the bill of lading. The output is
archival, tamper-evident PDF. Templates are plain text that a tenant's AI coding agent
can write, preview and publish through `pegasus-workflows` without access to this repo.

## Decision: Typst, not JasperReports

Steve suggested JasperReports and asked whether something fits better, especially for
AI authoring through the SDK. Comparison, 2026-12-03:

| Requirement                                                 | JasperReports                                                                                                                                                                 | HTML/CSS to PDF (Chromium)                                                            | **Typst**                                                                                                              |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Runtime on our stack (TS Lambdas, CJS bundles)              | JVM: a separate Java Lambda or container                                                                                                                                      | Chromium on Lambda (`@sparticuz/chromium`), slow cold start                           | Native Node binding (Apache-2.0), 51 MB linux-x64; also a single CLI binary                                            |
| Untrusted (tenant) templates                                | JRXML expressions are compiled as Java/Groovy (`JRJavacCompiler`/`JRGroovyCompiler`), so a template is code. _From knowledge: Jaspersoft docs returned 403/404, not verified_ | Must block network and `file://` fetches _(not tested)_                               | Not Turing-escape: reads are confined to the project root, and loops and recursion are capped (spike). Two gaps, below |
| AI authoring                                                | Verbose XML with absolute band positions; poor for LLMs                                                                                                                       | Strong (HTML is well known), but paged media is weak (page X of Y, repeating headers) | Concise markup plus a real scripting language, readable compiler errors, sub-second preview                            |
| Signature-field positions for e-sign                        | Possible through the export API, awkward                                                                                                                                      | Fragile: DOM rects mapped to PDF pages                                                | **First-class:** `metadata` + `here().position()`, then `query` (spike)                                                |
| Archival                                                    | PDF/A via configuration                                                                                                                                                       | No PDF/A                                                                              | `pdfStandard: 'a-2b'` (spike); PDF/UA tagging available                                                                |
| Report layout (long tables, repeating headers, page X of Y) | Excellent, its home ground                                                                                                                                                    | Weak                                                                                  | Good: `table.header` repeats; `counter(page).final()`                                                                  |

Only Typst was spiked; the Jasper and Chromium columns are a paper comparison.
Jasper's real strength is banded data reports. Our documents are forms and contracts,
and the operational/BI side is already covered by the reporting dataset catalog. What
rules Jasper out is its expression-language code-execution risk combined with
tenant-authored templates.

### Spike evidence (scratchpad, 2026-12-03, `@myriaddreamin/typst-ts-node-compiler` 0.7.0)

- Bill of lading plus a 120-row inventory rendered to **5 pages in 34 ms** (first
  compile) and **3 ms** (warm). Rendered with the experimental `pdfStandard: 'a-2b'` option, 167 KB. **Conformance is not yet
  validated** (run veraPDF in Phase 1). Two fresh compilers gave the **same SHA-256**
  (deterministic).
- A `field(id, kind, label)` helper drew each box and emitted
  `{id, kind, label, required, page, x, y, w, h}` (pt). `query('<esign>')` returned all
  six fields, including the one on page 5. This is how the portal learns where
  signatures, initials and the valuation choice go.
- `#read("/etc/hostname")` failed with "file not found", because the path resolves
  inside the workspace. `#read("../x")` failed with "access denied … outside of
  project root". `while true` was rejected ("condition is always true"), and deep
  recursion failed with "maximum function call depth exceeded".
- **Gap 1:** `#import "@preview/cetz:0.3.4"` **downloaded the package from the
  network and compiled** (1.2 s). We must refuse `@preview` imports.
  A **computed** import (`#import ("@preview/" + "cetz:0.3.4")`) also compiled, so a
  text scan of imports **cannot** be the primary control. Network isolation is.
- **Gap 2:** a 3,000,000-iteration `for` loop **ran past a 20 s timeout**. There is no
  built-in time limit. `worker.terminate()` **did not return within 40 s**, so a worker
  thread cannot interrupt the native compile. Only killing the **process** works: a
  child process with a kill timer, or the Lambda timeout itself.
- A custom package namespace (`@pegasus/esign:0.1.0`) is **not resolvable** ("package
  not found"). The stdlib ships as a file in the workspace instead:
  `#import "pegasus/esign.typ"`.
- Not done: a visual check of the PDF (no rasterizer on the box). Do it in Phase 1.

## Design

- **Template** = a Typst entry file plus optional assets (logo, fonts from an
  allowlist). It is versioned, and a published version is **immutable**. It is keyed by
  `(tenantId | platform, kind, version)`, where `kind` is one of `estimate`,
  `rights-receipt`, `bill-of-lading`, …. Platform templates are defaults that a tenant
  may fork.
- **Data contract per kind:** a JSON Schema published by the API (live introspection,
  following the floors pattern). The template reads it as
  `json(bytes(sys.inputs.data))`. Publishing a sample payload per kind gives authors
  something to render against.
- **Pegasus stdlib Typst module**: `pegasus/esign.typ`, copied into every compile
  workspace. `@`-packages are refused. It provides:
  - `field(id, kind, label, required, w, h)`, with
    `kind ∈ signature|initials|date|text|choice:<group>`;
  - `money()`, `page-footer()` and the carrier header.

  The e-sign field model comes only from this module, so every template emits the
  same metadata.

- **Renderer:** a dedicated `pegasus-<env>-document-render` Lambda that is **not** the
  API Lambda:
  - **no network egress** (VPC with no NAT or endpoints) and an empty, read-only
    package cache. This is the **primary** fix for Gap 1;
  - the compile runs in a **child process** killed at about 10 s, plus a Lambda
    timeout. This fixes Gap 2;
  - no DB credentials. It gets template bytes and data and returns PDF bytes plus field
    metadata;
  - it lints imports before compiling: relative paths only. This gives authors a
    friendly error; it is not the security control.
- **Output record:** each render is stored as a `Document` with the source template
  version, a data hash, the PDF SHA-256 and the field metadata. **A record is never
  re-rendered to reproduce it.** The stored bytes are the record (ESIGN §7001(d);
  49 CFR 390.32(d)).
- **Data source:**
  - For Postgres-native entities (Quote/Move/Invoice), a mapper builds the contract
    JSON.
  - For legacy tenants (NW/QMM/RVS orders live in MSSQL), the contract is filled by a
    gateway read, or by a workflow that posts the JSON. This is open question G2.

## SDK / discovery surfaces (CLAUDE.md "SDK is the external product boundary")

- `pegasus-workflows templates kinds`: kinds, each with its JSON Schema and a sample.
  Live, from `GET /api/v1/document-templates/kinds/:kind`.
- `pegasus-workflows templates init <kind>`: scaffolds `main.typ` + `sample.json` +
  the vendored `@pegasus/esign`.
- `pegasus-workflows templates preview <dir> [--data f.json]`: **renders on the server**
  (`POST /document-templates/preview`), which is authoritative, and writes the PDF plus
  a fields report. Optionally it renders locally through the `typst` PyPI binding for
  offline speed. That must pin the same Typst version, and the server stays the
  authority.
- `pegasus-workflows templates publish <dir>`: lint (imports, required fields per
  kind, e.g. a bill of lading **must** declare a `choice:valuation` group and an origin
  signature), then upload a new immutable version.
- MCP resources: `pegasus://reference/document-templates`, a Typst primer scoped to
  the stdlib, plus field kinds and the rules per kind. The SDK README gets the same
  (SDK/MCP only, never the authoring repo). OpenAPI covers the routes.

## Phases

### Phase 1: Renderer + platform templates (no tenant authoring)

- [ ] `packages/document-render`? Or keep it in `apps/api/src/document-render/`. Decide at
      kickoff; the guidance is to keep it in api and bundle it as its own Lambda entry.
- [ ] CDK: render Lambda (x86_64, native binding shipped through `nodeModules`, which
      needs ROOT ownership per GOTCHAS), isolated VPC subnet with no egress, fonts
      vendored (Liberation/Noto, OFL).
- [ ] Import lint + child-process compile with kill timer + tests reproducing Gap 1
      (including computed imports) and Gap 2.
- [ ] veraPDF check of PDF/A output in CI.
- [ ] `pegasus/esign.typ` stdlib module + metadata query. **Valuation statement as a
      fixed stdlib block**: 375.505(b)(12) points to the statement "provided in the
      STB's released rates order" but does not reproduce it. Source the exact text
      from the current STB order (counsel), and make the lint require the block in
      bills of lading.
- [ ] Platform templates: `rights-receipt`, `estimate`, `bill-of-lading` (with
      valuation choice, origin signature, inventory attachment).
- [ ] Prisma (additive): `DocumentTemplate`, `DocumentTemplateVersion`,
      `GeneratedDocument` (or extend `Document` with `sha256`, `templateVersionId`,
      `fields` JSON). Decide at kickoff.
- [ ] Visual review of the three PDFs with Steve.

### Phase 2: Generation API + data contracts

- [ ] JSON Schema per kind + mappers for Postgres-native entities.
- [ ] `POST /api/v1/documents/generate {kind, entityRef, data?}` → `GeneratedDocument`.
- [ ] Event `document.generated`.

### Phase 3: Tenant authoring through the SDK

- [ ] Template CRUD/publish/preview routes (m2m + session), Cedar actions.
- [ ] SDK `templates` command group, MCP resources, README,
      OpenAPI. SDK version bump + publish.
- [ ] Per-kind lint rules enforced server-side on publish.

## Open questions

**Decided 2026-12-03:** G2: the caller (a workflow) posts the contract JSON; Pegasus
reads no legacy data for documents. G3: the estimate ships before the bill of lading.
Phase 2's mappers for Postgres-native entities become optional, and the generate route
takes `data` as required.

- **G1** Keep the Python-side local preview (the `typst` PyPI binding), or rely on
  server preview only? Recommendation: server-only in Phase 3, add local later if
  authors ask.
- **G2** Legacy data: is the bill of lading for an NW/QMM/RVS order built from MSSQL
  through a gateway (we own the mapping), or does the tenant's workflow post the
  contract JSON (the tenant owns it)? This decides whether Phase 2 needs a
  per-legacy-schema mapper.
- **G3** Interstate bills of lading need tariff/charge data that today lives in the
  legacy rating. Is the estimate first, and the bill of lading only once rating data is
  reachable?

## Files (expected)

- api: `src/document-render/*` (compiler wrapper, child-process runner, import lint,
  field query), `src/lambda-document-render.ts`, `src/handlers/document-templates.ts`,
  `src/handlers/documents.ts` (generate), `prisma/schema.prisma` (**hot**),
  `authz/actions.ts` + `cedar.schema.json` (**hot**), `src/lib/openapi-spec.ts`.
- Templates: `apps/api/src/document-render/stdlib/pegasus/esign.typ`,
  `.../templates/{rights-receipt,estimate,bill-of-lading}/main.typ`, vendored fonts.
- infra: new render Lambda + isolated VPC subnet in the documents stack;
  `api-stack.ts` (invoke permission, flag).
- SDK: `packages/workflows-sdk-python` (`templates` commands, MCP resources, README).
- Side effect: new native dependency `@myriaddreamin/typst-ts-node-compiler` in the
  lockfile (needs explicit approval under the dependency rule).

## Risks

- Native binary in a Lambda bundle: a CJS/ESM/native packaging trap (see
  `project_lambda_esm_bundling_init_crash`, `project_cdk_bundling_and_playwright_root_resolution`).
  Mitigate with a deploy-smoke render in CI.
- Typst version upgrades can change layout. Templates pin a renderer version, and
  stored PDFs are never re-rendered.
- `typst-ts-node-compiler` is a community binding (Myriad-Dreamin), not the Typst
  team's. Fallback: shell out to the official `typst` CLI binary in the same Lambda.
