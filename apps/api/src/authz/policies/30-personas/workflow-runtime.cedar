// workflow_runtime: machine persona for the per-workflow runtime service
// account. Each workflow, at finalize and at fork, is issued its own scoped
// vnd_ API key bound to a service-account TenantUser in this group. The future
// Temporal worker authenticates with that key to call the Pegasus API on the
// workflow's behalf.
//
// The grant is deliberately narrow: read access to the operational entities a
// workflow inspects, plus CreateEvent so a workflow can record its own outcomes
// and EmitTenantEvent so a workflow can fire a tenant-defined custom event
// (workflow-to-workflow chaining). It does NOT include write access to quotes,
// moves, invoices, or customers - a runtime workflow observes and emits events,
// it does not mutate core records directly. ReadWorkflowSecret/ReadWorkflowConfig
// let a running workflow fetch the per-tenant secret/config values it declared in
// its manifest required_actions; it can read but never manage them.
// Read/WriteIntegrationProjection let a running workflow maintain the per-record
// external-state cache that the integration validator reads back as `prior`.
// SendEmail sends mail through the tenant's pegII API (internal recipients only).
// NotifyUsers posts to the tenant's own users' Activity feeds (by email or role).
// ReadTextMessage reads an inbound text by the id sms.received carries, and
// UpdateTextMessage marks it read at RingCentral (the source of read state);
// Read/ManageSmsOptOut read and record a number's opt-out (STOP) state.
// Read/WriteWorkflowState let a running workflow keep its own durable state
// (send ledgers, atomic claims, compare-and-set reclaims) in a tenant-wide store.
// ReadOrder/ReadTask let a lifecycle workflow re-fetch authoritative order and
// task state from an order.* event pointer; CloseTask lets it close out an
// order's operational task (e.g. date_confirmation) when the triggering event
// arrives, and CreateTask lets it put a follow-up task on a coordinator's list
// (a desktop user-defined task). BlockTask marks a cloud task Blocked (andon)
// or clears it; ReadTaskDefinition reads the tenant's task definitions a
// create_task(definition=...) names (task queue 3c). WriteOrderMemo adds a desktop order memo that
// prompts the coordinator (e.g. a customer's text reply). WriteOrder writes allowlisted fields (the integration statuses) back
// onto the pegII order - the one order mutation a workflow may make; the site
// enforces which fields. ReadSalesman re-fetches an authoritative salesman (sales user /
// employee) referenced from an order. Orders/salesmen/tasks are the pegII-bound
// operational surface (handlers/pegii-runtime.ts). DeliverToExternal lets a workflow hand the
// platform a mapped external body to POST to the partner endpoint server-side
// (the mutating counterpart to the open map-to-external transform), so the send
// flows through the platform and is dry-run-interceptable rather than a raw
// httpx call from the activity. CallExternal is its read/arbitrary-method
// sibling: a workflow names a method + path and the platform performs the call
// server-side, minting/caching an OAuth2 client-credentials token so the
// workflow never handles client_id/client_secret. CreateFeedbackRequest lets a
// workflow mint a capability link to a published feedback form (the mint-only
// primitive; the workflow sends it via SendSms), same persona shape as SendSms.
// ReadUsage lets a workflow read the tenant's usage summary (billable actions
// against the plan's pool) so it can check its own consumption.
// RunAutomationStep lets a durable Workflow start, poll and cancel an Automation
// as a step (`run_automation()`, handlers/automation-steps.ts). Every runtime
// token passes this check; the handler refuses unless the calling token
// belongs to a WORKFLOW-kind row, so Automations still can't start each other.
// Read/ManagePortalLink let a workflow ensure an order's customer-portal link
// (it delivers the url itself) and read its tasks and audit trail.
// GenerateDocument / ReadGeneratedDocument let a workflow render a platform
// document from the data it supplies and fetch the stored PDF; with
// ManagePortalLink it puts one in front of the customer as an e-sign task, and
// ReadSigningRecord fetches the signed copy.
// Read/WriteDriverRating let a feed workflow list drivers and set the
// Availability screen's driver rating, and nothing else on that row.
permit (
  principal in Pegasus::Group::"workflow_runtime",
  action in [
    Pegasus::Action::"ReadQuote",
    Pegasus::Action::"ReadMove",
    Pegasus::Action::"ReadInvoice",
    Pegasus::Action::"ReadCustomer",
    Pegasus::Action::"ReadEvent",
    Pegasus::Action::"ReadOrder",
    Pegasus::Action::"WriteOrder",
    Pegasus::Action::"WriteOrderMemo",
    Pegasus::Action::"ReadSalesman",
    Pegasus::Action::"ReadDriverRating",
    Pegasus::Action::"WriteDriverRating",
    Pegasus::Action::"ReadTask",
    Pegasus::Action::"CreateTask",
    Pegasus::Action::"CloseTask",
    Pegasus::Action::"BlockTask",
    Pegasus::Action::"ReadTaskDefinition",
    Pegasus::Action::"CreateEvent",
    Pegasus::Action::"EmitTenantEvent",
    Pegasus::Action::"SendSms",
    Pegasus::Action::"SendEmail",
    Pegasus::Action::"NotifyUsers",
    Pegasus::Action::"ReadTextMessage",
    Pegasus::Action::"UpdateTextMessage",
    Pegasus::Action::"ReadSmsOptOut",
    Pegasus::Action::"ManageSmsOptOut",
    Pegasus::Action::"DeliverToExternal",
    Pegasus::Action::"CallExternal",
    Pegasus::Action::"ReadWorkflowSecret",
    Pegasus::Action::"ReadWorkflowConfig",
    Pegasus::Action::"ReadIntegrationProjection",
    Pegasus::Action::"WriteIntegrationProjection",
    Pegasus::Action::"ReadWorkflowState",
    Pegasus::Action::"WriteWorkflowState",
    Pegasus::Action::"ReadBlob",
    Pegasus::Action::"WriteBlob",
    Pegasus::Action::"CreateFeedbackRequest",
    Pegasus::Action::"ReadPortalLink",
    Pegasus::Action::"ManagePortalLink",
    Pegasus::Action::"GenerateDocument",
    Pegasus::Action::"ReadGeneratedDocument",
    Pegasus::Action::"ReadSigningRecord",
    Pegasus::Action::"ReadUsage",
    Pegasus::Action::"RunAutomationStep"
  ],
  resource
);
