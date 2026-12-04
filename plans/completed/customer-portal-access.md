# Customer portal, Phase 1: portal shell + access

**Branch:** `feat/customer-portal-access`, worktree `../pegasus-customer-portal-access`.
**Master plan:** `plans/todo/customer-portal.md` (merged with #1019). Decisions D1-D10
live there; this file covers **Phase 1 only**. E-sign is Phase 2 and needs the
generator's Phase 2 (generation API + stored documents).

**Goal:** a workflow can create (idempotently) one portal link per order with a
contact snapshot, and get back a URL it sends itself (D6). The customer opens
`/portal/<token>`, gets a one-time code sent to the contact on file, verifies, and sees a
tenant-named home page with the order reference and an (empty for now) task list.
Staff can see the link, its tasks and its audit trail on the order.

## Kickoff decisions (2026-12-03)

- **K1 Copy crew links, don't generalise them.** The models, limits, token and code
  helpers follow `CrewAccessLink` / `lib/crew-link.ts` /
  `handlers/crew-link-public.ts`. Opaque token helpers come from `lib/opaque-token`.
  Prefixes `cpl_` (link) and `cps_` (session). One uniform 404 for every inactive link.
- **K2 Subject = the caller's order reference** (`orderRef` string, unique per tenant
  with the link) plus a **contact snapshot** (name, email, optional phone) from the
  caller (D10). Pegasus does not read legacy MSSQL for the portal. A repeat `PUT` with
  the same contact is a no-op and returns the same URL (D8). A `PUT` with a
  **different contact** keeps the token but **kills every pending code and session**
  on the link and audits `contact.changed` with the before and after. The new contact
  must then verify, so a code already sent to the old address stops working.
  _Departure from the master plan, which assumed an unchanging snapshot._
  Limits copied from crew links, plus a **per-address daily cap** across all links,
  because callers supply the address.
- **K3 Code delivery:** email through **SES** by default (D4). SMS through the
  tenant's RingCentral is used only when the link's channel is `sms` and a phone is
  on file. The code email is the only mail Pegasus sends (D6). It reuses what the
  invite-email rollout already built in dolas-infra:
  - the verified domains `pegasus-qa.dolas.dev` (staging) and `pegasus.dolas.dev`
    (prod);
  - the configuration set `pegasus-invite-emails`, with the bounce/complaint SNS
    topic and alarms;
  - the SSM parameters `/dolas/pegasus/email/{from-address,identity-domain,configuration-set}`.

  The sender is `no-reply@<domain>`, and the display name is the tenant's name (the
  P4 default, adopted). Both accounts were still in the SES sandbox at the last check
  (2026-06-08). Until production access is granted, codes reach only verified
  addresses.

- **K4 `PortalTask` (and `PortalOtp`) tables now.** Neither is in the master plan's
  Phase 1 list. Adding them now is an addition, not a change of design, with kinds limited to what exists (none creatable in
  Phase 1; `esign` lands in Phase 2). The home page and the list API already read
  it, so Phase 2 adds rows, not plumbing.
- **K5 Flag `CUSTOMER_PORTAL_ENABLED`**, wired in CDK: staging on, prod off. The public
  surface 404s and the m2m routes answer 404 when off.
- **K6 Scope cut: no tenant logo or colours in Phase 1.** The master plan promised
  "tenant logo and colours", but the schema has no logo or colour fields. Phase 1
  shows the tenant's name. Branding is a separate, later change.

- **K7 The link token is sealed with KMS so a repeat ensure returns the same url.**
  Lookup still uses the hash only. The ciphertext uses the workflow-token key the API
  Lambda already holds, with the context `{purpose: 'portal_link', tenantId}`, so a
  database read alone never yields a usable token. Crew links don't need this,
  because they mint a fresh link on every share.
- **K8 Grants.** `ManagePortalLink`: workflow_runtime (and tenant_admin). `ReadPortalLink`:
  the viewer baseline and workflow_runtime. **Not** integrations: D6 says workflows
  create links. A read never returns the url, so a read-only viewer can't open a
  customer's portal.
- **K9 SDK names follow the client's flat style:** `ensure_portal_link`,
  `get_portal_link`, `revoke_portal_link`, not the master plan's `portal.*`.

## Checklist

- [x] Prisma (additive): `PortalLink`, `PortalOtp`, `PortalSession`, `PortalAudit`,
      `PortalTask`. Migration `20261203232815_customer_portal`, five `CREATE TABLE`s.
      `PortalLink`/`PortalTask` are tenant-scoped in `lib/prisma.ts`.
