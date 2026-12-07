# Customer portal Phase 2b: remote e-sign

**Branch:** `feat/esign`, worktree `../pegasus-esign`.
**Master plans:** `plans/todo/customer-portal.md` Phase 2 and
`plans/todo/document-generation-typst.md` Phase 2. 2a (#1034, generate + store) shipped
2026-12-06.

**Goal:** a workflow generates a document (2a), then creates an `esign` task on the
order's portal link. The customer verifies the code and opens the actual PDF. The first
time, they accept the e-records disclosure. They then fill their fields, adopt a
signature (typed or drawn) and sign. The server stamps a copy, appends a completion
certificate and stores it in an Object Lock bucket. It closes the task and fires
`document.signed`. Everything is behind `CUSTOMER_PORTAL_ENABLED` and
`DOCUMENT_GENERATION_ENABLED` (staging only). Counsel review comes before any prod flag.

## Decisions (Steve, 2026-12-04)

- Object Lock: **Governance** mode in every env, 3-year default retention.
- `@cantoo/pdf-lib` (CJS build available, so not the #594 ESM INIT crash).
- Signature adoption: **typed + drawn**.

## Kickoff decisions (mine, for review in the PR)

### Records

- **E1 New tenant-scoped models, not children of `PortalLink`.** Links are reissued and
  cascade from the tenant, but a signing record must outlive its link. Each record
  snapshots what it proves.
  - `EsignConsent`: tenantId, linkId (no cascade), disclosureVersion, textSha256,
    contact snapshot, ip, userAgent, acceptedAt.
  - `SigningRecord`:
    - task, generated document, consent;
    - signer name and contact, plus the verification channel and destination;
    - adoption (method, typed name or stroke-data SHA-256);
    - `values` JSON and the audit-trail snapshot;
    - `originalSha256`, `signedSha256`, s3Key/VersionId, retainUntil, signedAt.
  - `@@unique(taskId)` makes signing single-shot (E9).
- **E2 Signed-records bucket** (documents stack): versioned, Object Lock enabled,
  default retention **GOVERNANCE 1095 days**. SSE-S3, block public access,
  enforce SSL, RETAIN on delete.
  - It is created in prod on merge, whatever the flags. Lock configuration can't be
    undone, which is why this PR is reviewed before merge.
  - Per-tenant upward retention (D9) is **deferred**: every object gets the bucket
    default. Adding a tenant setting later only sets a longer per-object
    retain-until date.
- **E3 BOL load date is data, not caller input.** The BOL contract gains
  `bol.loadDate` (YYYY-MM-DD, required), and it is persisted on the
  `GeneratedDocument`, so the guard reads what was rendered.
  - New nullable column `load_date`, additive.

### Fields

- **E4 Fields carry a `stage`.** The stdlib `field(..., stage:)` takes `"pre-move"`
  (the default; signed remotely in the portal), `"origin"` or `"destination"` (in
  person, so on paper until the driver-app phase). `EsignField.stage` is optional and
  defaults to `pre-move`, so 2a rows keep working.
  - The portal shows only `signer: shipper` + `stage: pre-move` fields.
  - BOL template:
    - new pre-move block "Shipper signature before loading (49 CFR 375.505(h))" +
      date;
    - the valuation choice and initials stay pre-move;
    - the origin signatures and the inventory acknowledgement become
      `stage: "origin"`;
    - `inventory` becomes optional ("taken at origin" when absent).
  - BOL becomes `generatable`, still with the draft banner and the STB valuation
    text still `TEXT PENDING`.
- **E5 Carrier fields stay blank.** The certificate and `document.signed` say
  **"signed by the shipper"** (`signers: ["shipper"]`), never "fully executed".

### BOL guards

- **E6 The 3-day rule (375.505(h)) is checked twice:**
  - at task creation: 409 `BOL_TOO_LATE`;
  - **again at sign time**: refused, with the task left open for the carrier to
    handle.
  - Rule: `loadDate − today ≥ 3 days`, comparing UTC calendar dates. For US evenings
    the UTC date is already tomorrow, so the error is always toward refusing.
- **E7 Valuation group:** `create_esign_task` refuses a BOL whose fields lack a
  pre-move `choice:valuation` group. At sign time a choice group needs exactly one
  option, and "sign all" can't skip it, because every required field and group is
  validated server-side.

### Stamping

- **E8 Stamping runs in the render Lambda (sandboxed, no DB or S3), not the API.** The
  API bundle has no fonts (K13), and the drawn signature is customer input.
  - A new request form `stamp` carries:
    - the original PDF (base64);
    - the fields, values and adoption;
    - the certificate data.
  - Typst renders a **stamp sheet**: one page per field value, sized exactly w×h,
    plus the certificate pages. That covers:
    - typed names in a bundled OFL script font;
    - drawn signatures as vector strokes;
    - dates, text and choice ticks.
  - `@cantoo/pdf-lib` then embeds each sheet page onto the original at the field
    box (`yPdf = pageHeight − y − h`) and appends the certificate.
  - pdf-lib needs no custom font (no fontkit), and no image bytes are ever parsed:
    **drawn signatures arrive as strokes** (≤ 2,000 points, normalised 0..1), not
    PNG.
- **E9 Sign is single-shot.** One transaction claims the `SigningRecord` (unique
  taskId, status `signing`) before anything is written to the locked bucket.
  - A second submit gets 409.
  - A failed stamp or put deletes the claim. A put that succeeded but whose
    finalisation failed is finished on retry from the stored version, so no
    orphaned 3-year object is left behind.
- **E10 Integrity:**
  - The original's bytes are re-read at its exact S3 version and re-hashed before
    stamping.
  - The certificate prints the original SHA-256 and the hash of the stamped pages.
  - The file's final SHA-256 can't print inside itself. It goes in the record, the
    event, the API and S3 `ChecksumSHA256`.
  - Reads re-hash before issuing a URL (as in 2a).

### Portal and API

- **E11 Disclosure** is a versioned constant (`esign-disclosure-v1`, DRAFT, counsel
  review). It covers paper copies (no fee), withdrawal, scope, contact updates and
  hardware/software needs, with the tenant name interpolated. The text's SHA-256 is
  stored per acceptance.
  - It is accepted only **after** the customer opened the task's actual PDF:
    `document.viewed` is audited, and the server refuses consent without it. That is
    7001(c)'s "reasonably demonstrates".
  - Withdrawal is by contacting the company (the text says so). A self-serve
    withdraw button is deferred.
- **E12 Public portal routes** (session). The handler uses `rootDb`, so every query
  filters `linkId` + `tenantId`, and a cross-link test pins it.
  - `GET /:token/tasks/:taskId`: the document, the pre-move shipper fields and a
    5-minute URL to the hash-checked original. It audits `document.viewed`.
  - `GET|POST /:token/consent`.
  - `POST /:token/tasks/:taskId/sign` takes `{adoption, values, agree:true}`.
    Validation:
    - only shipper pre-move field ids;
    - every required field present;
    - exactly one per choice group;
    - size caps;
    - the date is **server-set**.
  - `GET /:token/tasks/:taskId/signed`: a URL to the signed copy (D6: download, no
    email).
- **E13 m2m:**
  - `POST /api/v1/portal/links/:orderRef/esign-tasks {documentId, title?, dueAt?}`
    (`ManagePortalLink`). It is idempotent per (link, document). It checks:
    - the document's tenant;
    - at least one pre-move shipper field;
    - the BOL guards.
  - `GET /api/v1/signing-records/:id` (new `ReadSigningRecord`, `workflow_runtime`):
    metadata + a URL to the signed copy.
  - `document.signed` `{signingRecordId, documentId, taskId, orderRef, kind,
originalSha256, signedSha256, signers}` goes in the catalog. Workflows await it
    with the existing event-routed signals (`correlation_path="payload.orderRef"`).
- **E14 tenant-web `portal.$token`:**
  - task view with lazy-loaded `pdfjs-dist` (same version as api);
  - overlay inputs at the field boxes;
  - consent screen;
  - adopt (typed preview or a canvas that captures strokes);
  - Sign;
  - download.
  - Mobile-first.
- **E15 SDK** (next free version at merge):
  - `create_esign_task`, `get_signing_record`;
  - README section on awaiting `document.signed`;
  - CHANGELOG, harness, CLI `--help` via the existing `documents` group, MCP via the
    kinds resource text, OpenAPI.
- **E16 E2E deferred.** The OTP is hashed and goes only to SES, so a browser spec
  would need a test-only code hook. Every staging-gate run would also leave a 3-year
  locked object. Coverage comes from:
  - API integration (real DB, a fake renderer and an in-memory locked store);
  - render tests stamping real templates;
  - component tests;
  - the staging smoke below.

## Checklist

- [ ] Render: `stage`, the stamp form, the stamp sheet + certificate templates, the
      script font, tests that stamps land in their boxes on real templates.
- [ ] BOL: contract (`loadDate`, optional inventory), template blocks, generatable.
- [ ] Prisma: `EsignConsent`, `SigningRecord`, `generated_documents.load_date`;
      tenant-scoped list.
- [ ] `lib/esign/*`: disclosure, value validation, 3-day rule, sign orchestration.
- [ ] Handlers: portal public (task, consent, sign, signed), m2m esign-tasks +
      signing-records; Cedar; event; OpenAPI.
- [ ] CDK: locked bucket, grants, env on the api function only; measure env.
- [ ] tenant-web: viewer, overlay, consent, adopt, sign, download.
- [ ] SDK + discovery surfaces.
- [ ] Staging smoke: a real portal sign; `head-object` shows GOVERNANCE + retain-until;
      versioned download hash; `document.signed` received.
- [ ] Counsel review of the disclosure + certificate (gate for the prod flag; not this
      PR).
