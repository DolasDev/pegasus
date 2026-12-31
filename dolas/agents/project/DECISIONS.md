# Architectural Decisions

- **The API decides which screens a user gets; clients show feature keys, never role names (Steve, 2026-12-30)**: Web and mobile each worked visibility out from role names, tenant settings and the driver mapping, so the lists drifted and installed phones kept old rules. `apps/api/src/lib/features.ts` now combines all three into `features`. Operations keys come from the existing role lists for now; real Cedar actions, one read action per screen, are phase two. Tenants cannot edit access, but should be able to eventually through Cedar, so nothing may depend on clients knowing roles. Mapping roles straight to screens was rejected: a role is only one of the three inputs. Plan: `plans/completed/70fc8356-screen-access-api.md`; next phases: `plans/todo/screen-access-cedar.md`.
- **GSD (get-shit-done) removed; `plans/` + `workstream-*` is the only planning workflow (Steve, 2026-12-22)**: GSD was vendored once per AI tool (8 copies, about 1,710 files, 30% of the repo), last used for the mobile login milestone (2026-03-31), and its planning, state and ship commands competed with ours. `.planning/` went with it; both are in git history before this change. Do not reinstall it, and do not vendor a framework per AI tool. The `.betterleaksignore` GSD fingerprints stay because they match an old commit that is still in history. "GSD p.N" in `docs/domain-reference` and `packages/domain-reference` cites a SIRVA document and is unrelated. The status line is now per user, not committed: the recommended one is the `claude-hud` plugin (`claude plugin marketplace add jarrodwatts/claude-hud`, `claude plugin install claude-hud@claude-hud`, then `/hud`). Use 0.15.0 or later, since earlier versions have command-execution advisories.
- **YAGNI governs design choices**: When picking between options, prefer the idiomatic, flexible, resilient path — but only for capabilities the current milestone actually needs. Do not add tables, columns, variants, endpoints, queues, flags, or abstractions for hypothetical future requirements. If a second use case appears later, extend then. "Flexible" means the design can be extended without rewrites, not that every extension point is pre-built. When in doubt, ship the narrower surface.
- **Turborepo with npm workspaces**: Chosen for monorepo orchestration, parallel builds, top-level scripts, and fast caching.
- **Serverless AWS Backend**: Using AWS CDK to provision Lambda and API Gateway for the backend (`apps/api`).
- **Separation of Domain and Handlers**: `packages/domain` is strictly pure TypeScript with zero dependencies. Handlers (`apps/api`) invoke this domain logic instead of embedding it.
- **Edge-Ready API**: Uses Hono as the HTTP framework to keep Lambda instances fast and lightweight.
- **PostgreSQL on Neon**: A serverless database solution managed via Prisma ORM (`db:generate`, `db:migrate`).
- **Client-Side SPA Architecture**: `apps/web` (Tenant view) and `apps/admin` (Administrative view) are independent React 18 SPAs bundled with Vite and Tailwind CSS.
- **Runtime Config via /config.json**: Both SPAs fetch `/config.json` at boot instead of reading `VITE_*` env vars. CDK generates the file at deploy time using `s3deploy.Source.jsonData()` with resolved CloudFormation tokens. Local dev copies `public/config.json.example` → `public/config.json`. This eliminates build-time URL baking, `sed` manipulation, and SSM reads from `deploy.sh`.
- **Pegasus-Services integration uses polling, not WebSockets**: The legacy `WebSocketConnectionManager` and `EventPublisher` Lambdas (which pushed DynamoDB stream events to WS subscribers) are being dropped in the Hono migration. The Python integration service will poll `GET /api/v1/events/:eventType` on a timer instead. Rationale: the service already had a polling path; adding a WebSocket API Gateway stack adds CDK complexity and operational surface area for minimal latency gain given the non-realtime nature of move management events.
- **Move chat is built in-house, polled, and delivered through the push forwarder (2026-10-19)**: Internal per-move chat (a room per legacy order; employees + the move's assigned drivers) is our own Postgres tables (`ChatRoom`/`ChatMessage`/`ChatRoomMember`) behind `/api/v1/chat`, not a chat SaaS (Stream/Sendbird would hold the store outside our tenant isolation, Cedar, reporting and SDK, for a scale problem a tenant of tens-to-hundreds of users doesn't have) and not Teams as the hub (contract drivers aren't in the tenant's M365). Live updates are **polling** (3 s while a room is open, 15 s for the inbox; tenant-web's `ChatAlerts` keeps the inbox poll running in hidden tabs to drive its pop-up, chime, title count and desktop notifications) — the polling-not-WebSockets stance above still holds; a managed pub/sub (AppSync Events) can be added later without a data-model change. Pushes are enqueued in the post's transaction and the API then **kicks `PushForwardFunction` asynchronously** (`lib/push-forward-invoke.ts`) so they arrive in seconds — the API never calls Expo itself, because `expo-server-sdk` is ESM-only and would crash the CommonJS API Lambda at INIT (#594; guarded by `expo-sdk-import-guard.test.ts`). The forwarder now **claims** each outbox row (compare-and-set on `nextAttemptAt`, no raw SQL) so kicked and scheduled runs never double-send. Access: role decides scope (any non-`driver` role = every room); a driver-scoped login reaches an order through its admin-set `TenantUser.longhaulDriverId` (trip activity) or `localDriverEmployeeId` (`LocalDispatchJobs.driver_id1/2`) — two fields because the numbering spaces collide on different people at some tenants. The cloud principal is the authority; helpers are deferred. Plan: `plans/in-progress/move-chat-api.md` (archives after Phase 4).
- **Online payments go through Stripe Connect with the TENANT as merchant of record (Steve, 2026-12-02)**: Each tenant gets its own connected account, created through Stripe-hosted onboarding (business details + bank account), and payments settle to it; Pegasus never holds funds. The account uses controller properties (`fees.payer=account`, `losses.payments=stripe`, `requirement_collection=stripe`, `stripe_dashboard.type=full`, the Standard equivalent), not the legacy Express type, and charges will be **direct** charges with `application_fee_amount`. Rejected: destination charges, because Stripe debits the PLATFORM for refunds, disputes and negative balances on those even with `on_behalf_of`, and moves are $3k-$20k in a dispute-prone industry. Also rejected: bring-your-own-processor (one integration per processor, no revenue share). Steve confirmed the merchant-of-record model on 2026-12-03; Stripe has not yet confirmed this setup is available to our platform (plan Q0). **Only Stripe-recommended onboarding (Steve, 2026-12-03): no Connect OAuth** to link an existing Stripe account, because Stripe says OAuth isn't recommended for new platforms. Tenants who already use Stripe reuse their details through networked onboarding into a new account (plan D12); `connectedAccountParams` in `apps/api/src/lib/stripe/client.ts` holds the configuration in one place. Payments attach to **legacy order numbers**, not the Postgres `Invoice` (RVS invoices live in pegII `invoicemaster`). The platform fee is per-tenant data defaulting to 0, admin-managed only. The Stripe client is a small `fetch` client (no `stripe` package), and the platform keys are one JSON secret `pegasus/<env>/stripe/platform`, loaded lazily so a missing secret is a 503, never an INIT crash. Plan: `plans/in-progress/online-payments.md`.
- **Support is built in-house: a tenant user's threads with the platform operator, alerts over SNS, GitHub as the work-item record (Steve, 2026-11-24)**: Support chat is ours (`SupportThread`/`SupportMessage`, tenant-scoped models), not a bought widget (Crisp, Chatwoot, Intercom, Plain, Pylon were surveyed). None of them connects chat to a labelled GitHub issue and an agent PR, so the glue would be custom anyway, and a vendor would add a second inbox and a subprocessor holding tenant data. It is **not** move chat: the operator is a platform admin (Cognito `sub`, `/api/admin/support`, base client across tenants), not a `TenantUser`. **A thread is visible only to the user who opened it**; anyone else gets 404, never 403. Cedar grants `ReadSupport`/`PostSupport` to every principal (`57-support-shared.cedar`), and the SPA keys the Help entry off the `support` capability, because the grant exists even where `SUPPORT_ENABLED` is off. **Operator alerts go through the `pegasus-support-alerts` SNS topic** (email subscription, same address as `alarmEmail`). The API has no platform email sender: SES is wired only into Cognito invites. An alert carries tenant + subject + admin link, **not the message body** (a thread opened without a subject takes its first line as the subject, so a one-line message does reach the email). It is best-effort after commit and debounced (`shouldAlertOperator`: a new thread, the ball coming back, or 30 min since the last alert). The admin inbox is the source of truth. A customer sees the operator only as "Pegasus support". Later phases add AI triage that drafts an issue for Steve to approve, then agent work started **only by Steve's `agent:*` label** on that GitHub issue. Customer text never triggers an agent. Plan: `plans/in-progress/support-channel.md`.
- **Support AI triage drafts for the operator only; it never talks to the customer (Steve, 2026-11-25)**: For each customer thread, one model call drafts a work item (`bug`/`investigation`/`feature`, or `question` when no work is needed) plus a **suggested reply that Steve edits and sends himself** (`SupportWorkItemDraft`, read only by `/api/admin/support`). It is deliberately **not** the assistant loop: triage runs as the platform, reads only the thread it is given, and its only tool is `draft_work_item`, whose input _is_ the draft. So "no data tools" is structural, and there is no tenant permission or loop `mode` to keep in sync. The prompt is platform-owned code (`apps/api/src/support/triage.ts`, `TRIAGE_PROMPT_VERSION`), not a tenant's `AssistantPromptVersion`. Customer text goes in as quoted untrusted data with authors by role only, and the issue fields get contact-detail redaction as a belt. It runs in an async worker Lambda (`SupportTriageFunction`, retries 0, reserved concurrency 5) because a slow model can outlast API Gateway's 29 s, and only where both support and the assistant are on (staging). A close-the-loop message after a fix is likewise pre-filled for Steve to send, never sent automatically. Plan: `plans/*/support-channel.md` (D11–D13).
- **Labor crews are PLATFORM-WIDE, keyed by phone, and reached only through the driver's own link (2026-10-20)**: The mobile Labor module stores a driver's cash-labor crews in Postgres (`Crew` @id = E.164 phone, `CrewLink`, `CrewServiceArea`, `Packer`, `CrewRating`), and **none of it is tenant-scoped**. Every driver at any tenant who adds a number shares one crew: its name, service areas and packers. Anyone linked can edit those, and the `*ByUserId` columns are the edit trail. A nickname and a 1–5 rating with a comment hang off the driver's `CrewLink`. The nickname and comment stay private; the stars show to others only inside two averages, `companyAverageRating` (raters at the caller's tenant, by `CrewLink.tenantId`) and `averageRating` (every tenant). **Both show from the FIRST rating, with the review count (Steve, 2026-12-21)**, replacing the original 3-rater minimum. Accepted consequence: a lone rating is visible as itself, and subtracting the two averages can reveal another company's rating. Ratings given before this change count too (Steve, 2026-12-21), though the app had said they stay private. Rater identity and comments are still never returned. Web shows ratings view-only; they are set in the mobile app. **Access is the link**: `handlers/labor.ts` resolves the caller's own `CrewLink` (`tenantUserId`) before any crew read or write, so a crew you haven't added is a 404. Knowing a number and adding it is the grant, like a phone book. Adds are rate-limited (100 per user per 24 h) so the number space can't be walked. **Accepted consequence (Steve, 2026-10-20):** packer PII entered at tenant A is visible at tenant B to anyone who adds that crew's number. The link keys on `TenantUser.id`, so a driver's list does **not** follow them to another tenant; that is why the app exports `.vcf`/CSV. Cedar grants `ReadLabor`/`WriteLabor` to every principal (`56-labor-shared.cedar`, like chat): there is no role to gate, because a caller can reach only rows they added. Nearest-first search uses the `geo_cities`/`geo_postal_codes` reference tables, which a generated data migration loads (`scripts/generate-geo-places.ts`: GeoNames cities500 for US + CA, Census ZCTA, GeoNames CA FSAs). `$queryRaw` is banned, so the distance math is the domain's `haversineMiles` in JS. The driver app's **Labor** drawer module is the client. It renders the export with the domain's `crewsToVCard`/`crewsToGoogleContactsCsv` and validates packers and crews with the same domain functions the API runs. It reads the address book only when the driver opens the import (`expo-contacts`, read-only; `WRITE_CONTACTS` is stripped). Those two native modules mean the module reaches drivers through an **EAS store build, never OTA**. Plans: `plans/completed/e57eb0c4-labor-crews.md`, and for the averages `plans/completed/dcb9e054-labor-crew-ratings.md`.
- **Labor is recorded on the ACTIVITY, in Postgres, and is tenant-scoped (Steve, 2026-10-23)**: The shipment screen's Labor tab records which crews, and which of their packers, worked each longhaul activity (`LongDistanceDispatchActivity.id`). It is stored in `ActivityLaborCrew` / `ActivityLaborPacker`, keyed by tenant + legacy activity id with no FK to the legacy DB, and both models are in `TENANT_SCOPED_MODELS`. The crew book they point at stays platform-wide. **Nothing is written to legacy SQL Server**, so movemanager doesn't see it. A driver sees and edits only the activities they **own**, using the ETA editor's rule in `lib/longhaul-driver-activity.ts`: the assigned driver wins, and the trip's driver owns an unassigned activity. Other drivers' activities are hidden rather than shown read-only. An Operations role (`lib/longhaul-read-scope`, as for every longhaul driver-data read) sees every activity on the order, read-only unless its own driver mapping owns one. Any other login without a driver mapping gets 403. Only the owner writes, and an `actual_date` does **not** lock it, because packers are recorded after the work. A crew newly assigned must be in the writer's book. One already assigned stays after the driver drops it from the book, because it is the record of who worked the job. Writes are whole-set replace (`PUT /labor/activities/:id`). Rows cascade away if the assigning `TenantUser` is hard-deleted (users are deactivated, not deleted, in practice). Plan: `plans/completed/6f6b7bf6-activity-labor.md`.
- **Drivers enter a shipment's actual weight themselves, opt-in per tenant, and only their entry fires `shipment.actual_weight_entered` (Steve, 2026-12-01)**: `PATCH /onprem/longhaul/driver/shipments/:orderNum/weight` writes `sales.weight`, gated by `operations.driverWeightEntry` (default off). Any driver who can open the shipment may write it (`lib/longhaul-order-ownership`, shared with the shipment read scope). The dispatcher's shadow PATCH and desktop edits emit nothing. MoveManager's `BranchBookedWeightPolicy` is not enforced, as in the web editor. The event fires on every save, changed or not, and a failed emit answers 500: MSSQL and the Postgres outbox can't commit together, and emit-on-change would lose the event on the driver's retry.
- **A driver's "paperwork submitted" is a MoveManager task for the move's financial coordinator, and its completion comes back as an outbox event, not a poll (Steve, 2026-12-02/03)**: The financial coordinator works only in MoveManager, so `POST /onprem/longhaul/driver/shipments/:orderNum/paperwork` creates a legacy task (type `Paperwork Submitted`, due the driver's today) assigned to `sales.fc_id`, else `sales.operations_id` (also when MoveManager answers `UNKNOWN_ASSIGNEE`), else 409. It is not a cloud task or a write to the order. Completing the task in MoveManager writes a `Task.Completed` row to `dbo.Outbox` for tasks with `pegasus_api_task_meta.created_by_api = 1` (desktop `TaskOutboxWriter.vb` after its save, best effort; `ApiTaskRepository.Close` in its transaction). The site relay publishes it as `pegii.task.completed`, and `lambda-integration-event-map` marks the `PaperworkSubmission` received and notifies the driver (`paperwork.received`) in its claim transaction. There is **no backup poll** (Steve): a lost event leaves a submission waiting, and the driver may submit again after 24 hours. v1 says Received only; problems go back by phone or chat. The button shows only with `operations.driverPaperworkSubmit` on AND the site advertising `pegii.tasks.paperwork.v1`. pegII calls act as the driver's own TenantUser (the task routes accept any cloud token; the route checks ownership). Pilot: NW. Plan: `plans/*/driver-paperwork-submitted.md`.
- **My Crew is PRIVATE to the driver, and the trip-accepted auto-assign is a direct call plus a `trip.accepted` event, not an event consumer (Steve, 2026-10-26)**: a driver's own packers are `DriverCrewMember` rows keyed by `tenantUserId` (tenant-scoped), with the packer's fields and identity keys. Anyone else reading an activity (an Operations role) sees only the **names** of the members who worked it, never their phone number or flags. They are **not** a `Crew`: crews are platform-wide and keyed by phone, so anyone with the number could reach a crew, and a login has no phone of its own. On an activity they are `ActivityLaborMember` rows beside the crews. `PUT /labor/activities/:id` takes an optional `memberIds`, and **omitting it leaves the members alone**, so app builds from before My Crew don't wipe them. Removal is **soft** (`removedAt`; Steve chose to keep history): a removed member stays on the jobs they worked and is never assigned again, and re-adding the same identity key restores them. A member flagged `everyJob` is added to the trip's PACK/LOAD/UNPK/RDEL/XDEL activities (Steve's list; `isLaborActivityType`) when `PATCH /onprem/longhaul/trips/:id/status` makes a confirm transition (`isTripConfirmTransition`: 1/2 → 3/4, the same rule `clearReady` uses). Each activity uses its **owner's** crew (`activityOwnerDriverId`). The add is **additive and idempotent** (`skipDuplicates`). It is **best-effort after the MSSQL commit**, like the trip-assignment push: the status lives in SQL Server and can't share a transaction with Postgres. The assignment rows and the new public `trip.accepted` DomainEvent commit together, so an Automation sees the labor the event describes. If the legacy read or the assign fails, the event is still emitted alone (`assigned: []`, `assignFailed: true`). There is no retry, and the driver ticks members by hand. On the Labor tab a member toggle re-reads the activity before its PUT, so it can't drop members the auto-assign added after the tab loaded. It is not hung off the event because the dispatcher only starts tenant workflows (no internal subscriber), and a consumer would add a tick of lag without buying atomicity. Status changes made in the legacy desktop app are invisible to Pegasus and trigger nothing. Tenant-web changes status only through that PATCH (`API.changeTripStatus`); trip-save writes back the `TripStatus_id` its DTO carries and is not hooked. Plan: `plans/completed/65abbd34-my-crew.md`.
- **A crew leader with no login staffs their activities through a crew link gated by a code texted to the crew's phone ON FILE (Steve, 2026-10-28)**: This is the repo's **first unauthenticated write surface onto platform-wide rows**. A crew leader can add, edit and remove `Packer` rows, which every tenant and driver linked to that crew sees. The feedback link, by contrast, writes only a tenant-scoped row. So the link alone grants nothing.
  - **Opening the link:** the leader opens `/c/<token>` (tenant-web, no auth) and asks for a code. The platform texts it to `Crew.phone` through the tenant's RingCentral connection (`sendTenantSms`, with opt-out and dedup). The page never takes a phone number, so a forwarded link is useless without the crew's phone.
  - **The token:** a `CrewAccessLink` (`crl_`, hash-only via `lib/opaque-token`) scoped to tenant, crew and order.
    - A driver's link covers only the crew assignments that driver made. An Operations role's link (`allActivities`) covers all of them.
    - It lasts 14 days. Minting again revokes only the caller's own previous link.
    - It is revoked for good once none of its assignments remain, so re-assigning the crew never revives it.
  - **The code:** 6 digits, 10 minutes, newest only, single use. Five wrong codes burn the link. Limits are 3 codes per link per hour and 10 per crew phone per day, counted in Postgres because the API has no request throttling.
  - **The session:** `crs_`, hash-only, 12 h, sent as `X-Crew-Session` and never a cookie, so no CSRF.
  - **What the page shows:** the activity address, days, arrival window and the order's weights. It shows no customer name or phone.
  - **Steve's choices:**
    - **No texting means no feature.** There is no link-only fallback and no platform SNS sender.
    - **The driver sends the link** from the mobile native share sheet. The platform texts only the code.
    - **The leader may add, edit and remove** their crew's packers.
    - **The leader assigns packers only on activities the driver already gave this crew.**
  - **Pack + Load (Steve, 2026-12-21):** the driver (mobile Labor tab) and the leader (crew page) can put someone on both in one tap.
    - It is a **one-shot action, not stored state**: afterwards, unticking one activity leaves the other alone.
    - The leader is offered it only when the driver gave the crew both activities, so the rule above stands. A driver may add the crew to their own other activity.
    - It is client-side over the existing per-activity PUTs, so the saves aren't atomic. Each starts from a fresh read, and a failure names the activity and re-reads what was kept.
    - Which activities count is `packLoadActivities` in `@pegasus/domain`: every Pack and Load, once there is at least one of each.
  - **Removing a packer is SOFT, everywhere (Steve, 2026-10-28):**
    - A removed packer (`Packer.removedAt`) leaves the crew's lists, counts and export, but stays on the activities they worked.
    - Removal happens through the crew link or the driver's `DELETE /crews/:phone/packers/:id`, which share `lib/labor-packers`.
    - A PUT that omits a removed packer keeps them (`crewSelection`), so app builds that don't show them can't erase history. A removed packer can't be newly ticked (`PACKER_REMOVED`).
    - Adding the same CID number or email restores them. Same rule as My Crew.
  - **Attribution:** writes are attributed to the sharing driver, since `createdByUserId` is required, and recorded in `CrewAccessAudit`.
  - **Rollout:** gated by `CREW_LEADER_LINK_ENABLED`, which is on in staging and prod (prod since 2026-10-30, after #900 deployed green).
  - Plan: `plans/completed/ea689298-crew-leader-link.md`.
- **The company crew list is a tenant-scoped LINK SET over the platform-wide crews; only Operations removes (Steve, 2026-10-23)**: `CompanyCrewLink` (`tenantId`, `crewPhone`, company `nickname`, `addedByUserId`) is in `TENANT_SCOPED_MODELS`. The crew's name, email, service areas and packers stay on the shared `Crew`. A crew on the list is reachable by **every user of the tenant** as if it were in their own book: detail, shared edits, service areas, packers, and assignment to their activities (`requireCrewAccess` in `handlers/labor.ts`). The private extras (nickname, rating, "remove from MY list") still need the caller's own `CrewLink`. Anyone may add a crew **from their own book** (no add budget). Creating one onto the list by phone, and **removing** one, takes an **Operations role**, checked by role name in the handler (`hasOperationsRole`), not Cedar, because the dispatcher personas are deliberate placeholders. An Operations add by phone spends the same 100/day `CrewLinkAdd` budget as the book, so the list is no way around the number-space limit. Steve chose to let drivers edit everything except remove (header, service areas, company nickname, packers). That widens the shared-edit surface from "linked drivers" to "any user at a tenant whose list has the crew". `addedByUserId` is nullable with `ON DELETE SET NULL`: it is provenance, and a hard-deleted user must not empty the company's list. `OPERATIONS_ROLES` lives in `packages/auth` for tenant-web and mobile. The API keeps its own copy (no `@pegasus/auth` dependency, to avoid the CDK bundling path), and `longhaul-read-scope.agree.test.ts` keeps them equal. Clients: the mobile Labor screen (My list | Company; an Operations user who is not a driver sees only Labor + Messages) and tenant-web Operations → Labor (`/driver-planning/labor`). Plan: `plans/completed/a2f87151-company-labor.md`.
- **Document variants via eager derived-asset cache**: On upload, originals land under `.../{documentId}/original/{filename}` and an S3 `ObjectCreated` event triggers a dedicated converter Lambda that generates two fixed variants (`thumb` ~400px, `web` ~2000px) into `.../{documentId}/variants/{kind}.jpg`. Variant state lives in a dedicated `DocumentVariant` table (not JSON on `Document`) keyed by `(documentId, variant)` so the converter can upsert idempotently under S3 event retries. The `GET /:id/download-url` endpoint accepts `?variant=thumb|web|original` and transparently falls back to the original when a variant is `PENDING`, `FAILED`, or unsupported (MS Office / text), echoing a `variantStatus` field so frontends can poll. Originals are never mutated or deleted by the variant pipeline. Rationale: browsers can't render HEIC at all, and full-size originals burn bandwidth on every list/thumbnail render — eager generation covers every screen in the product today without the complexity of a lazy on-demand path.
- **Login tenant resolution is roster-only; `email_domains` dropped (2026-05-17)**: The `tenants.email_domains` array (a login-time tenant-resolution heuristic) was removed entirely — column, GIN index, Prisma field, API schemas, and admin-web UI. The `tenant_users` roster was always the real authorization gate (pre-token and `resolve-tenants` require a roster row regardless), so the domain array only added a fragile, divergent code path — a leftover smoke-test tenant with `email_domains = {gmail.com}` was silently capturing every `@gmail.com` login. Resolution is now a pure roster lookup keyed by the authenticated user. Consequence: **invites are unrestricted** — any email may be invited to any tenant, and roster membership is the sole gate. This is intentional (it keeps cross-org / contractor invites working); there is no "domain not allowed" failure mode at invite or login time.
- **Migrated longhaul handlers reach tenant MSSQL via a dedicated in-VPC executor Lambda (2026-05-18)**: As longhaul endpoints migrate off the on-prem proxy onto the cloud Hono Lambda, they need to query tenant MSSQL on the WireGuard overlay. The main API Lambda has no VPC attachment (it needs public egress for Cognito/Neon/S3, and VPC attachment adds ENI cost + a cold-start penalty on _every_ request). The overlay is only reachable from the WG VPC's isolated subnet, which has no internet egress — so a single Lambda can't have both without a NAT gateway. Decision: migrated handlers stay in the main Hono app (they do the Neon connection-string lookup and author SQL) and invoke a dedicated `mssql-executor` Lambda (`apps/mssql-executor`) that lives in the WG VPC and runs the raw SQL. The connection string is passed in the invoke payload, so the executor needs no Neon access. This mirrors the existing `tunnel-proxy` Lambda exactly and isolates the VPC cold-start cost to longhaul requests. Rejected alternatives: VPC-attaching the main Lambda (penalises all traffic) and a separate API-Gateway-routed Lambda (needs NAT for Neon/Cognito, loses Hono mount-precedence routing). Established by Phase 1 of the longhaul strangler-fig migration.
- **Driver field is locked on In-Progress trips (2026-05-30)**: Restoring legacy parity, `DriverTripDetail` (Planning's PendingTrips pane) renders a read-only "locked" display (lock icon + driver name + "(locked — trip in progress)" subtitle, `data-target="driver-locked"`) when `currentTrip.status?.status === 'In-Progress'`, instead of the Downshift typeahead. A dispatcher can't silently reassign a driver mid-haul, matching the Electron app's behavior. Plan: `plans/completed/longhaul-in-progress-driver-lock.md`.
- **RLS deferred — app-layer guards chosen over Postgres Row-Level Security (2026-06-17)**: Tenant isolation is enforced by the `createTenantDb` Prisma extension (applied per-request in tenant middleware) plus two CI guards: (1) the schema-sync test (verifies every `tenantId` model is acknowledged in `TENANT_SCOPED_MODELS`) and (2) the db-access-guard test (enforces a frozen allowlist of handlers permitted to import the unscoped base client). RLS would require a per-request `SET app.current_tenant` in a transaction wrapper (awkward with pooled Neon connections), a `BYPASSRLS` split for the ~31 cross-tenant call sites used by admin/auth/crons/longhaul, and a multi-week migration. The guards defend the same failure mode (a handler accidentally querying another tenant's data) with ~2 hours of work. Revisit only on a compliance driver (SOC 2 / enterprise due diligence).
- **Workflow visualization = author-declared Mermaid diagram, not code analysis (2026-06-27)**: Published workflows are opaque Python in S3, so the tenant UI can't infer what a workflow does. Rather than statically analyzing the Python (fragile — misses dynamic dispatch, loops, helper indirection) or forcing an in-code step-DSL (invasive), the SDK's `pegasus-workflows diagram` AI-generates a Mermaid flowchart from the source into an author-editable `<source_dir>/workflow.mmd`, embedded in the bundle (so it is covered by `artifactSha256`) and **required** at publish time. The diagram is _author-declared_, so the UI pairs it with a _verified envelope_ built from data the platform actually stores and trusts — triggers + `requiredActions` — so business users see the declared flow next to the platform-guaranteed permission boundary. Trade-off accepted: the diagram is an assertion about the code, not a proof; pinning it to the artifact version + showing the verified envelope alongside is the mitigation.
- **Workflow execution payloads must be PII-free; Temporal payload codec deferred (2026-06-27)**: Developers inspect executions two ways — tenant developers via an in-app, tenant-scoped event-history timeline (the API authz-filters by tenant), and platform engineers via the read-only Temporal Cloud console (full native fidelity). The Temporal Cloud UI has **no per-tenant isolation** (a namespace is cross-tenant), and Temporal stores workflow input/result/history in plaintext, so the console is surfaced only in admin-web (for already-cross-tenant-trusted platform engineers), never in the tenant app. The convention is therefore that workflow inputs/results carry **entity ids, not raw PII** (look details up inside an activity). A Temporal payload codec (client-side payload encryption) is the proper fix and is deferred until this convention can't hold. Cancel/retry are tenant-app-only and gated by new Cedar actions (`CancelWorkflowExecution` / `RetryWorkflowExecution`).
- **The published event catalog IS the record vocabulary, exactly — 33 members, closed, `specVersion` 0.1.0 (2026-09-21)**: The reference model's integration events are `packages/domain-reference/src/vocabulary.ts`'s 31 assertion types plus `FactResolved` and `Correction`, with **no coarser published layer** over them. A coarse published type sitting above the fine one is a _second classification axis_, which `00-shared-decisions.md` §1.1 forbids permanently; the stability that layer was wanted for comes instead from A-TYPE (the `type` names the act, never the outcome, so the vocabulary does not grow with outcomes × reasons), addition-only versioning, and the derived subject/fact-class families used as _filter_ axes rather than as published types. The vocabulary is **closed** rather than EPCIS-style open-by-URI, because E-TYPE rejects an unknown type at the boundary and E-CANON requires a per-type declaration in one place — neither survives tenant-minted types; the accepted cost is DCSA's, where a new enum value is a release event. Two schema faces are published, not one with an optional field, because `recordedAt` is forbidden on capture and mandatory on query. Consumers **validate against the `specVersion` the record carries**, never a pinned one, and treat an unfamiliar closed-enum member as unhandled rather than invalid. Version is `0.1.0` and not `1.0.0` deliberately: 19 of 31 authority rows, the A4 reason vocabulary and findings F3/F4/F5 are still owed, and that inventory ships inside `catalog/index.json` so a consumer sees the gaps without reading the analysis. Decision: `docs/domain-reference/analysis/published-event-catalog.md` (cited as `[catalog §x]`). Everything under `docs/domain-reference/catalog/` is **generated** — `npm run catalog -w @pegasus/domain-reference` — and gated by `tests/conformance/catalog.test.ts`.
- **Today's "workflows" are renamed Automations; "Workflow" is reserved for long-running, durable, tenant-authored Temporal workflows; stay on Temporal Cloud (2026-09-25)**: Tenant code runs as one sandboxed subprocess inside one proxy activity with no Temporal connection (`apps/tenant-runner/.../subprocess_driver.py`, `proxy.py`), so it cannot wait, receive signals, or outlive the 900 s cap — and that is deliberate, because the one shared Temporal Cloud key can reach every tenant's executions. Rather than stretch that model, it is renamed **Automations** (short, sandboxed, standalone or called from a Workflow as an activity), and a separate **Workflow** kind is being added: a real Temporal workflow class, authored by tenants in Python, reached by domain events through signal-with-start keyed by a business id. **No new concepts** — Workflow = Temporal workflow, Automation = activity, event = signal, status = query. The rename is **concept + presentation only**: the `workflows` tables, `/workflows` API paths, operation ids, Cedar action names, the `pegasus-workflows` PyPI package/module/CLI and `pegasus://` URIs keep their names, because they are the external SDK boundary and renaming them breaks every author for no user-visible gain (tenant-web moved to `/settings/automations`, with `/settings/workflows` redirecting until Workflows get their own page). **Self-hosting Temporal was rejected**: it helps only marginally with per-tenant isolation (Cloud offers per-namespace access through scoped service accounts), not at all with versioning, runner wake-up or signal routing, and it would put weeks of in-flight order state on a cluster we run ourselves. Because executions cannot migrate between clusters mid-flight, the **last cheap moment to self-host is before long-running Workflows ship** — revisit if the isolation spike finds Cloud can't isolate tenants, if the Cloud bill outgrows the cost of running it, or on a data-residency requirement. Plan and full decision record: `plans/in-progress/long-running-workflows-and-automations.md` (supersedes SDK spec 0008).
- **Durable tenant Workflows are isolated by a Temporal Cloud namespace per tenant (D5 = option A) — verified live, not inferred (2026-09-29)**: A throwaway namespace with a namespace-scoped **Write** service-account key ran its own worker/start/signal/query, and was refused `PERMISSION_DENIED` by `pegasus-staging` on all 12 probed RPCs (DescribeNamespace, List/Describe/Start/Signal execution, PollWorkflowTaskQueue) through **both** the namespace endpoint and the regional endpoint (`us-east-1.aws.api.temporal.io:7233`, which takes the namespace per request). A control aimed at its own namespace flagged 6/6, so the refusals are scope decisions, not a broken probe. So a gRPC proxy (option B) is unnecessary and D4's self-hosting trigger 1 is **not met** — stay on Cloud. The decision is **conditional**: (1) tenant **Automations move into the tenant namespace too**, otherwise the runner holds the platform key _and_ a scoped key and is worse than today; (2) a new **account-scoped** platform service account gets Write per tenant namespace at provisioning — today's `pegasus-{prod,staging}-service-account` are namespace-scoped **Admin** and can never reach a new namespace; (3) provisioning retries until the new key is authorized (~90 s observed); (4) the 100-namespace account cap counts staging + prod together. **Residual:** namespace-scoped accounts _must_ keep account-level `Read` (Temporal rejects anything lower), which lets tenant code list the Cloud account's users via `saas-api.tmprl.cloud` — mitigate by blocking that host from the runner VPC. Evidence, transcripts and re-runnable probes: `plans/completed/2b1e2147-durable-workflow-isolation-spike.md`.
- **Automation usage is billed per platform-metered billable action, pooled annually (2026-10-03)**: A billable action is a successful, first-time, outward-reaching mutation by an API client (an Automation runtime or an integration client): a text, an email, a text marked read, a task closed, a partner delivery, a mutating partner call. The **platform** owns the meter (`meterUsage` middleware + `lib/usage/billable-actions.ts`), so every Automation and API client is counted the same way. Rejected: per-monitored-move (a concept inside one workflow's ledger, which the platform can't see and which breaks when two workflows share moves), per-text (bills twice alongside RingCentral and punishes dedup), per-run (bills polling) and per-API-call (bills reads and retries). Humans are never metered (no `apiClient`); reads, dry runs, non-2xx responses and idempotent replays are free, and `(tenant, action, subjectKey)` is unique so a retry counts once. Plans (Starter/Growth/Scale) are rows with their own prices (`TenantAutomationPlan`), so the 4% renewal escalator is data. Up any time, pro-rated by day; down only at renewal. A daily, self-healing cron closes immutable monthly `UsageStatement`s that a manual invoice is raised from; there is no payment processor. Plan and D1–D12: `plans/completed/usage-metering.md`.
- **The cloud is pegII's identity provider; pegII only verifies tokens (2026-10-02, live 2026-10-05)**: The cloud authorizes every request with Cedar first, then mints a short-lived (≤ 5 min) ES256 token signed by a KMS key (`PegiiTokenSigningKey`, RETAIN) and published at `/.well-known/jwks.json`. On-prem pegII checks only the signature, `iss` and `aud = pegii-site:<Site.id>`; it makes no per-principal decision. This replaced provisioning a hub service user plus a Secrets Manager credential per site. **Tenant ⊃ companies:** a `Company` is one legacy DB. The token's `cid` (the company's `dataSourceKey`) selects that company's database on the site, from the site's own `SpokeConnections`, so the cloud never holds on-prem SQL credentials. No `cid` means the site's default DB, so single-company sites are unchanged. **Hub routes take hub tokens only (D-I7)**, because `/hub/companies/{id}/connection` serves connection strings on token validity alone. **Rollout is per site:** env `Api__CloudAuth__Issuer`/`SiteId`, then `/version` shows `pegii.cloud-auth.v1`, then `PATCH /settings/sites/:id {cloudAuthEnabled:true}`. The unauthenticated `/version` may confirm the cloud path but never start it. **Hub auth retired, no fallback (2026-10-30):** cloud-issued tokens are the only pegII credential. A site that can't take one — no caller, `cloudAuthEnabled` off, or `/version` without `pegii.cloud-auth.v1` — is refused before any request with 503 `PEGII_CAPABILITY_MISSING` (non-retryable for pegasus-workflows); a failed `/version` probe propagates. `lib/pegii-auth.ts`, the raw-bearer `apiKey`, `PEGII_AUTH_UNAVAILABLE`, `pegii.auth.v1` and the `pegasus/<env>/pegii/*` secret grant are gone; `Tenant.pegiiApiKeyRef` is no longer read (column kept until a later drop migration). Site side (hub routes, `/auth/login`, hub DB) is removed in movemanager `plans/in-progress/retire-hub-auth.md`. Design, phases I1–I6 and the next steps: `plans/todo/cloud-identity-and-companies.md`.
- **Company membership is attribution, matched without guessing (cloud identity I3, 2026-10-05)**: `CompanyMembership` links a `TenantUser` to one employee (`salesman.code`) in one company. Only the on-demand sync in Settings → Companies writes it (no cron), reading the company's pegII directory (`GET /api/v1/pegii/salesmen`, capability `pegii.salesmen.list.v1`) as the clicking admin, routed by the company's `cid`. Match by email, then Windows username; **ambiguity in either direction links nobody** and is reported, because a wrong `created_by` on a legacy row is worse than none. Rows are never deleted: a lost match becomes `INACTIVE`, and a partial unique index allows one LINKED user per employee. A LINKED row puts `emp`/`wun` on that user's tokens for that company; service accounts take `Company.systemEmployeeCode` (no default in code; per-account override deferred). It grants no access — that is I4's company picker. `winUsername` stays off the workflow-facing `/pegii/salesmen` response.
- **SSO-only users have no Cognito user at all (2026-10-06)**: "Add from pegII" (Users page) creates logins from a company's directory; "Send invite" is optional. Unchecked writes only the TenantUser row (`ssoOnly = true`), with no `AdminCreateUser`, no email and no password. The first federated login activates it: `pre-sign-up` lets an unlinked federated sign-up through, and `pre-token` matches tenant (from the provider) + email and promotes PENDING → ACTIVE with the federated `sub`. **Resend-invite and reset-password refuse `ssoOnly` rows (422 `SSO_ONLY`)**, because either would mint a native Cognito user and leave the person two identities. SSO-only needs an enabled `TenantSsoProvider` (422 `SSO_NOT_CONFIGURED`). The browser sends employee **codes**, never emails: the server re-reads the directory. With "Send invite" on, imports skip anyone already ACTIVE on another tenant (the #673 roster rule guards the shared Cognito pool). SSO-only imports skip that check, because they touch no Cognito state, and they are the right path for a person who already signs in elsewhere: an invite would mint them a second, native identity. Imports run the company's membership sync afterwards. The login email is pegII's `email_address`, so it must equal what the IdP asserts, or the first login fails `SSO_ERROR_NOT_ROSTERED`.
- **Desktop sign-in: membership becomes access, scoped by `scp=desktop` (cloud identity I4, 2026-10-06)**: MoveManager signs in on a **new** public `desktop-app-client`: SSO through the Cognito Hosted UI (Authorization Code + PKCE, loopback redirect on fixed ports 47615–47617, because Cognito matches callback URLs exactly); password in-app through `InitiateAuth USER_PASSWORD_AUTH` (2026-10-08 — the Hosted UI password page resolves a linked user to the wrong tenant; GOTCHAS). It sends its ID token to `POST /api/v1/desktop/session`. **The access rule:** a person may open a company they hold a **LINKED** membership in; a `tenant_admin` may open every company, including without an employee row (the desktop's synthesized Wizard bootstrap, `bootstrapAllowed`). Either way the company must be active and its site must have cloud auth on. **Status codes:** an unlinked company is 403 `COMPANY_ACCESS_DENIED`; a company on a site that is on hold is 409 `SITE_CLOUD_AUTH_DISABLED`. **The token:** the session token is the ordinary pegII token plus **`scp: "desktop"`**. The site's desktop connection route requires `ptype=user` **and** `scp=desktop`. **Why the scope is load-bearing:** bridge tokens are minted for any signed-in user on the default company with **no** membership check, so without `scp` any bridge-shaped token could fetch a connection string. **The pegII token stays ≤ 5 min;** the desktop re-mints by calling the session endpoint again. **What the desktop keeps:** its own configured pegII URL; the cloud returns only the `siteId`, and a wrong site fails `aud`. The I1 shared fixture is never regenerated (its private key was never written); `scp` has its own fixture, `src/__fixtures__/pegii-token-desktop/`. Plan: `plans/completed/dd1f3242-cloud-identity-i4.md`.

## Domain reference — the A4 reason vocabulary is published, and the catalog is `0.2.0`

`00-shared-decisions.md` §2.4 fixed the reason record's shape and left the code list to A4. It is now
published: **23 members**, decided in `docs/domain-reference/analysis/A4-execution-events.md` (cited as
`[A4 §x]`), named in `REASON_CODES` in `packages/domain-reference/src/outcomes.ts` with one JSDoc of
evidence each, and tabulated per code in `data/reasons.json` — default scope, whether
`attribution.party` must name a party, whether a remedy is required and which shape, disclosure marker,
citations. The loader holds the two to one set in both directions; a code in one place and not the other
is a defect, not a widening. `ReasonCode` is a closed union rather than a branded string, so
`reasonCode()` is a boundary parser and `Portion.basis` is constrained to a published member.
`NewWindow` types the single remedy shape a source states; every other shape stays `Owed`, and the one
that opens a storage-in-transit stay is owed to A5.

**Reasons are orthogonal to outcomes, and that is the whole design.** `GOODS_DAMAGED` is Shippeo's
`LIV/RCA` (accepted with damage) _and_ its `REN/AVA` (refused for damage); `SITE_INACCESSIBLE` at
`COMPLETED_WITH_EXCEPTION` says "performed with a shuttle, and it costs more" — a cell no source in the
corpus has. Enforced two ways and both are partial: `ReasonCodesAreOutcomeFree` at compile time,
`outcomeWordIn` at run time; neither catches an outcome hidden in a **verb**, and two placeholder
literals (`PARTIAL_LOAD`, `ALREADY_PERFORMED`) had to be caught by reading. All three of §2.6's worked
literals turned out to be unpublishable — `CONSIGNEE_ABSENT` bakes a role into the code, which rule 6
forbids — and §2.6 now carries the mapping as a footnote.

**Only 3 of 23 members are marked.** §2.4's note that the `SITE`/`ADMINISTRATIVE` examples are "none of
which **Shippeo** has" had been read as "no source publishes these". It is not: `src:dp3-400ng` Item
125.1 **enumerates** the valid shuttle causes and Item 33 adds impractical operations, so the shuttle
reason is regulation-grade. `src:cfr-49-375` §375.401(f) names elevators and long carries, though only
as pre-BOL accessorials, so the execution-time reading is `[SYNTHESIS]`. Only a parking permit is
`[ORIGINAL]`, and COI-not-on-file is an _instance_ of `DOCUMENT_MISSING_OR_INCORRECT`. **Read the
sentence a document actually wrote, not the summary of it** — a claim about one publisher does not
license a claim about the corpus.

**Publishing a vocabulary that shipped owed is its own compatibility class.** It narrows `string` to an
enum, which _restricts_ the captured face — a producer sending an unrecognised code was valid and is
now rejected. Added as `publishedOwedVocabulary` in `ADDITIVE_CHANGES` and classified additive because
the `x-owed` marker was itself published on the wire, so no conforming producer could have relied on a
code being accepted. The restriction is recorded with the class. The owed code's `$defs` entry
**disappears** on publication, because a closed union of string literals inlines as an `enum`.
`CATALOG_VERSION` is **`0.2.0`**; what keeps it pre-1.0 now is the authority rows — 19 of 31 — and three
still-owed vocabularies (`roleClass`, `unitOfMeasure`, `identityScheme`), which the owed ledger could not
even see until this work.

## Domain reference — A1: the order's stage is a projection, and A8's order rows were misdiagnosed

**The entries above are dated records of their own round.** Where one names a `specVersion` or an owed
count, read it as "at that decision", not as current: the live numbers are `CATALOG_VERSION` in
`packages/domain-reference/src/catalog.ts` and `owed.counts` in `docs/domain-reference/catalog/index.json`.
A1 removed the copies of those numbers that were neither dated nor gated.

**A1 (order & service lifecycle) is decided in `docs/domain-reference/analysis/A1-order-service-lifecycle.md`**
(cited as `[A1 §x]`). It mints no type, aggregate, field or qualifier. What it adds:

- **An order's stage is a projection, not a field and not a record** — `orderStageAt`, rule
  `ORDER-STAGE-AT` v1, in `src/rules/order-stage.ts`. The second projection in the package and the same
  shape as `custodyAt`, for the same reason: `00-shared-decisions.md` §1.1 forbids a mutable
  current-state field on the envelope. Five stages — `UNAWARDED`, `AWARDED`, `ACCEPTED`, `DECLINED`,
  `CANCELLED` — plus an `UNKNOWN` with six named reasons, against the corpus's eight- and nine-value
  ladders: every value those spend on _who_ ended the order rides `reasons[].attribution` instead. The
  fold does not read `context[]`, which is what makes an accepted order with **zero** shipments ordinary
  rather than a special case.
- **X12 element 558 mapped.** `A` Reservation Accepted → `COMPLETED`, **`B` Conditional Acceptance →
  `COMPLETED_WITH_EXCEPTION`**, **`C` Counter Proposal → `NOT_COMPLETED`**, `D` → `orderCancellation`, a
  different type. The discriminator is _does a commitment stand?_, and the test of the mapping is that
  `A` and `B` reach the **same stage**.
- **A refused cancellation does not govern**, so an order whose cancellation was refused is still
  `ACCEPTED`. **A response with no award behind it is `UNKNOWN`** — `[ORIGINAL]`, the commitment-side
  twin of the custody fold's C5, refusing to let a commitment exist on one party's word.
- **One reason code, `DEADLINE_LAPSED`** (`newClosedEnumMember`, catalog → `0.4.0`), and three
  deliberate refusals to mint: a price counter-proposal is a `charge` at `aspect = PROPOSED`, a
  "this party does not handle this" fact needs the party entity A8 owes, and short fuse is a property
  of the award rather than a reason on the answer.

**And it corrected `[A8 §9 item 8(b)]`, which outranks it.** A8 said no source in the corpus attaches an
authority to the order lifecycle. Four attach a **party** to every order transition — that is
_permission_, not assertional authority, but it is the same kind of material A8 §10 says its own rows
1-5, 8 and 11 were built from. What actually blocks `orderResponse` and `orderCancellation` is that A8
§4.3's `boundBy` enum has **no member for a role resolved by the order's own award**; `orderAward` alone
stays blocked by A8's own mint principle. A8 gained `(b-i)` and revision 8 in the same PR, and the
corpus-blocked count went from twelve to nine. **A disagreement between two binding documents is a
defect, so the correction lands in both or in neither.**

## Domain reference — A2: the shipment boundary is the undertaking, and nothing publishes one

**A2 (shipment structure) is decided in `docs/domain-reference/analysis/A2-shipment-structure.md`**
(cited as `[A2 §x]`). It mints no type, aggregate, field, qualifier or reason code, and — a first —
it **does not bump `CATALOG_VERSION`**, because both emitted schemas came out byte-identical. What it
adds:

- **Rule B-ONWARD, `shipmentContinuity` in `src/rules/shipment-continuity.ts`.** Onward movement of
  the same goods continues the same shipment unless a **new undertaking** was made over them; the
  transport document is the record a commitment leaves, never the thing that makes it new. Diversion,
  a split at a transshipment point and delivery out of SIT keep the shipment; **reshipment after
  termination is a second shipment**, because `src:dtr-part-iv` #81 makes a bill of lading the
  contract by which the TSP agrees to furnish transportation and §E.4(4)(c) issues a new one. This
  **closes `00-shared-decisions.md` §10.4 bullet 1**, the oldest open item in the model — A5 had
  closed the stay half.
- **B-DOC is sharpened, not reversed**, and gains a second reason it is `[ORIGINAL]` that
  `fork-order` §3.2.2 did not carry: the system it was read off **separates award, survey and
  document** (DTR §C.4; §F.1 NOTE), so reading identity off the document is not DoD's rule either.
- **No shipment-type vocabulary, and `fork-order` §3.1's promise of one is withdrawn.** Six sources
  publish a closed shipment-type enum and **no two decompose into the same facets**; three of the
  facets are other aggregates' facts (`PPM`/`shipperType` → `partyRole`; `NTS`/`NTSR`/`LTS` → the
  permanent-storage boundary `[A5 §3.4(c)]` put outside the model; `JobType` → services ordered) and
  one is A12's (rate family). Each is a **rating or routing key**, not an ontology. `shipmentType` is
  absent and owed; a union would be a cross-product and `[catalog §2.3]` makes a member's spelling
  breaking.
- **`00-shared-decisions.md` §11's mandatory Portion revisit check is run and passes.** No published
  HHG model keeps enumerated and measured subsets as different entities — `src:dp3-400ng` Item 17.13
  requires **both of one subset** — and the "Split Shipment" is **one** shipment, which is positive
  evidence for `P-IDENTITY` rather than a strain on it.

**The structural finding, which is the round's largest output: the `shipment` aggregate has no record
of its own coming into existence.** Every act row in §4.7.1 presupposes one. So `fork-order` §5.2's
**B-STAGE has been a projection with no input records since it was written**, B-ONWARD is decidable
in prose and returns `COMMITMENT_NOT_PUBLISHED` in code, and an `[A1 §3.4]` `COMPLETE` rule cannot
read the set it would quantify over. `shipmentCommitment` is recorded in `ABSENT_AND_OWED`, and its
blocker is **not** A5's missing party entity: it is the same `[A8 §4.3]` `boundBy` gap A1 found, so
**four things now wait on one enum member** — the cheapest remaining move on the owed count.

**And it audited a claim the resumption plan made.** `00-shared-decisions.md` §10.2's seventeen
required changes to `fork-order-shipment-cardinality.md` were described as A2's inheritance; all
seventeen were **already applied** across that document's revisions 2-5. `[A2 §1]` carries the
item-to-revision table. **Check what a plan says is owed before building on it.**

- **The cloud is the identity provider and authorization gate for on-prem pegII; tenant ⊃ companies (2026-10-02)**: pegII sites trust short-lived (≤ 300 s) ES256 tokens the platform mints per request principal — the service-account `TenantUser` an `ApiClient`/workflow runtime acts as, or the Cognito user — signed by a KMS asymmetric key (`PegiiTokenSigningKey`, ECC_NIST_P256, RETAIN, API holds only `kms:Sign` + `kms:GetPublicKey`) and published at `GET /.well-known/jwks.json`. `aud = pegii-site:<Site.id>`; `cid` = the target company's `dataSourceKey` (absent ⇒ the site's default DB); `emp` is attribution only. pegII checks only signature/iss/aud/exp — **which principal may do what is decided by Cedar before the bridge call**, and pegII must never grow per-user authorization on cloud-facing routes, so the eventual move to cloud principals as the only user store is a token-validation swap, not an endpoint rewrite. This replaces the per-site hub service user + Secrets Manager credential (`lib/pegii-auth.ts`, kept at first as the fallback when a site didn't advertise `pegii.cloud-auth.v1`; **fallback removed 2026-10-30** — such a site now gets 503 `PEGII_CAPABILITY_MISSING`, see the entry above). A tenant is a customer organization operating one or more **companies** (legal entities = one legacy company DB each, e.g. QMM-US/QMM-CA) behind **sites**; `Site`/`Company` are tenant-scoped, with exactly one default company per tenant (partial unique index). Company connection strings stay on site. Audit joins on `x-correlation-id`, forwarded on every bridge call. A token is never minted without a resolved subject (`PEGII_PRINCIPAL_UNRESOLVED` → 503). The unauthenticated `/version` probe can only _confirm_ the cloud path: cloud tokens go to a site only when its operator switch `Site.cloudAuthEnabled` is on, so a spoofed or stale `/version` can't make the cloud mint a token for whatever answers on the overlay. Design + token contract: `plans/todo/cloud-identity-and-companies.md`; shared test fixture: `apps/api/src/__fixtures__/pegii-token/` (copied verbatim to movemanager).

- **Per-tenant Temporal namespaces are provisioned by a Developer-role service account per env, and there is no platform service account (Phase 3b, 2026-10-05)**: a `temporal-provisioner` Lambda per env (not the API Lambda, so the Cloud Ops key never sits in the request path; not VPC-attached) creates `pg-<env>-<first 12 hex of tenantId>`, a namespace-scoped **Write** service account and its 1-year key, and stores the key KMS-encrypted on `TenantTemporalNamespace`. **Developer** is enough, and is the lowest role that works: it can create namespaces and gets namespace Admin **only on namespaces it created**, which covers the scoped service account, its keys and the access-grant call. It can't create account-level service accounts (that needs Global Admin or Owner, used once by a human to mint each provisioner). Because Developer scoping is per creator, one env's provisioner can't touch the other env's namespaces, or the existing `pegasus-<env>` ones; the 3b.1 Stage B guardrail probe must confirm that before the enable PR merges. Code adds a second guard: the Cloud Ops client refuses any namespace name but `^pg-<env>-[0-9a-f]{12}$` of its own env. **The API, reconciler and dispatcher will use each tenant's own scoped key (3b.2) rather than an account-level platform service account.** That removes two Cloud identities, two secrets and a long-lived key that reaches every tenant namespace, and makes the regional-endpoint question moot (one connection per tenant endpoint). Security is the same either way, because the API can already decrypt every tenant key. The platform namespace (`pegasus-<env>`) keeps today's `pegasus-<env>-service-account` key, Write-only since 3a. Plan: `plans/completed/f0d47ffb-tenant-temporal-namespaces.md`.
- **Temporal key rotation: automated where the key can rotate itself, manual plus an alarm where it can't (2026-10-12)**: every Temporal key is minted for 1 year, and the provisioner's daily `daily-maintenance` run publishes `TemporalKeyDaysToExpiry` per `KeyClass` with an alarm under 30 days (missing data breaches). **Provisioner key: self-rotates** from 45 days out — a provisioner key can mint a key for its own service account (verified live). It writes the secret only after the new token has authenticated through a fresh client, and **never deletes the old key**: the old key expires on its own within 45 days and `AWSPREVIOUS` keeps it, which removes the one failure that would be fatal (deleting the only working key) at the cost of a spare key living ≤ 45 days. Its IAM is `PutSecretValue` alone on its own secret (not `grantWrite`, which adds `UpdateSecret`/`UpdateSecretVersionStage`). **Tenant keys: rotated by the same run**, through a **pending slot** (`pendingApiKeyId`/`pendingApiKeyCiphertext`): the new key is promoted to current only after it passes the namespace readiness check, so the broker never serves an unverified key, and a run that times out leaves the old key current for the next run to clean up. A row whose last attempt failed goes to the back of the sweep, so it can't spend the daily budget every day. **Platform key: manual** (`scripts/temporal/rotate-platform-key.sh`), because CloudFormation bakes it into three Lambdas at deploy time and ECS injects it at task start, so rotation means a redeploy, and because the provisioner shouldn't hold it: it reads only the secret's `expiresAt` **tag** (`DescribeSecret`, never `GetSecretValue`); a missing tag reports 0 days, so forgetting to record an expiry pages instead of hiding. **Rotation starts at 45 days and the alarm at 30** so the daily run gets 15 tries before anyone is paged. Plan: `plans/completed/27cf57f1-temporal-key-rotation.md`.
- **Cut-over tenants' Automations run in their own namespace; the execution ROW records where it lives (3b.2, 2026-10-15)**: an admin cuts a tenant over from admin-web (READY → `DRAINING` → `ACTIVE`; rollback ACTIVE → `REVERTING` → READY, or DRAINING → READY to cancel). While DRAINING/REVERTING, tenant-runner starts are refused 409 `TENANT_MIGRATING` (before any runner launch) and the tenant's EVENT outbox rows are excluded **at the dispatcher's query** (never parked); the dispatcher tick advances a drain once the tenant has no open tenant-runner executions in the namespace it is leaving. **`WorkflowExecution.temporalNamespace` is written on the QUEUED insert (null = shared)**, and history, cancel, the reconciler and the runner sweep read it, never the tenant's current status; that is what makes a start racing the flip safe without a lock (the sweep launches a runner per **(tenant, family)** from the rows, so a stray shared row still gets a legacy runner). **Runner families:** the legacy task definition (shared key) and a scoped one with no Temporal secret at all, whose runner fetches its tenant's key from the broker and hot-swaps a rotated key every 30 min (`client.api_key = …`); the dedupe is family-aware (DescribeTasks), so an idling legacy runner can't hold off the scoped launch. **The API** keeps one cached client per tenant namespace (10-min TTL, evict + re-fetch + retry once on PERMISSION_DENIED/UNAUTHENTICATED) and refuses to use a tenant key for a namespace it doesn't belong to. `REVERTING` is its own state, not "DRAINING backwards", because its open runs need the scoped runner and the broker key. Every key-holding status (READY/DRAINING/ACTIVE/REVERTING) rotates, retires and counts in the expiry gauge. Plan: `plans/completed/00dc33f0-tenant-temporal-routing.md`. **Superseded in part by the next entry** (the legacy family, the shared fallback and rollback are gone).
- **Every tenant-runner Automation runs in its tenant's own namespace; there is no shared runner, and no rollback (user, option A, 2026-11-03)**: the legacy task definition `pegasus-tenant-runner-<env>` and the runners' read of the shared Temporal key are deleted, completing 3a's "no Admin key in runners". `TENANT_RUNNER_TASK_DEFINITION` now names the scoped family (`TENANT_RUNNER_SCOPED_TASK_DEFINITION` is gone) and `ensureTenantRunner` has one family. **Where namespaces are provisioned** (`TEMPORAL_PROVISIONER_FUNCTION_NAME` set: staging + prod) a tenant-runner start needs an ACTIVE namespace; otherwise it is refused 409 `TENANT_NAMESPACE_PROVISIONING` (none, PROVISIONING, READY) or 503 `TENANT_NAMESPACE_UNAVAILABLE` (FAILED, DEPROVISIONING), nothing written. Local dev and tests (no provisioner) keep the shared namespace and launch no runner. **Onboarding is automatic** (user's choice over an admin gate): finalize and fork call `requestTenantNamespace` (`lib/tenant-namespace-request.ts`, the admin Provision route's logic extracted), and so does a start for a tenant with no row; the dispatcher's phase 0 advances READY → DRAINING → ACTIVE in one pass (re-checking the key), re-invokes an expired-lease PROVISIONING row and retries a FAILED one after 15 minutes. **Events:** PROVISIONING/READY tenants are held at the query like a drain (bounded); **FAILED is not held**, because holding it unbounded would also hold the tenant's curated triggers, so its tenant-runner triggers are skipped (`TENANT_NAMESPACE_UNAVAILABLE`, the run is lost) and `TenantTemporalNamespacesUnhealthy` alarms. **No rollback:** the route and buttons are deleted (the `REVERTING` enum value stays for history); the emergency stop is `workflowsDisabled`, and deprovision now also accepts an ACTIVE tenant with no open runs and no live executable Automations. Cost: each tenant that ever publishes takes one of the 100 namespaces shared by staging + prod. Plan: `plans/completed/872d63bf-retire-legacy-tenant-runner.md` (#919, deployed 2026-11-04).
- **Durable Workflows are pinned AT START, and Postgres chooses the version (Phase 3c, user-approved design B, 2026-11-05)**: a `kind: WORKFLOW` row starts with `versioningOverride: { pinnedTo: { deploymentName: <name>, buildId: <artifactSha256> } }` on its own queue `pegasus-tenant-<id>-<env>-wfl-<name>` (one queue per Worker Deployment), with `workflowExecutionTimeout = maxLifetimeDays`. No server-side "current version" is ever set, so a trigger bound to an older row runs that row and the execution row's artifact is always the code that runs; the Write-key/`SetWorkerDeploymentCurrentVersion` question became moot and its probe was dropped. Cost, verified on a dev server: Temporal refuses (`FailedPrecondition`) a start pinned to a version **no worker has ever polled**, but accepts one with zero pollers once it has polled once (membership is persisted task-queue user data). So finalize/fork warm the runner (`warmDurableWorkflowVersion`), a refused start deletes its never-started QUEUED row and answers 409 `WORKFLOW_VERSION_STARTING` (the dispatcher parks an EVENT under the 24 h park bound, skips a SCHEDULE tick). Workflows have their own cap (500 open, `OPEN_WORKFLOW_LIMIT`) instead of the Automation cap of 5, which now filters `kind: AUTOMATION`; they count toward the daily quota; they can't be dry-run. **The reconciler is the only terminal writer for a Workflow row** (no runner write-back), so it has a WORKFLOW lane (round-robin on `reconciledAt`, stamped every check, its closes counted as `WorkflowExecutionClosed`, never the crashed-runner `WorkflowExecutionReconciled`) beside the AUTOMATION lane, which excludes Workflows so long-lived rows can't starve it. DECIDE-4 holds in code: `ensureTenantRunner` launches past the kill switch while a tenant has open Workflows. Plan: `plans/completed/7d167652-durable-workflows-3c.md`.
- **Signals reach a durable Workflow by workflow id, chained to its first run, and are not runs (user-approved, 2026-11-10)**: `POST /workflows/:id/executions/:executionId/signal` (Cedar `SignalWorkflowExecution`, granted to `workflow_developer`; not viewer, not the runtime service account) and the event-routed delivery to come share one helper, `lib/signal-workflow-execution.ts` `signalDurableExecution`. It signals `getHandle(temporalWorkflowId, undefined, { firstExecutionRunId: row.temporalRunId })`, **never the row's run id**: a Workflow that continues-as-new gets a new run id and a run-pinned signal would fail forever, while `firstExecutionRunId` targets the latest run of this chain and never another instance reusing the id. Only names declared in that version's manifest `signals` are accepted (400 `SIGNAL_NOT_DECLARED`); the payload is the single argument, absent = none. **A signal is not a run**: no daily-quota or open-cap charge, and the kill switch does NOT block it (DECIDE-4 extended: open Workflows keep running and keep receiving signals). After a delivered signal the helper ensures the tenant's runner (it may have idle-exited while the Workflow waited). **Delivery is at-least-once** (client retries, and the dispatcher's re-dispatch for event-routed signals), documented to authors as "make handlers idempotent". **Event-routed signals (2026-11-10):** an EVENT trigger in `mode` START / DELIVER routes each event to ONE instance per business key — the value at `correlationPath` in the event envelope — under the Temporal id `wfl/<tenant>/<name>/<key>` (a prefix no other start mints), as an explicit `signalName` (event types contain dots and can't be signal names). The dispatcher looks up the key's OPEN row and signals it; with none, START uses signal-with-start through the ordinary run path (so the kill switch, open-Workflow cap and quota apply to CREATING an instance, never to signalling one) and DELIVER fails the delivery. **One instance per key for life** (`REJECT_DUPLICATE`: a closed key is not restarted — revisit only if a real Workflow needs re-runs per key). **"Started or signalled?" comes from `memo.executionId`**, set on every start: after signal-with-start, an instance whose memo names another row was already running, so the new row is deleted — the plan's `signaledRunId`-matches-a-row rule missed a START_FAILED row (null run id) and continue-as-new (current ≠ first run id). The INSTANCE's version must declare the signal, not just the trigger's. Failed deliveries are metrics + logs (`SignalDelivered`, `SignalDeliveryFailed{Reason}`), final except a park on WORKFLOW_VERSION_STARTING or a namespace deferral; no delivery table. A durable row left QUEUED by a crashed start (which would strand its key) is settled by the reconciler's QUEUED lane after 10 min — FAILED "Not started" (freeing the key) unless Temporal shows an instance this row owns (`memo.executionId`), which is adopted or closed; a keyed (`wfl/`) execution can't be retried (a retry would start an unkeyed copy). Plan: `plans/completed/*-workflow-signal-delivery.md`.
- **A durable Workflow runs an Automation as a step through the API, on routes only a Workflow's token can use (user-approved, 2026-11-12)**: `run_automation(name, input)` (SDK 0.65.0) is the built-in activity `pegasus.run_automation`, which the worker driver registers from the runner image's SDK (tenant venvs are `--system-site-packages` over the image, so steps work whatever SDK version the author pins; corrected in 0.65.1). A worker shutdown is not a Workflow cancel: the activity leaves the Automation alone then, and a step whose Automation dies with the runner ends FAILED and is not re-run (Steve, 2026-11-12). It POSTs `/api/v1/automation-steps`, then polls `GET /automation-steps/:id` with heartbeats; a Workflow cancel calls `POST …/:id/cancel`. **Not a child workflow**: since #919 both kinds share the tenant namespace, so namespaces are no longer the reason. The reason is that only the API path writes the execution row, mints the runtime token, and applies the cap, the quota and the kill switch. **Authz is narrow on purpose**: Cedar `RunAutomationStep` is granted to `workflow_runtime`, but the handler resolves `apiClient.id` → `Workflow.runtimeApiClientId` and refuses unless the caller is a `kind: WORKFLOW` row (403 `STEP_CALLER_NOT_WORKFLOW`). The parent must be an OPEN execution of that Workflow (404 `PARENT_NOT_OPEN`), and the target must be an ACTIVE Automation (422 `STEP_TARGET_NOT_AUTOMATION`). Automations therefore can't start each other, and `RunWorkflow`/`ReadWorkflow` stay off the runtime role. **Version**: a bare name takes the newest ACTIVE version (semver) at call time, own rows before GLOBAL; `version=` pins. This deliberately differs from the CLI's refuse-on-ambiguity rule (#930): refusing would break every open Workflow the moment a second Automation version is published. **Idempotency**: `workflow_executions.step_key` = `<wfId>/<runId>/<activityId>`, unique per tenant. A replay returns 200 with the existing row, and a P2002 race reads back the winner. A Temporal START_FAILED releases the key, so the activity's retry starts afresh. **"Not now" is waited out in the activity**: 423 / 429 / 409 transient refusals heartbeat and retry until the step's `timeout` (default 6 h), keeping 3c's promise that an open Workflow can finish under the kill switch. Steps count toward the Automation cap and the daily quota like any run. **Provenance**: `triggerSource WORKFLOW` + `parentExecutionId`. Plan: `plans/completed/df49a7ef-workflow-automation-steps.md`.
- **Open Workflows are listed, queried, cancelled and terminated by execution id alone, on their own mount (user-approved, 2026-11-13)**: `/api/v1/workflow-executions` (`GET /`, `GET /:executionId`, `POST /:executionId/query | cancel | terminate`), separate from `/workflows/:id` because one Workflow's instances span every version row and a step's `parentExecutionId` is all the UI has. Tenant scoping is in the handler (another tenant's id → 404). **Query: wake + 503.** A query needs a live worker and the runner idle-exits, so the route runs `ensureTenantRunner` alongside a query bounded by `withDeadline` (8 s), and replies 503 `WORKFLOW_WORKER_STARTING` + `Retry-After: 15` when nobody answers; the SDK's `query_execution` waits that out (default 90 s). Waiting in the handler was rejected (a 30–60 s cold start exceeds API Gateway's 29 s), and so was a worker-free status memo (every update is a history event). **Queries are declared** in the manifest (`queries`, the same rules as `signals`); undeclared names are refused before Temporal. **Terminate** is its own Cedar action `TerminateWorkflowExecution` (+ `QueryWorkflowExecution`), granted to `workflow_developer` only: a query runs tenant code and wakes the runner, so it is not a viewer read; nothing goes to `workflow_runtime`. A reason is required. The row closes at once as `CANCELLED` + `"Terminated: <reason>"` (no enum migration), and the terminated Workflow's OPEN steps are cancelled, because a terminated Workflow gives `run_automation` no cancel hook. A cooperative cancel does NOT cascade: the Workflow cancels its own steps and may choose to shield one. The kill switch gates none of these routes. **Addressing**: signal, cancel, terminate and query all use `executionHandle` (workflow id + `firstExecutionRunId`); the old cancel pinned the first run id, so it failed after continue-as-new. Plan: `plans/completed/f4a4de71-workflow-instance-surfaces.md`.
- **Cancelling an Automation stops its code (Steve, option (a), 2026-11-16)**: the tenant runner's proxy schedules its one activity with `heartbeat_timeout` 20 s and `WAIT_CANCELLATION_COMPLETED`, the activity heartbeats every 5 s, and on cancel the executor SIGTERMs (5 s grace, then SIGKILL) the tenant subprocess and PATCHes `CANCELLED` ("Cancelled while running; the Automation's process was stopped"). The workflow closes only after that, so a CANCELLED Automation never has code still running. A worker shutdown (`activity.is_worker_shutdown()`) kills the subprocess but does not PATCH: the Automation dies with the runner and the reconciler closes it (#958). Rejected: documenting that cancel only stops waiting. Every cancel path relies on it (tenant-web Cancel, `run_automation` step cancel, the #963 terminate cascade). Plan: `plans/completed/cf01dbdd-automation-cancel-stops-code.md`.
- **tenant-web's Workflows section is a top-level `/workflows`, and its live status is a query run on open and Refresh only (Steve, 2026-11-17)**: `/workflows` lists the tenant's durable Workflow instances (open by default; name / key filters; cursor "Load more") and `/workflows/$executionId` opens one by id alone, for `AUTOMATION_VIEW_ROLES` (admin / viewer / developer). **Placement:** top level next to Automations, not `/settings/workflows`, so the Phase 1 `/settings/workflows[/$id]` redirects STAY for old Automation bookmarks. **Live status** is the version's declared `status` `@workflow.query`, run once when the page opens and on Refresh, **never on a timer or a focus refetch** (each query wakes the tenant runner). It is an imperative hook (`features/workflows/use-workflow-query.ts`), not a TanStack `useQuery`, precisely so no refetch path can send one; the page re-reads only the stored DB row every 15 s while open. A cold runner's 503 `WORKFLOW_WORKER_STARTING` is retried on `Retry-After` (clamped 1–30 s, 15 s if unreadable) for up to 90 s from the first attempt; `Retry-After` is now in the API's CORS `exposeHeaders` (Hono + HTTP API) and `ApiError` carries it as `retryAfterSeconds`. **Gating is by Cedar permission, not role name:** the query panel, Cancel and Terminate show only with `workflow:query_execution` / `cancel_execution` / `terminate_execution` from `/me/permissions` (developer + admin via permit-all); viewers see the stored status, key, delivered signals and steps, plus a one-line "needs the developer role" hint. No Cedar change. Sending signals stays in the CLI/SDK. **Lists split:** both Automations lists show `kind === 'AUTOMATION'` only, with a pointer to `/workflows`; a durable Workflow version's publish/trigger page by id still works. **Steps** come from a new `GET /workflow-executions?parentExecutionId=` filter (kind AUTOMATION implied; `kind=WORKFLOW` with it is a 400; another tenant's parent id is an empty list, not a 404, so it is no existence oracle) — SDK 0.66.1 `list_workflow_executions(parent_execution_id=)` + `executions steps`. The "Workflow step" badge links to its parent instance. **The name filter is a dropdown, not free text (Steve, 2026-11-18):** the API's `name` is an exact match, so typing part of a name ("order") silently found nothing on QA; the options are the tenant's published `kind=WORKFLOW` names plus any name on a listed instance, picking one applies at once, and a tenant with none says so. Plan: `plans/completed/92d35285-tenant-web-workflows-section.md`.
- **Phase 5 proves durable Workflows on RVS billing readiness; a daily sweep starts one keyed Workflow per order through a custom event (Steve, 2026-11-22)**: the proving Workflow is RVS's billing readiness (start once planned **or** actual delivery is on or before today; track delivered / premium services authorized / signed BOL submitted / audit date set; end when invoiced — the first `invoicemaster` row with `inv_status='I'`; COD and Allied alike), not `nw/order_lifecycle`. **Start by a daily sweep, not at booking:** a SCHEDULE Automation searches live `sales` (`del_date` + `del_actual`, 14-day lookback) and emits a custom `billing.delivery_due {orderNum}` once per order (claimed in workflow state); the Workflow's EVENT trigger is `mode=START` keyed on `payload.orderNum`. Rejected: starting at booking and sleeping to the date (weeks-long instances against the 500 open cap, and desktop date edits emit no event). **Custom events are the bridge** because the runtime role has no `RunWorkflow` (an Automation can't start a Workflow) and the built-in `pegasus_event.received` drops the business key (payload `{pegasusEventId, eventType, eventPublisher}` only), so `CUSTOM_EVENTS_ENABLED` is now set by CDK (staging first; prod — where both RVS tenants live — after the staging proof, with approval). The SDK gained the event-type registry it lacked (0.67.1 `create_event_type` / `list_event_types` / CLI `event-types`). **Re-checks are an in-Workflow activity**, daily or on a `recheck` signal — not an Automation step — so a check costs no execution row, cap slot or quota; at RVS's measured volume (~5 deliveries/day, ~20 delivered-not-invoiced) that's ~20 checks a day. **Measured on live RVS (2026-11-20):** `audit_date` never set (only the Wizard role can edit it), `salesserviceauths` empty (accessorials are `PremiumServiceDetail`), `paper_rec` always `Y`, `vans_type` mostly blank; the signed BOL goes to Allied via the van lines app, invisible to Pegasus. Hence slices 5b (pegII billing facts route + SDK), 5c (movemanager: billing role sets Audit Date → `pegii.invoice.audited`), 5d (Sirva ADE BOL). Plan: `plans/todo/billing-readiness-followups.md`; workflows: pegasus-workflows `reliable/billing_readiness/`.
- **Human tasks are a platform entity that Workflows create and await, and the legacy task list is migrated per tenant × role behind one SDK noun (Steve, 2026-11-12..14)**: amends long-running D2 ("no task entity") for human tasks only.
  - **Two kinds of data:** To Do items are computed from state and resolve themselves when the state changes. Activity is a feed with one row per recipient; push is one channel of it, through a single `notify()`.
  - **Task definitions are data that ops leads edit:** owning role, when it applies, when it's done, due offset, escalation. Workflow code only orders the steps.
  - **Every task can be Blocked with a reason** (andon).
  - **Legacy `Tasks`/`mastertasks` stay authoritative for a role until that (tenant, role) switches over:** import the templates, set them `active='N'`, import the open tasks. No sync in either direction.
  - **One SDK noun:** `create_task`/`close_task`/`list_tasks`/`get_task` route per (tenant, role) through `task.gateway.ts`. Each response carries `store`; a cloud-only field sent to legacy is a loud `UNSUPPORTED_ON_LEGACY_STORE`; awaiting works on both stores (legacy by polling only the awaited tasks).
  - Rejected: folding into legacy (no drivers, no history, a release per site per capability), two-way sync, and a second noun such as `work_item` (switchover would mean rewriting Workflows).
  - Evidence: NW's usage, measured through the tunnel (40,831 tasks on 1,634 orders; non-applicable templates and three checkable titles cause most of the noise).
  - **Routing, as built in Phase 3a (Steve, 2026-11-19/20):**
    - **The cloud store is opt-in per (tenant, role).** No role, or a role with no `appSettings.operations.taskRouting` entry, uses legacy. This reverses the earlier "Workflow-created tasks are cloud-only from day one": a Workflow's tasks go where its role routes. A role-less create keeps today's request contract, so Pulse needed no change. Responses gained `store`/`role`/`assigneeUnresolved`, and role-less calls never read routing.
    - **Reads and closes by id never consult routing.** The id's shape names the store: a UUID is cloud, digits are legacy. An order's list and close-by-type span both stores.
    - **The role noun is `operations` plus the Cedar role groups.** `operations` resolves PER MOVE to the move's dispatcher (`sales.operations_id` → a `LINKED` `CompanyMembership`), not to a group.
      - On legacy, the dispatcher becomes the `assigneeCode`. With no dispatcher it is a 409 `ASSIGNEE_UNRESOLVED`, never the coordinator.
      - On cloud, it is assigned to the dispatcher's linked user, or else created unassigned with `assigneeUnresolved`.
    - **A driver's Blocked task notifies the move's dispatcher too.** It falls back to the operations roles when there's no dispatcher, the dispatcher is unlinked or is the driver, or the lookup fails.
    - **Cloud `CreateTask`/`CloseTask` are billable**, like legacy.
    - Plan: `plans/completed/8cde70bf-task-queue-cloud-store.md`.
  - **Awaiting a task, as built in Phase 3b (Steve, S1–S5, 2026-11-23; built 2026-11-24):**
    - **`pegasus.`-prefixed signal names are reserved for the platform.** The signal route (400 `SIGNAL_NAME_RESERVED`), manifest `signals` and EVENT-trigger bindings all refuse them, case-insensitively, and the SDK's manifest loader too. So a Workflow can trust a `pegasus.task_closed` came from the platform. Only `signalPlatformExecution` sends one, and it throws on any other name.
    - **One awaiter table for both stores, `TaskAwait`:** many-to-many, unique per (run, store, task). `nextPollAt` means "when the sweeper next checks this awaiter" for both stores.
      - Writes are conditional on `status = 'waiting'`, so a close and a sweeper tick never regress each other.
      - The Workflow dedupes a double signal by task id.
    - **Registration answers the task's current state.** A task already closed returns at once, so no wake-up is missed. A cloud task is re-read after the row is written. The route accepts an unstamped manual run by the execution id embedded in its Temporal id, because `markStarted` stamps the id only after Temporal's start returns.
    - **A cloud close signals its waiters inline, after commit, best-effort** (`cloud-task.gateway` `onClosed`, wired by the factory). A failed signal never fails the close: the row stays `waiting` and the sweeper redelivers.
    - **The sweeper is one Lambda every 5 min.** It acts as the awaiting Workflow's own runtime service account (D7), never a guessed identity, and needs no VPC (pegII goes through the tunnel proxy).
      - **Lanes:** abandon waits whose run ended → cloud redelivery → legacy poll (batched by order).
      - **No retry cap:** a waiter stuck past 12 attempts logs ERROR, and is never abandoned.
      - **No poll-failure alarm:** one site's tunnel outage would page every tick. Crashes trip the account-wide Lambda Errors alarm.
    - **Plan:** `plans/completed/62a6f5aa-task-queue-await.md`.
  - Plan: `plans/todo/task-queue-and-activity-feed.md`.

---

## Domain reference — the party is an aggregate kind, and that is the entire mechanism

**Decided 2026-10-08, catalog `0.6.4`** (`[A8 §9 item 1]`; record at
`plans/completed/domain-reference-party-entity.md`).

`PartyId` had been "an identifier with no aggregate behind it" since the shared layer was written.
Five of the twenty witnessed identity schemes identify a **party** — `scac`, `usDotNumber`,
`mcNumber`, `gbloc`, `agentCode` — so none of those assertions had a `subject`, and `scac` is the
best-witnessed scheme in the whole corpus (six witness rows, four publishing bodies).

**The decision: `party` joins `[SD §1.2]`'s enum. Nothing else.** No record type, no fact class, no
subject family, no fields. The reason is a measurement rather than a preference: `identity`'s
canonical subject family is `anyAggregate`, **whose membership is the enum itself** (`[SD §7.1]`,
"`subject` may be **any** aggregate kind"), so the member alone makes a SCAC assertion expressible.
The published diff is two `$defs`, two `anyOf` branches and **one line** where `identity`'s subject
list gains `party`.

**Two things deliberately left undone, both with reasons on the record.**

- **The party's `name` is not modelled.** It is the one attribute `[A8 §9 item 1]` named with no
  citation; the citation now exists and is primary (`src:cfr-49-375` § 375.505(b)(1)) and it publishes
  something a field cannot hold: a _disjunction_ ("legal **or** trade name"), registry-scoped, bundled
  with an address the model has no aggregate for. Decisively, the one grade-A contract with a name
  field (`src:sirva-ade`'s `Resource`) is the one that fuses company, person and **equipment** into
  one `Type`. **A party must be defined before it can be named**, so the name is blocked on
  `[A8 §9 item 3]`, not on the missing subject.
- **`PartyId` keeps its own brand** (`party`) beside the subject form's (`id:party`). Unifying would
  remove the published `$defs/PartyId` that six `$defs` reference — `AssertedBy` is on every envelope
  — and **no published rule compares a party-as-subject with a party-as-reference**. Recorded as owed
  with its successor shape (`SubjectRef<'party'>`, the way every other aggregate is referenced) and
  its class (breaking).

**Why this is worth reading outside the domain-reference effort.** The round's first draft argued the
brand unification was _required_, because rule A8-SELF "compares two parties across two brands".
`corroborationIsIndependent` types **both** parameters as `PartyId`; the comparison it makes is
between two asserters, never between an asserter and a subject. **A citation is two claims — that the
text says this, and that the text is right.** Losing that argument did not make the defect
disappear, though: the brand is still a fossil. _Losing an argument for a change is not an argument
against it_ — it changes what you are allowed to break for it.

## Mobile push: always register the token, report the OS permission, show dispatch per driver id (2026-11-24)

**Decision.**

- The driver app registers its Expo push token on every login and foreground
  resume, **whether or not notifications are allowed**, and sends the OS
  permission with it (`DeviceToken.pushPermission`). Minting a token needs no
  notification permission: iOS `registerForRemoteNotifications`, Android FCM.
- Delivery (`listActiveTokensForUser`) skips `ASKABLE`/`BLOCKED` devices, so who
  receives pushes is exactly what it was before.
- Dispatchers see the result in Operations → Itinerary
  (`GET /onprem/longhaul/drivers/phone-status`). It is gated by the same
  Operations role-name check as `/drivers/itinerary` (no Cedar action).

**Why.**

- A driver with notifications off used to be invisible off the phone: no row, so
  no signal anywhere. Dispatch is who notices a missed trip assignment.
- The OS can't be re-prompted (iOS asks once; Android stops after two denials),
  so the remedy is a person telling the driver, and dispatch needs to know whom
  to tell.

**Shape choices.**

- **One answer per picked id, never merged.** The longhaul and local crew ids
  are separate numbering spaces and sometimes different people.
- **The most recently opened phone decides.** An old handset with notifications
  on says nothing about the phone the driver carries.
- **No login emails in the response.** Only `tenant_admin` may list users.
- **Shown on Itinerary, not the admin-only Users page** (user's call): that is
  where dispatchers already work.

**Trade-off accepted.** A driver who declined notifications now has a
device-token row (token + permission, no content). Privacy-policy and Play
Data safety wording follows from that.

## Driver rating feed: last writer wins, legacy driver ids, billed per changing request (2026-11-30)

`PUT /api/v1/driver-ratings` is granted to `integrations` and `workflow_runtime`. The feed sends
`v_longhaul_drivers` ids and a 0-5 score; the platform holds no partner-to-driver id map. Planners
may still edit the rating, and the last write wins; the fix for stale screens reverting a feed value
was declined. A request that changes at least one rating is one
billable action whatever the batch size (the `WriteOrder` precedent). Rating timestamps are not
exposed: `updated_at` is the whole row's, in the site's local time.

## Workflow diagrams stay Mermaid; durable Workflows get a shape convention, unchecked (2026-12-03)

Every Automation and durable Workflow ships `<source_dir>/workflow.mmd` (the API requires
`diagram` for both kinds). BPMN was considered and declined. Its waits, timers and message
events fit durable Workflows well, but its XML needs layout coordinates that coding agents
produce unreliably, it is ~10-20x larger, its renderer is heavy, and it would still be an
unchecked picture of Python running on Temporal.

Instead (SDK 0.73.0) a `kind = "workflow"` prompt carries `WORKFLOW_DIAGRAM_CONVENTIONS`: one
Mermaid shape and one label prefix per durable construct (timer, signal/condition wait, routed
event, `run_automation` step, `await_task`, timeouts, data-only signals, `asyncio.gather`).
Labels carry the meaning because the tenant UI shows no legend. Queries are not drawn. An event
type is named only when the code shows it, since it lives on the trigger.

**Not done, on purpose (user's call):** no publish-time Mermaid validation and no check against
the convention. Deferred: generating the diagram from the code (the real fix for drift); a
legend in the tenant UI.

## Document generation: Typst, rendered in a no-network Lambda (2026-12-03)

Pegasus generates its own customer documents (estimates, the rights-booklet
receipt, later the bill of lading) with **Typst**, not JasperReports. Jasper's
JRXML expressions compile to Java/Groovy (from knowledge of its expression
compilers; the Jaspersoft docs couldn't be fetched to confirm), so a
tenant-authored template would be code running on our servers, and the format is poor for AI authoring. Typst is
plain text, compiles in tens of milliseconds, and can report where each e-sign
field landed (`metadata` + `query`). Design and phases are in
`plans/todo/document-generation-typst.md`; Phase 1 is `plans/completed/typst-render.md`.

The renderer (`DocumentsStack` `DocumentRenderFunction`) is pure compute over
untrusted templates:

- **no network:** isolated subnets, no NAT, no endpoints, a security group with
  no egress; the child process also gets a blackholed `*_PROXY`;
- **a disposable child process per render,** SIGKILLed at 10 s;
- **no secrets or grants.**

A stored render is never re-rendered: the result carries the SHA-256, the Typst
version and the binding version, and the caller fixes `creationTimestamp`.

## Customer portal: one link per order, ensured by workflows, code sent to the snapshot contact (2026-12-03)

Customers handle their move at `/portal/<token>`. Workflow/automation code calls
`PUT /api/v1/portal/links` (`ManagePortalLink`) with the order reference and the customer
contact, then **delivers the url itself**. The platform sends only the one-time code,
by SES email or the tenant's RingCentral text, to the contact **on the link**; the page
never takes an address. One link per `(tenant, orderRef)`.

- **A repeat ensure returns the same url.** So the token is also stored KMS-sealed
  (the workflow-token key, context `{purpose: 'portal_link', tenantId}`). Lookup
  still uses the hash.
- **A changed contact keeps the url but cancels pending codes and ends sessions**,
  and is audited.
- **A dead link** (revoked, locked or expired) is reissued with a new token on the
  same row.

Every public step is written to `PortalAudit`, with the API Gateway source IP and the
user agent; the Phase 2 e-sign certificate is printed from it. Staging only (prod
waits for counsel review). Plans: `plans/todo/customer-portal.md`,
`plans/completed/customer-portal-access.md`.

## Generated documents are immutable records, stored by version and hash (2026-12-04)

`POST /api/v1/generated-documents` renders a platform template from caller-supplied
JSON and stores the PDF in the documents bucket at `generated/<tenantId>/<id>.pdf`.
The `GeneratedDocument` row records:

- the S3 **VersionId**;
- the PDF SHA-256, put with S3's `ChecksumSHA256`;
- the data hash (canonical JSON);
- the template-files hash, typst version and renderer version.

The row has no update path. Reads fetch that exact version and re-hash it before
issuing a 5-minute URL.

**Why:** the stored bytes are the legal record (ESIGN 7001(d), 49 CFR 390.32(d)). A
document is never re-rendered to reproduce it, and a tampered or swapped object must
be detectable.

**Not yet:** Object Lock. Signed records get a separate locked bucket (Governance, 3
years) in Phase 2b. Lock configuration can't be undone, and drafts don't need 3-year
retention. See `plans/completed/document-generation-api.md` K2.

## E-sign: stamped in the sandbox, stored under Object Lock, pre-move fields only (2026-12-07)

The customer portal signs a generated document without a third-party signing service
(customer-portal plan D1). Choices, with the reasons (`plans/completed/esign.md`):

- **The signed copy is made in the render Lambda,** not the API. It already holds the
  fonts and has no network, DB or S3 access. Typst renders every value (typed names
  in an OFL script font, drawn signatures from vector strokes, dates, ticks) on pages
  sized to their boxes, plus the completion certificate. `@cantoo/pdf-lib` only
  overlays those pages onto the original and appends the certificate, so no image
  bytes from the customer are ever decoded and pdf-lib needs no custom font.
- **A separate signed-records bucket with Object Lock in Governance mode,** 3-year
  default, explicit retain-until per put. Lock can't be turned off, so it never goes
  on the documents bucket, which holds deletable drafts and blobs. Governance (Steve,
  2026-12-04) leaves a bypass for a court order; the app holds no bypass permission.
- **Fields carry a `stage`.** The portal signs only the shipper's `pre-move` fields;
  origin/destination signatures stay in person (on paper until the driver app). The
  record and event say `signers: ["shipper"]`, and the certificate lists what was not
  completed, so nothing reads as fully executed.
- **The 3-day rule reads the rendered load date** (`generated_documents.load_date`),
  checked at task creation AND at signing, on UTC dates (errors lean to refusing).
- **Consent needs a viewed document:** the disclosure is accepted only after the
  portal recorded `document.viewed` for an actual document (7001(c) "reasonably
  demonstrates"). It is versioned and hashed, and a contact change asks again.
- **Signing is claimed before anything is written to the locked bucket,** so a double
  submit can't leave a second 3-year object.

## Driver order memos (Steve, 2026-12-09)

- **Drivers see only drivers' memos.** The mobile shipment screen's Memos tab lists memos sent
  from the app on that order (any driver's), never the order's other pegII memos (billing,
  claims, internal notes). Nothing on legacy `dbo.memos` marks a row as app-sent, so Pegasus
  keeps `DriverMemo` rows and lists those. Each row's acknowledged state is read back from
  `memos.memo_status` ('Y' = acknowledged) by `memo_id`.
- **The app names a recipient ROLE, never a person.** `ops` → `sales.operations_id` (the ops
  coordinator; driver-paperwork's "dispatcher" is the same person), `cs` →
  `sales.coordinator_id`, `finance` → `sales.fc_id`. The server resolves the code at send
  time; a body carrying `personCode` is refused (strict Zod).
- **The driver picks the memo type** from the site's own list (`GET /api/v1/pegii/memo-types`,
  labels differ per company). The subject is automatic: `DRIVER MEMO - <driver name>`.
- **Gated** on tenant opt-in `operations.driverMemos` (default off) AND the site advertising
  `pegii.memos.v1`, surfaced as `driverMemosEnabled` on `/me/driver`. No domain event and no
  SDK surface in v1. Plan: `plans/completed/*-driver-order-memos.md`.

## Driver trip screen tabs; Pack / Load arrival windows (Steve, 2026-12-17)

- **The mobile Trip screen has four tabs:** Details, Shipments, Pickups and Deliveries, like the
  shipment screen's tabs. A link may carry `?tab=`. The To Do `enter-eta` task opens Deliveries.
  The itinerary's ETA action opens Pickups for PACK/LOAD and Deliveries for everything else.
- **Pack / Load take an arrival window only.** There is no ETA date, and there is no Confirmed
  switch, since `is_committed` is a promise about the delivery date. They are written through the
  same `PATCH driver/activities/:id/eta` route, under the same "Driver ETAs" tenant gate.
  - The codes live in their own set, `DRIVER_WINDOW_ONLY_ACTIVITY_CODES`, never in
    `DRIVER_ETA_ACTIVITY_CODES`. That set also drives the `submit-eta` To Do rule, which must not
    start asking for pickups.
  - `committed` is now optional on the wire. It is required on RDEL/SITIN and refused on PACK/LOAD
    (422 `COMMITMENT_NOT_SUPPORTED`).
- **"I've arrived" is now also on the Trip screen's Pickups tab.** This supersedes #1052's
  "Itinerary screen only". It is still today only. The screen reads today's itinerary to get each
  act's key and day, so it never builds them itself.
- **My Trips opens on the first non-empty status** of In-Progress, Accepted, Offered and
  Finalized, else All. Once a chip is tapped, the tap wins.

## Driver Documents tab: the first opt-OUT driver flag, app-only (Steve, 2026-12-18)

- **`operations.driverDocuments` is opt-OUT**: on unless explicitly `false`. Every other driver
  flag (`driverEtaSubmission`, `driverWeightEntry`, `driverPaperworkSubmit`, `driverMemos`,
  `driverReadySubmission`) is opt-in and fails closed. Don't copy their `=== true` / `?? false` /
  `useState(false)` pattern onto this one. Read it through `isDriverDocumentsEnabled`
  (`!== false`). `/me/driver` reports `driverDocumentsEnabled: true` when there is no user or
  settings are unreadable. The app treats a missing field as `true` and a failed call as `true`.
  The shipment screen shows a spinner on the tab while `/me/driver` is pending, so a
  `?tab=documents` link never fetches documents for a tenant that turned them off.
- **When off, the tab stays selectable** and shows "Paperwork has been disabled by your
  organization." The To Do `upload-document` action shows the same message. Since
  2026-12-30 `GET /me/tasks` drops the upload rules while it is off.
- **To Do rules for trip response, weight and paperwork (2026-12-30).** Each is off until enabled and
  needs its driver setting. A trip offer is due today, never overdue; it can't be blocked (Decline is
  that answer) and isn't asked when the planner has no Pegasus login. Weight and paperwork are
  longhaul only. Submitted paperwork is never asked for again, received or not.
- **App-only, not enforced by the API.** The documents routes are shared with office users and
  can't tell a driver caller apart, so older app builds ignore the setting.
- **Independent of `driverPaperworkSubmit`.** The trip Deliveries tab's "paperwork submitted"
  card follows only that setting. Plan: `plans/completed/driver-documents-toggle.md`.

## Driver chat rooms: one per mapped driver, Operations + that driver only (Steve, 2026-12-19)

- **A second chat room kind, `driver/<TenantUser id>`**, beside `shipment/<order_num>`, in the
  same `chat_rooms` tables (no migration). Keyed by the login, not a legacy driver number:
  longhaul and local numbers collide on different people at some tenants.
- **Access is NOT "any employee"** as it is for move rooms: only the subject driver and
  `OPERATIONS_ROLES` (tenant_admin, operations_admin, long_distance_dispatch,
  central_planning_dispatch). `local_dispatch` is deliberately excluded. Every handler path that
  assumed "employee ⇒ every room" branches on the room kind (`assertDriverRoomAccess`,
  `canListDriverRoom`, inbox `all`, mentionable, mentions on post, summaries). Cedar is unchanged
  (`55-chat-shared.cedar` permits all; the handler decides). No legacy-DB call on this path.
- **Only mapped drivers have a room** (driver scope + `longhaulDriverId` or `localDriverEmployeeId`
  non-zero). Operations keeps an existing room's history after its driver is unmapped or
  deactivated; the driver loses access.
- **`GET /inbox` returns driver rooms only when asked (`types=shipment,driver`).** Shipped app
  builds read every inbox `entityId` as an order number. The driver push is `chat.message` with
  `roomType: 'driver'` and no `orderNum`, so old builds fall back to Messages.
- **A driver's message with no Operations follower yet notifies every Operations user** through the Activity feed (type `chat.driver_message`, push by preference, listed for Operations only), so it
  isn't silently unread; after that, normal followers + @mentions. The driver sees the room as
  "Dispatch". Plan: `plans/*/driver-chat.md`.

## Driver Approvals tab: read live from MoveManager, view-only (Steve, 2026-12-21)

- **The mobile shipment screen's Approvals tab** shows accessorial approvals, third-party services by
  vendor, and crates. It reads the site's `GET /orders/{n}/services` on every open and stores nothing:
  a site that can't be reached is a 503 with "Try again", never an old approval.
- **Gated** on tenant opt-in `operations.driverApprovals` (default off) AND the site advertising
  `pegii.orders.services.v1`, surfaced as `driverApprovalsEnabled` on `/me/driver`.
- **No prices, payers or office notes.** The site never sends them, and the gateway's Zod schema drops
  any field it doesn't know, so a later site build can't leak one.
- **All six legacy statuses are shown.** "Request Authorization" reads "Pending". Undecided
  accessorials are collapsed, because most are untouched account defaults; an undecided third-party
  service stays with its vendor.
- **Crates with no service row carry no status.** MoveManager's Crates screen doesn't record one, and
  every RVS crate is like this.
- **"Est Dims" is shown as the item, "Act Dims" as the crate** (always the estimate plus 3 inches).
- **Null means not recorded.** Accessorial quantity is almost never entered, so it is left out, not 0.
- **Shared by driver shipment routes:** `lib/driver-shipment-access` (mapping, opt-in, ownership) and
  `lib/site-capability` (the /version probe). New driver features use these, not another copy.
- **No SDK surface or OpenAPI entry**, as for the other driver longhaul routes.
  Plan: `plans/completed/*-driver-approvals-tab.md`.

## `sdk_admin`: one role for everything the SDK publishes (Steve, 2026-12-21)

- **`sdk_admin` holds every action `workflow_developer` and `integration_publisher` hold, plus
  `ReadFeedbackForms`** (`feedback-form pull` / `versions` need it). New SDK features get no role of
  their own; grant their publish action here. `authz.test.ts` derives both sets from the policies and
  fails if a narrower role gains an action `sdk_admin` lacks.
- **The two narrower roles stay**, so existing keys keep working.
- **It holds no runtime-only action** (also derived in the test): it writes workflow secrets but can't
  read them back, and can't text, email or edit orders directly.
- **It is still a powerful key**, because code it uploads runs with `workflow_runtime`'s access. The
  Developer settings page and the SDK docs say so.
- **`documents signed` is outside it** (Claude's call while building, not yet confirmed by Steve).
  `ReadSigningRecord` reads a customer's signed document, which isn't publishing. The command still
  needs `tenant_admin` or the runtime key.
  Plan: `plans/in-progress/warehouse-map.md` (Slice 0).

## Warehouse map API: published layouts linked by name, read live (Steve, 2026-12-21)

- **A layout is data only** (`formatVersion` 1, strict keys). `GET /api/v1/warehouse-layouts/schema` is
  public JSON Schema generated from the Zod validator publish uses. The rules a schema can't express
  are `expandLayout`'s, in `@pegasus/domain`.
- **Publish links positions to MoveManager locations by name** (trimmed, case ignored) and saves
  `{name: {code, locationId}}`. It never creates or renames a location. If the site is unreachable,
  nothing is saved. Rollback copies the saved links, so it needs no site.
- **A key keeps the company of its first version**, enforced under a per-(tenant, key) advisory lock
  (409 `COMPANY_MISMATCH`).
- **Search includes Staged units; counts don't** (MoveManager `LocationRules.InBuildingStatuses` vs
  `UnlocatedStatuses`). A bay holding only staged freight shows 0.
- **`warehouse` gets its first Cedar grant**, `ReadWarehouseMap`. Publishing is `sdk_admin`,
  `workflow_developer` or `tenant_admin` only.
  Plan: `plans/in-progress/warehouse-map.md` (Slice 2).

## Files in chat: `Document` rows that only the chat routes serve (Steve, 2026-12-22)

- **A chat file is a `Document` with `entityType = 'chat'`**, `entityId = shipment-<order_num>` or `driver-<userId>`,
  joined to its message by `chat_attachments`. The converter makes its thumb/web copies unchanged. It is never
  `'shipment'`: chat files stay out of the move's Documents tab and the driver task facts.
- **The generic documents routes answer 404 for it.** `ReadDocument` / `UploadDocument` are granted to every principal,
  so those routes would expose a driver room's photos tenant-wide. The guard is in `document.repository.ts`'s by-id
  functions, ahead of any write; `GET /chat/attachments/:id/url` checks the room instead.
- **Messages carry metadata, never URLs** (they last 5 minutes). A missing preview is `url: null` with `pending` or
  `unavailable`, never the original. Uploads are reserved against the room's subject, as a move's room doesn't exist
  until its first post.
- **A files-only message stores an empty body**; the API fills in "Photo", "3 photos" or the filename and sets
  `bodyIsPlaceholder`, so app builds that don't know attachments never show an empty bubble.
- Limits: 10 files, 25 MB each, an explicit type list (`image/` would admit SVG, `text/` HTML). Plan: `plans/*/chat-files.md`.
- **Driver app: Android has the `CAMERA` permission** (Steve, 2026-12-22), asked for only by Take photo in chat.
- **Driver app: the GPS position is removed from every image sent in chat** (Steve, 2026-12-25), so the privacy page's "no
  location" stays true. A photo it can't be removed from isn't sent. Not covered: photos sent from the web app.
- **Driver app: a queued message whose upload fails doesn't hold back the texts behind it**, so messages sent on a weak
  signal can arrive out of order. Text-only messages still go in order.

## Driver pay detail: totals always show, the lists are opt-in (Steve, 2026-12-30)

- **The mobile Account screen** shows the current balance's parts, escrow held and the last month-end to
  every linked driver. The lists behind the balances need tenant opt-in `operations.driverPayDetail`
  (default off) AND the site advertising `pegii.drivers.financials.details.v1`, surfaced as
  `driverPayDetailEnabled` on `/me/driver`. The API enforces the setting too.
- **Never sent to a driver:** loan balances, pay percentages, company revenue, GL codes, staff notes,
  other drivers' rows. Loans, levies, court orders and tractor payments are listed as "Miscellaneous"
  with date and amount, because dropping them would stop the list adding up.
- **Two activity sections:** "Advances & payments" and "Other deductions", the latter grouped by type.
  The site decides the type, so raw expense codes never leave it. `type` is an open string: sites update
  separately from the cloud, and an unknown one shows as Miscellaneous.
- **Everything adds up or nothing shows.** The API refuses a malformed list with a 503 instead of
  dropping a row, there is no row cap, and the app works out each subtotal from the rows it shows.
- **Read live, stored nowhere.** A site that can't be reached is an error with Retry, never old figures.
- **Pending is net, this month is gross,** which is how MoveManager counts each balance. The same
  settlement can be in both lists with different amounts.
- **No month beside "Opening balance"** (Claude's call while building, not yet confirmed by Steve): the
  breakdown carries none, and the phone's clock would be wrong around a month end.
- **No SDK surface or OpenAPI entry**, as for the other driver routes.
  Plan: `plans/completed/*-driver-account-detail.md`.

## `PRINCIPLES.md` governs; the specific Pegasus rule wins (Steve, 2026-12-23)

- **Adopted from golf-with-friends** with its wording and order kept, including Flow & Lean above Security. The only
  changes are permanent IDs, an "Enforced here" table, and `QA-3` losing "when practical", because test-first stays
  mandatory here.
- **Precedence:** the higher principle wins inside the file. A specific rule in `dolas/agents/` beats a principle, and
  the clash gets reported. Specific rules are concrete; principles leave room for interpretation.
- **`CLAUDE.md` imports the three rule files as well as `PRINCIPLES.md`.** They were only linked before, so an agent
  could follow a principle without seeing the rule that overrides it. The long files (this one, PATTERNS, GOTCHAS) stay
  links.
- **Golf's refactoring rule replaced ours:** refactor beyond the plan's files, under green tests, never mixed with
  behavior changes.
- **Plan approval covers commit, push and PR.** The workstream commands still enable auto-merge; any other merge needs
  Steve's OK, because merging deploys.
- **Merge `origin/main` into a branch; never rebase or force-push.** It undoes easily, and squash merging keeps `main`
  clean either way.
- **Cite principles in code as we go**, only where the code would look wrong without the reason.
- **The company site stays static; its one dynamic path is the demo request form (2026-12-25)**: A plain HTML form (the CSP still allows no JavaScript) posts to `/demo-request`, which CloudFront routes to a dedicated Lambda in `CompanySiteStack`, not the product API, so marketing traffic never shares the API's throttle. The handler is `apps/api/src/lambda-demo-request.ts`, never under `apps/company-web` (that folder is published whole), so `deploy-manifest.json` lists `CompanySiteStack` under `api` too. Each request claims a numbered S3 key (`requests/<day>/<nn>.json`) with `If-None-Match: *`: one write both saves it (90 days, promised in the privacy policy) and enforces the 50-a-day cap that protects the shared SES account. Reserved concurrency 5 keeps a flood off the concurrency the API shares. The function URL is public because CloudFront's signed access needs the browser to hash a POST body. The handler only ever answers 303, since the site maps 403/404 from any origin to its 404 page. Mail goes only to our own inbox; IAM pins sender and recipient.
