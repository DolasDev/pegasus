// ---------------------------------------------------------------------------
// Tenant-scoped Prisma Client Extension
//
// Call createTenantDb(basePrisma, tenantId) to get a Prisma client whose
// every read/write is automatically filtered (or stamped) with the given
// tenantId. Developers using this client never need to pass tenantId
// explicitly — the extension handles it transparently.
// ---------------------------------------------------------------------------

import { type PrismaClient } from '@prisma/client'
import { recordDownstream } from './request-timing'

/**
 * The set of Prisma model names that carry a tenantId column.
 * Junction tables (MoveCrewAssignment, MoveVehicleAssignment) and purely
 * child models (Contact, Stop, QuoteLineItem, InventoryItem, Payment, Rate)
 * are intentionally excluded because they inherit tenant scope through their
 * parent relation.
 */
export const TENANT_SCOPED_MODELS = new Set([
  'Customer',
  'Move',
  'Quote',
  'Invoice',
  'CrewMember',
  'Vehicle',
  'Availability',
  'InventoryRoom',
  'LeadSource',
  'Account',
  'RateTable',
  'TenantSsoProvider',
  'PegasusEvent',
  'Document',
  // WorkflowExecution is always tenant-owned (no GLOBAL case), so it is
  // auto-scoped here. Contrast with Workflow below.
  'WorkflowExecution',
  // WorkflowTrigger is always tenant-owned, same as WorkflowExecution — a
  // tenant's trigger on a GLOBAL workflow is still the tenant's own row. The
  // future Unit 3 dispatcher Lambda matches cross-tenant via the root `db`,
  // which bypasses this extension.
  'WorkflowTrigger',
  // DomainEvent (outbox) rows are written by emitDomainEvent via the
  // tenant-scoped client inside handler transactions. The future trigger
  // dispatcher Lambda reads cross-tenant via the root `db`, which bypasses
  // this extension — same precedent as the WorkflowExecution reconcile poller.
  'DomainEvent',
  // TenantEventType — the custom-event registry. Purely tenant-owned (no GLOBAL
  // case, unlike Workflow/IntegrationConfig): a tenant defines its own event
  // names. Registry CRUD goes through the tenant-scoped client; the trigger
  // dispatcher's domain-condition deriver reads cross-tenant via the root `db`,
  // which bypasses this extension — same precedent as DomainEvent above.
  'TenantEventType',
  // WorkflowSecretConfig — per-tenant secrets/config a workflow reads at runtime.
  // Purely tenant-owned (no GLOBAL case); all CRUD + the runtime read go through
  // the tenant-scoped client, so auto-scoping here enforces isolation and the
  // KMS decrypt path is additionally bound to tenantId via the encryption context.
  'WorkflowSecretConfig',
  // IntegrationProjection — per-record cache of an external system's last-known
  // state. Purely tenant-owned (no GLOBAL case); all CRUD plus the validator's
  // prior-state lookup go through the tenant-scoped client, so auto-scoping here
  // enforces isolation.
  'IntegrationProjection',
  // IntegrationCorrelation — binds a Pegasus entity to the external key its
  // projection is cached under. Purely tenant-owned for the same reason as
  // IntegrationProjection above: a correlation is only meaningful within the
  // tenant whose entity it names, and leaking one across tenants would expose
  // both a partner identifier and the existence of our entity.
  'IntegrationCorrelation',
  // IntegrationFetchCache — the shared read-through tier behind the declarative
  // fetch endpoint. Purely tenant-owned (no GLOBAL case): a cached row holds a
  // partner's answer to a question asked with THAT tenant's credentials, so it
  // must never be readable by another. Same call as IntegrationProjection above.
  'IntegrationFetchCache',
  // WorkflowState — tenant-wide key/value state that running workflows keep
  // (send ledgers, claims, reservations). Purely tenant-owned; the claim and
  // compare-and-set paths rely on this scoping for isolation, since the
  // repository never filters by tenantId itself.
  'WorkflowState',
  // OutboundOAuthToken (sdk-feedback 0027) — the shared tier of the outbound
  // OAuth token cache. Purely tenant-owned (no GLOBAL case) and reached only from
  // the call_external handler via the tenant-scoped client, so auto-scoping is a
  // free backstop: a future query here that forgets its tenantId predicate still
  // cannot read another tenant's partner token. Note the extension deliberately
  // does NOT rewrite `upsert`, so the repository's compound-unique write is
  // unaffected — it passes tenantId explicitly regardless.
  'OutboundOAuthToken',
  // Ingress (sdk-feedback 0021) — IngressCredential CRUD + InboundEvent history
  // reads go through the tenant-scoped client on the management routes. The
  // pre-tenant ingress endpoint itself uses the root `db` (it resolves the tenant
  // FROM the presented token), which bypasses this extension — same cross-tenant
  // precedent as the DomainEvent outbox above.
  'IngressCredential',
  'InboundEvent',
  // Feedback (magic-link surveys). FeedbackForm CRUD + FeedbackRequest minting
  // and status reads go through the tenant-scoped client on the authoring/mint
  // routes. The PUBLIC respond endpoint uses the root `db` (it resolves the
  // tenant FROM the presented token), which bypasses this extension — same
  // cross-tenant precedent as the DomainEvent outbox / ingress endpoint above.
  'FeedbackForm',
  'WarehouseLayout',
  'FeedbackRequest',
  // Messaging — tenant-owned entities a tenant/admin handler reads via the
  // scoped client. The background capture/forward/purge jobs use the base
  // client (cross-tenant cron context) and are unaffected by this set.
  'RingCentralConnection',
  'Message',
  // SmsOptOut / SmsSend — per-tenant SMS policy and send idempotency. Purely
  // tenant-owned; the repositories also name tenantId in every where clause
  // because the RingCentral sync path runs on the root client.
  'SmsOptOut',
  'SmsSend',
  // EmailSend — per-tenant email audit, daily-limit counter and idempotency claim.
  'EmailSend',
  // Site / Company — the tenant's on-prem pegII sites and legal entities (one
  // legacy company DB each). Purely tenant-owned; the settings CRUD and the
  // pegII token minting path (resolvePegiiCaller) read through the scoped
  // client, so a site or company from another tenant is unreachable — and a
  // cross-tenant `cid`/`aud` can never be minted.
  'Site',
  'Company',
  // CompanyMembership — a TenantUser's employee row in one company (cloud
  // identity I3). Written by the membership sync, read when minting pegII
  // tokens; both go through the scoped client, so a membership from another
  // tenant can never put `emp`/`wun` on a token. Creates set tenantId explicitly.
  'CompanyMembership',
  // UsageEvent — the billable-action meter. Creates are NOT rewritten by the
  // extension, so the meter sets tenantId explicitly; the statement-close cron
  // reads cross-tenant via the root client.
  'UsageEvent',
  // TenantAutomationPlan / UsageStatement — the plan history and the closed
  // monthly statements. Admin routes and the close cron use the root client
  // and name tenantId explicitly.
  'TenantAutomationPlan',
  'UsageStatement',
  // Push notifications — DeviceToken rows are read/written by the tenant-scoped
  // device-token handler; PushNotificationOutbox rows are enqueued by handlers
  // and domain-event emitters via the scoped client inside transactions. The
  // background push-forward Lambda reads cross-tenant via the base client, which
  // bypasses this extension — same precedent as the messaging forward job.
  'DeviceToken',
  'PushNotificationOutbox',
  // ArchivedTrip (rejected/canceled longhaul trip snapshots). The longhaul
  // cloud handlers read/write via the base client and pass tenantId explicitly
  // (the longhaul convention — same as trip-detail/trips-list), so the manual
  // scoping is what enforces isolation today. Listed here so any future access
  // via the tenant-scoped client is auto-scoped too. ArchivedTripDriver has no
  // tenantId (it links via archivedTripId) and is isolated transitively.
  'ArchivedTrip',
  // AvailabilityFilter — a user's saved Operations → Availability filter bar.
  // Purely tenant-owned; all CRUD goes through the scoped client on
  // /availability-filters. Public filters are public WITHIN the tenant only,
  // which this scoping guarantees even if a visibility predicate is wrong.
  'AvailabilityFilter',
  // ServicesFilter — the Operations → Services counterpart; same rules.
  'ServicesFilter',
  // Move chat — rooms, messages and per-user member rows. All tenant-owned and
  // served only through the scoped client on /chat; the push fan-out resolves
  // recipients inside the same request, so nothing reads these cross-tenant.
  'ChatRoom',
  'ChatMessage',
  'ChatRoomMember',
  // Files sent in chat. The Document rows they point at are scoped above.
  'ChatAttachment',
  // Support threads — tenant-owned. The tenant side (/support) uses the scoped
  // client; the platform operator's inbox (/api/admin/support) deliberately
  // reads across tenants on the base client, behind PLATFORM_ADMIN.
  'SupportThread',
  'SupportMessage',
  // AI triage drafts (Phase 2a) — operator-only: written by the triage worker
  // and read by /api/admin/support, both on the base client with tenantId
  // copied from the thread. Never served on a tenant route.
  'SupportWorkItemDraft',
  // Online payments — a tenant's Stripe connected account. The tenant route
  // (/payments) uses the scoped client; the Stripe webhook is pre-tenant and
  // finds the row by stripeAccountId on the base client (the Stripe-signed
  // event names the account, never the tenant).
  'TenantPaymentAccount',
  // Labor on longhaul activities — keyed by the tenant's legacy activity id, so
  // tenant-owned even though the crews and packers they point at are not.
  // Served only through the scoped client on /labor; creates set tenantId.
  'ActivityLaborCrew',
  // Itinerary act facts — a driver's ETA / done on one itinerary act, keyed by
  // the item's key. Tenant-owned; read and written only through the scoped
  // client on the /onprem/longhaul itinerary routes. Creates set tenantId.
  'ItineraryActFact',
  // Driver To Do snooze / dismiss — one user's hide on one computed task.
  // Read and written only through the scoped client on /me/tasks. Creates set
  // tenantId.
  'TaskState',
  // The cloud task store (task queue Phase 3a): served only through
  // gateways/cloud-task.gateway.ts on the scoped client; creates set tenantId.
  // TaskDefinition (3c) is read and written only through
  // repositories/task-definition.repository.ts on the scoped client.
  'WorkItem',
  'TaskDefinition',
  // Awaiters (task queue Phase 3b): a durable Workflow run waiting on a task.
  // Written through the scoped client on POST /pegii/tasks/:id/await; the
  // sweeper reads and updates them on the root client, naming tenantId on
  // every query (repositories/task-await.repository.ts). Creates set tenantId.
  'TaskAwait',
  // A driver's "paperwork submitted" (driver-shipment-paperwork.ts). The
  // integration-event mapper updates it on the root client, naming tenantId.
  'PaperworkSubmission',
  // A driver's order memo (driver-shipment-memos.ts). Served only through the
  // scoped client; creates set tenantId.
  'DriverMemo',
  // A driver's provisional trip Accept / Decline and the planner's answer
  // (driver-trip-response.ts, trip-responses.ts). Served only through the
  // scoped client; creates set tenantId.
  'TripResponse',
  // Activity feed rows and per-type channel preferences. Served through the
  // scoped client on /me/activity and /me/notification-preferences; lib/notify
  // sets tenantId explicitly on every write (including upserts, which the
  // extension does not rewrite).
  'Notification',
  'NotificationPreference',
  'ActivityLaborPacker',
  // The company crew list — the tenant's grant to shared crews. Served only
  // through the scoped client on /labor/company; creates set tenantId.
  'CompanyCrewLink',
  // A driver's own My Crew and the activities its members worked. Served
  // through the scoped client on /labor/my-crew and by the trip-accepted
  // auto-assign (handed the request's scoped client); creates set tenantId.
  'DriverCrewMember',
  'ActivityLaborMember',
  // A crew link a driver shares with a crew leader. Minted and revoked through
  // the scoped client on /labor; the PUBLIC crew-link endpoint uses the root
  // `db` (it resolves the tenant FROM the presented token), like feedback.
  // Its OTP/session/audit children carry no tenantId — they hang off the link.
  'CrewAccessLink',
  // Customer portal links and tasks. Ensured, read and revoked through the
  // scoped client on /portal; the PUBLIC portal endpoint uses the root `db` (it
  // resolves the tenant FROM the presented token), like crew links. Its
  // OTP/session/audit children carry no tenantId — they hang off the link.
  'PortalLink',
  'PortalTask',
  'GeneratedDocument',
  'EsignConsent',
  'SigningRecord',
  // AI assistant — conversations, turn and tool-call traces, and the prompt
  // store. Purely tenant-owned, served only through the scoped client by the
  // assistant handlers and the streaming assistant Lambda; creates set tenantId.
  'AssistantConversation',
  'AssistantTurn',
  'AssistantToolCall',
  'AssistantPromptVersion',
  // Workflow is intentionally NOT scoped here — the GLOBAL visibility case
  // requires reading rows owned by a different tenant (the platform tenant).
  // The extension's top-level `tenantId = current` merge would neutralise the
  // `OR: [{tenantId}, {visibility: 'GLOBAL'}]` predicate in the repository.
  // Workflow is in INTENTIONALLY_UNSCOPED in prisma-tenant-isolation.test.ts.
])