- [x] `lib/portal-access.ts`: limits, code helpers (reused from crew links), URL,
      flag, hints. KMS seal and the SES code email sit behind `PortalDeps`, swapped
      in tests.
- [x] `handlers/portal-public.ts` (`/api/public/v1/portal`): `otp`, `verify`, `home`.
      Mounted pre-tenant; on the base-client allowlist. The audit trail records the IP
      from API Gateway's `requestContext`, which the caller can't forge, and the user
      agent.
- [x] `handlers/portal-links.ts`: `PUT /api/v1/portal/links`,
      `GET /api/v1/portal/links/:orderRef`, `POST .../revoke`. Cedar actions + schema + grants (K8). OpenAPI for all six routes.
- [x] Infra (`bin/app.ts`, `api-stack.ts`):
  - the flag (staging only), the URL, `PORTAL_EMAIL_FROM_ADDRESS`
    (`no-reply@<env domain>`) and `PORTAL_EMAIL_CONFIGURATION_SET`
    (`pegasus-invite-emails`);
  - `ses:SendEmail` pinned by `ses:FromAddress`;
  - `X-Portal-Session` in both CORS lists (API Gateway and Hono).
- [x] SDK 0.74.0: three methods, harness entries, README section, CHANGELOG. The MCP
      `pegasus://reference/api` resource is generated from docstrings. No CLI command:
      portal links are a runtime call, like `create_feedback_request`.
- [x] tenant-web `/portal/$token`: code gate (email or SMS wording), home with open
      tasks. `/portal/` is excluded from support-thread page capture, like `/c/` and
      `/f/`.
- [x] Tests:
  - API integration `handlers/portal.test.ts` (18, real Postgres);
  - lib unit `lib/portal-access.test.ts` (9, including SES/KMS command shapes);
  - CDK (4);
  - SDK `tests/test_portal.py` (5) + harness dry-run parity;
  - page `routes/portal.$token.test.tsx` (6);
  - viewer permission sets updated.
- [x] DECISIONS / PATTERNS / GOTCHAS; master plan status updated.

## Deferred (with reason)

- **Ops read-only panel on the order.** The API (`GET /api/v1/portal/links/:orderRef`,
  ReadPortalLink) is in. The panel needs a decision on which order screen hosts it:
  orders live in legacy MSSQL, and tenant-web has no single order page. Next PR.
- **API + browser e2e.** Crew links have none either. The integration suite runs the
  real routers against Postgres. Add e2e with the Phase 2 signing flow, where a
  browser test pays for itself.
- **Measured SES behaviour.** The SES and KMS calls are tested only for request shape.
  The real send is unverified until staging (sandbox: verified recipients only). The
  `identity/*` resource for sandbox recipient authorisation is from memory; the AWS
  docs tools were down.

## Blocked / owed outside this branch

- SES production access + DMARC (Phase 0): needs Steve's AWS SSO. Until then the real
  sender can only reach verified addresses.
- Staging smoke of the Typst render Lambda (PR #1020), also needs AWS SSO.
- Archive `plans/completed/typst-render.md` after that smoke.
- Staging smoke of this branch after merge: ensure a link with a verified address,
  receive the code, sign in.

## After merge (2026-12-04)

- **#1023 broke Deploy.** Staging's api Lambda environment measured 4118 bytes, over
  Lambda's 4 KB cap. **#1027** dropped `CUSTOMER_PORTAL_PUBLIC_WEB_URL` (the url falls
  back to the crew-link, then the feedback origin) and `PORTAL_EMAIL_CONFIGURATION_SET`
  (now a code constant). **#1028** moved the Temporal platform key to a runtime
  Secrets Manager read for headroom. GOTCHAS records the cap.
- **SDK 0.74.0 published** (`sdk-python-v0.74.0`, release run success).
- **Staging smoke PASSED.**
  - Link `SMOKE-PORTAL-1` was ensured through the SDK (`qa` profile): created, KMS
    seal OK, url on the crew-link origin.
  - The code email arrived from `no-reply@pegasus-qa.dolas.dev` at a
    sandbox-verified address. Steve signed in and saw the home page.
  - Audit trail: `link.created` → `otp.sent` → `otp.verified`, with the API Gateway
    source IP and user agent.
  - The link was revoked afterwards.
