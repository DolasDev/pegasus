// ---------------------------------------------------------------------------
// Cedar action catalog.
//
// The single source of truth for every action the API can authorize. The same
// catalog drives:
//   - the `cedar.schema.json` `appliesTo` matrix (verified by our own check at
//     module load via the wasm validator in tests)
//   - `requirePermission(Actions.X)` mounts in handlers
//   - `GET /api/v1/me/permissions` — `permission` is the public-facing string
//     returned to clients (resource:verb)
//
// Adding a new action:
//   1) Add an entry here with a unique key and a unique `id`.
//   2) Add the action to `cedar.schema.json` `actions` map with appliesTo.
//   3) Reference it in a `permit (...)` policy file under `policies/`.
//   4) Mount `requirePermission(Actions.NewAction)` on the route.
// ---------------------------------------------------------------------------

/** Cedar namespace prefix for every entity type and action defined here. */
export const PEGASUS_NS = 'Pegasus' as const

export type ResourceType =
  | 'User'
  | 'Quote'
  | 'Tariff'
  | 'Move'
  | 'Invoice'
  | 'Customer'
  | 'ApiClient'
  | 'Setting'
  | 'Order'
  | 'Salesman'
  | 'DriverRating'
  | 'Portal'
  | 'Task'
  | 'Event'
  | 'Workflow'
  | 'WorkflowSecretConfig'
  | 'Notification'
  | 'IntegrationConfig'
  | 'IntegrationProjection'
  | 'WorkflowState'
  | 'EventType'
  | 'Blob'
  | 'Document'
  | 'ChatRoom'
  | 'SupportThread'
  | 'PaymentAccount'
  | 'LaborCrew'
  | 'Feedback'
  | 'WarehouseMap'
  | 'Report'
  | 'Usage'
  | 'Assistant'

export interface ActionDef {
  /** Cedar action identifier (without namespace prefix). */
  readonly id: string
  /** Resource entity type the action applies to. */
  readonly resourceType: ResourceType
  /** Public-facing permission string returned by /me/permissions. */
  readonly permission: string
}

/**
 * The complete action catalog.
 *
 * NOTE: keep this object literal — `as const` plus the explicit return type on
 * `ALL_ACTIONS` lets TypeScript narrow `Actions.X.id` to the exact string
 * literal, which is useful in tests.
 */
