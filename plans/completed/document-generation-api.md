# Document generation, Phase 2a: generate API + stored documents

**SHIPPED** as #1034 (2026-12-06), SDK 0.76.0. Phase 2b (e-sign) is
`plans/in-progress/esign.md`.

**Branch:** `feat/document-generation-api` (removed).
**Master plans:**

- `plans/todo/document-generation-typst.md`, Phase 2;
- `plans/todo/customer-portal.md`, Phase 2. That phase is split: **2a** (this file)
  generates and stores documents; **2b** adds e-sign on top.

**Goal:** a workflow posts the contract JSON for a platform kind. The API validates it,
renders it through the sandboxed render Lambda (#1020) and stores the PDF bytes
**immutably**. It records a `GeneratedDocument` with every hash needed to prove later
what was rendered, and emits `document.generated`. Nothing is signed yet.

## Decisions (Steve, 2026-12-04)

- **Two PRs:** 2a (this file), then 2b (e-sign).
- **Object Lock:** Governance mode in every env, 3-year default retention (D9). The
  locked bucket lands in **2b**, with the signed records; see K2.
- **PDF library for 2b:** `@cantoo/pdf-lib` (MIT, a maintained pdf-lib fork; 2.11.1,
  2026-09-15). It isn't used in 2a.
- **Signature adoption (2b):** typed (in a bundled OFL script font) plus drawn.

## Kickoff decisions (mine, for review in the PR)

- **K1 New `GeneratedDocument` model; `Document` is not reused.** `Document` is built
  around uploads (`uploadedBy` is a TenantUser, plus a PENDING_UPLOAD lifecycle). A
  generated document is immutable: no `updatedAt`, and no update path at all.
  - Fields: `tenantId`, `kind`, `subjectRef?`, `requestKey?`,
    `templateSource` (`platform`), `templateSha256`, `typstVersion`,
    `rendererPackageVersion`, `dataSha256`, `pdfSha256`, `pageCount`, `sizeBytes`,
    `fields` (Json), `s3Key`, `s3VersionId`, `createdBy` (principal), `createdAt`.
  - Indexes: `@@unique([tenantId, requestKey])`, `@@index([tenantId, subjectRef])`.
- **K2 Storage: the existing documents bucket**, prefix `generated/<tenantId>/<id>.pdf`.
  - That prefix avoids `/original/` (the converter Lambda's trigger) and `blobs/` (the
    7-day expiry).
  - The row stores the S3 `VersionId` and the PDF's SHA-256. Reads fetch that exact
    version and verify the hash.
  - The Object Lock bucket stays in 2b. Lock configuration can't be undone, and CDK
    creates the bucket in prod on merge whatever the flag says. D9's retention covers
    signed records, not every draft render.
- **K3 The renderer resolves platform templates itself.** Only the render Lambda's
  bundle carries them. `RenderRequest` gains `platform: {kind}` as an alternative to
  `files`, and the result returns a `templateSha256` of the files used. That hash is
  the template identity until Phase 3 adds versioned tenant templates.
- **K4 Data contracts are Zod schemas per kind.** `z.toJSONSchema` (already used in
  `reporting/registry.ts`) emits the published JSON Schema, so there's no `ajv`.
  Tests check that every `sample.json` validates and renders, and that a payload with
  only the required fields renders.
- **K5 Kinds in 2a: `rights-receipt` and `estimate`.** `bill-of-lading` is refused
  with `KIND_NOT_AVAILABLE` until 2b adds its legal guards (the 3-day rule and the
  valuation group). G3 puts the estimate first.
- **K6 Retries.** Callers are workflow activities, which retry, so generate takes an
  optional `requestKey`, unique per tenant.
  - Same key and same `dataSha256`: return the stored document (200,
    `created: false`).
  - Same key, different data: 409 `REQUEST_KEY_CONFLICT`.
- **K7 Timeouts.** The API Lambda times out at 29 s, inside the HTTP API's 30 s. The
  render compile is capped at 10 s, and the API's invoke uses a 20 s client timeout.
  A render error comes back as 422 with its diagnostics, never as a 500.
- **K8 Routes.** Generated documents are **not** under `/documents`. That prefix
  belongs to the session-only document-management handler, and a second sub-app
  there would put its middleware in front of those routes, the #447 shadowing
  bug.
  - `GET /api/v1/document-kinds` and `/:kind`: schema, sample, field kinds.
    **Public**, like `/event-catalog`: it describes the platform, not tenant data, and
    the SDK's MCP server reads it without credentials.
  - `POST /api/v1/generated-documents` (`GenerateDocument`, m2m + session).
  - `GET /api/v1/generated-documents/:id` (`ReadGeneratedDocument`): metadata and a
    5-minute presigned URL, issued after the hash check.
- **K13 The samples are bundled into the API as JSON imports.** Only the render
  Lambda's bundle carries the template assets, so the API can't read `sample.json`
  from disk. A test pins the bundled copy to the template's own file.
- **K14 The render env goes on the api function only**, not through
  `addApiEnvironment`, so the assistant and support-triage functions don't carry it.
- **K9 Grants.** Generated PDFs hold customer data, so neither action goes on the
  viewer baseline.
  - `GenerateDocument`: workflow_runtime and the admin persona.
  - `ReadGeneratedDocument`: workflow_runtime and the admin persona.
- **K10 Event `document.generated`:** `{documentId, kind, subjectRef, pdfSha256,
pageCount}`, added to the event catalog.
- **K11 Env budget.** Staging's api env is 3,686 of 4,096 bytes after #1028. This adds
  `DOCUMENT_GENERATION_ENABLED` (about 41 bytes) and `DOCUMENT_RENDER_FUNCTION_NAME`
  (about 97), for about 3,824 in total. `DOCUMENTS_BUCKET_NAME` is already set. The
  flag is on in staging only.
- **K12 SDK** (next free version at merge; `feat/task-queue-predicates` also claims
  0.74.0, already taken):
  - `generate_document(kind, data, *, subject_ref=, request_key=)`;
  - `get_generated_document(id)`;
  - `document_kinds()` and `document_kind(kind)`;
  - README, CHANGELOG, the offline harness and OpenAPI. The MCP reference comes from
    the docstrings.

## Checklist

- [x] Renderer: `platform` request form, `templateSha256`, tests (render suite 51).
- [x] Prisma `GeneratedDocument` + migration `20261204053236_generated_documents`
      (additive: one table, three indexes, RESTRICT FK); tenant-scoped list.
- [x] `lib/document-kinds.ts`: Zod contracts, JSON Schema, samples. The tests check
      that each sample validates and that a required-fields-only payload renders.
- [x] `lib/document-generation.ts`: validate, invoke the renderer, put to S3 with a
      SHA-256 checksum (VersionId), persist + `document.generated` in one
      transaction. A requestKey race is answered as a replay.
- [x] Handlers, Cedar actions/schema (`workflow_runtime` grants), OpenAPI (4 routes),
      event catalog.
- [x] CDK: flag (staging only), render invoke grant + function name on the api
      function only, tests (157).
- [x] SDK 0.76.0 (#1032 took 0.75.0): `generate_document`, `get_generated_document`, `document_kinds`,
      `document_kind`; README, CHANGELOG, harness; tests (764).
- [x] Tests:
  - integration `handlers/generated-documents.test.ts` (9, real DB);
  - unit: document-generation (8), document-kinds (7);
  - the full API suite: 6,055.
- [ ] Visual review of the three PDFs with Steve (carried from Phase 1). They are
      rendered locally; the estimate's liability notice is still `TEXT PENDING` (STB
      released-rates text, 375.401(g)), which blocks real use, not 2a.
- [x] Staging smoke after merge (2026-12-06): a rights receipt generated through the
      SDK in 2.6 s, read back with a matching hash; S3 VersionId present and S3's
      ChecksumSHA256 equal to pdfSha256; requestKey replay and conflict; BOL refused.

## Owed to 2b

The Object Lock bucket (Governance, 3 years); `@cantoo/pdf-lib`; consent;
viewer/overlay; typed and drawn signatures; stamp + certificate; the BOL guards;
`document.signed`; SDK e-sign methods; counsel review before the prod flag.