/**
 * Creates a tenant-scoped Prisma client by wrapping basePrisma with a query
 * extension that automatically scopes every read/write to the given tenantId:
 *
 * - findMany / findFirst / findUnique / count → filters WHERE by tenantId
 * - update / updateMany  → scopes WHERE to tenantId
 * - delete / deleteMany  → scopes WHERE to tenantId
 *
 * Create operations are NOT modified here — repository functions pass tenantId
 * explicitly in their create data, which avoids conflicts between the
 * MoveCreateInput (relation-based) and MoveUncheckedCreateInput (scalar-based)
 * Prisma union constraints.
 *
 * Models not in TENANT_SCOPED_MODELS are passed through untouched.
 */
export function createTenantDb(basePrisma: PrismaClient, tenantId: string) {
  return basePrisma.$extends({
    query: {
      $allModels: {
        async $allOperations({
          model,
          operation,
          args,
          query,
        }: {
          model: string
          operation: string
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          args: Record<string, any>
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          query: (args: Record<string, any>) => Promise<any>
        }) {
          if (!TENANT_SCOPED_MODELS.has(model)) {
            return recordDownstream('db', () => query(args))
          }

          if (
            operation === 'findMany' ||
            operation === 'findFirst' ||
            operation === 'findFirstOrThrow' ||
            operation === 'findUnique' ||
            operation === 'findUniqueOrThrow' ||
            operation === 'update' ||
            operation === 'updateMany' ||
            operation === 'delete' ||
            operation === 'deleteMany' ||
            operation === 'count' ||
            operation === 'aggregate' ||
            operation === 'groupBy'
          ) {
            args['where'] = { ...args['where'], tenantId }
          }

          return recordDownstream('db', () => query(args))
        },
      },
    },
  })
}

/** The type of the tenant-scoped Prisma client returned by createTenantDb. */
export type TenantDb = ReturnType<typeof createTenantDb>