export const Actions = {
  // ── Users (tenant-user roster management) ────────────────────────────────
  ListUsers: {
    id: 'ListUsers',
    resourceType: 'User',
    permission: 'user:list',
  },
  InviteUser: {
    id: 'InviteUser',
    resourceType: 'User',
    permission: 'user:invite',
  },
  UpdateUser: {
    id: 'UpdateUser',
    resourceType: 'User',
    permission: 'user:update',
  },
  DeactivateUser: {
    id: 'DeactivateUser',
    resourceType: 'User',
    permission: 'user:deactivate',
  },
  ReactivateUser: {
    id: 'ReactivateUser',
    resourceType: 'User',
    permission: 'user:reactivate',
  },
  // ── Settings ────────────────────────────────────────────────────────────
  ReadSettings: {
    id: 'ReadSettings',
    resourceType: 'Setting',
    permission: 'setting:read',
  },
  UpdateSettings: {
    id: 'UpdateSettings',
    resourceType: 'Setting',
    permission: 'setting:update',
  },
  // Registering an IdP is equivalent to minting claims for this tenant: a
  // federated login resolves its tenant from the provider, then takes the
  // roles of whatever email it asserts. So this gates reads too -- one action,
  // admin-only, no read/manage split.
  ManageSsoProviders: {
    id: 'ManageSsoProviders',
    resourceType: 'Setting',
    permission: 'sso:manage',
  },
  // ── Integrations ──────────────────────────────────────────────────────────
  ManageRingCentralIntegration: {
    id: 'ManageRingCentralIntegration',
    resourceType: 'Setting',
    permission: 'ringcentral:manage',
  },
  // Fetch an MMS attachment's bytes from RingCentral by reference (message id +
  // attachment id) — Pegasus stores only the reference. Read-only; granted to
  // the integrations persona so an on-prem client's API key can display images.
  ReadRingCentralAttachment: {
    id: 'ReadRingCentralAttachment',
    resourceType: 'Setting',
    permission: 'ringcentral:read_attachment',
  },
  // ── API clients (M2M key administration) ────────────────────────────────
  ListApiClients: {
    id: 'ListApiClients',
    resourceType: 'ApiClient',
    permission: 'api_client:list',
  },
  CreateApiClient: {
    id: 'CreateApiClient',
    resourceType: 'ApiClient',
    permission: 'api_client:create',
  },
  RotateApiClient: {
    id: 'RotateApiClient',
    resourceType: 'ApiClient',
    permission: 'api_client:rotate',
  },
  RevokeApiClient: {
    id: 'RevokeApiClient',
    resourceType: 'ApiClient',
    permission: 'api_client:revoke',
  },
  DeleteApiClient: {
    id: 'DeleteApiClient',
    resourceType: 'ApiClient',
    permission: 'api_client:delete',
  },
  // ── Quotes ──────────────────────────────────────────────────────────────
  ReadQuote: { id: 'ReadQuote', resourceType: 'Quote', permission: 'quote:read' },
  CreateQuote: { id: 'CreateQuote', resourceType: 'Quote', permission: 'quote:create' },
  UpdateQuote: { id: 'UpdateQuote', resourceType: 'Quote', permission: 'quote:update' },
  DeleteQuote: { id: 'DeleteQuote', resourceType: 'Quote', permission: 'quote:delete' },
  // ── Tariffs (rating engine — global reference data, e.g. 400NG) ──────────
  // RateShipment/ReadTariff are open to standard tenant roles (see
  // policies/20-viewer.cedar). There is deliberately NO tenant-facing
  // import/activate action: mutating the platform-global tariff data every
  // tenant shares belongs on the PLATFORM_ADMIN surface (POST /api/admin/tariffs,
  // handlers/admin/tariffs.ts), not behind any tenant's Cedar grant.
  RateShipment: { id: 'RateShipment', resourceType: 'Tariff', permission: 'tariff:rate' },
  ReadTariff: { id: 'ReadTariff', resourceType: 'Tariff', permission: 'tariff:read' },
  // ── Moves ───────────────────────────────────────────────────────────────
  ListMoves: { id: 'ListMoves', resourceType: 'Move', permission: 'move:list' },
  ReadMove: { id: 'ReadMove', resourceType: 'Move', permission: 'move:read' },
  CreateMove: { id: 'CreateMove', resourceType: 'Move', permission: 'move:create' },
  UpdateMove: { id: 'UpdateMove', resourceType: 'Move', permission: 'move:update' },
  DeleteMove: { id: 'DeleteMove', resourceType: 'Move', permission: 'move:delete' },
  // ── Invoices ────────────────────────────────────────────────────────────
  ReadInvoice: { id: 'ReadInvoice', resourceType: 'Invoice', permission: 'invoice:read' },
  CreateInvoice: { id: 'CreateInvoice', resourceType: 'Invoice', permission: 'invoice:create' },
  UpdateInvoice: { id: 'UpdateInvoice', resourceType: 'Invoice', permission: 'invoice:update' },
  DeleteInvoice: { id: 'DeleteInvoice', resourceType: 'Invoice', permission: 'invoice:delete' },
  // ── Customers ───────────────────────────────────────────────────────────
  ReadCustomer: { id: 'ReadCustomer', resourceType: 'Customer', permission: 'customer:read' },
  CreateCustomer: {
    id: 'CreateCustomer',
    resourceType: 'Customer',
    permission: 'customer:create',
  },
  UpdateCustomer: {
    id: 'UpdateCustomer',
    resourceType: 'Customer',
    permission: 'customer:update',
  },
  DeleteCustomer: {
    id: 'DeleteCustomer',
    resourceType: 'Customer',
    permission: 'customer:delete',
  },
  // ── Orders (legacy on-prem orders integration; M2M-only surface) ────────
  ReadOrder: { id: 'ReadOrder', resourceType: 'Order', permission: 'order:read' },
  CreateOrder: { id: 'CreateOrder', resourceType: 'Order', permission: 'order:create' },
  // Write allowlisted fields back onto a pegII order (PATCH /pegii/orders/:id,
  // sdk-feedback 0044). The pegII site owns the allowlist (Survey.SerivceStatus,
  // Survey.APIShipmentStatus today); this action only gates who may call it.
  WriteOrder: { id: 'WriteOrder', resourceType: 'Order', permission: 'order:write' },
  // Add a memo to a pegII order (POST /pegii/orders/:orderId/memos, NW pulse
  // Phase 7): a desktop order memo that lands on the coordinator's "Memos I need
  // to acknowledge" list. The site owns the row shape (pegii.memos.v1).
  WriteOrderMemo: {
    id: 'WriteOrderMemo',
    resourceType: 'Order',
    permission: 'order_memo:create',
  },
  // ── Salesmen (legacy pegII sales users/employees; workflow-runtime surface) ─
  // Read a salesman (a.k.a. employee / sales user) from the pegII serialized
  // endpoint. Backed by a by-id read over the tunnel (list is a stub today),
  // exactly like ReadOrder (see handlers/pegii-runtime.ts).
  ReadSalesman: { id: 'ReadSalesman', resourceType: 'Salesman', permission: 'salesman:read' },
  // ── Driver ratings (legacy Availability screen; API-key surface) ─────────
  // Read / set the planner-visible driver rating (handlers/driver-ratings.ts).
  ReadDriverRating: {
    id: 'ReadDriverRating',
    resourceType: 'DriverRating',
    permission: 'driver_rating:read',
  },
  WriteDriverRating: {
    id: 'WriteDriverRating',
    resourceType: 'DriverRating',
    permission: 'driver_rating:write',
  },
  // ── Tasks (operational work items; workflow-runtime surface, pegII-bound) ─
  // Read/create/close an order's tasks from a running workflow, over the pegII
  // site's task API (pegii.tasks.v1; see handlers/pegii-runtime.ts). Create
  // writes a desktop user-defined task (NW pulse Phase 6); close completes any.
  ReadTask: { id: 'ReadTask', resourceType: 'Task', permission: 'task:read' },
  CreateTask: { id: 'CreateTask', resourceType: 'Task', permission: 'task:create' },
  CloseTask: { id: 'CloseTask', resourceType: 'Task', permission: 'task:close' },
  // Mark a cloud task Blocked (andon) or clear it (task queue 3c). Not billable.
  BlockTask: { id: 'BlockTask', resourceType: 'Task', permission: 'task:block' },
  // Task definitions as data (task queue 3c): read them, and write new versions
  // / retire them. A tenant's recurring work, edited by its ops leads and
  // published by workflow authors.
  ReadTaskDefinition: {
    id: 'ReadTaskDefinition',
    resourceType: 'Task',
    permission: 'task_definition:read',
  },
  ManageTaskDefinitions: {
    id: 'ManageTaskDefinitions',
    resourceType: 'Task',
    permission: 'task_definition:manage',
  },
  // ── Events (inbound platform event queue; M2M-only surface) ─────────────
  ReadEvent: { id: 'ReadEvent', resourceType: 'Event', permission: 'event:read' },
  CreateEvent: { id: 'CreateEvent', resourceType: 'Event', permission: 'event:create' },
  UpdateEvent: { id: 'UpdateEvent', resourceType: 'Event', permission: 'event:update' },
  DeleteEvent: { id: 'DeleteEvent', resourceType: 'Event', permission: 'event:delete' },
  // ── Workflows (Python workflow artifacts; SDK upload + tenant listing) ──
  ReadWorkflow: {
    id: 'ReadWorkflow',
    resourceType: 'Workflow',
    permission: 'workflow:read',
  },
  UploadWorkflow: {
    id: 'UploadWorkflow',
    resourceType: 'Workflow',
    permission: 'workflow:upload',
  },
  RunWorkflow: {
    id: 'RunWorkflow',
    resourceType: 'Workflow',
    permission: 'workflow:run',
  },
  ManageWorkflowTriggers: {
    id: 'ManageWorkflowTriggers',
    resourceType: 'Workflow',
    permission: 'workflow:manage_triggers',
  },
  CancelWorkflowExecution: {
    id: 'CancelWorkflowExecution',
    resourceType: 'Workflow',
    permission: 'workflow:cancel_execution',
  },
  RetryWorkflowExecution: {
    id: 'RetryWorkflowExecution',
    resourceType: 'Workflow',
    permission: 'workflow:retry_execution',
  },
  SignalWorkflowExecution: {
    id: 'SignalWorkflowExecution',
    resourceType: 'Workflow',
    permission: 'workflow:signal_execution',
  },
  // Run a declared @workflow.query on an open durable Workflow
  // (POST /workflow-executions/:id/query). Read-only by Temporal's contract,
  // but it runs tenant code and wakes the tenant's runner, so it is a
  // developer grant, not a viewer read. Never on workflow_runtime.
  QueryWorkflowExecution: {
    id: 'QueryWorkflowExecution',
    resourceType: 'Workflow',
    permission: 'workflow:query_execution',
  },
  // Forcibly end a run on Temporal (POST /workflow-executions/:id/terminate):
  // the Workflow's code gets no chance to clean up, unlike cancel. Recorded as
  // CANCELLED with "Terminated: <reason>". Never on workflow_runtime.
  TerminateWorkflowExecution: {
    id: 'TerminateWorkflowExecution',
    resourceType: 'Workflow',
    permission: 'workflow:terminate_execution',
  },
  // A durable Workflow's runtime token starting / polling / cancelling an
  // Automation step (handlers/automation-steps.ts). Granted only to
  // workflow_runtime; the handler further requires the CALLER to be a
  // WORKFLOW-kind row — Cedar can't see that, so an Automation's token that
  // passes this check is still refused there.
  RunAutomationStep: {
    id: 'RunAutomationStep',
    resourceType: 'Workflow',
    permission: 'workflow:run_automation_step',
  },
  // ── Notifications (staff-initiated push to drivers/crew) ────────────────────
  SendNotification: {
    id: 'SendNotification',
    resourceType: 'Notification',
    permission: 'notification:send',
  },
  // Activity feed posts from a tenant Workflow (POST /notifications/notify, SDK
  // `notify`) — to the tenant's own users by email or role, type
  // `workflow.message`. Internal-only, so not billable. Granted to workflow_runtime.
  NotifyUsers: {
    id: 'NotifyUsers',
    resourceType: 'Notification',
    permission: 'notification:notify',
  },
  // ── SMS (outbound RingCentral SMS via the workflow runtime) ─────────────────
  SendSms: {
    id: 'SendSms',
    resourceType: 'Notification',
    permission: 'sms:send',
  },
  // Platform email through the tenant's pegII API (handlers/email.ts). Same
  // resource as SendSms. Granted to workflow_runtime.
  SendEmail: {
    id: 'SendEmail',
    resourceType: 'Notification',
    permission: 'email:send',
  },
  // Inbound message read + opt-out state (handlers/sms.ts). Same resource as
  // SendSms: they are one SMS surface. All three granted to workflow_runtime.
  ReadTextMessage: {
    id: 'ReadTextMessage',
    resourceType: 'Notification',
    permission: 'sms_message:read',
  },
  UpdateTextMessage: {
    id: 'UpdateTextMessage',
    resourceType: 'Notification',
    permission: 'sms_message:update',
  },
  ReadSmsOptOut: {
    id: 'ReadSmsOptOut',
    resourceType: 'Notification',
    permission: 'sms_opt_out:read',
  },
  ManageSmsOptOut: {
    id: 'ManageSmsOptOut',
    resourceType: 'Notification',
    permission: 'sms_opt_out:manage',
  },
  // ── Integration validator config (mapping + rules; SDK/CLI publish) ──────
  ReadIntegrationConfig: {
    id: 'ReadIntegrationConfig',
    resourceType: 'IntegrationConfig',
    permission: 'integration_config:read',
  },
  PublishIntegrationConfig: {
    id: 'PublishIntegrationConfig',
    resourceType: 'IntegrationConfig',
    permission: 'integration_config:publish',
  },
  // ── Outbound delivery (workflow POSTs a mapped body to a partner endpoint) ─
  // The mutating counterpart to the (open, read-only) map-to-external transform:
  // a running workflow hands the platform the external body and the platform
  // performs the POST server-side, so the send flows through the platform (and
  // is captured, not performed, under dry-run) instead of a raw httpx call the
  // runtime can neither see nor stop. Granted to workflow_runtime.
  DeliverToExternal: {
    id: 'DeliverToExternal',
    resourceType: 'IntegrationConfig',
    permission: 'integration:deliver',
  },
  // ── Outbound authenticated call (generic method+path caller, OAuth server-side) ─
  // The read/arbitrary-method counterpart to DeliverToExternal's fixed JSON POST:
  // a workflow names a method + path and the platform performs the call
  // server-side using the integration's configured BASE_URL + (for OAuth2
  // partners) a client-credentials token it mints/caches/re-mints. Unlike the
  // open map-to-external transform, this makes real authenticated outbound calls
  // with tenant credentials, so it stays persona-scoped. Granted to workflow_runtime.
  CallExternal: {
    id: 'CallExternal',
    resourceType: 'IntegrationConfig',
    permission: 'integration:call',
  },
  // ── Inbound ingress (provision/rotate the bearer a partner POSTs with) ────
  // Management surface for the per-integration ingress credential (sdk-feedback
  // 0021). Granted to workflow_developer (the CLI persona) + tenant_admin. The
  // inbound endpoint ITSELF is pre-tenant and token-authenticated, not Cedar.
  ManageIngress: {
    id: 'ManageIngress',
    resourceType: 'IntegrationConfig',
    permission: 'ingress:manage',
  },
  // ── Custom event types (tenant-defined event registry for workflows) ─────
  ManageEventTypes: {
    id: 'ManageEventTypes',
    resourceType: 'EventType',
    permission: 'event_type:manage',
  },
  EmitTenantEvent: {
    id: 'EmitTenantEvent',
    resourceType: 'EventType',
    permission: 'event_type:emit',
  },
  // ── Workflow secrets & config (per-tenant key/value read at runtime) ──────
  // Manage* gate the Cognito management surface (tenant_admin / workflow_developer);
  // Read* gate the vnd_ runtime read and are granted to workflow_runtime so a
  // running workflow can fetch values it declared in its manifest required_actions.
  ManageWorkflowSecrets: {
    id: 'ManageWorkflowSecrets',
    resourceType: 'WorkflowSecretConfig',
    permission: 'workflow_secret:manage',
  },
  ReadWorkflowSecret: {
    id: 'ReadWorkflowSecret',
    resourceType: 'WorkflowSecretConfig',
    permission: 'workflow_secret:read',
  },
  ManageWorkflowConfigs: {
    id: 'ManageWorkflowConfigs',
    resourceType: 'WorkflowSecretConfig',
    permission: 'workflow_config:manage',
  },
  ReadWorkflowConfig: {
    id: 'ReadWorkflowConfig',
    resourceType: 'WorkflowSecretConfig',
    permission: 'workflow_config:read',
  },
  // ── Integration projections (per-record external-state cache for workflows) ─
  // Read* gates both the SDK runtime read and the validator's prior-state lookup;
  // Write* gates the SDK upsert/delete. Both are granted to workflow_runtime so a
  // running workflow can mirror the external system and the validator can read it
  // under the same vnd_ runtime token.
  ReadIntegrationProjection: {
    id: 'ReadIntegrationProjection',
    resourceType: 'IntegrationProjection',
    permission: 'integration_projection:read',
  },
  WriteIntegrationProjection: {
    id: 'WriteIntegrationProjection',
    resourceType: 'IntegrationProjection',
    permission: 'integration_projection:write',
  },
  // ── Workflow state (tenant-wide key/value store for running workflows) ─────
  // Ledgers, idempotency claims and reservations a workflow keeps for itself.
  // Write* covers the conditional writes (insert-if-absent, compare-and-set) as
  // well as plain puts and deletes. Both granted to workflow_runtime.
  ReadWorkflowState: {
    id: 'ReadWorkflowState',
    resourceType: 'WorkflowState',
    permission: 'workflow_state:read',
  },
  WriteWorkflowState: {
    id: 'WriteWorkflowState',
    resourceType: 'WorkflowState',
    permission: 'workflow_state:write',
  },
  // ── Workflow blobs (opaque byte storage for document transfer) ────────────
  // A workflow stages/lands binary files (e.g. an ADE shipment document) in a
  // tenant-scoped blob via presigned S3 URLs. WriteBlob gates put/upload;
  // ReadBlob gates get/download-url. Both granted to workflow_runtime.
  ReadBlob: {
    id: 'ReadBlob',
    resourceType: 'Blob',
    permission: 'blob:read',
  },
  WriteBlob: {
    id: 'WriteBlob',
    resourceType: 'Blob',
    permission: 'blob:write',
  },
  // ── Documents (entity-attached files: BOL/POD/invoices/etc.) ──────────────
  // ReadDocument gates list + download-url; UploadDocument gates upload-url +
  // finalize. Both are granted to every role (see 50-documents-shared.cedar).
  // DeleteDocument gates hard-delete + archive and is restricted to the
  // billing/accounting roles (accountant, billing_manager) and tenant_admin.
  ReadDocument: {
    id: 'ReadDocument',
    resourceType: 'Document',
    permission: 'document:read',
  },
  UploadDocument: {
    id: 'UploadDocument',
    resourceType: 'Document',
    permission: 'document:upload',
  },
  DeleteDocument: {
    id: 'DeleteDocument',
    resourceType: 'Document',
    permission: 'document:delete',
  },
  // ── Move chat (a chat room per move) ──────────────────────────────────────
  // Granted to every authenticated user (55-chat-shared.cedar). WHICH rooms a
  // caller may read/post in is decided in the handler (handlers/chat.ts +
  // lib/chat-access.ts): employees read every room, driver-scoped logins only
  // the moves they're assigned to.
  ReadChat: {
    id: 'ReadChat',
    resourceType: 'ChatRoom',
    permission: 'chat:read',
  },
  PostChat: {
    id: 'PostChat',
    resourceType: 'ChatRoom',
    permission: 'chat:post',
  },
  // ── Support (a user's own threads with the platform operator) ────────────
  // Granted to every authenticated user (57-support-shared.cedar). The handler
  // (handlers/support.ts) only ever serves threads the caller opened. The SPA
  // gates the Help entry on the `support` capability, not on these, because
  // the grant exists even where SUPPORT_ENABLED is off.
  ReadSupport: {
    id: 'ReadSupport',
    resourceType: 'SupportThread',
    permission: 'support:read',
  },
  PostSupport: {
    id: 'PostSupport',
    resourceType: 'SupportThread',
    permission: 'support:post',
  },
  // ── Online payments (the tenant's Stripe connected account) ──────────────
  // Tenant admins only: granted by 10-tenant-admin.cedar's blanket permit and
  // no persona. Connecting a bank account to receive payments is an owner's act.
  // The SPA also needs the `payments` capability (PAYMENTS_ENABLED).
  ManagePaymentAccount: {
    id: 'ManagePaymentAccount',
    resourceType: 'PaymentAccount',
    permission: 'payment_account:manage',
  },
  // ── Labor (a driver's private book of cash-labor crews) ──────────────────
  // Granted to every authenticated user (56-labor-shared.cedar). The handler
  // (handlers/labor.ts) only touches crews through the caller's own links.
  ReadLabor: {
    id: 'ReadLabor',
    resourceType: 'LaborCrew',
    permission: 'labor:read',
  },
  WriteLabor: {
    id: 'WriteLabor',
    resourceType: 'LaborCrew',
    permission: 'labor:write',
  },
  // ── Feedback (magic-link surveys) ─────────────────────────────────────────
  // ManageFeedbackForms gates the SDK/CLI authoring surface (validate / publish /
  // versions / rollback), granted to workflow_developer (+ tenant_admin
  // implicitly). ReadFeedbackForms gates the read-only tenant-web viewer, on the
  // viewer baseline. CreateFeedbackRequest gates minting a capability link and is
  // granted to workflow_runtime so a running workflow can request feedback — the
  // same persona shape as SendSms. The PUBLIC respond endpoint is token-
  // authenticated (pre-tenant), not Cedar-gated.
  ManageFeedbackForms: {
    id: 'ManageFeedbackForms',
    resourceType: 'Feedback',
    permission: 'feedback:manage_forms',
  },
  ReadFeedbackForms: {
    id: 'ReadFeedbackForms',
    resourceType: 'Feedback',
    permission: 'feedback:read_forms',
  },
  CreateFeedbackRequest: {
    id: 'CreateFeedbackRequest',
    resourceType: 'Feedback',
    permission: 'feedback:create_request',
  },
  // ── Customer portal (plans/todo/customer-portal.md) ──────────────────────
  // ManagePortalLink ensures / revokes an order's portal link and is granted to
  // workflow_runtime: workflows create the link and deliver the url themselves
  // (D6). ReadPortalLink shows the link, its tasks and its audit trail, on the
  // viewer baseline (staff) and workflow_runtime. The PUBLIC portal endpoint is
  // token-authenticated (pre-tenant), not Cedar-gated.
  ReadPortalLink: { id: 'ReadPortalLink', resourceType: 'Portal', permission: 'portal:read' },
  ManagePortalLink: {
    id: 'ManagePortalLink',
    resourceType: 'Portal',
    permission: 'portal:manage',
  },
  // ── Generated documents (plans/completed/document-generation-api.md K9) ──
  // GenerateDocument renders a platform template from caller data and stores it;
  // ReadGeneratedDocument returns its metadata and a short-lived download URL.
  // Generated PDFs hold customer data, so neither is on the viewer baseline:
  // workflow_runtime gets both, and tenant_admin has them via permit-everything.
  GenerateDocument: {
    id: 'GenerateDocument',
    resourceType: 'Document',
    permission: 'documents:generate',
  },
  ReadGeneratedDocument: {
    id: 'ReadGeneratedDocument',
    resourceType: 'Document',
    permission: 'documents:read_generated',
  },
  // A customer's signed copy (customer portal Phase 2b, plans/completed/esign.md
  // E13): the signing record and a URL to the Object-Lock-stored PDF. Same
  // audience as ReadGeneratedDocument (customer data; not on the viewer baseline).
  ReadSigningRecord: {
    id: 'ReadSigningRecord',
    resourceType: 'Document',
    permission: 'documents:read_signed',
  },

  // ── Reporting (dashboards) ────────────────────────────────────────────────
  // Gates the reporting surface as a whole: the dataset catalog and the batched
  // query endpoint. It is deliberately NOT sufficient on its own — every
  // dataset also declares an existing action (ListMoves, ReadInvoice, ...) that
  // the caller must independently hold, so reporting can never widen what a
  // role can already read.
  //
  // Granted on the `viewer` baseline (which is what actually makes the surface
  // reachable for business users) plus accountant, sales, billing_manager and
  // workflow_developer. tenant_admin gets it via its permit-everything policy.
  //
  // NOT granted to `driver`: its ListMoves is a coarse feature gate whose real
  // scoping is a handler DB filter, so report:read would expose tenant-wide
  // move aggregates to a persona meant to see only its own trips. Only grant
  // this to personas whose Cedar action fully describes their data scope.
  // The 8 comment-only stub personas are NOT edited: a stub granted only
  // report:read still fails every dataset's own gate, so it would be inert, and
  // adding a clause would break the "placeholder persona grants nothing"
  // invariant in lib/authz.test.ts. Withheld from the machine personas
  // (reporting, integrations, integration_publisher, workflow_runtime), which
  // have no UI and no m2m mount for these routes.
  //
  // NOTE the name collision: the `reporting` PERSONA is a service-account role
  // for mirroring data to downstream warehouses, unrelated to this action.
  ReadReportingDataset: {
    id: 'ReadReportingDataset',
    resourceType: 'Report',
    permission: 'report:read',
  },
  // Authoring a dashboard: publish a new version, fork a GLOBAL one to this
  // tenant, archive a lineage. Reading stays on ReadReportingDataset.
  //
  // Granted ONLY through tenant_admin's permit-everything policy in this phase —
  // no 30-personas/*.cedar file is edited. That is deliberate: those persona
  // permission sets are ALSO pinned in apps/e2e/tests/api/authz-smoke.spec.ts,
  // which is skipped in branch CI and only runs in the post-merge staging gate,
  // so a persona edit is the one change that can go green through the merge
  // queue and still red the deploy (it did, in #620). Widening authorship later
  // is one persona line PLUS that spec, in the same commit.
  ManageDashboards: {
    id: 'ManageDashboards',
    resourceType: 'Report',
    permission: 'dashboard:manage',
  },

  // ── Usage (billable automated actions) ────────────────────────────────────
  // Read the tenant's usage summary (handlers/usage.ts): plan, pool, count and
  // breakdowns. A billing view, so on Cognito it is tenant_admin only (via its
  // permit-everything policy); granted to workflow_runtime so a running
  // workflow can check its own consumption. The meter itself is not
  // Cedar-gated — it rides on the metered route's own action.
  ReadUsage: {
    id: 'ReadUsage',
    resourceType: 'Usage',
    permission: 'usage:read',
  },

  // ── AI assistant (plans/*/ai-chat-assistant.md) ─────────────────
  // UseAssistant gates the chat endpoint and the Assistant Lab. It is a coarse
  // feature gate only: every tool the model may call is filtered by, and then
  // re-authorized against, the caller's OWN action for that data, so the
  // assistant can never read more than the user already can.
  //
  // Granted to operations_admin through a dedicated feature policy
  // (policies/60-assistant.cedar), NOT by editing the operations-admin.cedar
  // placeholder; tenant_admin gets both via its permit-everything policy.
  // Fails closed for every other persona (lib/authz.test.ts).
  UseAssistant: {
    id: 'UseAssistant',
    resourceType: 'Assistant',
    permission: 'assistant:use',
  },
  // Authoring the assistant's context: save, publish and roll back system
  // prompt + glossary versions, and run the eval set. Same grant as UseAssistant.
  ManageAssistantPrompt: {
    id: 'ManageAssistantPrompt',
    resourceType: 'Assistant',
    permission: 'assistant:manage_prompt',
  },
  // Warehouse map (plans/in-progress/warehouse-map.md). ReadWarehouseMap views a published
  // layout with live stock; viewer, warehouse, sdk_admin and workflow_developer hold it.
  // PublishWarehouseLayout validates, publishes and rolls back layouts through the SDK;
  // sdk_admin and workflow_developer hold it. tenant_admin holds both via permit-all.
  ReadWarehouseMap: {
    id: 'ReadWarehouseMap',
    resourceType: 'WarehouseMap',
    permission: 'warehouse_map:read',
  },
  PublishWarehouseLayout: {
    id: 'PublishWarehouseLayout',
    resourceType: 'WarehouseMap',
    permission: 'warehouse_map:publish',
  },
} as const satisfies Record<string, ActionDef>

export type ActionKey = keyof typeof Actions

/** Frozen array of every action — used by tests and listAllowedPermissions. */
export const ALL_ACTIONS: readonly ActionDef[] = Object.freeze(
  Object.values(Actions) as ActionDef[],
)

/** Read actions that the baseline `tenant_user` policy permits. */
export const READ_ACTION_IDS: ReadonlySet<string> = new Set([
  Actions.ReadQuote.id,
  Actions.ReadMove.id,
  Actions.ReadInvoice.id,
  Actions.ReadCustomer.id,
  Actions.ReadWorkflow.id,
])
