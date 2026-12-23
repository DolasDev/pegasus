// ---------------------------------------------------------------------------
// OpenAPI 3.1 spec — served as a static JSON document.
//
// The spec is hand-authored here to avoid a heavy code-generation dependency.
// It documents the public surface area incrementally; start with /health and
// the core /api/v1/customers resource and expand with each new handler.
// ---------------------------------------------------------------------------

import { CHAT_ATTACHMENT_TYPES, MAX_CHAT_ATTACHMENT_BYTES } from '@pegasus/domain'
import { ORDER_SEARCH_DATE_FIELDS } from '../gateways/pegii/pegii-order-search.dto'

/** Compact builder for a simple `vnd_`-authenticated GET path (path + query
 *  params, one 200). Keeps the many operational read routes DRY; richer routes
 *  stay hand-authored below. */
function apiKeyGet(
  operationId: string,
  summary: string,
  opts: {
    tags?: string[]
    path?: string[]
    query?: Array<{ name: string; description?: string }>
    responseDescription?: string
  } = {},
): { get: Record<string, unknown> } {
  const parameters = [
    ...(opts.path ?? []).map((name) => ({
      name,
      in: 'path',
      required: true,
      schema: { type: 'string' },
    })),
    ...(opts.query ?? []).map((q) => ({
      name: q.name,
      in: 'query',
      required: false,
      schema: { type: 'string' },
      ...(q.description ? { description: q.description } : {}),
    })),
  ]
  return {
    get: {
      operationId,
      summary,
      tags: opts.tags ?? ['Runtime'],
      security: [{ ApiKeyAuth: [] }],
      ...(parameters.length ? { parameters } : {}),
      responses: { '200': { description: opts.responseDescription ?? 'OK' } },
    },
  }
}

/** The SDK's task row (handlers/pegii-runtime.ts toTaskResponse). */
const TASK_SHAPE =
  '{id, orderId, taskType, title, description, priority, dueDate, assigneeCode, status: "open"|"closed", reason, ' +
  'createdByApi, active, completedAt, completedBy, actualDate, createdAt, closedAt, ' +
  'store: "legacy"|"cloud", role, assigneeUnresolved: null|"NO_DISPATCHER"|"DISPATCHER_NOT_LINKED", ' +
  'outcome: null|"done"|"cancelled" (how a closed task ended; legacy closes only as done), ' +
  'blockedAt, blockReason (cloud: set while Blocked; a blocked task stays status open), definitionKey, definitionVersion (cloud: the TaskDefinition it came from), appliesWhen, satisfiedWhen (cloud: the task predicates it is judged by, snapshotted at create; see GET /api/v1/task-facts)}'

/** A task definition (handlers/task-definitions.ts toTaskDefinitionResponse). */
const TASK_DEFINITION_SHAPE =
  '{key, version, title, owningRole, description, priority, dueInDays, appliesWhen, satisfiedWhen, retired, retiredAt, createdAt, createdByUserId}'

/** One sentence every task route repeats: the two stores (task queue plan TQ-D4). */
const TASK_STORES_NOTE =
  'Tasks live in one of two stores, and every task says which (store): legacy = MoveManager (ids are digits), ' +
  'cloud = the platform (ids are UUIDs). A role routes to a store per tenant; see getPegiiTaskRouting. '

// The operational `vnd_`-reachable GET surface (workflows / executions / triggers,
// pegII orders+tasks, secrets/config reads, projection cache + 0026 read-model,
// events, blobs, integration reads, legacy orders). Enforced complete by
// lib/openapi-spec.coverage.test.ts. `q` = the ?query= param the SDK's api_get can pass.
const OPERATIONAL_READ_PATHS: Record<string, { get: Record<string, unknown> }> = {
  '/api/v1/integrations/ringcentral/messages/{source}/{externalId}/attachments/{attachmentId}':
    apiKeyGet(
      'getRingCentralAttachment',
      'Fetch an MMS attachment from RingCentral by reference (ReadRingCentralAttachment). ' +
        'Pegasus stores only references (on-prem: dbo.inbound_message_attachments); the file is ' +
        "fetched through the tenant's RingCentral connection and never stored. source must be V1_STORE. " +
        'Errors: 400 UNSUPPORTED_SOURCE/INVALID_ID/UNSUPPORTED_FORMAT, 404 NO_RINGCENTRAL_CONNECTION/' +
        'ATTACHMENT_NOT_FOUND, 502 ATTACHMENT_TOO_LARGE/UPSTREAM_ERROR, 503 RATE_LIMITED (Retry-After).',
      {
        tags: ['Integrations'],
        path: ['source', 'externalId', 'attachmentId'],
        query: [
          {
            name: 'format',
            description:
              "Omit for a JSON envelope {data:{contentType,sizeBytes,contentBase64,…}}; 'raw' returns the bytes.",
          },
        ],
        responseDescription:
          '{data: {source, externalId, attachmentId, contentType, sizeBytes, contentBase64}} — or the raw bytes with ?format=raw',
      },
    ),
  '/api/v1/workflows': apiKeyGet(
    'listWorkflows',
    'List automations visible to the tenant (∪ GLOBAL); retired ones only with ?includeRetired=true',
    {
      tags: ['Workflows'],
      responseDescription:
        '{data: WorkflowResponse[]} (each carries status: ACTIVE | RETIRED, and kind: AUTOMATION | WORKFLOW — WORKFLOW is a durable Workflow, from the manifest\u2019s kind = "workflow")',
    },
  ),
  '/api/v1/workflows/requirements-summary': apiKeyGet(
    'getWorkflowRequirementsSummary',
    "For each visible automation, its manifest-declared secret/config keys tagged present/missing against the tenant's store (presence only, no values) (ReadWorkflow)",
    {
      tags: ['Workflows'],
      responseDescription:
        '{data: {workflows: [{workflowId, name, version, visibility, current, requirements: [{kind, key, group, description, present}], missingCount}], totalMissing: number}}. Every published version is its own row. current is true for the newest version (semver) of each (owner, name) and for any older version an enabled trigger of this tenant still runs; totalMissing counts current rows only, so keys a superseded version declared are not reported as still needed. SDK: requirements_summary; CLI: requirements [--all-versions].',
    },
  ),
  '/api/v1/workflows/{id}': apiKeyGet('getWorkflow', 'Get an automation by id', {
    tags: ['Workflows'],
    path: ['id'],
  }),
  '/api/v1/workflows/{id}/download-url': apiKeyGet(
    'getWorkflowDownloadUrl',
    'Presigned URL for an automation artifact (ReadWorkflow)',
    { tags: ['Workflows'], path: ['id'] },
  ),
  '/api/v1/workflows/{id}/triggers': apiKeyGet(
    'listTriggers',
    "List an automation's SCHEDULE + EVENT triggers (ReadWorkflow)",
    { tags: ['Workflows'], path: ['id'] },
  ),
  '/api/v1/workflows/{id}/executions': apiKeyGet(
    'listExecutions',
    "List an automation's executions, newest first (ReadWorkflow)",
    {
      tags: ['Workflows'],
      path: ['id'],
      query: [
        { name: 'limit', description: 'page size' },
        { name: 'before', description: 'paging cursor (an execution id)' },
      ],
    },
  ),
  '/api/v1/workflows/{id}/executions/{executionId}': apiKeyGet(
    'getExecution',
    'Get one execution (ReadWorkflow)',
    { tags: ['Workflows'], path: ['id', 'executionId'] },
  ),
  '/api/v1/workflows/{id}/executions/{executionId}/history': apiKeyGet(
    'getExecutionHistory',
    "Get an execution's Temporal event-history timeline (ReadWorkflow)",
    { tags: ['Workflows'], path: ['id', 'executionId'] },
  ),
  '/api/v1/pegii/orders': {
    get: {
      ...apiKeyGet('listPegiiOrders', 'DEPRECATED — always [] (ReadOrder)', {
        tags: ['pegII'],
        responseDescription:
          '{data: [], meta: {count: 0, deprecated}} with Deprecation + Link headers. pegII has no ' +
          'snapshot collection to list; select orders with GET /api/v1/pegii/orders/search.',
      }).get,
      deprecated: true,
    },
  },
  '/api/v1/pegii/orders/search': {
    get: {
      operationId: 'searchPegiiOrders',
      summary: 'Search pegII orders by a date range, read LIVE from sales (ReadOrder)',
      description:
        "Orders whose dateField falls in [from, to], read live from the site's sales table — not the serialized " +
        'snapshot GET /orders/{orderId} returns, which DB triggers and direct sales updates leave stale (e.g. a delivery ' +
        'actual entered by a trigger). Each item carries the eligibility fields a scheduled workflow needs: ' +
        'pack/load/delivery as {planned, earliest, latest, actual}, longDistancePlanned (sales.lng_dis_del_plan, the ' +
        "desktop's ETA date; absent from sites older than pegii.orders.search.v2), sitIn/sitOut {planned, actual}, planSit, actSitOut, " +
        'coordinatorCode/Name, nationalAccountCode/Name, reloCompanyCode/Name, moveType (import_export) and moveTypeLegacy, ' +
        "shipperFirstName, shipperCellPhone, shipper/consignee zip + state, and texting: the desktop's own shipper-texting " +
        'verdict {status: Allowed | NotApprovedOnOrder | BlockedByAccount, orderAllows, accountBlocks, parentAccountBlocks}. ' +
        'Dates are YYYY-MM-DD. Keyset-paged on order number: pass meta.nextCursor back as cursor; null means the last page. ' +
        "503 PEGII_CAPABILITY_MISSING when the site's pegII API predates pegii.orders.search.v1 — or v2, when dateField " +
        'is del_date, plan_del, sit_date or lng_dis_del_plan.',
      tags: ['pegII'],
      security: [{ ApiKeyAuth: [] }],
      parameters: [
        {
          name: 'dateField',
          in: 'query',
          required: true,
          schema: {
            type: 'string',
            enum: [...ORDER_SEARCH_DATE_FIELDS],
          },
          description:
            'Each is a sales column; its desktop KeyDate meaning does not follow the name. pack_date / load_date / del_date: ' +
            "pack/load/delivery 'Planned'. plan_pack / plan_load / plan_del: their 'Latest'. del_actual: delivery 'Actual'. " +
            "sit_date: SIT-out 'Planned'. lng_dis_del_plan: long-distance 'Planned' (the desktop's ETA date). " +
            'del_date, plan_del, sit_date and lng_dis_del_plan need a site with pegii.orders.search.v2.',
        },
        {
          name: 'from',
          in: 'query',
          required: true,
          schema: { type: 'string', format: 'date' },
          description: 'Inclusive start, YYYY-MM-DD.',
        },
        {
          name: 'to',
          in: 'query',
          required: true,
          schema: { type: 'string', format: 'date' },
          description: 'Inclusive end, YYYY-MM-DD; at most 366 days after from.',
        },
        {
          name: 'status',
          in: 'query',
          required: false,
          schema: { type: 'string', default: 'A' },
          description: "One shipment-status letter (default A), or '*' for every status.",
        },
        {
          name: 'cursor',
          in: 'query',
          required: false,
          schema: { type: 'integer', minimum: 0 },
          description: 'meta.nextCursor from the previous page.',
        },
        {
          name: 'limit',
          in: 'query',
          required: false,
          schema: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
        },
      ],
      responses: {
        '200': {
          description: '{data: [order search item], meta: {count, nextCursor: int | null}}',
        },
        '400': { description: 'VALIDATION_ERROR naming the bad parameter' },
        '403': { description: 'Missing ReadOrder' },
        '502': { description: 'PEGII_SOURCE_UNREACHABLE / PEGII_SOURCE_BAD_RESPONSE' },
        '503': { description: 'PEGII_CAPABILITY_MISSING / PEGII_SOURCE_UNAVAILABLE' },
      },
    },
  },
  '/api/v1/pegii/orders/{orderId}': apiKeyGet('getPegiiOrder', 'Get a pegII order (ReadOrder)', {
    tags: ['pegII'],
    path: ['orderId'],
    query: [
      {
        name: 'shape',
        description:
          "Set to 'native' to return the raw serialized pegII payload " +
          '({Id, Survey, InvolvedParties, KeyMoveDates, …}) instead of the ' +
          'projected order row — the shape a partner posts to the ingress, for ' +
          'dry-running a published integration via map_from_external.',
      },
    ],
  }),
  '/api/v1/pegii/salesmen': apiKeyGet('listPegiiSalesmen', 'List pegII salesmen (ReadSalesman)', {
    tags: ['pegII'],
    query: [{ name: 'active', description: 'filter by active state: true | false (omit for all)' }],
    responseDescription:
      "Every salesman in the default company's directory, read live from the site (all pages). " +
      "503 PEGII_CAPABILITY_MISSING when the site's pegII API build predates pegii.salesmen.list.v1.",
  }),
  '/api/v1/pegii/salesmen/{salesmanId}': apiKeyGet(
    'getPegiiSalesman',
    'Get a pegII salesman (ReadSalesman)',
    { tags: ['pegII'], path: ['salesmanId'] },
  ),
  '/api/v1/pegii/memo-types': apiKeyGet(
    'listPegiiMemoTypes',
    "List this site's order-memo types (ReadOrder)",
    {
      tags: ['pegII'],
      responseDescription:
        '{data: [{code, label}], meta: {company, count}}. The codes (1-7) are the same everywhere; the labels are what this ' +
        "company's MoveManager shows (on NW, 4 is Customer Service and 5 Claims; on QMM, 4 is General). company is null when the site can't tell, and the labels are then generic. " +
        "503 PEGII_CAPABILITY_MISSING when the site's pegII API predates pegii.memos.v1.",
    },
  ),
  '/api/v1/pegii/tasks': apiKeyGet(
    'listPegiiTasks',
    "List tasks (ReadTask): an order's tasks from every store, or one type across orders from one store",
    {
      tags: ['pegII'],
      query: [
        {
          name: 'orderId',
          description:
            "Every task on this order (digits), from BOTH stores (legacy first): MoveManager's own, the ones the cloud created there, and cloud-store tasks",
        },
        {
          name: 'taskType',
          description:
            'Without orderId: tasks of this type across orders, from ONE store (keyset-paged); legacy returns only tasks the cloud created. With orderId: a filter. One of orderId/taskType is required',
        },
        {
          name: 'role',
          description:
            'taskType search only: chooses the store the way a create does (no role, or a role with no routing entry: legacy). Unknown role: 400 UNKNOWN_ROLE. Not allowed with orderId',
        },
        { name: 'status', description: 'open | closed' },
        { name: 'dueBefore', description: 'YYYY-MM-DD; due strictly before' },
        {
          name: 'cursor',
          description:
            'meta.nextCursor from the previous page (taskType search only; opaque, and only valid for the same store). Anything else: 400 INVALID_CURSOR',
        },
        { name: 'limit', description: '1-500, default 100 (taskType search only)' },
      ],
      responseDescription:
        `{data: [${TASK_SHAPE}], meta: {count, nextCursor, store?}} (store: the searched store, on a taskType search). ` +
        TASK_STORES_NOTE +
        'A desktop task reports its legacy code as taskType and has no priority; for a legacy task createdAt is set only when the cloud created it, ' +
        'closedAt only for a close made through the API, and completedAt is the site-local completion time. role and assigneeUnresolved are null on legacy. ' +
        "400 when neither orderId nor taskType is given; 404 ORDER_NOT_FOUND; an order with no tasks is []. 503 PEGII_CAPABILITY_MISSING when the site's pegII API predates pegii.tasks.v1.",
    },
  ),
  '/api/v1/pegii/tasks/routing': apiKeyGet(
    'getPegiiTaskRouting',
    "Which store each role's tasks use here, and what each store supports (ReadTask)",
    {
      tags: ['pegII'],
      responseDescription:
        '{data: {defaultStore: "legacy", rule, legacyConfigured, roles: [{role, store, configured}], ' +
        'stores: {legacy: {idFormat, dueDateRequired: true, acceptsAssigneeCode: true, rejects[], assignment}, cloud: {idFormat: "uuid", dueDateRequired: false, acceptsAssigneeCode: false, rejects: ["assigneeCode"], assignment}}}}. ' +
        'roles lists every valid task role: operations (resolved per move to its dispatcher, sales.operations_id) and the Cedar role groups. ' +
        'A task with no role, or a role with no routing entry, uses legacy. Routing is set per tenant by an admin: tenant-web App Settings → Operations → Task routing (PATCH /api/v1/settings/app, operations.taskRouting).',
    },
  ),
  '/api/v1/pegii/task-definitions': apiKeyGet(
    'listPegiiTaskDefinitions',
    "The tenant's task definitions: the latest version of each key (ReadTaskDefinition)",
    {
      tags: ['pegII'],
      query: [{ name: 'includeRetired', description: 'true adds retired keys' }],
      responseDescription:
        `{data: [${TASK_DEFINITION_SHAPE}]}. A task definition is a tenant's recurring task as data: ` +
        'create_task(definition=key) takes its title, owning role, description, priority and due date (dueInDays after creation) from the latest live version. ' +
        'Versions are immutable; a task keeps the (key, version) it was created from. Cloud tasks only.',
    },
  ),
  '/api/v1/pegii/task-definitions/{key}': apiKeyGet(
    'getPegiiTaskDefinition',
    'One task definition: the latest version plus its version list (ReadTaskDefinition)',
    {
      tags: ['pegII'],
      path: ['key'],
      query: [{ name: 'version', description: 'one specific version instead of the latest' }],
      responseDescription: `{data: ${TASK_DEFINITION_SHAPE.slice(0, -1)}, versions: [{version, createdAt, createdByUserId}]}} (with ?version=N: that version, no versions list). 404 NOT_FOUND.`,
    },
  ),
  '/api/v1/pegii/tasks/{taskId}': apiKeyGet('getPegiiTask', 'Get a task (ReadTask)', {
    tags: ['pegII'],
    path: ['taskId'],
    responseDescription:
      '{data: task} (same shape as listPegiiTasks rows). The id names its store: digits = legacy, a UUID = cloud. 404 NOT_FOUND if unknown',
  }),
  '/api/v1/orders': apiKeyGet('listOrders', 'List orders — legacy M2M order surface (ReadOrder)', {
    tags: ['Orders'],
  }),
  '/api/v1/orders/{orderId}': apiKeyGet('getOrder', 'Get an order — legacy M2M (ReadOrder)', {
    tags: ['Orders'],
    path: ['orderId'],
  }),
  '/api/v1/workflow-secrets-configs/secrets': apiKeyGet(
    'listSecrets',
    'List secret keys (no values) (ManageWorkflowSecrets)',
    { tags: ['Secrets & Config'], query: [{ name: 'group' }] },
  ),
  '/api/v1/workflow-secrets-configs/configs': apiKeyGet(
    'listConfigs',
    'List config key/values (ManageWorkflowConfigs)',
    { tags: ['Secrets & Config'], query: [{ name: 'group' }] },
  ),
  '/api/v1/workflow-secrets-configs/runtime/secrets/{key}': apiKeyGet(
    'getSecret',
    'Read a secret value at runtime (ReadWorkflowSecret)',
    { tags: ['Secrets & Config'], path: ['key'], query: [{ name: 'group' }] },
  ),
  '/api/v1/workflow-secrets-configs/runtime/configs/{key}': apiKeyGet(
    'getConfig',
    'Read a config value at runtime (ReadWorkflowConfig)',
    { tags: ['Secrets & Config'], path: ['key'], query: [{ name: 'group' }] },
  ),
  '/api/v1/integration-projections/runtime/{integrationId}/{entityType}': apiKeyGet(
    'listRuntimeProjections',
    'List cached projections for an entity type (ReadIntegrationProjection)',
    { tags: ['Projections'], path: ['integrationId', 'entityType'] },
  ),
  '/api/v1/integration-projections/runtime/{integrationId}/{entityType}/{entityKey}': apiKeyGet(
    'getRuntimeProjection',
    'Read one cached projection. Every projection carries `fetchedAt` — when the state was true AT THE PARTNER — separately from `updatedAt`, which only says when we last wrote the row. It is null when the writer did not supply it, and a null means UNKNOWN: read it as stale, never as `updatedAt` (ReadIntegrationProjection)',
    { tags: ['Projections'], path: ['integrationId', 'entityType', 'entityKey'] },
  ),
  '/api/v1/integration-projections/runtime/{integrationId}/{entityType}/by-local/{localEntityType}/{localEntityId}':
    apiKeyGet(
      'getRuntimeProjectionByLocalEntity',
      'Resolve a Pegasus entity to the partner key its cached state is stored under, and return that state with it. 404 when the entity has no correlation; a 200 with a null projection means the binding outlived its cache entry, so fetch rather than treating the entity as unknown (ReadIntegrationProjection)',
      {
        tags: ['Projections'],
        path: ['integrationId', 'entityType', 'localEntityType', 'localEntityId'],
      },
    ),
  '/api/v1/integrations/{integrationId}/projections/{entityType}': apiKeyGet(
    'queryProjections',
    'Read-model: filtered + keyset-paged projections for an entity type (ReadIntegrationProjection)',
    {
      tags: ['Projections'],
      path: ['integrationId', 'entityType'],
      query: [
        { name: 'status', description: 'filter by projected external status' },
        { name: 'updatedSince', description: 'ISO-8601; only records updated at/after' },
        { name: 'limit', description: 'page size (default 50)' },
        { name: 'cursor', description: 'keyset cursor — the nextCursor of a prior page' },
      ],
      responseDescription: '{data, nextCursor}',
    },
  ),
  '/api/v1/integrations/{integrationId}/projections/{entityType}/{entityKey}': apiKeyGet(
    'getProjectionRecord',
    'Read-model: one projection record (ReadIntegrationProjection)',
    { tags: ['Projections'], path: ['integrationId', 'entityType', 'entityKey'] },
  ),
  '/api/v1/integrations/{integrationId}/config/versions': apiKeyGet(
    'listConfigVersions',
    'Integration-config version history, newest first (ReadIntegrationConfig)',
    { tags: ['Integrations'], path: ['integrationId'] },
  ),
  '/api/v1/integrations/requirements-summary': apiKeyGet(
    'getIntegrationRequirementsSummary',
    "For each integration, its declared secret/config keys tagged present/missing against the tenant's store (presence only, no values) (ReadIntegrationConfig)",
    {
      tags: ['Integrations'],
      responseDescription: '{data: {integrations: [...], totalMissing: number}}',
    },
  ),
  '/api/v1/events/{eventType}': apiKeyGet(
    'listPendingEvents',
    'Poll the pending inbound events of a type (ReadEvent)',
    { tags: ['Events'], path: ['eventType'] },
  ),
  '/api/v1/event-types': apiKeyGet('listEventTypes', 'List the tenant-defined event types', {
    tags: ['Events'],
  }),
  '/api/v1/event-types/{name}': apiKeyGet('getEventType', 'Get a tenant event type by name', {
    tags: ['Events'],
    path: ['name'],
  }),
  '/api/v1/blobs/{blobId}/download-url': apiKeyGet(
    'getBlobDownloadUrl',
    'Presigned download URL for a blob (ReadBlob)',
    { tags: ['Blobs'], path: ['blobId'] },
  ),
  '/api/v1/feedback-forms': apiKeyGet(
    'listFeedbackForms',
    'List the tenant’s active (latest published) feedback forms',
    { tags: ['Feedback'], responseDescription: '{data: FeedbackFormSummary[]}' },
  ),
  '/api/v1/feedback-forms/{formKey}/versions': apiKeyGet(
    'listFeedbackFormVersions',
    'Version history for a feedback form key, newest first',
    { tags: ['Feedback'], path: ['formKey'] },
  ),
  '/api/v1/warehouse-layouts': apiKeyGet(
    'listWarehouseLayouts',
    'List the tenant’s published warehouse maps (ReadWarehouseMap)',
    { tags: ['Warehouse'], responseDescription: '{data: [{key, version, title, companyId, ...}]}' },
  ),
  '/api/v1/warehouse-layouts/locations': apiKeyGet(
    'listWarehouseLocations',
    'A company’s MoveManager warehouse locations with on-hand unit counts, read live from its site (ReadWarehouseMap). Use the names in a layout.',
    {
      tags: ['Warehouse'],
      query: [{ name: 'company', description: 'Company code; the tenant default when omitted' }],
      responseDescription: '{data: [{id, code, name, onHandUnits}], meta: {count, company}}',
    },
  ),
  '/api/v1/warehouse-layouts/{key}/versions': apiKeyGet(
    'listWarehouseLayoutVersions',
    'Version history of a warehouse map, newest first (ReadWarehouseMap)',
    { tags: ['Warehouse'], path: ['key'] },
  ),
  '/api/v1/warehouse-layouts/{key}/stock': apiKeyGet(
    'getWarehouseStock',
    'Live on-hand unit count per linked position, plus units with no location (ReadWarehouseMap). 502/503 when the site is unreachable or too old.',
    {
      tags: ['Warehouse'],
      path: ['key'],
      responseDescription: '{data: {version, units: {position: count}, unlocated}}',
    },
  ),
  '/api/v1/warehouse-layouts/{key}/stock/{code}': apiKeyGet(
    'getWarehouseLocationUnits',
    'The units at one linked location, by its LOC- code, with e-ticket, project and pieces (ReadWarehouseMap). Needs site capability pegii.warehouse.map.v1, else 503 PEGII_CAPABILITY_MISSING.',
    { tags: ['Warehouse'], path: ['key', 'code'] },
  ),
  '/api/v1/warehouse-layouts/{key}/find': apiKeyGet(
    'findInWarehouse',
    'Search a warehouse map (ReadWarehouseMap). q = an e-ticket number or an HU-/LOT- code (units still in the building, Staged included, each placed on the map; needs pegii.warehouse.map.v1), or text matched against position names on the map.',
    {
      tags: ['Warehouse'],
      path: ['key'],
      query: [{ name: 'q', description: 'E-ticket, HU-/LOT- code, or location name' }],
      responseDescription: '{data: {kind: "eticket"|"code"|"location", units, positions}}',
    },
  ),
  '/api/v1/feedback-requests/{id}': apiKeyGet(
    'getFeedbackRequest',
    'Status of a minted feedback request (poll for the response)',
    { tags: ['Feedback'], path: ['id'], responseDescription: '{data: FeedbackRequestStatus}' },
  ),
  '/api/v1/generated-documents/{id}': apiKeyGet(
    'getGeneratedDocument',
    'A generated document: metadata and a 5-minute URL to the exact stored PDF (ReadGeneratedDocument)',
    {
      tags: ['Documents'],
      path: ['id'],
      responseDescription:
        '{data: { id, kind, subjectRef, requestKey, pageCount, sizeBytes, pdfSha256, dataSha256, template: { source, sha256, typstVersion, rendererPackageVersion }, fields[], createdBy, createdAt, url, urlExpiresInSeconds }}. The stored bytes are hashed against pdfSha256 before the URL is issued; a mismatch is 500 INTEGRITY_FAILED.',
    },
  ),
  '/api/v1/signing-records/{id}': apiKeyGet(
    'getSigningRecord',
    'A signed e-sign record and a 5-minute URL to the signed copy (ReadSigningRecord)',
    {
      tags: ['Documents'],
      path: ['id'],
      responseDescription:
        '{data: { id, documentId, kind, taskId, orderRef, signers[], signer: { name, verifiedChannel, verifiedTo }, adoption: { method, name }, values, consent: { version, textSha256, acceptedAt }, originalSha256, signedSha256, pageCount, sizeBytes, retainUntil, signedAt, url, urlExpiresInSeconds }}. The signed copy is the original with the customer\'s values stamped on and a completion certificate appended, stored under S3 Object Lock (Governance) until retainUntil. `signers` lists whose fields it completed (e.g. ["shipper"]): carrier and in-person fields are not signed. The id comes from `document.signed`. A copy that fails its hash check is 500 INTEGRITY_FAILED.',
    },
  ),
  '/api/v1/portal/links/{orderRef}': apiKeyGet(
    'getPortalLink',
    "An order's customer-portal link: status, contact, tasks and audit trail (ReadPortalLink). The url is not repeated; ensure the link to get it",
    {
      tags: ['Customer portal'],
      path: ['orderRef'],
      responseDescription:
        '{data: { id, orderRef, url: null, status: active|revoked|locked|expired, channel, contact, expiresAt, revokedAt, createdAt, tasks[] ({ id, kind, status, title, documentId (esign), dueAt, createdAt, completedAt }), audit[] }}',
    },
  ),
}

// ── Labor (Cognito users only; see handlers/labor.ts) ────────────────────────
// A driver's private book of cash-labor crews, plus the tenant's company list.
// Every crew route answers 404 for a crew that is in neither the caller's book
// nor their company list — one of those links is the access.

const LABOR_PHONE_PARAM = {
  name: 'phone',
  in: 'path',
  required: true,
  schema: { type: 'string' },
  description:
    "The crew's phone number, URL-encoded. Any spelling is accepted (`+14045551212`, `(404) 555-1212`); it is normalised to E.164.",
}

const LABOR_ERRORS = {
  '400': { $ref: '#/components/responses/ValidationError' },
  '404': {
    description: 'Crew (or packer) not in your list',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
  },
}

/** One labor operation: a JSON body (optional) and a `{data}` response. */
function laborOp(
  operationId: string,
  summary: string,
  opts: {
    description?: string
    phone?: boolean
    packerId?: boolean
    /** Integer path params (legacy order / activity ids). */
    intParams?: Array<{ name: string; description: string }>
    query?: Array<{ name: string; description: string }>
    body?: Record<string, unknown>
    data?: Record<string, unknown>
    status?: '200' | '201' | '204'
    extraResponses?: Record<string, unknown>
  } = {},
): Record<string, unknown> {
  const status = opts.status ?? '200'
  return {
    operationId,
    summary,
    tags: ['Labor'],
    ...(opts.description ? { description: opts.description } : {}),
    parameters: [
      ...(opts.phone ? [LABOR_PHONE_PARAM] : []),
      ...(opts.packerId
        ? [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }]
        : []),
      ...(opts.intParams ?? []).map((p) => ({
        name: p.name,
        in: 'path',
        required: true,
        schema: { type: 'integer', minimum: 1 },
        description: p.description,
      })),
      ...(opts.query ?? []).map((q) => ({
        name: q.name,
        in: 'query',
        required: false,
        schema: { type: 'string' },
        description: q.description,
      })),
    ],
    ...(opts.body
      ? {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: opts.body } },
          },
        }
      : {}),
    responses: {
      [status]:
        status === '204'
          ? { description: 'Done' }
          : {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: opts.data ?? { type: 'object' } },
                  },
                },
              },
            },
      ...LABOR_ERRORS,
      ...(opts.extraResponses ?? {}),
    },
  }
}

const LABOR_CREW = { $ref: '#/components/schemas/LaborCrew' }
const LABOR_CREW_DETAIL = { $ref: '#/components/schemas/LaborCrewDetail' }
const LABOR_PACKER = { $ref: '#/components/schemas/LaborPacker' }
const LABOR_ACTIVITY = { $ref: '#/components/schemas/LaborActivity' }
const LABOR_CREW_MEMBER = { $ref: '#/components/schemas/LaborCrewMember' }

const LABOR_ACTIVITY_ERRORS = {
  '403': {
    description: 'DRIVER_NOT_MAPPED, or NOT_YOUR_ACTIVITY on a write',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
  },
  '503': {
    description: 'LEGACY_UNAVAILABLE — the order database is not configured or failed',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
  },
}

const LABOR_PACKER_BODY = {
  type: 'object',
  required: ['firstName', 'lastName'],
  description:
    'First and last name plus at least one of email, cidNumber or phone. cidIssuedOn (YYYY-MM-DD, not in the future) is required with a cidNumber.',
  properties: {
    firstName: { type: 'string' },
    lastName: { type: 'string' },
    email: { type: ['string', 'null'] },
    cidNumber: { type: ['string', 'null'], description: 'Candidate ID (certification number)' },
    cidIssuedOn: { type: ['string', 'null'], format: 'date' },
    phone: { type: ['string', 'null'] },
  },
}

const LABOR_DUPLICATE = {
  '409': {
    description:
      'PACKER_DUPLICATE — the crew already has a packer with that last name + CID number or last name + email',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
  },
}

const LABOR_PATHS: Record<string, Record<string, unknown>> = {
  '/api/v1/labor/crews': {
    get: laborOp('listLaborCrews', 'My crews, A–Z or nearest first', {
      description:
        'No q: A–Z. A US ZIP, a Canadian postal code / FSA, or "City, ST": every crew, nearest first on its closest service area (`distanceMiles`, null = no geocoded area; `meta.location` is the point used, `meta.locationNotFound` when the place is unknown). A state/province code: crews serving it, A–Z. Other text: crews whose name, nickname or phone matches — else, if the text is a city name, nearest first from it.',
      query: [{ name: 'q', description: 'Search text (see description)' }],
      data: { type: 'array', items: LABOR_CREW },
    }),
    post: laborOp('addLaborCrew', 'Add a crew to my list', {
      description:
        'Idempotent. A number already added by another driver links you to their crew (its shared name stands; yours becomes your nickname when it differs). `meta.outcome`: added | linkedExisting | alreadyInList. Rate-limited to 100 new crews per user per 24h (429 LINK_RATE_LIMITED).',
      body: {
        type: 'object',
        required: ['phone', 'name'],
        properties: {
          phone: { type: 'string' },
          name: { type: 'string' },
          email: { type: ['string', 'null'] },
          nickname: { type: ['string', 'null'] },
        },
      },
      data: LABOR_CREW_DETAIL,
      status: '201',
      extraResponses: {
        '429': {
          description: 'LINK_RATE_LIMITED',
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
          },
        },
      },
    }),
  },
  '/api/v1/labor/company/crews': {
    get: laborOp('listCompanyLaborCrews', "My company's crew list, A–Z or nearest first", {
      description: 'The tenant-wide company list, with the same search as GET /labor/crews.',
      query: [{ name: 'q', description: 'Search text (see GET /labor/crews)' }],
      data: { type: 'array', items: LABOR_CREW },
    }),
    post: laborOp('addCompanyLaborCrew', 'Put a crew on the company list', {
      description:
        'Idempotent. A crew in your own list goes on as-is (`meta.outcome`: addedFromMyList). Any other number needs an Operations role and a name, like POST /labor/crews (added | linkedExisting — the shared name stands; yours becomes the company nickname when it differs) and spends your add budget (429 LINK_RATE_LIMITED). A non-Operations caller adding a crew not in their list gets 422 CREW_NOT_IN_YOUR_LIST. alreadyInList answers 200.',
      body: {
        type: 'object',
        required: ['phone'],
        properties: {
          phone: { type: 'string' },
          name: { type: 'string', description: 'Required unless the crew is in your own list' },
          email: { type: ['string', 'null'] },
          nickname: { type: ['string', 'null'], description: 'Company display name' },
        },
      },
      data: LABOR_CREW_DETAIL,
      status: '201',
      extraResponses: {
        '422': {
          description: 'CREW_NOT_IN_YOUR_LIST',
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
          },
        },
        '429': {
          description: 'LINK_RATE_LIMITED',
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
          },
        },
      },
    }),
  },
  '/api/v1/labor/company/crews/{phone}': {
    patch: laborOp(
      'updateCompanyLaborCrew',
      "Edit a company crew's shared name/email or company nickname",
      {
        phone: true,
        body: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Shared with every linked driver' },
            email: { type: ['string', 'null'], description: 'Shared' },
            nickname: {
              type: ['string', 'null'],
              description: 'Company display name; null clears',
            },
          },
        },
        data: LABOR_CREW_DETAIL,
      },
    ),
    delete: laborOp('removeCompanyLaborCrew', 'Remove a crew from the company list', {
      description:
        'Operations roles only (403 OPERATIONS_ONLY). The crew, every driver’s own link to it and past activity labor all stay.',
      phone: true,
      status: '204',
      extraResponses: {
        '403': {
          description: 'OPERATIONS_ONLY',
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
          },
        },
      },
    }),
  },
  '/api/v1/labor/crews/import': {
    post: laborOp('importLaborCrews', 'Add many crews (phone-contacts import)', {
      description:
        'Up to 200 rows. One result per row, in order — `outcome`: added | linkedExisting | alreadyInList | invalid (with code/error) | rateLimited. A bad row never fails the batch.',
      body: {
        type: 'object',
        required: ['crews'],
        properties: {
          crews: {
            type: 'array',
            maxItems: 200,
            items: {
              type: 'object',
              required: ['phone', 'name'],
              properties: {
                phone: { type: 'string' },
                name: { type: 'string' },
                email: { type: ['string', 'null'] },
              },
            },
          },
        },
      },
      data: {
        type: 'array',
        items: {
          type: 'object',
          required: ['phone', 'outcome'],
          properties: {
            phone: { type: 'string' },
            outcome: {
              type: 'string',
              enum: ['added', 'linkedExisting', 'alreadyInList', 'invalid', 'rateLimited'],
            },
            code: { type: 'string' },
            error: { type: 'string' },
          },
        },
      },
    }),
  },
  '/api/v1/labor/crews/{phone}': {
    get: laborOp('getLaborCrew', 'A crew with its packers', {
      phone: true,
      data: LABOR_CREW_DETAIL,
    }),
    patch: laborOp('updateLaborCrew', "Edit a crew's shared name/email or my nickname", {
      phone: true,
      body: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Shared with every linked driver' },
          email: { type: ['string', 'null'], description: 'Shared' },
          nickname: { type: ['string', 'null'], description: 'Private; null clears' },
        },
      },
      data: LABOR_CREW_DETAIL,
    }),
    delete: laborOp('removeLaborCrew', 'Remove a crew from MY list (and my rating)', {
      description: 'The crew itself stays for every other driver who has it.',
      phone: true,
      status: '204',
    }),
  },
  '/api/v1/labor/crews/{phone}/service-areas': {
    put: laborOp('setLaborCrewServiceAreas', "Replace a crew's (shared) service areas", {
      description:
        'US states and Canadian provinces; at most 50, de-duplicated. A city found in the geo reference data is geocoded for distance search; one that is not is kept with `geocoded: false`.',
      phone: true,
      body: {
        type: 'object',
        required: ['serviceAreas'],
        properties: {
          serviceAreas: {
            type: 'array',
            items: {
              type: 'object',
              required: ['city', 'region'],
              properties: {
                city: { type: 'string' },
                region: { type: 'string', description: 'Two-letter state/province code' },
              },
            },
          },
        },
      },
      data: LABOR_CREW_DETAIL,
    }),
  },
  '/api/v1/labor/crews/{phone}/packers': {
    post: laborOp('addLaborPacker', 'Add a packer to a crew', {
      phone: true,
      body: LABOR_PACKER_BODY,
      data: LABOR_PACKER,
      status: '201',
      extraResponses: LABOR_DUPLICATE,
    }),
  },
  '/api/v1/labor/crews/{phone}/packers/{id}': {
    patch: laborOp('updateLaborPacker', 'Edit a packer (omitted fields keep their value)', {
      phone: true,
      packerId: true,
      body: { ...LABOR_PACKER_BODY, required: [] },
      data: LABOR_PACKER,
      extraResponses: LABOR_DUPLICATE,
    }),
    delete: laborOp('deleteLaborPacker', 'Remove a packer from the crew', {
      description:
        'Soft: the packer leaves the crew (every list, count and export) but stays selected on the activities they worked, and cannot be newly selected (422 PACKER_REMOVED). Adding a packer with the same CID number or email restores them.',
      phone: true,
      packerId: true,
      status: '204',
    }),
  },
  '/api/v1/labor/crews/{phone}/rating': {
    put: laborOp('rateLaborCrew', 'Set my private 1–5 star rating and comment', {
      phone: true,
      body: {
        type: 'object',
        required: ['stars'],
        properties: {
          stars: { type: 'integer', minimum: 1, maximum: 5 },
          comment: { type: ['string', 'null'], maxLength: 1000 },
        },
      },
      data: LABOR_CREW_DETAIL,
    }),
    delete: laborOp('clearLaborCrewRating', 'Clear my rating', {
      phone: true,
      data: LABOR_CREW_DETAIL,
    }),
  },
  '/api/v1/labor/my-crew': {
    get: laborOp('listMyLaborCrew', 'My Crew — my own packers, A–Z', {
      description:
        'Private to the caller: no shared crew stands behind them and nobody else reads them. Members flagged `everyJob` are added to my PACK/LOAD/UNPK/RDEL/XDEL activities when dispatch accepts one of my trips (and the `trip.accepted` domain event fires).',
      data: { type: 'array', items: LABOR_CREW_MEMBER },
    }),
    post: laborOp('addMyLaborCrewMember', 'Add someone to My Crew', {
      description:
        'Same fields and rules as a packer, plus `everyJob`. Matching (last name + CID number or email) a member I removed brings that member back. At most 50 (422 MY_CREW_FULL).',
      body: {
        ...LABOR_PACKER_BODY,
        properties: { ...LABOR_PACKER_BODY.properties, everyJob: { type: 'boolean' } },
      },
      data: LABOR_CREW_MEMBER,
      status: '201',
      extraResponses: {
        '409': {
          description:
            'MEMBER_DUPLICATE — My Crew already has that last name + CID number or email',
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
          },
        },
      },
    }),
  },
  '/api/v1/labor/my-crew/{id}': {
    patch: laborOp('updateMyLaborCrewMember', 'Edit a My Crew member or flip Every job', {
      packerId: true,
      body: {
        ...LABOR_PACKER_BODY,
        required: [],
        properties: { ...LABOR_PACKER_BODY.properties, everyJob: { type: 'boolean' } },
      },
      data: LABOR_CREW_MEMBER,
    }),
    delete: laborOp('removeMyLaborCrewMember', 'Remove someone from My Crew', {
      description:
        'Soft: they leave My Crew and are never auto-assigned again, but stay on the activities they worked.',
      packerId: true,
      status: '204',
    }),
  },
  '/api/v1/labor/places': {
    get: laborOp('searchLaborPlaces', 'City typeahead (US + Canada) for service areas', {
      description:
        'Name-prefix match, most populous first, at most 20. "spring" or "spring, mo" to narrow to a state/province. Fewer than two letters answers [].',
      query: [{ name: 'q', description: 'City name prefix, optionally ", ST"' }],
      data: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            city: { type: 'string' },
            region: { type: 'string' },
            country: { type: 'string', enum: ['US', 'CA'] },
          },
        },
      },
    }),
  },
  '/api/v1/labor/export': {
    get: laborOp('exportLaborCrews', 'My whole list, for a contacts export', {
      description:
        'Each crew with its packers, service areas and my rating — the input to the app’s .vcf / Google Contacts .csv export.',
      data: { type: 'array', items: { type: 'object' } },
    }),
  },
  '/api/v1/labor/orders/{orderNum}/activities': {
    get: laborOp('listLaborOrderActivities', "An order's activities with their crews and packers", {
      description:
        'A driver gets only the longhaul activities they own (the assigned driver, or the trip driver when unassigned), `editable: true`; an Operations role (tenant_admin, operations_admin, long_distance_dispatch, central_planning_dispatch) gets every activity on the order, editable only where its own driver mapping owns it. Each assigned crew lists ALL its packers, `selected` marking who worked the activity. `myCrew` is, on an activity I own, my whole My Crew (`selected` where they worked it) plus any other driver’s member who did; otherwise just the members who worked it. 403 DRIVER_NOT_MAPPED for any other login without a longhaul driver; 503 LEGACY_UNAVAILABLE when the order database cannot be read.',
      intParams: [{ name: 'orderNum', description: 'Legacy order number' }],
      data: { type: 'array', items: LABOR_ACTIVITY },
      extraResponses: LABOR_ACTIVITY_ERRORS,
    }),
  },
  '/api/v1/labor/activities/{activityId}': {
    put: laborOp('setLaborActivity', "Replace an activity's crews and selected packers", {
      description:
        "Only the activity's own driver may write. A crew newly added must be in the caller's list (422 CREW_NOT_IN_YOUR_LIST); one already assigned may stay after it is removed from the list. Every packer must be on its crew (422 PACKER_NOT_ON_CREW). At most 10 crews; an empty list clears the activity. `memberIds` replaces the activity's My Crew members: one newly ticked must be in the caller's My Crew (422 MEMBER_NOT_YOURS); one already on it may stay after removal. Omit `memberIds` to leave them unchanged. An actual date does not lock it.",
      intParams: [{ name: 'activityId', description: 'Legacy longhaul activity id' }],
      body: {
        type: 'object',
        required: ['crews'],
        properties: {
          crews: {
            type: 'array',
            maxItems: 10,
            items: {
              type: 'object',
              required: ['phone', 'packerIds'],
              properties: {
                phone: { type: 'string', description: 'Any spelling; normalised to E.164' },
                packerIds: { type: 'array', items: { type: 'string' } },
              },
            },
          },
          memberIds: {
            type: 'array',
            maxItems: 50,
            items: { type: 'string' },
            description: 'My Crew member ids who worked it; omitted = unchanged',
          },
        },
      },
      data: LABOR_ACTIVITY,
      extraResponses: {
        ...LABOR_ACTIVITY_ERRORS,
        '409': {
          description: 'ACTIVITY_LABOR_CONFLICT — a concurrent save; reload and retry',
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
          },
        },
        '422': {
          description: 'CREW_NOT_IN_YOUR_LIST, PACKER_NOT_ON_CREW or MEMBER_NOT_YOURS',
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
          },
        },
      },
    }),
  },
  '/api/v1/labor/sharing': {
    get: laborOp('getLaborSharing', 'Whether crew links can be shared', {
      description:
        'True when crew links are enabled and the tenant has a working RingCentral connection — the crew leader is texted a one-time code to open the link, so without texting there is no crew link.',
      data: { type: 'object', properties: { available: { type: 'boolean' } } },
    }),
  },
  '/api/v1/labor/orders/{orderNum}/crews/{phone}/link': {
    post: laborOp('shareLaborCrewLink', 'Share a crew link with a crew leader', {
      description:
        'Mints a link (`<tenant web>/c/<token>`) a crew leader with no login opens to tick which of their packers work the activities this crew is assigned to on the order, and to add, edit or remove their packers. Opening it texts a one-time code to the crew’s phone on file. Valid 14 days; minting again revokes the caller’s previous link. A driver’s link covers only the activities on which that driver assigned the crew, which must still be theirs; an Operations role’s link covers every activity the crew is on. The link dies for good once none remain. 404 CREW_NOT_ON_ORDER, 403 NOT_YOUR_ACTIVITY, 409 SMS_UNAVAILABLE.',
      phone: true,
      intParams: [{ name: 'orderNum', description: 'Legacy order number' }],
      status: '201',
      data: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Shown once — only its hash is stored' },
          expiresAt: { type: 'string', format: 'date-time' },
        },
      },
    }),
    delete: laborOp('stopLaborCrewLink', 'Stop sharing a crew link', {
      description:
        'Revokes the live link for this crew and order, ending every session opened with it.',
      phone: true,
      intParams: [{ name: 'orderNum', description: 'Legacy order number' }],
      status: '204',
    }),
  },
}

export function getOpenApiSpec() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Pegasus API',
      version: '1.0.0',
      description:
        'The SDK-facing (vnd_ / m2m) Pegasus API surface — the endpoints a PegasusClient key can call, including the operational read surface reachable via api_get. Cognito-only browser routes and worker-internal (broker-secret) endpoints are intentionally excluded.',
    },
    tags: [
      {
        name: 'Workflows',
        description:
          'Automations: short, sandboxed Python runs (up to 900 s each) started manually, by a domain event, or on a schedule. The product concept was renamed from "workflows" to "Automations"; the `/workflows` paths, operation ids, and Cedar action names (e.g. ReadWorkflow) keep their original names for compatibility. Durable Workflows (manifest kind = "workflow") share these paths: long-running Temporal workflows that wait on timers and signals — see POST /workflows/{id}/run and POST …/executions/{executionId}/signal. A Workflow’s manifest declares the `signals` it accepts and the `queries` it answers; GET /workflow-executions lists the tenant’s open Workflows, and /workflow-executions/{executionId}/query | cancel | terminate act on one by id.',
      },
    ],
    paths: {
      ...OPERATIONAL_READ_PATHS,
      '/api/v1/email/check-recipients': {
        post: {
          operationId: 'checkEmailRecipients',
          summary: 'Would /email/send accept these recipients? No send, no record (SendEmail)',
          description:
            'Body { to (address or list), cc? }. Applies exactly the recipient rules /email/send does — the tenant’s allowed domains (Settings → App → Operations) and the 10-recipient cap — and returns a verdict without sending, recording or counting anything, so an automation can pick a recipient before composing instead of catching RECIPIENT_NOT_ALLOWED. Always 200 for a well-formed body. Side-effect free: the SDK runs it live under a dry run. Not metered. SDK: check_email_recipients.',
          tags: ['Email'],
          security: [{ ApiKeyAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['to'],
                  additionalProperties: false,
                  properties: {
                    to: {
                      oneOf: [
                        { type: 'string', format: 'email' },
                        { type: 'array', items: { type: 'string', format: 'email' }, minItems: 1 },
                      ],
                    },
                    cc: { type: 'array', items: { type: 'string', format: 'email' } },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description:
                '{data: {ok, reason, disallowed}} — ok:true, reason:null when every recipient would be accepted; else reason is NOT_CONFIGURED (no allowed domains: email is off) | RECIPIENT_NOT_ALLOWED (disallowed lists the refused addresses) | TOO_MANY_RECIPIENTS',
            },
            '400': { description: 'VALIDATION_ERROR — malformed address or body' },
          },
        },
      },
      '/api/v1/email/send': {
        post: {
          operationId: 'sendEmail',
          summary:
            'Send an internal email through the tenant’s pegII API / SMTP account (SendEmail)',
          description:
            'Body { to (address or list), cc?, subject (single line, ≤300), body, bodyType? (text | html, default text), dedupKey? }. Recipients must be on the tenant’s allowed domains (Settings → App → Operations; unset ⇒ 409 EMAIL_RECIPIENTS_NOT_CONFIGURED, outside ⇒ 400 RECIPIENT_NOT_ALLOWED — ask first with POST /email/check-recipients); ≤10 recipients (400 TOO_MANY_RECIPIENTS); body ≤100 KB (413); a per-tenant daily limit (429 EMAIL_DAILY_LIMIT). With dedupKey a retry returns the first send (200, alreadySent:true); 409 EMAIL_SEND_IN_PROGRESS / EMAIL_SEND_IN_DOUBT / IDEMPOTENCY_KEY_REUSED as for /sms/send. The From address is the site’s configured default. 503 EMAIL_NOT_CONFIGURED when the site has no SMTP account, 503 PEGII_CAPABILITY_MISSING when its pegII API predates email or cannot take a cloud-issued token, 502 EMAIL_SEND_FAILED when SMTP refuses.',
          tags: ['Email'],
          security: [{ ApiKeyAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['to', 'subject', 'body'],
                  additionalProperties: false,
                  properties: {
                    to: {
                      oneOf: [
                        { type: 'string', format: 'email' },
                        { type: 'array', items: { type: 'string', format: 'email' }, minItems: 1 },
                      ],
                    },
                    cc: { type: 'array', items: { type: 'string', format: 'email' } },
                    subject: { type: 'string', minLength: 1, maxLength: 300 },
                    body: { type: 'string', minLength: 1 },
                    bodyType: { type: 'string', enum: ['text', 'html'], default: 'text' },
                    dedupKey: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,200}$' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: '{data: {id, alreadySent: true}} — replay' },
            '202': {
              description: '{data: {id, alreadySent: false}} — handed to the site’s SMTP relay',
            },
            '400': {
              description: 'VALIDATION_ERROR | RECIPIENT_NOT_ALLOWED | TOO_MANY_RECIPIENTS',
            },
            '409': {
              description:
                'EMAIL_RECIPIENTS_NOT_CONFIGURED | EMAIL_SEND_IN_PROGRESS | EMAIL_SEND_IN_DOUBT | IDEMPOTENCY_KEY_REUSED',
            },
            '413': { description: 'BODY_TOO_LARGE' },
            '429': { description: 'EMAIL_DAILY_LIMIT' },
            '502': {
              description:
                'EMAIL_SEND_FAILED | PEGII_SOURCE_UNREACHABLE | PEGII_SOURCE_AUTH_FAILED',
            },
            '503': {
              description: 'EMAIL_NOT_CONFIGURED | PEGII_CAPABILITY_MISSING',
            },
          },
        },
      },
      '/api/v1/notifications/notify': {
        post: {
          operationId: 'notifyUsers',
          summary: 'Post to the tenant’s own users’ Activity feeds (NotifyUsers)',
          description:
            'Body { toEmails?, toRoles?, title (≤120), body (≤500), orderNum?, dedupKey? }. Name at least one recipient. toEmails are login emails of the tenant’s active users (case-insensitive); toRoles are role names (e.g. long_distance_dispatch, driver). Every role holder who is active and human gets it; service accounts never do. Each recipient gets one Activity row of type workflow.message, plus a push to their phone ONLY if they chose Push for automation messages (the default is Activity only). With orderNum the row is grouped under that order and opens its chat. dedupKey makes a retry a no-op per recipient. 400 UNKNOWN_RECIPIENT names any email with no active user here; 400 UNKNOWN_ROLE lists the valid roles; 400 TOO_MANY_RECIPIENTS above 100 people — nothing is sent on any 400. Internal-only, so not metered. SDK: notify.',
          tags: ['Notifications'],
          security: [{ ApiKeyAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['title', 'body'],
                  additionalProperties: false,
                  properties: {
                    toEmails: {
                      type: 'array',
                      items: { type: 'string', format: 'email' },
                      maxItems: 100,
                    },
                    toRoles: { type: 'array', items: { type: 'string' } },
                    title: { type: 'string', minLength: 1, maxLength: 120 },
                    body: { type: 'string', minLength: 1, maxLength: 500 },
                    orderNum: {
                      oneOf: [{ type: 'integer' }, { type: 'string', pattern: '^\\d{1,12}$' }],
                    },
                    dedupKey: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,200}$' },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description:
                '{data: {recipients, notified, pushed}} — notified = Activity rows written (others turned the type off); pushed = phones also pushed',
            },
            '400': {
              description:
                'VALIDATION_ERROR | UNKNOWN_RECIPIENT | UNKNOWN_ROLE | TOO_MANY_RECIPIENTS',
            },
            '403': { description: 'FORBIDDEN — the caller lacks NotifyUsers' },
          },
        },
      },
      '/api/v1/sms/send': {
        post: {
          operationId: 'sendSms',
          summary: 'Send an SMS through the tenant’s RingCentral connection (SendSms)',
          description:
            'Body { to (E.164), body (1–1000 chars), dedupKey? }. Every send is refused with 409 SMS_OPTED_OUT when the recipient has opted out (a STOP keyword we captured, a provider opt-out rejection, or a recorded opt-out). With dedupKey, a retry returns the first send (200, alreadySent:true) instead of texting again; 409 SMS_SEND_IN_PROGRESS = the same key is mid-send, 409 SMS_SEND_IN_DOUBT = it started but its outcome is unknown and it will not be resent automatically, 409 IDEMPOTENCY_KEY_REUSED = the key was used for a different recipient or body.',
          tags: ['SMS'],
          security: [{ ApiKeyAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['to', 'body'],
                  properties: {
                    to: { type: 'string', pattern: '^\\+[1-9]\\d{6,14}$' },
                    body: { type: 'string', minLength: 1, maxLength: 1000 },
                    dedupKey: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,200}$' },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: '{data: {id, status, alreadySent: true}} — replay of an earlier send',
            },
            '202': {
              description: '{data: {id, status, alreadySent: false}} — accepted by RingCentral',
            },
            '400': { $ref: '#/components/responses/ValidationError' },
            '404': {
              description:
                'SMS_NOT_CONNECTED — the tenant has no active RingCentral connection (no SMS channel); an Automation can skip on it',
            },
            '409': {
              description:
                'SMS_OPTED_OUT | SMS_SEND_IN_PROGRESS | SMS_SEND_IN_DOUBT | IDEMPOTENCY_KEY_REUSED',
            },
            '429': { description: 'RingCentral rate limit; honour Retry-After' },
            '502': { description: 'UPSTREAM_ERROR — RingCentral error' },
            '503': { description: 'SERVICE_UNAVAILABLE — RingCentral disabled platform-wide' },
          },
        },
      },
      '/api/v1/sms/messages/{id}': {
        get: {
          operationId: 'getTextMessage',
          summary:
            'Read one captured SMS by the messageId an sms.received event carries (ReadTextMessage)',
          description:
            'Returns {data: {id, source, externalId, threadId, direction, fromNumber, toNumber, body, bodyPurged, createdAt, capturedAt}}. externalId is the RingCentral message id. The body is purged 72h after the message is forwarded on-prem (body null, bodyPurged true), so read it promptly. Read state and order/coordinator links are not held in the cloud.',
          tags: ['SMS'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: {
            '200': { description: 'The message' },
            '400': { $ref: '#/components/responses/ValidationError' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/sms/messages/{id}/read': {
        post: {
          operationId: 'markTextMessageRead',
          summary: 'Mark a captured inbound text read at RingCentral (UpdateTextMessage)',
          description:
            'RingCentral owns read state; the legacy desktop mirrors it, so this is the write that clears the unread badge coordinators see. Idempotent: an already-read message returns alreadyRead:true. 409 UNSUPPORTED_SOURCE for thread-store messages; 409 NO_CONNECTION when the tenant has no active RingCentral connection; 404 when the id is unknown here or at RingCentral.',
          tags: ['SMS'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: {
            '200': {
              description:
                '{data: {id, readStatus: "Read", alreadyRead, mirroredToDesktop}}. After RingCentral accepts the read it is mirrored, best-effort, into the legacy desktop\'s own copy (pegII, pegii.text-messages.v1); mirroredToDesktop is false when that could not happen (no pegII site, an older site, the desktop has not archived the message yet, or an error). It never fails the call.',
            },
            '404': { $ref: '#/components/responses/NotFound' },
            '409': { description: 'UNSUPPORTED_SOURCE | NO_CONNECTION' },
            '429': { description: 'RingCentral rate limit; honour Retry-After' },
            '502': { description: 'UPSTREAM_ERROR' },
            '503': { description: 'SERVICE_UNAVAILABLE' },
          },
        },
      },
      '/api/v1/sms/messages/{id}/links': {
        get: {
          operationId: 'getTextMessageLinks',
          summary:
            "Which orders and employees a captured text's conversation is linked to, in the legacy desktop (ReadTextMessage)",
          description:
            'Returns {data: {id, externalId, conversationId, desktopReadStatus ("Read" | "Unread" | null), orderIds[], driverCodes[], employeeCodes[]}}, read live from the tenant\'s pegII site. ' +
            "orderIds are the conversation's Shipper links (order numbers); driverCodes its Driver links, raw (a driver is not resolved to an order); employeeCodes the MoveManager employees following it. " +
            'The desktop archives a message on its next sync pass, so a very new message answers nulls and empty lists, never 404. ' +
            "409 UNSUPPORTED_SOURCE for thread-store messages. 503 PEGII_CAPABILITY_MISSING when the site's pegII API predates pegii.text-messages.v1.",
          tags: ['SMS'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: {
            '200': { description: 'The links' },
            '400': { $ref: '#/components/responses/ValidationError' },
            '404': { $ref: '#/components/responses/NotFound' },
            '409': { description: 'UNSUPPORTED_SOURCE' },
            '502': { description: 'PEGII_SOURCE_UNREACHABLE / PEGII_SOURCE_BAD_RESPONSE' },
            '503': { description: 'PEGII_CAPABILITY_MISSING / PEGII_SOURCE_UNAVAILABLE' },
          },
        },
      },
      '/api/v1/sms/opt-outs/{phone}': {
        get: {
          operationId: 'getSmsOptOut',
          summary: 'Opt-out state for one number (ReadSmsOptOut)',
          description:
            'Returns {data: {phone, optedOut, source (KEYWORD | PROVIDER | MANUAL | null), keyword, updatedAt}}. A number with no record has never opted out. STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, REVOKE and OPTOUT as the first word of an inbound text opt out; START or UNSTOP opt back in. Opt-outs are per tenant.',
          tags: ['SMS'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            {
              name: 'phone',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^\\+[1-9]\\d{6,14}$' },
            },
          ],
          responses: {
            '200': { description: 'The opt-out state' },
            '400': { $ref: '#/components/responses/ValidationError' },
          },
        },
      },
      '/api/v1/sms/opt-outs': {
        post: {
          operationId: 'recordSmsOptOut',
          summary: 'Record an opt-out, or an opt-in with optedOut:false (ManageSmsOptOut)',
          description:
            'Body { phone (E.164), optedOut? (default true), source? (MANUAL | KEYWORD, default MANUAL) }. Takes effect now and overrides any earlier keyword. Idempotent.',
          tags: ['SMS'],
          security: [{ ApiKeyAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['phone'],
                  additionalProperties: false,
                  properties: {
                    phone: { type: 'string', pattern: '^\\+[1-9]\\d{6,14}$' },
                    optedOut: { type: 'boolean', default: true },
                    source: { type: 'string', enum: ['MANUAL', 'KEYWORD'], default: 'MANUAL' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'The resulting opt-out state' },
            '400': { $ref: '#/components/responses/ValidationError' },
          },
        },
      },
      '/api/v1/usage/summary': {
        get: {
          operationId: 'getUsageSummary',
          summary: "The tenant's billable automated actions against its plan (ReadUsage)",
          description:
            'Billable actions in the plan term in effect (or, with no plan, the calendar year): pool, ' +
            'usedTermToDate, remaining, overageActions, a linear projectedAtTermEnd (an ESTIMATE), ' +
            'and byMonth / byAction / byWorkflow breakdowns. A billable action is a successful, ' +
            'first-time, outward-reaching mutation by an API client: SendSms, SendEmail, ' +
            'UpdateTextMessage (mark read), CloseTask, DeliverToExternal, and mutating ' +
            'CallExternal calls (not GET). Free: every read, workflow state, runs, dry runs, ' +
            'non-2xx responses, idempotent replays (a retry with the same dedupKey), and anything ' +
            'a human does in the web app. Cognito callers need tenant_admin.',
          tags: ['Usage'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            {
              name: 'year',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 2020, maximum: 2100 },
              description: 'the term that started in this year (default: the term in effect today)',
            },
          ],
          responses: {
            '200': {
              description:
                '{data: {plan, termStart, termEnd, pool, usedTermToDate, remaining, overageActions, projectedAtTermEnd, asOf, byMonth[], byAction[], byWorkflow[]}}',
            },
            '400': { $ref: '#/components/responses/ValidationError' },
          },
        },
      },
      '/api/v1/workflow-state/{namespace}': {
        get: {
          operationId: 'listWorkflowState',
          summary: 'List a workflow-state namespace, keyset-paged by key (ReadWorkflowState)',
          description:
            'Tenant-wide key/value state that running workflows keep for themselves (ledgers, claims, reservations). Compose hierarchical keys with ":" and narrow with `prefix`. Returns {data, nextCursor}; pass nextCursor back as `cursor` for the next page.',
          tags: ['Workflow State'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            {
              name: 'namespace',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,256}$' },
            },
            {
              name: 'prefix',
              in: 'query',
              required: false,
              schema: { type: 'string' },
              description: 'only keys starting with this',
            },
            {
              name: 'updatedSince',
              in: 'query',
              required: false,
              schema: { type: 'string', format: 'date-time' },
              description: 'only rows written at/after this instant',
            },
            {
              name: 'limit',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
            },
            {
              name: 'cursor',
              in: 'query',
              required: false,
              schema: { type: 'string' },
              description: 'the nextCursor of the previous page (exclusive)',
            },
          ],
          responses: {
            '200': { description: '{data: WorkflowState[], nextCursor: string | null}' },
            '400': { $ref: '#/components/responses/ValidationError' },
          },
        },
      },
      '/api/v1/workflow-state/{namespace}/{key}': {
        get: {
          operationId: 'getWorkflowState',
          summary: 'Read one workflow-state row (ReadWorkflowState)',
          tags: ['Workflow State'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            {
              name: 'namespace',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,256}$' },
            },
            {
              name: 'key',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,256}$' },
            },
          ],
          responses: {
            '200': {
              description:
                '{data: {namespace, key, state, version, updatedByUserId, createdAt, updatedAt}}',
            },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
        put: {
          operationId: 'putWorkflowState',
          summary:
            'Write a workflow-state row: atomic claim, compare-and-set, or upsert (WriteWorkflowState)',
          description:
            'Body { state, ifAbsent?, expectedVersion? } (state ≤ 256 KB; the two flags are mutually exclusive). ifAbsent:true inserts only when the key is free — 201, or 409 STATE_EXISTS with data.current — and is the atomic claim that stops overlapping runs from both acting. expectedVersion:N writes only while the stored version is N — 200, or 409 STATE_VERSION_CONFLICT with data.current (null when the key is gone). With neither, an unconditional upsert: 201 created / 200 overwritten. Every write bumps `version`.',
          tags: ['Workflow State'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            {
              name: 'namespace',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,256}$' },
            },
            {
              name: 'key',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,256}$' },
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['state'],
                  additionalProperties: false,
                  properties: {
                    state: { description: 'any JSON value' },
                    ifAbsent: { type: 'boolean' },
                    expectedVersion: { type: 'integer', minimum: 1 },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: '{data, created: false} — overwritten / compare-and-set applied',
            },
            '201': { description: '{data, created: true} — created (or claimed)' },
            '400': { $ref: '#/components/responses/ValidationError' },
            '409': {
              description:
                'STATE_EXISTS or STATE_VERSION_CONFLICT; body.data.current is the stored row (or null)',
            },
            '413': { description: 'state exceeds 256 KB' },
          },
        },
        delete: {
          operationId: 'deleteWorkflowState',
          summary:
            'Delete a workflow-state row, optionally only at an expected version (WriteWorkflowState)',
          tags: ['Workflow State'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            {
              name: 'namespace',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,256}$' },
            },
            {
              name: 'key',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,256}$' },
            },
            {
              name: 'expectedVersion',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 1 },
            },
          ],
          responses: {
            '204': { description: 'Deleted' },
            '404': { $ref: '#/components/responses/NotFound' },
            '409': { description: 'STATE_VERSION_CONFLICT; body.data.current is the stored row' },
          },
        },
      },
      '/health': {
        get: {
          operationId: 'getHealth',
          summary: 'Health check',
          description:
            'Returns the operational status of the API. Add ?deep=true to also probe the database.',
          parameters: [
            {
              name: 'deep',
              in: 'query',
              required: false,
              schema: { type: 'boolean' },
              description: 'If true, performs a database connectivity check.',
            },
          ],
          responses: {
            '200': {
              description: 'Service is healthy',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['status', 'timestamp'],
                    properties: {
                      status: { type: 'string', enum: ['ok', 'degraded'] },
                      timestamp: { type: 'string', format: 'date-time' },
                      db: { type: 'string', enum: ['ok', 'error'] },
                    },
                  },
                },
              },
            },
            '503': {
              description: 'Service is degraded (database unreachable)',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['status', 'db', 'timestamp'],
                    properties: {
                      status: { type: 'string', enum: ['degraded'] },
                      db: { type: 'string', enum: ['error'] },
                      timestamp: { type: 'string', format: 'date-time' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/.well-known/jwks.json': {
        get: {
          operationId: 'getPegiiTokenJwks',
          summary: 'Public keys for cloud-issued pegII tokens',
          description:
            'The JSON Web Key Set on-prem pegII sites use to verify the short-lived ES256 tokens ' +
            'the platform sends on every bridge call (aud = pegii-site:<siteId>). Public by design; ' +
            'lists every active signing key, current first, so key rotation overlaps.',
          security: [],
          responses: {
            '200': {
              description: 'The key set',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['keys'],
                    properties: {
                      keys: {
                        type: 'array',
                        items: {
                          type: 'object',
                          required: ['kty', 'crv', 'x', 'y', 'kid', 'alg', 'use'],
                          properties: {
                            kty: { type: 'string', enum: ['EC'] },
                            crv: { type: 'string', enum: ['P-256'] },
                            x: { type: 'string' },
                            y: { type: 'string' },
                            kid: { type: 'string' },
                            alg: { type: 'string', enum: ['ES256'] },
                            use: { type: 'string', enum: ['sig'] },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            '503': { description: 'Signing keys are temporarily unavailable' },
          },
        },
      },
      '/api/v1/customers': {
        get: {
          operationId: 'listCustomers',
          summary: 'List customers',
          description: 'Returns a paginated list of customers for the current tenant.',
          parameters: [
            {
              name: 'limit',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
            },
            {
              name: 'offset',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 0, default: 0 },
            },
          ],
          responses: {
            '200': {
              description: 'Paginated customer list',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data', 'meta'],
                    properties: {
                      data: { type: 'array', items: { $ref: '#/components/schemas/Customer' } },
                      meta: {
                        type: 'object',
                        required: ['count', 'limit', 'offset'],
                        properties: {
                          count: { type: 'integer' },
                          limit: { type: 'integer' },
                          offset: { type: 'integer' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        post: {
          operationId: 'createCustomer',
          summary: 'Create a customer',
          description: 'Creates a new customer with an initial primary contact.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreateCustomerBody' },
              },
            },
          },
          responses: {
            '201': {
              description: 'Customer created',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: {
                      data: { $ref: '#/components/schemas/Customer' },
                    },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
          },
        },
      },
      '/api/v1/customers/{id}': {
        get: {
          operationId: 'getCustomer',
          summary: 'Get a customer',
          parameters: [{ $ref: '#/components/parameters/IdPath' }],
          responses: {
            '200': {
              description: 'Customer found',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { $ref: '#/components/schemas/Customer' } },
                  },
                },
              },
            },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
        put: {
          operationId: 'updateCustomer',
          summary: 'Update a customer',
          parameters: [{ $ref: '#/components/parameters/IdPath' }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UpdateCustomerBody' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Customer updated',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { $ref: '#/components/schemas/Customer' } },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
        delete: {
          operationId: 'deleteCustomer',
          summary: 'Delete a customer',
          parameters: [{ $ref: '#/components/parameters/IdPath' }],
          responses: {
            '204': { description: 'Customer deleted' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/customers/{id}/contacts': {
        post: {
          operationId: 'createContact',
          summary: 'Add a contact to a customer',
          parameters: [{ $ref: '#/components/parameters/IdPath' }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ContactBody' },
              },
            },
          },
          responses: {
            '201': {
              description: 'Contact created',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { $ref: '#/components/schemas/Contact' } },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/reporting/datasets': {
        get: {
          operationId: 'listReportingDatasets',
          summary: 'List the reporting dataset catalog',
          description:
            'Returns the datasets this caller may run, filtered by their existing grants. ' +
            'Each entry carries its column list and a JSON Schema for its params, so a client ' +
            'can build a valid /reporting/query request without out-of-band documentation. ' +
            'An empty list is a valid 200 — it means the caller holds the reporting permission ' +
            'but no dataset-level grants. Requires the ReadReportingDataset action.',
          responses: {
            '200': {
              description: 'Dataset catalog',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: {
                      data: {
                        type: 'object',
                        required: ['datasets'],
                        properties: {
                          datasets: {
                            type: 'array',
                            items: { $ref: '#/components/schemas/ReportingDataset' },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            '404': { description: 'Reporting is not enabled for this deployment' },
          },
        },
      },
      '/api/v1/reporting/query': {
        post: {
          operationId: 'runReportingQuery',
          summary: 'Run up to 12 reporting datasets in one request',
          description:
            'Batched by design: a dashboard render is ONE request, and all legacy-sourced ' +
            'datasets in it collapse into a single on-prem round trip. Results are returned ' +
            'in request order. A dataset that fails individually returns an `error` in its own ' +
            'slot rather than failing the batch, so one unavailable source cannot blank a ' +
            'dashboard. Authorization is two-layer: the caller needs ReadReportingDataset AND ' +
            'each requested dataset’s own action — if any dataset is not permitted the whole ' +
            'request is refused with 403.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['requests'],
                  properties: {
                    requests: {
                      type: 'array',
                      minItems: 1,
                      maxItems: 12,
                      items: {
                        type: 'object',
                        required: ['datasetId'],
                        properties: {
                          datasetId: { type: 'string' },
                          params: {
                            type: 'object',
                            description:
                              'Validated against that dataset’s paramsSchema from GET /reporting/datasets.',
                            additionalProperties: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Results, in request order',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: {
                      data: {
                        type: 'object',
                        required: ['results'],
                        properties: {
                          results: {
                            type: 'array',
                            items: { $ref: '#/components/schemas/ReportingResult' },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
            '404': { description: 'Reporting is not enabled for this deployment' },
          },
        },
      },
      '/api/v1/reporting/dashboards': {
        get: {
          operationId: 'listDashboards',
          summary: 'List dashboards visible to this tenant',
          description:
            'The tenant’s own published dashboards plus any the platform published GLOBAL. ' +
            'A tenant’s own dashboard SHADOWS a GLOBAL one of the same slug (it forked and ' +
            'customized it), so at most one entry per slug is returned. Requires ' +
            'ReadReportingDataset.',
          responses: {
            '200': {
              description: 'Visible dashboards',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: {
                      data: {
                        type: 'object',
                        required: ['dashboards'],
                        properties: {
                          dashboards: {
                            type: 'array',
                            items: { $ref: '#/components/schemas/Dashboard' },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            '404': { description: 'Reporting is not enabled for this deployment' },
          },
        },
        post: {
          operationId: 'publishDashboard',
          summary: 'Publish a new immutable dashboard version',
          description:
            'Writes version max+1 for (tenant, slug) and supersedes the prior published ' +
            'version in one transaction. `visibility` is derived SERVER-side from the ' +
            'publishing tenant’s platform flag — a client cannot request GLOBAL. The ' +
            'definition is re-validated against the dataset registry: unknown dataset ids and ' +
            'bad widget params are rejected, and the caller must hold each referenced ' +
            'dataset’s own action. A dataset VERSION mismatch is returned as a `warnings` ' +
            'entry, not an error. Requires ManageDashboards.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['slug', 'title', 'definition'],
                  properties: {
                    slug: {
                      type: 'string',
                      description: 'Lowercase kebab-case. Stable identity across versions.',
                      example: 'operations-overview',
                    },
                    title: { type: 'string' },
                    description: { type: 'string' },
                    definition: { $ref: '#/components/schemas/DashboardDocument' },
                  },
                },
              },
            },
          },
          responses: {
            '201': {
              description: 'Published',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { $ref: '#/components/schemas/Dashboard' } },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
            '404': { description: 'Reporting is not enabled for this deployment' },
          },
        },
      },
      '/api/v1/reporting/dashboards/{slug}': {
        get: {
          operationId: 'getDashboard',
          summary: 'Resolve one dashboard by slug',
          description:
            'The tenant’s own published version wins; otherwise the GLOBAL one. Requires ' +
            'ReadReportingDataset.',
          parameters: [{ name: 'slug', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': {
              description: 'The resolved dashboard',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { $ref: '#/components/schemas/Dashboard' } },
                  },
                },
              },
            },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
        delete: {
          operationId: 'archiveDashboard',
          summary: 'Archive this tenant’s lineage for a slug',
          description:
            'Scoped to the caller’s tenant, so it can never withdraw a GLOBAL dashboard or ' +
            'another tenant’s. Archiving a fork means the GLOBAL original resolves again. ' +
            'Requires ManageDashboards.',
          parameters: [{ name: 'slug', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Archived' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/reporting/dashboards/{slug}/fork': {
        post: {
          operationId: 'forkDashboard',
          summary: 'Fork a GLOBAL dashboard to this tenant',
          description:
            'Copies the platform’s published document into a TENANT-owned version 1 of the ' +
            'same slug, recording provenance. The fork then shadows the original everywhere ' +
            'that slug resolves. 409 when the tenant already owns this slug. Requires ' +
            'ManageDashboards.',
          parameters: [{ name: 'slug', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '201': {
              description: 'Forked',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { $ref: '#/components/schemas/Dashboard' } },
                  },
                },
              },
            },
            '404': { $ref: '#/components/responses/NotFound' },
            '409': { description: 'This tenant already has a dashboard with that slug' },
          },
        },
      },
      '/api/v1/me/preferences': {
        get: {
          operationId: 'getMyPreferences',
          summary: 'Read the calling user’s preferences',
          description:
            'Scoped to the caller, so no permission beyond authentication is required. ' +
            'Always returns a fully-hydrated object, even for a user who has never set one.',
          responses: {
            '200': {
              description: 'Preferences',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { $ref: '#/components/schemas/UserPreferences' } },
                  },
                },
              },
            },
          },
        },
        patch: {
          operationId: 'updateMyPreferences',
          summary: 'Update the calling user’s preferences',
          description:
            'Shallow-merges per section, so a client that does not know about a section added ' +
            'later cannot wipe it. `defaultDashboardSlug` is deliberately NOT validated ' +
            'against existing dashboards: a slug that stops resolving falls back to the ' +
            'built-in at render time rather than erroring.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UserPreferences' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Updated preferences',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { $ref: '#/components/schemas/UserPreferences' } },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
            '403': { description: 'This principal has no user profile (service account)' },
          },
        },
      },
      // ── Move chat (Cognito users only; see handlers/chat.ts) ─────────────────
      '/api/v1/chat/rooms/{entityType}/{entityId}': {
        get: {
          operationId: 'getChatRoom',
          summary: "A move's chat room and my membership",
          description:
            'Answers an empty room (id null) when nobody has posted yet. Employees read every room; driver-scoped logins only the moves they are assigned to.',
          parameters: [
            {
              name: 'entityType',
              in: 'path',
              required: true,
              schema: { type: 'string', enum: ['shipment', 'driver'] },
            },
            {
              name: 'entityId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
              description:
                'shipment: the legacy order number (positive int). driver: the driver’s TenantUser id (UUID); driver rooms are for that driver and Operations roles only.',
            },
          ],
          responses: {
            '200': {
              description: 'Room summary',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { type: 'object' } },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
            '403': {
              description:
                'Not assigned to this move (driver-scoped login), or not a signed-in user',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
              },
            },
          },
        },
      },
      '/api/v1/chat/rooms/{entityType}/{entityId}/messages': {
        get: {
          operationId: 'listChatMessages',
          summary: 'Messages in a room, oldest first',
          description:
            'Poll with `after` (a message id); scroll back with `before`. Without either, the newest `limit` messages.',
          parameters: [
            ...[
              {
                name: 'entityType',
                in: 'path',
                required: true,
                schema: { type: 'string', enum: ['shipment', 'driver'] },
              },
              {
                name: 'entityId',
                in: 'path',
                required: true,
                schema: { type: 'string' },
                description:
                  'shipment: the legacy order number (positive int). driver: the driver’s TenantUser id (UUID); driver rooms are for that driver and Operations roles only.',
              },
            ],
            { name: 'after', in: 'query', required: false, schema: { type: 'string' } },
            { name: 'before', in: 'query', required: false, schema: { type: 'string' } },
            {
              name: 'limit',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
            },
          ],
          responses: {
            '200': {
              description: 'Messages',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: {
                      data: { type: 'array', items: { $ref: '#/components/schemas/ChatMessage' } },
                    },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
            '403': {
              description:
                'Not assigned to this move (driver-scoped login), or not a signed-in user',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
              },
            },
          },
        },
        post: {
          operationId: 'postChatMessage',
          summary: 'Post a message',
          description:
            'Idempotent on `clientMessageId`: a resend returns the stored message with 200. The first post on an order creates its room. Mention someone with `@[Name](userId)`. To send files, reserve each with …/attachments/upload-url, PUT the bytes, then name the uploads in `attachmentUploadIds`; `body` may then be empty.',
          parameters: [
            {
              name: 'entityType',
              in: 'path',
              required: true,
              schema: { type: 'string', enum: ['shipment', 'driver'] },
            },
            {
              name: 'entityId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
              description:
                'shipment: the legacy order number (positive int). driver: the driver’s TenantUser id (UUID); driver rooms are for that driver and Operations roles only.',
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['clientMessageId'],
                  properties: {
                    clientMessageId: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,64}$' },
                    body: {
                      type: 'string',
                      maxLength: 4000,
                      description: 'Required unless files are attached',
                    },
                    attachmentUploadIds: {
                      type: 'array',
                      items: { type: 'string' },
                      maxItems: 10,
                      uniqueItems: true,
                      description: 'Your own unsent uploads for this room, in display order',
                    },
                  },
                },
              },
            },
          },
          responses: {
            '201': {
              description: 'Posted',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { $ref: '#/components/schemas/ChatMessage' } },
                  },
                },
              },
            },
            '200': {
              description: 'Replay of an earlier send',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { $ref: '#/components/schemas/ChatMessage' } },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
            '403': {
              description:
                'Not assigned to this move (driver-scoped login), or not a signed-in user',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
              },
            },
            '404': { $ref: '#/components/responses/NotFound' },
            '409': {
              description:
                'clientMessageId already used in a different room (CHAT_CLIENT_ID_REUSED), or an upload already sent in another message (CHAT_UPLOAD_USED)',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
              },
            },
            '422': {
              description:
                'An upload’s bytes are missing or the wrong size (CHAT_UPLOAD_INCOMPLETE), or no legacy database is configured',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
              },
            },
          },
        },
      },
      '/api/v1/chat/rooms/{entityType}/{entityId}/attachments/upload-url': {
        post: {
          operationId: 'createChatAttachmentUpload',
          summary: 'Reserve a file upload for a chat message',
          description:
            'Returns a presigned PUT URL. PUT the bytes with exactly the declared Content-Type and size and no Authorization header, then post the message with this `uploadId` in `attachmentUploadIds`. Needs the same room access as posting.',
          parameters: [
            {
              name: 'entityType',
              in: 'path',
              required: true,
              schema: { type: 'string', enum: ['shipment', 'driver'] },
            },
            {
              name: 'entityId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
              description:
                'shipment: the legacy order number (positive int). driver: the driver’s TenantUser id (UUID); driver rooms are for that driver and Operations roles only.',
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['filename', 'mimeType', 'sizeBytes'],
                  properties: {
                    filename: { type: 'string', minLength: 1, maxLength: 255 },
                    mimeType: { type: 'string', enum: [...CHAT_ATTACHMENT_TYPES] },
                    sizeBytes: { type: 'integer', minimum: 1, maximum: MAX_CHAT_ATTACHMENT_BYTES },
                  },
                },
              },
            },
          },
          responses: {
            '201': {
              description: 'Upload reserved',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: {
                      data: {
                        type: 'object',
                        required: ['uploadId', 'uploadUrl', 'expiresInSeconds'],
                        properties: {
                          uploadId: { type: 'string' },
                          uploadUrl: { type: 'string', format: 'uri' },
                          expiresInSeconds: { type: 'integer' },
                        },
                      },
                    },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
            '403': {
              description: 'No access to this room',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
              },
            },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/chat/attachments/{attachmentId}/url': {
        get: {
          operationId: 'getChatAttachmentUrl',
          summary: 'A short-lived URL for a file sent in chat',
          description:
            'Checks access to the file’s room. `original` downloads under the file’s own name. A `thumb` or `web` copy that doesn’t exist is `url: null` with `variantStatus`: `pending` (ask again shortly) or `unavailable`.',
          parameters: [
            { name: 'attachmentId', in: 'path', required: true, schema: { type: 'string' } },
            {
              name: 'variant',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['thumb', 'web', 'original'], default: 'original' },
            },
          ],
          responses: {
            '200': {
              description: 'The URL, or why there is none',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: {
                      data: {
                        type: 'object',
                        required: ['url', 'variant', 'expiresInSeconds'],
                        properties: {
                          url: { type: ['string', 'null'], format: 'uri' },
                          variant: { type: 'string', enum: ['thumb', 'web', 'original'] },
                          variantStatus: { type: 'string', enum: ['pending', 'unavailable'] },
                          expiresInSeconds: { type: 'integer' },
                        },
                      },
                    },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
            '403': {
              description: 'No access to the file’s room',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
              },
            },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/chat/rooms/{entityType}/{entityId}/read': {
        post: {
          operationId: 'markChatRead',
          summary: 'Advance my read cursor',
          parameters: [
            {
              name: 'entityType',
              in: 'path',
              required: true,
              schema: { type: 'string', enum: ['shipment', 'driver'] },
            },
            {
              name: 'entityId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
              description:
                'shipment: the legacy order number (positive int). driver: the driver’s TenantUser id (UUID); driver rooms are for that driver and Operations roles only.',
            },
          ],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { at: { type: 'string', format: 'date-time' } },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'New cursor',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { type: 'object' } },
                  },
                },
              },
            },
            '403': {
              description:
                'Not assigned to this move (driver-scoped login), or not a signed-in user',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
              },
            },
          },
        },
      },
      '/api/v1/chat/rooms/{entityType}/{entityId}/membership': {
        put: {
          operationId: 'setChatMembership',
          summary: 'Follow, unfollow or mute a room',
          parameters: [
            {
              name: 'entityType',
              in: 'path',
              required: true,
              schema: { type: 'string', enum: ['shipment', 'driver'] },
            },
            {
              name: 'entityId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
              description:
                'shipment: the legacy order number (positive int). driver: the driver’s TenantUser id (UUID); driver rooms are for that driver and Operations roles only.',
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { following: { type: 'boolean' }, muted: { type: 'boolean' } },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Membership',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { type: 'object' } },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
            '403': {
              description:
                'Not assigned to this move (driver-scoped login), or not a signed-in user',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
              },
            },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/chat/rooms/{entityType}/{entityId}/mentionable': {
        get: {
          operationId: 'listChatMentionable',
          summary: 'People who can be @mentioned in a room',
          parameters: [
            {
              name: 'entityType',
              in: 'path',
              required: true,
              schema: { type: 'string', enum: ['shipment', 'driver'] },
            },
            {
              name: 'entityId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
              description:
                'shipment: the legacy order number (positive int). driver: the driver’s TenantUser id (UUID); driver rooms are for that driver and Operations roles only.',
            },
          ],
          responses: {
            '200': {
              description: 'Employees and the move’s assigned drivers',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { type: 'array', items: { type: 'object' } } },
                  },
                },
              },
            },
            '403': {
              description:
                'Not assigned to this move (driver-scoped login), or not a signed-in user',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
              },
            },
          },
        },
      },
      '/api/v1/chat/messages/{messageId}': {
        delete: {
          operationId: 'deleteChatMessage',
          summary: 'Delete one of your messages (tenant_admin: any)',
          parameters: [
            { name: 'messageId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': {
              description: 'Deleted (body is null, its files are gone)',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { $ref: '#/components/schemas/ChatMessage' } },
                  },
                },
              },
            },
            '403': {
              description:
                'Not assigned to this move (driver-scoped login), or not a signed-in user',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
              },
            },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/chat/inbox': {
        get: {
          operationId: 'getChatInbox',
          summary: 'My conversations, newest activity first',
          description:
            '`all` (employees only) lists every room with a message; otherwise the rooms I follow, with unread and unread-mention counts. Driver rooms are returned only when `types` includes `driver`, and only to Operations roles and to the room’s own driver (who also gets their room before following it).',
          parameters: [
            {
              name: 'filter',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['following', 'all'] },
            },
            {
              name: 'types',
              in: 'query',
              required: false,
              description:
                'Comma-separated room kinds: shipment, driver. Default shipment (older clients expect order rooms only).',
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Inbox',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { type: 'array', items: { type: 'object' } } },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
          },
        },
      },
      '/api/v1/chat/drivers': {
        get: {
          operationId: 'listChatDrivers',
          summary: 'Mapped drivers a driver chat can be opened for (Operations roles only)',
          description:
            'Active, driver-scoped logins with a longhaul or local driver id set in Settings → Users. 403 CHAT_FORBIDDEN for anyone without an Operations role.',
          responses: {
            '200': {
              description: 'Drivers, by name',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: {
                      data: {
                        type: 'array',
                        items: {
                          type: 'object',
                          required: ['userId', 'name'],
                          properties: {
                            userId: { type: 'string', format: 'uuid' },
                            name: { type: 'string' },
                            longhaulDriverId: { type: 'integer', nullable: true },
                            localDriverEmployeeId: { type: 'integer', nullable: true },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            '403': {
              description: 'Not an Operations role, or not a signed-in user',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
              },
            },
          },
        },
      },
      '/api/v1/chat/summaries': {
        get: {
          operationId: 'getChatSummaries',
          summary:
            'Header details for a batch of rooms (moves: shipper, route, dates; drivers: name)',
          description:
            'shipment: one legacy read for up to 100 order numbers; a driver-scoped caller gets only the moves they can read; 503 LEGACY_UNAVAILABLE when the legacy database cannot be reached. driver: { userId, name, longhaulDriverId, localDriverEmployeeId } per driver id the caller may see (Operations: any; a driver: only themself), from Pegasus’s own database. Ids the caller cannot see are absent.',
          parameters: [
            {
              name: 'entityType',
              in: 'query',
              required: true,
              schema: { type: 'string', enum: ['shipment', 'driver'] },
            },
            {
              name: 'ids',
              in: 'query',
              required: true,
              description: 'Comma-separated order numbers (at most 100)',
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Summaries',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: {
                      data: {
                        type: 'array',
                        items: {
                          type: 'object',
                          description:
                            'shipment: orderNum, shipperName, origin, destination, packDate, loadDate, deliveryDate. driver: userId, name, longhaulDriverId, localDriverEmployeeId.',
                          properties: {
                            orderNum: { type: 'integer' },
                            shipperName: { type: 'string', nullable: true },
                            origin: { type: 'string', nullable: true },
                            destination: { type: 'string', nullable: true },
                            packDate: { type: 'string', format: 'date', nullable: true },
                            loadDate: { type: 'string', format: 'date', nullable: true },
                            deliveryDate: { type: 'string', format: 'date', nullable: true },
                            userId: { type: 'string', format: 'uuid' },
                            name: { type: 'string' },
                            longhaulDriverId: { type: 'integer', nullable: true },
                            localDriverEmployeeId: { type: 'integer', nullable: true },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
          },
        },
      },
      ...LABOR_PATHS,
      '/api/v1/local-drivers': {
        get: {
          operationId: 'listLocalDrivers',
          summary: 'Active local drivers (legacy crews), for mapping a login',
          responses: {
            '200': {
              description: 'Local drivers',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: {
                      data: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: { employeeId: { type: 'integer' }, name: { type: 'string' } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/v1/documents/upload-url': {
        post: {
          operationId: 'createDocumentUploadUrl',
          summary: 'Request a presigned upload URL',
          description: 'Creates a pending document and returns a presigned PUT URL for S3 upload.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreateUploadBody' },
              },
            },
          },
          responses: {
            '201': {
              description: 'Upload URL created',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: {
                      data: {
                        type: 'object',
                        required: ['documentId', 'uploadUrl', 'expiresInSeconds'],
                        properties: {
                          documentId: { type: 'string' },
                          uploadUrl: { type: 'string', format: 'uri' },
                          expiresInSeconds: { type: 'integer' },
                        },
                      },
                    },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
          },
        },
      },
      '/api/v1/documents/{documentId}/finalize': {
        post: {
          operationId: 'finalizeDocument',
          summary: 'Finalize a document upload',
          description: 'Transitions a pending document to ACTIVE after S3 upload.',
          parameters: [
            {
              name: 'documentId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Document finalized',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: { $ref: '#/components/schemas/Document' } },
                  },
                },
              },
            },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/documents/{documentId}/download-url': {
        get: {
          operationId: 'getDocumentDownloadUrl',
          summary: 'Get a presigned download URL',
          description:
            'Returns a presigned GET URL for the document. Supports variant selection (thumb, web, original) with transparent fallback to the original.',
          parameters: [
            {
              name: 'documentId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
            {
              name: 'variant',
              in: 'query',
              required: false,
              schema: {
                type: 'string',
                enum: ['thumb', 'web', 'original'],
              },
              description:
                'Variant to serve. Defaults to original. When a requested variant is pending or unavailable, the original is returned with a variantStatus hint.',
            },
          ],
          responses: {
            '200': {
              description: 'Download URL',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/DownloadUrlResponse' },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/documents/entity/{entityType}/{entityId}': {
        get: {
          operationId: 'listDocumentsForEntity',
          summary: 'List documents for an entity',
          description:
            'Returns all ACTIVE documents attached to the given entity, with per-document variant status.',
          parameters: [
            {
              name: 'entityType',
              in: 'path',
              required: true,
              schema: { type: 'string', enum: ['customer', 'quote', 'move', 'invoice'] },
            },
            {
              name: 'entityId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Document list',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data', 'meta'],
                    properties: {
                      data: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/DocumentWithVariants' },
                      },
                      meta: {
                        type: 'object',
                        required: ['count'],
                        properties: { count: { type: 'integer' } },
                      },
                    },
                  },
                },
              },
            },
            '400': { $ref: '#/components/responses/ValidationError' },
          },
        },
      },
      // ── Integration authoring surface (the PegasusClient / CLI / MCP path) ──
      // Public discovery endpoints (no auth) + the vnd_ API-key authoring routes.
      // An external author or AI agent uses these to introspect a floor's contract
      // and author + validate + publish a config without platform source.
      '/api/v1/integrations/mapping-schema': {
        get: {
          operationId: 'getMappingSchema',
          summary: 'JSON Schema for the mapping.json DSL (public)',
          tags: ['Integrations'],
          responses: { '200': { description: 'JSON Schema of the output-shaped mapping format' } },
        },
      },
      '/api/v1/integrations/inbound-schema': {
        get: {
          operationId: 'getInboundSchema',
          summary: 'JSON Schema for the inbound ingress block (public)',
          description:
            'The publishable `inbound` block: { eventType, dedupKeyPath (string or array of paths), validation, ackTemplate }. validation supports requiredPaths + nonEmptyArrayPaths and an optional oneOf (variant shapes for a multi-shape partner — the body must satisfy at least one). ackTemplate strings that are exactly {{key}} substitute a context value; { "$map": "issues", "as": {…} } renders one element per issue.',
          tags: ['Integrations'],
          responses: { '200': { description: 'JSON Schema of the inbound block' } },
        },
      },
      '/api/v1/integrations/fetch-schema': {
        get: {
          operationId: 'getFetchSchema',
          summary: 'JSON Schema for the fetch (declarative pull) block (public)',
          description:
            'The publishable `fetch` block — the PULL counterpart to `inbound`: a map of capability name → { method (GET|POST, a fetch is a read), path, query?, body?, headers?, secretHeaders?, decode?, recordsPath?, page? }. Operation names must be capabilities the floor declares — read them from GET /integrations/floors/{floorId} (`capabilities`); this schema is floor-neutral. The DSL is deliberately bounded: only {{param}} and {{config:KEY}} substitution (no arithmetic, conditionals or loops), a closed page.style enum (none|pageNumber|cursor), a closed decode enum (none|jsonString — use jsonString for a double-encoded body, i.e. a JSON string containing JSON), and one dot-path recordsPath. {{secret:…}} is REFUSED at publish: a credential must never reach a URL or query string — declare it in secretHeaders, which resolves server-side.',
          tags: ['Integrations'],
          responses: { '200': { description: 'JSON Schema of the fetch block' } },
        },
      },
      // Partner-ingress bearer management (ManageIngress). The bearer a partner
      // POSTs to the pre-tenant ingress endpoint; the plaintext token is shown
      // once at provision/rotate and never again.
      '/api/v1/integrations/{integrationId}/ingress': {
        get: {
          operationId: 'getIngress',
          summary: 'Get the partner-ingress bearer status for an integration (ManageIngress)',
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'integrationId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': {
              description:
                'Credential metadata: {url, tokenPrefix, enabled, createdAt, rotatedAt}. Never the token.',
            },
            '404': { description: 'No ingress credential provisioned' },
          },
        },
        post: {
          operationId: 'provisionIngress',
          summary: 'Provision the first partner-ingress bearer (ManageIngress)',
          description:
            'Mints the credential and returns the plaintext token ONCE. 409 if one already exists — rotate it instead.',
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'integrationId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '201': { description: '{url, token (shown once), tokenPrefix, enabled}' },
            '409': { description: 'A credential already exists' },
          },
        },
        delete: {
          operationId: 'decommissionIngress',
          summary: 'Decommission (hard-delete) the partner-ingress bearer (ManageIngress)',
          description:
            'Removes the credential; the partner token stops working immediately and provisioning becomes available again.',
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'integrationId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: '{integrationId, decommissioned: true}' },
            '404': { description: 'No ingress credential to decommission' },
          },
        },
      },
      '/api/v1/integrations/{integrationId}/ingress/rotate': {
        post: {
          operationId: 'rotateIngress',
          summary: 'Rotate the partner-ingress bearer (ManageIngress)',
          description:
            'Mints a new token (old one invalid immediately) and returns the plaintext ONCE. 404 if none exists.',
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'integrationId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: '{url, token (shown once), tokenPrefix, enabled}' },
            '404': { description: 'No ingress credential to rotate' },
          },
        },
      },
      '/api/v1/integrations/{integrationId}/ingress/test': {
        post: {
          operationId: 'testIngress',
          summary: 'Dry-run the published inbound behavior against a sample body (ManageIngress)',
          description:
            "Side-effect-free: runs the tenant's published `inbound` validation/dedup/ack against the posted sample. Persists nothing and emits no domain event. Returns {eventType, dedupId, valid, issues, ack}.",
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'integrationId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', description: 'A sample partner payload' },
              },
            },
          },
          responses: {
            '200': { description: '{eventType, dedupId, valid, issues, ack}' },
          },
        },
      },
      // Workflow-runtime entity reads (vnd_ workflow_runtime key). Read-only,
      // paginated (limit ≤100 / offset), returning { data, meta }. The SDK's
      // list_customers/list_quotes/list_moves/list_invoices call these.
      '/api/v1/runtime/customers': {
        get: {
          operationId: 'runtimeListCustomers',
          summary: 'List customers (workflow runtime, ReadCustomer)',
          tags: ['Runtime'],
          security: [{ ApiKeyAuth: [] }],
          responses: { '200': { description: 'Paginated customer list ({data, meta})' } },
        },
      },
      '/api/v1/runtime/quotes': {
        get: {
          operationId: 'runtimeListQuotes',
          summary: 'List quotes (workflow runtime, ReadQuote)',
          tags: ['Runtime'],
          security: [{ ApiKeyAuth: [] }],
          responses: { '200': { description: 'Paginated quote list ({data, meta})' } },
        },
      },
      '/api/v1/runtime/moves': {
        get: {
          operationId: 'runtimeListMoves',
          summary: 'List moves (workflow runtime, ReadMove)',
          tags: ['Runtime'],
          security: [{ ApiKeyAuth: [] }],
          responses: { '200': { description: 'Paginated move list ({data, meta})' } },
        },
      },
      '/api/v1/runtime/invoices': {
        get: {
          operationId: 'runtimeListInvoices',
          summary: 'List invoices (workflow runtime, ReadInvoice)',
          tags: ['Runtime'],
          security: [{ ApiKeyAuth: [] }],
          responses: { '200': { description: 'Paginated invoice list ({data, meta})' } },
        },
      },
      '/api/v1/integrations/configs': {
        get: {
          operationId: 'listIntegrations',
          summary: 'List the tenant’s configured integrations (ReadIntegrationConfig)',
          description:
            'The vnd_-reachable sibling of the Cognito-only GET /integrations. Each entry: {id, name, description, published, version, visibility}.',
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          responses: { '200': { description: 'Integration summaries ({data, meta})' } },
        },
      },
      '/api/v1/integrations/{integrationId}/config/fork': {
        post: {
          operationId: 'forkIntegrationConfig',
          summary: 'Fork the GLOBAL config into the tenant scope (PublishIntegrationConfig)',
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'integrationId', in: 'path', required: true, schema: { type: 'string' } },
            {
              name: 'force',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['true'] },
              description:
                'Refresh an existing TENANT overlay from the current GLOBAL config ' +
                'instead of failing with 409. The overlay is re-seeded as a new ' +
                'version; prior versions stay in the history and remain rollback-able.',
            },
          ],
          responses: {
            '201': { description: 'The created (or refreshed) TENANT config (full projection)' },
            '404': { description: 'No GLOBAL config to fork' },
            '409': {
              description:
                'The tenant already has its own config for this integration — ' +
                'retry with force=true to refresh it',
            },
          },
        },
      },
      // Re-declared here (after the OPERATIONAL_READ_PATHS spread) to add the
      // write beside the read: keep `get` from the read table.
      '/api/v1/workflows/{id}/triggers': {
        ...OPERATIONAL_READ_PATHS['/api/v1/workflows/{id}/triggers'],
        post: {
          operationId: 'createWorkflowTrigger',
          summary: 'Attach an EVENT or SCHEDULE trigger to an automation (ManageWorkflowTriggers)',
          description:
            'Body { kind: EVENT | SCHEDULE, eventType? (EVENT: a built-in or registered custom event type), filter? (EVENT: payload match), cronExpression? (SCHEDULE: 5-field UTC cron), enabled? (default true), dryRun? (default false) }. The trigger row belongs to the caller’s tenant, even on a GLOBAL automation. dryRun: the trigger fires on every matching event / cron minute, but every execution it starts is a dry run — reads live, mutations (send_sms, send_email, …) captured in the execution trace, never performed — so the wiring can be validated before it acts; PATCH dryRun:false to go live. Tenant-runner automations only: 400 DRY_RUN_UNSUPPORTED for a curated workflow or a durable Workflow (kind WORKFLOW). SDK: create_trigger; CLI: schedule create [--dry-run].' +
            ' Event-routed signals (durable Workflows, EVENT only): mode NEW (default) starts a new execution per event; mode START / DELIVER instead delivers each matching event to ONE Workflow instance per business key — the value at correlationPath (a dot path into the event envelope {domainEventId, eventType, occurredAt, payload}, e.g. payload.orderId; a string or integer, [A-Za-z0-9._:-]{1,128}) — as the signal signalName (one the Workflow version declares). The signal’s single argument is the event envelope. START creates the instance (signal-with-start; the event is also its run input) when none is open, and is gated and charged like any start (kill switch, open-Workflow cap, daily quota); DELIVER only signals an open one. One instance per key for life: a key whose instance already closed is not restarted. A plain signal is not a run — no quota, and the kill switch does not block it. Delivery is at-least-once (dedupe on domainEventId). Failed deliveries (no open instance, missing key, …) are logged and counted, not retried. 400 VALIDATION_ERROR when the binding is incomplete, the target is an Automation, the signal is undeclared, or signalName starts `pegasus.` (reserved for platform signals); NEW takes neither field.',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['kind'],
                  properties: {
                    kind: { type: 'string', enum: ['EVENT', 'SCHEDULE'] },
                    eventType: { type: 'string' },
                    filter: { type: 'object' },
                    cronExpression: { type: 'string' },
                    enabled: { type: 'boolean', default: true },
                    dryRun: { type: 'boolean', default: false },
                    mode: { type: 'string', enum: ['NEW', 'START', 'DELIVER'], default: 'NEW' },
                    correlationPath: { type: 'string' },
                    signalName: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '201': {
              description:
                '{data: {id, tenantId, workflowId, kind, eventType, filter, cronExpression, enabled, dryRun, mode, correlationPath, signalName, createdByUserId, createdAt, updatedAt}}',
            },
            '400': {
              description:
                'VALIDATION_ERROR (shape, unknown event type, invalid cron or filter) | DRY_RUN_UNSUPPORTED',
            },
            '404': { description: 'NOT_FOUND — no such automation visible to this tenant' },
          },
        },
      },
      '/api/v1/workflows/{id}/triggers/{triggerId}': {
        patch: {
          operationId: 'updateWorkflowTrigger',
          summary: 'Partially update a trigger — pause/resume, re-target (ManageWorkflowTriggers)',
          description:
            'Body (all optional, at least one): { enabled, dryRun, eventType, filter, cronExpression, mode, correlationPath, signalName }. mode/correlationPath/signalName (EVENT on a durable Workflow — see POST) are validated on the merged row + patch, so switching to START needs both fields, and back to NEW needs both set to null. enabled and dryRun apply to both kinds; eventType/filter to EVENT only; cronExpression to SCHEDULE only. kind is immutable (unknown keys are a 400). A disabled trigger is kept but never fires. A dryRun trigger keeps firing, but every execution it starts is a dry run (reads live, mutations captured in the trace, never performed) — validate the wiring, then set dryRun:false; 400 DRY_RUN_UNSUPPORTED turning it on for a curated workflow or a durable Workflow. SDK: update_trigger; CLI: schedule disable|enable|dry-run [--off].',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'triggerId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    enabled: { type: 'boolean' },
                    dryRun: { type: 'boolean' },
                    eventType: { type: 'string' },
                    filter: { type: 'object' },
                    cronExpression: { type: 'string' },
                    mode: { type: 'string', enum: ['NEW', 'START', 'DELIVER'] },
                    correlationPath: { type: ['string', 'null'] },
                    signalName: { type: ['string', 'null'] },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: '{data: trigger} — the updated row' },
            '400': { $ref: '#/components/responses/ValidationError' },
            '404': {
              description: 'NOT_FOUND — no such workflow, or the trigger is not this tenant’s',
            },
          },
        },
        delete: {
          operationId: 'deleteWorkflowTrigger',
          summary: 'Delete a trigger (ManageWorkflowTriggers)',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'triggerId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '204': { description: 'Deleted' },
            '404': { description: 'NOT_FOUND' },
          },
        },
      },
      '/api/v1/workflows/{id}/run': {
        post: {
          operationId: 'runWorkflow',
          summary: 'Start an execution of an automation (RunWorkflow)',
          description:
            'Body { input?: object, mode?: "dry_run" }. Starts a server-side execution and returns it (RUNNING once Temporal accepted the start). A dry run reads live but captures every mutation instead of performing it; only tenant-runner automations support it (422 DRY_RUN_UNSUPPORTED otherwise). ' +
            'Limits on tenant-runner automations: 429 CONCURRENCY_LIMIT (5 queued/running) and 429 DAILY_QUOTA_EXCEEDED (resets at midnight UTC); dry runs count toward neither. ' +
            'Event-triggered runs over the concurrency cap are delayed, not dropped: the event fires once a run finishes (an event still waiting after 24 hours is dropped). Over the daily quota, event-triggered runs are dropped. ' +
            '409 TENANT_MIGRATING (with Retry-After) while the platform moves the tenant’s automations into their own isolated Temporal namespace: new runs, dry runs included, are refused until in-flight runs finish (at most ~15 minutes); nothing was started, so retry. Event triggers lose nothing during a move; their events fire after it. ' +
            'Every tenant’s tenant-runner automations run in the tenant’s own namespace. A tenant’s first publish (POST /api/v1/workflows) or fork requests it, and their 201 response carries data.namespace {status, ready}. Until it is ready (a few minutes): 409 TENANT_NAMESPACE_PROVISIONING (with Retry-After), dry runs included; nothing was started, so retry; event triggers wait and fire once it is ready. If provisioning failed: 503 TENANT_NAMESPACE_UNAVAILABLE; the platform retries on its own, and event-triggered runs of tenant-runner automations are skipped meanwhile. Curated automations are never affected. ' +
            'Durable Workflows (kind WORKFLOW, manifest kind = "workflow"): a real Temporal workflow (timers, wait_condition, signals, replay) that lives up to the manifest’s maxLifetimeDays (default 90, max 365), pinned for life to the exact published version it started on — publishing a newer version never changes a running one. They don’t count toward the 5-run concurrency cap; instead 429 OPEN_WORKFLOW_LIMIT at 500 open Workflows per tenant. They do count toward the daily quota. No dry runs (422 DRY_RUN_UNSUPPORTED). Right after a version is published its worker takes a minute or two to come up: 409 WORKFLOW_VERSION_STARTING (with Retry-After); nothing was started, so retry; event triggers wait (dropped after 24 hours) and a cron minute is skipped. The execution row closes (COMPLETED / FAILED / …) within a few minutes of the Workflow finishing. The kill switch (423 WORKFLOWS_DISABLED) blocks new starts only: running Workflows keep running.',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '201': { description: 'Execution started ({data: execution})' },
            '400': { description: 'WORKFLOW_NOT_EXECUTABLE, or an invalid body' },
            '403': {
              description: 'WORKFLOW_MUST_FORK: fork a GLOBAL automation before running it',
            },
            '409': {
              description:
                'TENANT_MIGRATING (runs paused while the tenant’s automations move namespace), TENANT_NAMESPACE_PROVISIONING (the tenant’s own namespace is still being created), or WORKFLOW_VERSION_STARTING (a just-published durable Workflow version’s worker is still coming up); honour Retry-After',
            },
            '422': {
              description: 'DRY_RUN_UNSUPPORTED (curated automations and durable Workflows)',
            },
            '423': { description: 'WORKFLOWS_DISABLED for this tenant' },
            '429': {
              description: 'CONCURRENCY_LIMIT | DAILY_QUOTA_EXCEEDED | OPEN_WORKFLOW_LIMIT',
            },
            '502': { description: 'TEMPORAL_START_FAILED' },
            '503': {
              description:
                'TENANT_NAMESPACE_UNAVAILABLE: the tenant’s own namespace failed to provision; the platform retries it',
            },
          },
        },
      },
      '/api/v1/workflows/{id}/executions/{executionId}/cancel': {
        post: {
          operationId: 'cancelWorkflowExecution',
          summary: 'Request cancellation of a running execution (CancelWorkflowExecution)',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'executionId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: { '202': { description: 'Cancellation requested ({data: execution})' } },
        },
      },
      '/api/v1/workflows/{id}/executions/{executionId}/signal': {
        post: {
          operationId: 'signalWorkflowExecution',
          summary: 'Deliver a signal to a running durable Workflow (SignalWorkflowExecution)',
          description:
            'Body { name, payload? }. `name` must be one of the signals the execution’s Workflow version declares in its manifest `signals` (400 SIGNAL_NOT_DECLARED otherwise — the error lists them). Names starting `pegasus.` are reserved for platform signals (e.g. `pegasus.task_closed`, which `await_task` handles) and are refused with 400 SIGNAL_NAME_RESERVED. `payload`, when present (JSON null included), is the signal’s single argument; absent, the signal carries none — so declare the handler `def name(self, payload: dict | None = None)`. Payload ≤ 128 KiB (413 SIGNAL_PAYLOAD_TOO_LARGE). ' +
            'Only durable Workflows (kind WORKFLOW) that are QUEUED or RUNNING take signals: 409 EXECUTION_NOT_SIGNALLABLE for an Automation, a terminal execution, one not yet started on Temporal, or one Temporal reports is no longer running. ' +
            'A signal is not a run: it counts toward no quota or cap, and the kill switch (WORKFLOWS_DISABLED) does not block it — open Workflows keep running and keep receiving signals. Delivery is at-least-once (a retried request delivers again), so make the handler idempotent. 202 means Temporal accepted the signal; the returned row is unchanged.',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'executionId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name'],
                  properties: {
                    name: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,63}$' },
                    payload: { description: 'Any JSON value; the signal’s single argument' },
                  },
                },
              },
            },
          },
          responses: {
            '202': { description: 'Signal delivered ({data: execution})' },
            '400': {
              description:
                'SIGNAL_NOT_DECLARED, SIGNAL_NAME_RESERVED (a `pegasus.` platform name), or VALIDATION_ERROR (malformed body / name)',
            },
            '404': { description: 'NOT_FOUND (workflow or execution)' },
            '409': { description: 'EXECUTION_NOT_SIGNALLABLE' },
            '413': { description: 'SIGNAL_PAYLOAD_TOO_LARGE (payload over 128 KiB)' },
            '502': { description: 'TEMPORAL_SIGNAL_FAILED' },
          },
        },
      },
      '/api/v1/automation-steps': {
        post: {
          operationId: 'startAutomationStep',
          summary: 'Run an Automation as a step of a durable Workflow (RunAutomationStep)',
          description:
            'Called by the SDK’s `run_automation()` activity on a durable Workflow’s own runtime key — authors call `await run_automation("name", input)` in the Workflow, not this route. Body { automation, version?, input?, parentTemporalWorkflowId, parentTemporalRunId, activityId }. ' +
            'The caller must be a durable Workflow’s runtime key (403 STEP_CALLER_NOT_WORKFLOW otherwise — an Automation can’t start another), and the parent must be an open instance of that Workflow (404 PARENT_NOT_OPEN). The target must be an ACTIVE Automation (404 AUTOMATION_NOT_FOUND; 422 STEP_TARGET_NOT_AUTOMATION for a durable Workflow): the tenant’s own versions win over GLOBAL ones; `version` pins exactly, a bare name takes the newest ACTIVE version (semver) at call time. ' +
            'Idempotent on (parentTemporalWorkflowId, parentTemporalRunId, activityId): a repeat returns 200 with the step already started, whatever its status. The start is an ordinary Automation run — the same concurrency cap, daily quota, kill switch and namespace outcomes as POST /workflows/{id}/run; the execution row has triggerSource WORKFLOW and parentExecutionId.',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: [
                    'automation',
                    'parentTemporalWorkflowId',
                    'parentTemporalRunId',
                    'activityId',
                  ],
                  properties: {
                    automation: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,63}$' },
                    version: {
                      type: 'string',
                      description: 'Exact semver; omit for the newest ACTIVE version',
                    },
                    input: { type: 'object', additionalProperties: true },
                    parentTemporalWorkflowId: { type: 'string' },
                    parentTemporalRunId: { type: 'string' },
                    activityId: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '201': { description: 'Step started ({data: execution})' },
            '200': { description: 'This activity already started the step ({data: execution})' },
            '400': { description: 'VALIDATION_ERROR' },
            '403': { description: 'STEP_CALLER_NOT_WORKFLOW, or WORKFLOW_MUST_FORK' },
            '404': { description: 'PARENT_NOT_OPEN or AUTOMATION_NOT_FOUND' },
            '409': { description: 'TENANT_MIGRATING / TENANT_NAMESPACE_PROVISIONING (transient)' },
            '422': { description: 'STEP_TARGET_NOT_AUTOMATION' },
            '423': { description: 'WORKFLOWS_DISABLED (kill switch; transient for a step)' },
            '429': {
              description: 'CONCURRENCY_LIMIT or DAILY_QUOTA_EXCEEDED (transient for a step)',
            },
            '502': { description: 'TEMPORAL_START_FAILED' },
            '503': { description: 'TENANT_NAMESPACE_UNAVAILABLE, or STEP_START_RACE (transient)' },
          },
        },
      },
      '/api/v1/automation-steps/{executionId}': {
        get: {
          operationId: 'getAutomationStep',
          summary: 'Poll a step this Workflow started (RunAutomationStep)',
          description:
            'The step’s execution row: status, result (COMPLETED) or errorMessage (FAILED / TIMED_OUT / CANCELLED). 404 unless the step was started by an execution of the calling Workflow.',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'executionId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: '{data: execution}' },
            '403': { description: 'STEP_CALLER_NOT_WORKFLOW' },
            '404': { description: 'NOT_FOUND' },
          },
        },
      },
      '/api/v1/automation-steps/{executionId}/cancel': {
        post: {
          operationId: 'cancelAutomationStep',
          summary: 'Cancel a step this Workflow started (RunAutomationStep)',
          description:
            'Sent by the `run_automation()` activity when the Workflow cancels the step. Same outcomes as POST /workflows/{id}/executions/{executionId}/cancel, scoped like GET /automation-steps/{executionId}.',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'executionId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '202': { description: 'Cancellation requested ({data: execution})' },
            '403': { description: 'STEP_CALLER_NOT_WORKFLOW' },
            '404': { description: 'NOT_FOUND' },
            '409': { description: 'EXECUTION_NOT_CANCELLABLE' },
            '502': { description: 'TEMPORAL_CANCEL_FAILED' },
          },
        },
      },
      '/api/v1/workflow-executions': {
        get: {
          operationId: 'listWorkflowExecutions',
          summary:
            'List executions tenant-wide — by default the OPEN durable Workflows (ReadWorkflow)',
          description:
            'Executions across every version of every workflow in the caller’s tenant, newest first. Defaults to kind=WORKFLOW and open=true (QUEUED / RUNNING), i.e. the tenant’s open durable Workflows; open defaults to false for kind=AUTOMATION. `name` narrows to one workflow name; `name` + `correlationKey` finds the one instance of an event-routed key (temporalWorkflowId wfl/<tenant>/<name>/<key>). `parentExecutionId` lists the step Automations one durable Workflow execution started via run_automation() (kind defaults to AUTOMATION and open to false; kind=WORKFLOW with it is a 400; another tenant’s id is an empty list). Paged like GET /workflows/{id}/executions: pass the last row’s id as `before`. ' +
            'Each row is the execution plus `kind` and `correlationKey` (null for a manual run). To act on one, use GET / POST /workflow-executions/{executionId}/….',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            {
              name: 'kind',
              in: 'query',
              schema: { type: 'string', enum: ['WORKFLOW', 'AUTOMATION'] },
            },
            { name: 'open', in: 'query', schema: { type: 'string', enum: ['true', 'false'] } },
            { name: 'name', in: 'query', schema: { type: 'string' } },
            {
              name: 'correlationKey',
              in: 'query',
              description: 'Needs name',
              schema: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,128}$' },
            },
            {
              name: 'parentExecutionId',
              in: 'query',
              description:
                'A durable Workflow execution id: list the step Automations it started (implies kind=AUTOMATION)',
              schema: { type: 'string', maxLength: 64 },
            },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200 } },
            { name: 'before', in: 'query', schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: '{data: execution[], meta: {count, limit}}' },
            '400': { description: 'VALIDATION_ERROR' },
          },
        },
      },
      '/api/v1/workflow-executions/{executionId}': {
        get: {
          operationId: 'getWorkflowExecutionById',
          summary: 'One execution by id alone (ReadWorkflow)',
          description:
            'The execution plus `kind`, `correlationKey`, and — for a durable Workflow — the `signals` and `queries` its version declares (what you can send it and ask it). 404 for an id outside the caller’s tenant.',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'executionId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: '{data: execution & {kind, correlationKey, signals, queries}}' },
            '404': { description: 'NOT_FOUND' },
          },
        },
      },
      '/api/v1/workflow-executions/{executionId}/query': {
        post: {
          operationId: 'queryWorkflowExecution',
          summary: 'Run a declared query on an open durable Workflow (QueryWorkflowExecution)',
          description:
            'Body { name, args? }. `name` must be one of the queries the execution’s Workflow version declares in its manifest `queries` (422 QUERY_NOT_DECLARED otherwise — the error lists them); `args` (≤ 20, ≤ 128 KiB) are passed positionally to the @workflow.query method. Only QUEUED / RUNNING durable Workflows are queried (422 NOT_A_WORKFLOW for an Automation; 409 EXECUTION_NOT_QUERYABLE when closed, not yet started, or gone from Temporal). ' +
            'A query is answered by the tenant’s worker, which idle-exits: the call wakes it, and if no worker answers within ~8 s the reply is 503 WORKFLOW_WORKER_STARTING with Retry-After — retry (a cold start takes 30–60 s; the SDK’s query_execution does this for you). A query handler that raised → 422 QUERY_FAILED with its message. Result ≤ 256 KiB (422 QUERY_RESULT_TOO_LARGE). Not blocked by the kill switch. Don’t poll queries on a timer: each one wakes the runner.',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'executionId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name'],
                  properties: {
                    name: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,63}$' },
                    args: { type: 'array', maxItems: 20, items: {} },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: '{data: {result}}' },
            '400': { description: 'VALIDATION_ERROR' },
            '404': { description: 'NOT_FOUND' },
            '409': { description: 'EXECUTION_NOT_QUERYABLE' },
            '422': {
              description:
                'NOT_A_WORKFLOW, QUERY_NOT_DECLARED, QUERY_FAILED, or QUERY_RESULT_TOO_LARGE',
            },
            '502': { description: 'TEMPORAL_QUERY_FAILED' },
            '503': { description: 'WORKFLOW_WORKER_STARTING (transient; honour Retry-After)' },
          },
        },
      },
      '/api/v1/workflow-executions/{executionId}/cancel': {
        post: {
          operationId: 'cancelWorkflowExecutionById',
          summary: 'Request a cooperative cancel by execution id (CancelWorkflowExecution)',
          description:
            'Same as POST /workflows/{id}/executions/{executionId}/cancel, addressed by execution id alone. Cooperative: the Workflow’s code sees the cancellation and decides what to do (its run_automation() steps cancel their own Automations). 202 with the still-open row; the row turns CANCELLED once Temporal reports it. Not blocked by the kill switch.',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'executionId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '202': { description: 'Cancellation requested ({data: execution})' },
            '404': { description: 'NOT_FOUND' },
            '409': { description: 'EXECUTION_NOT_CANCELLABLE' },
            '502': { description: 'TEMPORAL_CANCEL_FAILED' },
          },
        },
      },
      '/api/v1/workflow-executions/{executionId}/terminate': {
        post: {
          operationId: 'terminateWorkflowExecution',
          summary: 'Forcibly end an execution (TerminateWorkflowExecution)',
          description:
            'Body { reason } (1–500 chars, required). Temporal ends the run immediately — none of its code runs again, unlike cancel. Works on durable Workflows and Automations. The row closes at once as CANCELLED with errorMessage "Terminated: <reason>". A terminated Workflow’s open run_automation() steps are cancelled too (best effort). Not blocked by the kill switch.',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'executionId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['reason'],
                  properties: { reason: { type: 'string', minLength: 1, maxLength: 500 } },
                },
              },
            },
          },
          responses: {
            '202': { description: 'Terminated ({data: execution}, now CANCELLED)' },
            '400': { description: 'VALIDATION_ERROR (missing reason)' },
            '404': { description: 'NOT_FOUND' },
            '409': {
              description:
                'EXECUTION_NOT_TERMINABLE (terminal, not started, or gone from Temporal)',
            },
            '502': { description: 'TEMPORAL_TERMINATE_FAILED' },
          },
        },
      },
      '/api/v1/workflows/{id}/executions/{executionId}/retry': {
        post: {
          operationId: 'retryWorkflowExecution',
          summary: 'Retry a terminal-failed execution as a new run (RetryWorkflowExecution)',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'executionId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '201': { description: 'New execution started ({data: execution})' },
            '409': {
              description:
                'EXECUTION_NOT_RETRYABLE (not FAILED / TIMED_OUT / CANCELLED, or the instance of an event-routed key — temporalWorkflowId wfl/…, whose retry would start a copy no event reaches), TENANT_MIGRATING (runs paused while the tenant’s automations move namespace), or TENANT_NAMESPACE_PROVISIONING (the tenant’s own namespace is still being created); honour Retry-After',
            },
            '503': {
              description:
                'TENANT_NAMESPACE_UNAVAILABLE: the tenant’s own namespace failed to provision; the platform retries it',
            },
          },
        },
      },
      // Re-declared here (after the OPERATIONAL_READ_PATHS spread) to add the
      // write beside the read: keep `get` from the read table.
      '/api/v1/pegii/orders/{orderId}': {
        ...OPERATIONAL_READ_PATHS['/api/v1/pegii/orders/{orderId}'],
        patch: {
          operationId: 'updatePegiiOrder',
          summary: 'Write allowlisted fields back onto a pegII order (WriteOrder, billable)',
          description:
            'Body: a native-shape fragment, the vocabulary GET ?shape=native returns, e.g. {"Survey": {"SerivceStatus": "In Progress", "APIShipmentStatus": "Loaded"}}. ' +
            "Writable paths (enforced by the pegII site): Survey.SerivceStatus (pegII's own spelling; sales.whse_remarks5, up to 80 chars) and Survey.APIShipmentStatus (sales.special2, up to 50 chars). " +
            'Values are strings, stored verbatim; omitted fields are unchanged. Any other path (including Survey.ShipmentStatus, which does not exist) is a 400 naming it, and nothing is written. ' +
            'Re-sending the values already on the order is a 200 with meta.applied: false, and is not billed. The order and its stored native snapshot change together, and the 200 returns the order exactly as GET ?shape=native does afterwards. ' +
            "No order-saved event is emitted. 503 PEGII_CAPABILITY_MISSING when the site's pegII API predates pegii.orders.write.v1.",
          tags: ['pegII'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'orderId', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  example: {
                    Survey: { SerivceStatus: 'In Progress', APIShipmentStatus: 'Loaded' },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: '{data: <native order after the write>, meta: {applied: boolean}}',
            },
            '400': {
              description:
                'VALIDATION_ERROR naming the path (not writable, not a string, too long) or EMPTY_PATCH; nothing written',
            },
            '403': { description: 'Missing WriteOrder' },
            '404': {
              description:
                'ORDER_NOT_FOUND, or ORDER_SNAPSHOT_MISSING (never saved by a current MoveManager desktop; nothing written)',
            },
            '503': { description: 'PEGII_CAPABILITY_MISSING / PEGII_SOURCE_UNAVAILABLE' },
          },
        },
      },
      '/api/v1/pegii/orders/{orderId}/memos': {
        post: {
          operationId: 'createPegiiOrderMemo',
          summary: 'Add a memo to a pegII order (WriteOrderMemo, billable)',
          description:
            'Body: { memoType, subject, text, nextAction?, nextDate?, personCode?, dedupKey? }. ' +
            'MoveManager shows it on the order\'s memo screen like one a user typed: subject is its "Re:" (up to 150, stored uppercased), text its "Notes:" (up to 1000), nextAction its "Next Action" (up to 100). ' +
            'It lands on the "Memos I need to acknowledge" list of personCode (a MoveManager employee code; default: the order\'s coordinator) from nextDate (YYYY-MM-DD; default: the site\'s today). ' +
            "memoType is the stored code 1-7; its label is the company's (GET /api/v1/pegii/memo-types). Who called is the calling service employee. " +
            "400 MEMO_TEXT_TRIGGERS_REJECTION when the site refuses text its memo trigger would treat as a rejection (text containing 'rejected'); reword it. " +
            'dedupKey (up to 190) makes it idempotent: the same key with the same request is 200 alreadyExists: true with the original memo, not billed; with a different request, 409 IDEMPOTENCY_KEY_REUSED. ' +
            "503 PEGII_CAPABILITY_MISSING when the site's pegII API predates pegii.memos.v1.",
          tags: ['pegII'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'orderId', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['memoType', 'subject', 'text'],
                  example: {
                    memoType: 4,
                    subject: 'Pulse reply',
                    text: 'Customer replied: the crew was great.',
                    dedupKey: 'pulse-memo-490317-4455',
                  },
                },
              },
            },
          },
          responses: {
            '201': {
              description:
                '{data: {id, orderId, memoType, subject, text, nextAction, nextDate, callDate, callTime, whoCalled, shipper, personCode, acknowledged, createdBy, alreadyExists: false}}',
            },
            '200': {
              description: '{data: {...memo, alreadyExists: true}} — a dedupKey replay, not billed',
            },
            '400': {
              description:
                "VALIDATION_ERROR, or the site's MEMO_TEXT_TRIGGERS_REJECTION / UNKNOWN_PERSON / INVALID_MEMO_TYPE / INVALID_SUBJECT / INVALID_TEXT / INVALID_NEXT_ACTION / INVALID_NEXT_DATE",
            },
            '403': { description: 'Missing WriteOrderMemo' },
            '404': { description: 'ORDER_NOT_FOUND' },
            '409': {
              description:
                "IDEMPOTENCY_KEY_REUSED (same dedupKey, different request) or IDEMPOTENT_MEMO_DELETED (the key's memo was deleted in MoveManager); nothing written",
            },
            '503': { description: 'PEGII_CAPABILITY_MISSING / PEGII_SOURCE_UNAVAILABLE' },
          },
        },
      },
      '/api/v1/driver-ratings': {
        get: {
          operationId: 'listDriverRatings',
          summary: 'List drivers with their Availability rating (ReadDriverRating)',
          description:
            'Every driver on the Availability screen (active, minus placeholder rows). driverId is the legacy v_longhaul_drivers id that PUT takes; rating is null when unset. SDK: list_driver_ratings.',
          tags: ['Driver ratings'],
          security: [{ ApiKeyAuth: [] }],
          responses: {
            '200': {
              description: '{data: [{driverId, driverName, agentCode, rating}], meta: {count}}',
            },
            '403': { description: 'Missing ReadDriverRating' },
            '422': { description: 'MSSQL_NOT_CONFIGURED: the tenant has no legacy database' },
            '503': { description: 'MSSQL_UNAVAILABLE: retry later' },
          },
        },
        put: {
          operationId: 'setDriverRatings',
          summary: 'Set driver ratings (WriteDriverRating, billable)',
          description:
            "Sets the Availability screen's rating for up to 200 drivers and changes nothing else a planner maintains. rating is 0-5 with at most 2 decimals; null clears it. Each driverId may appear once. " +
            'An id that is not an active driver is reported as unknown_driver and the other items still apply; an invalid body writes nothing. ' +
            'Idempotent: a current value is unchanged, so retrying is safe. Billed once per request that changed at least one rating. ' +
            'Last writer wins: a planner can edit the rating too, and a screen opened before this write sends its older rating back with its next edit. SDK: set_driver_ratings.',
          tags: ['Driver ratings'],
          security: [{ ApiKeyAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['ratings'],
                  additionalProperties: false,
                  properties: {
                    ratings: {
                      type: 'array',
                      minItems: 1,
                      maxItems: 200,
                      items: {
                        type: 'object',
                        required: ['driverId', 'rating'],
                        additionalProperties: false,
                        properties: {
                          driverId: { type: 'integer', minimum: 1, maximum: 2147483647 },
                          rating: { type: ['number', 'null'], minimum: 0, maximum: 5 },
                        },
                      },
                    },
                  },
                  example: { ratings: [{ driverId: 75, rating: 4.75 }] },
                },
              },
            },
          },
          responses: {
            '200': {
              description:
                '{data: {updated, unchanged, unknownDriver, results: [{driverId, status}]}}, results in request order; status is updated | unchanged | unknown_driver',
            },
            '400': { description: 'VALIDATION_ERROR; nothing written' },
            '403': { description: 'Missing WriteDriverRating' },
            '422': { description: 'MSSQL_NOT_CONFIGURED: the tenant has no legacy database' },
            '503': { description: 'MSSQL_UNAVAILABLE: safe to retry the same batch' },
          },
        },
      },
      // Re-declared here (after the OPERATIONAL_READ_PATHS spread) to add the
      // create beside the list: keep `get` from the read table.
      '/api/v1/pegii/tasks': {
        ...OPERATIONAL_READ_PATHS['/api/v1/pegii/tasks'],
        post: {
          operationId: 'createPegiiTask',
          summary: 'Create a task on an order (CreateTask, billable on both stores)',
          description:
            'Body: { orderId, taskType, title, dueDate?, description?, priority?, assigneeCode?, role?, dedupKey?, definition?, satisfiedWhen? }. ' +
            "satisfiedWhen (cloud only): a task predicate (getTaskFactCatalog, GET /api/v1/task-facts); the platform closes the task as done when it holds. It wins over the definition's; a definition's appliesWhen is copied too. " +
            'A definition whose appliesWhen is definitely false for the order: 409 TASK_NOT_APPLICABLE, nothing created (a dedupKey replay is answered first; unknown creates the task). ' +
            TASK_STORES_NOTE +
            'definition (a task definition key, cloud only): taskType, title, role, description, priority and dueDate default from its latest live version (dueDate = today UTC + dueInDays), and the task keeps definitionKey + definitionVersion; explicit fields override. ' +
            'Unknown or retired: 404 TASK_DEFINITION_NOT_FOUND; a definition whose role routes to legacy: 400 UNSUPPORTED_ON_LEGACY_STORE. With a definition, a dedupKey replay compares the request as sent, so it still matches after a new version of the definition (a retired definition, or one whose role now routes to legacy, refuses the retry like a new create). ' +
            'role (the owner) chooses the store: no role, or a role with no routing entry, is legacy, exactly as before; unknown role: 400 UNKNOWN_ROLE. ' +
            'On legacy, MoveManager shows it as a user-defined (USRDEF) task on the order: the coordinator sees, edits and completes it like their own; its grid text is the title uppercased and cut to 50; taskType must be a type the site registers: Pulse Follow-Up, plus Paperwork Submitted (created by the driver app) on a site advertising pegii.tasks.paperwork.v1, where completing a cloud-created task also fires pegii.task.completed. ' +
            'title up to 200; description (the task note) up to 1000; priority low | normal | high (default normal). ' +
            'dueDate YYYY-MM-DD: required on legacy (400 VALIDATION_ERROR without a role, 400 DUE_DATE_REQUIRED with a legacy-routed role), optional on cloud. ' +
            "assigneeCode: a MoveManager employee code, legacy only (default: the order's coordinator); on cloud 400 UNSUPPORTED_ON_CLOUD_STORE. " +
            "role operations goes to the move's dispatcher (sales.operations_id): on legacy as the assigneeCode (no dispatcher: 409 ASSIGNEE_UNRESOLVED; pass assigneeCode), " +
            'on cloud to their linked cloud user (none: created unassigned with assigneeUnresolved NO_DISPATCHER | DISPATCHER_NOT_LINKED). 503 DISPATCHER_UNAVAILABLE when the dispatcher could not be read. ' +
            'dedupKey (up to 190) makes it idempotent: the same key with the same request is 200 alreadyExists: true with the original task, not billed; with a different request, 409 IDEMPOTENCY_KEY_REUSED. ' +
            "503 PEGII_CAPABILITY_MISSING when the site's pegII API predates pegii.tasks.v1.",
          tags: ['pegII'],
          security: [{ ApiKeyAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['orderId'],
                  example: {
                    orderId: '490317',
                    taskType: 'Pulse Follow-Up',
                    title: 'Call back the shipper',
                    dueDate: '2026-10-20',
                    priority: 'high',
                    dedupKey: 'pulse-490317-2026-10-16',
                  },
                },
              },
            },
          },
          responses: {
            '201': { description: '{data: {...task, alreadyExists: false}}' },
            '200': {
              description: '{data: {...task, alreadyExists: true}} — a dedupKey replay, not billed',
            },
            '400': {
              description:
                "VALIDATION_ERROR, UNKNOWN_ROLE, DUE_DATE_REQUIRED, UNSUPPORTED_ON_CLOUD_STORE, UNSUPPORTED_ON_LEGACY_STORE, or the site's UNKNOWN_TASK_TYPE / INVALID_TITLE / INVALID_DUE_DATE / INVALID_PRIORITY / INVALID_DESCRIPTION / UNKNOWN_ASSIGNEE",
            },
            '403': { description: 'Missing CreateTask' },
            '404': { description: 'ORDER_NOT_FOUND, or TASK_DEFINITION_NOT_FOUND' },
            '409': {
              description:
                "IDEMPOTENCY_KEY_REUSED (same dedupKey, different request), IDEMPOTENT_TASK_DELETED (the key's task was deleted in MoveManager), ASSIGNEE_UNRESOLVED (legacy operations task, no dispatcher on the order), or TASK_NOT_APPLICABLE (the definition's appliesWhen is false for the order); nothing written",
            },
            '503': {
              description:
                'PEGII_CAPABILITY_MISSING / PEGII_SOURCE_UNAVAILABLE / DISPATCHER_UNAVAILABLE',
            },
          },
        },
      },
      '/api/v1/pegii/tasks/close': {
        post: {
          operationId: 'closePegiiTask',
          summary: 'Close a task by taskId, or by (orderId, taskType) (CloseTask, billable)',
          description:
            'Body: { taskId } or { orderId, taskType }, plus reason? (up to 1000). Exactly one form. ' +
            TASK_STORES_NOTE +
            'By taskId, the id names the store. A legacy close completes ANY task, as a coordinator would: completed, completion time and employee, the actual date if empty; ' +
            "the reason is appended to the task note as 'Closed by Pegasus: …'. By (orderId, taskType) the order's OPEN tasks of that type in BOTH stores decide: one is closed; two or more is 409 TASK_AMBIGUOUS with candidateIds (either store's ids) and nothing closed; " +
            'none open but some closed returns the newest (a cloud one first) with alreadyClosed: true. Idempotent: closing a closed task is 200 alreadyClosed: true, not billed. ' +
            "A refused close (404, 409) is not billed. 503 PEGII_CAPABILITY_MISSING when the site's pegII API predates pegii.tasks.v1.",
          tags: ['pegII'],
          security: [{ ApiKeyAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  example: { taskId: '1234567', reason: 'Customer replied' },
                },
              },
            },
          },
          responses: {
            '200': { description: '{data: {...task, alreadyClosed: boolean}}' },
            '400': {
              description:
                'VALIDATION_ERROR (neither or both forms, orderId not a pegII order number)',
            },
            '403': { description: 'Missing CloseTask' },
            '404': {
              description:
                'TASK_NOT_FOUND (no such task, or no task of that type on the order) or ORDER_NOT_FOUND',
            },
            '409': {
              description:
                'TASK_AMBIGUOUS {candidateIds[]}: two or more open tasks of that type; nothing closed',
            },
            '503': { description: 'PEGII_CAPABILITY_MISSING / PEGII_SOURCE_UNAVAILABLE' },
          },
        },
      },
      '/api/v1/pegii/task-definitions/{key}': {
        ...OPERATIONAL_READ_PATHS['/api/v1/pegii/task-definitions/{key}'],
        put: {
          operationId: 'putPegiiTaskDefinition',
          summary: 'Write a new version of a task definition (ManageTaskDefinitions, not billable)',
          description:
            'Body: {title, owningRole, description?, priority? (low|normal|high, default normal), dueInDays? (0-365, null = no due date)}. ' +
            'key: 1-64 lowercase letters, digits, - or _, starting with a letter or digit; it is also the taskType of the tasks it creates. ' +
            'Writes version + 1 (201, created: true) when the content differs from the latest live version, else answers that version unchanged (200, created: false). ' +
            'A PUT on a retired key revives it as a new live version. Open tasks keep the version they were created from. owningRole: operations or a Cedar role group. ' +
            'appliesWhen / satisfiedWhen (optional, null = none): task predicates over the task fact catalog (getTaskFactCatalog, GET /api/v1/task-facts), checked on write (400 UNKNOWN_TASK_FACT for an unknown fact, VALIDATION_ERROR for a bad shape, operator or value) and copied onto each task created from this version. A change only to a predicate is a new version; the same predicate with its keys reordered is not.',
          tags: ['pegII'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', required: ['title', 'owningRole'] },
                example: {
                  title: 'Confirm OA services',
                  owningRole: 'coordinator',
                  priority: 'high',
                  dueInDays: 2,
                },
              },
            },
          },
          responses: {
            '201': {
              description: `{data: {...${TASK_DEFINITION_SHAPE.slice(1, -1)}, created: true}}`,
            },
            '200': {
              description:
                '{data: {..., created: false}}: the content matched the latest live version',
            },
            '400': { description: 'VALIDATION_ERROR' },
            '403': { description: 'Missing ManageTaskDefinitions' },
          },
        },
      },
      '/api/v1/pegii/task-definitions/{key}/retire': {
        post: {
          operationId: 'retirePegiiTaskDefinition',
          summary: 'Retire every version of a task definition (ManageTaskDefinitions)',
          description:
            'A retired key cannot create new tasks (404 TASK_DEFINITION_NOT_FOUND on create); its open tasks are unaffected. Idempotent: alreadyRetired: true on a repeat. A later PUT revives it.',
          tags: ['pegII'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: '{data: {key, retired: true, alreadyRetired}}' },
            '403': { description: 'Missing ManageTaskDefinitions' },
            '404': { description: 'NOT_FOUND (no such key)' },
          },
        },
      },
      '/api/v1/pegii/tasks/{taskId}/block': {
        post: {
          operationId: 'blockPegiiTask',
          summary: 'Mark a cloud task Blocked, with a reason (BlockTask, not billable)',
          description:
            'Body: {reason} (1-500). Andon: the task stays status open, with blockedAt and blockReason set. The first block notifies the task assignee, else its owning role (operations: the operations roles), never the caller; ' +
            'a repeat keeps blockedAt, takes the new reason and notifies nobody (alreadyBlocked: true). Blocking does not wake a Workflow awaiting the task. ' +
            'A legacy (digits) id: 400 UNSUPPORTED_ON_LEGACY_STORE. A closed task: 409 TASK_CLOSED.',
          tags: ['pegII'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'taskId', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', required: ['reason'] },
                example: { reason: 'Customer unreachable since Monday' },
              },
            },
          },
          responses: {
            '200': { description: '{data: {...task, alreadyBlocked, notified}}' },
            '400': { description: 'VALIDATION_ERROR, or UNSUPPORTED_ON_LEGACY_STORE' },
            '403': { description: 'Missing BlockTask' },
            '404': { description: 'TASK_NOT_FOUND' },
            '409': { description: 'TASK_CLOSED' },
          },
        },
      },
      '/api/v1/pegii/tasks/{taskId}/unblock': {
        post: {
          operationId: 'unblockPegiiTask',
          summary: "Clear a cloud task's Blocked state (BlockTask, not billable)",
          description:
            'Clears blockedAt and blockReason. wasBlocked: false when it was not blocked. A legacy id: 400 UNSUPPORTED_ON_LEGACY_STORE. A closed task: 409 TASK_CLOSED.',
          tags: ['pegII'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'taskId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: '{data: {...task, wasBlocked}}' },
            '400': { description: 'UNSUPPORTED_ON_LEGACY_STORE' },
            '403': { description: 'Missing BlockTask' },
            '404': { description: 'TASK_NOT_FOUND' },
            '409': { description: 'TASK_CLOSED' },
          },
        },
      },
      '/api/v1/pegii/tasks/{taskId}/await': {
        post: {
          operationId: 'awaitPegiiTask',
          summary: 'A durable Workflow waits for a task to close (ReadTask, not billable)',
          description:
            "Called by the SDK's await_task (its built-in activity pegasus.await_task_register) — authors use await_task(task_id, timeout=…), not this route. " +
            "Body: { temporalWorkflowId } — the calling run's Temporal workflow id (activity.info().workflow_id). " +
            "The caller must be a durable Workflow's runtime key (403 AWAIT_CALLER_NOT_WORKFLOW otherwise, e.g. an Automation's), and the run an OPEN execution of that same Workflow in the caller's tenant (else 404 EXECUTION_NOT_OPEN). " +
            TASK_STORES_NOTE +
            "Answers the task's CURRENT state plus awaiting. A closed task answers awaiting: false at once (no wake-up is missed). An open one registers the wait and answers awaiting: true; " +
            'when it closes the platform signals the run with the reserved signal pegasus.task_closed (cloud: on close; legacy: polled every few minutes). Idempotent per (run, task): a repeat re-arms the same wait.',
          tags: ['pegII'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'taskId', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['temporalWorkflowId'],
                  properties: { temporalWorkflowId: { type: 'string', maxLength: 512 } },
                  additionalProperties: false,
                },
                example: { temporalWorkflowId: 'wfl/<tenant>/order_lifecycle/500123' },
              },
            },
          },
          responses: {
            '200': { description: '{data: {...task, awaiting: boolean}}' },
            '400': { description: 'VALIDATION_ERROR' },
            '403': { description: 'Missing ReadTask, or AWAIT_CALLER_NOT_WORKFLOW' },
            '404': {
              description:
                "TASK_NOT_FOUND, or EXECUTION_NOT_OPEN (unknown, closed, or not this Workflow's run)",
            },
            '409': {
              description:
                'LEGACY_STORE_NOT_CONFIGURED: a legacy (digits) task id, but the tenant has no MoveManager site. Permanent: await_task raises TaskAwaitRefused.',
            },
            '503': {
              description:
                'PEGII_CAPABILITY_MISSING (the site has no task API: permanent, refused by await_task) / PEGII_SOURCE_UNAVAILABLE (the site is down: transient, retried)',
            },
          },
        },
      },
      '/api/v1/event-types': {
        ...OPERATIONAL_READ_PATHS['/api/v1/event-types'],
        post: {
          operationId: 'createEventType',
          summary: 'Register a tenant custom event type (ManageEventTypes)',
          description:
            'Registers a custom event an Automation can emit (POST /event-types/{name}/emit) and an EVENT trigger can subscribe to. Body: {name, description?, payloadSchema? (JSON Schema emits are validated against), domainCondition?, enabled?}. The whole /event-types surface answers 404 NOT_FOUND "Custom events are not enabled" where the platform switch (CUSTOM_EVENTS_ENABLED) is off. SDK: PegasusClient.create_event_type; CLI: pegasus-workflows event-types create.',
          tags: ['Events'],
          security: [{ ApiKeyAuth: [] }],
          responses: {
            '201': { description: '{data: TenantEventType}' },
            '400': { description: 'VALIDATION_ERROR' },
            '404': { description: 'Custom events are not enabled' },
            '409': { description: 'Name already registered' },
          },
        },
      },
      '/api/v1/event-types/{name}/emit': {
        post: {
          operationId: 'emitEvent',
          summary: 'Emit an instance of a custom event (EmitTenantEvent)',
          description:
            'Body: {payload?}. The payload is validated against the type\'s payloadSchema and becomes the domain event\'s payload, so an EVENT trigger with mode=START and correlationPath "payload.<field>" starts (or signals) ONE durable Workflow per key. SDK: PegasusClient.emit_event (an Automation declares required_actions = ["EmitTenantEvent"]).',
          tags: ['Events'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '201': { description: '{data: {emitted, eventType, occurredAt}}' },
            '400': { description: "Payload fails the type's schema" },
            '404': { description: 'Unknown / disabled type, or custom events not enabled' },
          },
        },
      },
      '/api/v1/workflows/retire': {
        post: {
          operationId: 'retireWorkflow',
          summary: 'Retire a published automation, every version or one (UploadWorkflow)',
          description:
            'Body: { name, version? }. Soft retire: the rows stay for audit and their executions stay readable, but a retired row is no longer listed (unless ?includeRetired=true), fetched, run, forked, downloaded or triggered. Only the owning tenant can retire, so a platform (GLOBAL) workflow is retired by the platform tenant; another tenant gets 403. All-or-nothing, and refused 409 WORKFLOW_IN_USE while any matching row has an ENABLED trigger or a QUEUED/RUNNING execution from ANY tenant, naming them. Tenant forks are separate rows and keep running; their count is returned. Versions stay immutable: re-pushing a retired name@version still 409s. Idempotent: already-retired versions are reported in alreadyRetired.',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          responses: {
            '200': { description: '{data: {retired[], alreadyRetired[], forkCount}}' },
            '403': { description: 'A visible platform workflow the caller does not own' },
            '404': { description: 'Nothing by that name/version is visible' },
            '409': {
              description: 'WORKFLOW_IN_USE {enabledTriggers[], openExecutions[]}; nothing retired',
            },
          },
        },
      },
      '/api/v1/workflows/{id}/retire': {
        post: {
          operationId: 'retireWorkflowById',
          summary: 'Retire one published automation version by id (UploadWorkflow)',
          description: 'Same contract as retireWorkflow, scoped to the single row `id`.',
          tags: ['Workflows'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: '{data: {retired[], alreadyRetired[], forkCount}}' },
            '403': { description: 'A visible platform workflow the caller does not own' },
            '404': { description: 'Not visible' },
            '409': { description: 'WORKFLOW_IN_USE; nothing retired' },
          },
        },
      },
      '/api/v1/feedback-forms/{formKey}': {
        get: {
          operationId: 'getFeedbackForm',
          summary: 'Get the active feedback form for a key (ReadFeedbackForms)',
          tags: ['Feedback'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'formKey', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'The active form (full projection)' },
            '404': { description: 'No published form' },
          },
        },
        post: {
          operationId: 'publishFeedbackForm',
          summary: 'Publish a new immutable feedback form version (ManageFeedbackForms)',
          description:
            'Body: { title, definition: { questions: [...] }, messageTemplate? }. Every question takes id, type, label and required? and the keys its type adds: rating → min, max (default 1..5), display ("numeric" default | "faces" ≤ 7 points | "stars"; presentation only, the answer stays an integer), scaleLabels ({ "<point>": "caption" }); number → min, max; text → maxLength; select → options[]; boolean → none. Keys are strict: an unrecognized question key, or a top-level key other than `questions`, is a 400 naming it. A publish supersedes the prior published version for the key.',
          tags: ['Feedback'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'formKey', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '201': { description: 'The published form version (full projection)' },
            '400': { description: 'Invalid form key or definition' },
            '404': { description: 'Feedback is not enabled' },
          },
        },
      },
      '/api/v1/feedback-forms/{formKey}/validate': {
        post: {
          operationId: 'validateFeedbackForm',
          summary: 'Dry-run a feedback form definition, no write (ManageFeedbackForms)',
          description:
            'Same checks as publish (see publishFeedbackForm for the per-type key allowlist); `valid: false` lists every problem, including unrecognized keys.',
          tags: ['Feedback'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'formKey', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: '{data: { valid, errors }}' } },
        },
      },
      '/api/v1/feedback-forms/{formKey}/rollback/{version}': {
        post: {
          operationId: 'rollbackFeedbackForm',
          summary: 'Re-publish a prior feedback form version (ManageFeedbackForms)',
          tags: ['Feedback'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'formKey', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'version', in: 'path', required: true, schema: { type: 'integer' } },
          ],
          responses: {
            '201': { description: 'The re-published form version' },
            '404': { description: 'Version not found' },
          },
        },
      },
      '/api/v1/warehouse-layouts/schema': {
        get: {
          operationId: 'getWarehouseLayoutSchema',
          summary: 'The warehouse layout format as JSON Schema, with its limits (public)',
          description:
            'Generated from the validator publish uses, so it cannot drift from it. Rules a schema cannot express are checked at validate/publish: unique position names (case and outer spaces ignored), at most 5,000 rack positions and 20 levels per bay, and holds that name a real rack or position.',
          tags: ['Warehouse'],
          responses: { '200': { description: '{data: {schema, limits}}' } },
        },
      },
      '/api/v1/warehouse-layouts/preview': {
        post: {
          operationId: 'previewWarehouseLayout',
          summary:
            'Draw a warehouse layout as SVG, with its errors and warnings; no site call, no write (PublishWarehouseLayout). CLI: pegasus-workflows warehouse-layout preview',
          description:
            'Body: { layout }. Returns {data: {svg, positions, zones, errors, warnings}}. All layout text is escaped in the SVG.',
          tags: ['Warehouse'],
          security: [{ ApiKeyAuth: [] }],
          responses: {
            '200': { description: 'The preview' },
            '400': { description: 'INVALID_LAYOUT with errors[]' },
          },
        },
      },
      '/api/v1/warehouse-layouts/{key}/validate': {
        post: {
          operationId: 'validateWarehouseLayout',
          summary:
            'Check a layout and its match to MoveManager locations; no write (PublishWarehouseLayout)',
          description:
            'Body: { layout, company? }. layout is the warehouse layout file (formatVersion 1; GET /warehouse-layouts/schema has its JSON Schema); company is a Company code, the tenant default when omitted. A key keeps the company of its first version (409 COMPANY_MISMATCH otherwise). Keys are lowercase slugs; schema, preview and locations are reserved. Bodies over 512 KB are 413 LAYOUT_TOO_LARGE. Returns {data: {valid: true, company, report}}, or {data: {valid: false, errors, warnings}} for a layout with errors (no site call). report lists positions with no location, locations not on the map, and names matching more than one location.',
          tags: ['Warehouse'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'The report' },
            '404': { description: 'COMPANY_NOT_FOUND' },
            '502': { description: 'The site is unreachable' },
            '503': { description: 'The site is not configured or its build is too old' },
          },
        },
      },
      '/api/v1/warehouse-layouts/{key}': {
        get: {
          operationId: 'getWarehouseLayout',
          summary:
            'The live version of a warehouse map: the authored layout, its saved location links, positions, zones and drawing (ReadWarehouseMap)',
          tags: ['Warehouse'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'The live version' },
            '404': { description: 'No such key' },
          },
        },
        post: {
          operationId: 'publishWarehouseLayout',
          summary:
            'Publish a new version of a warehouse map; live at once (PublishWarehouseLayout). CLI: pegasus-workflows warehouse-layout publish',
          description:
            "Body: { layout, company? }. layout is the warehouse layout file (formatVersion 1; GET /warehouse-layouts/schema has its JSON Schema); company is a Company code, the tenant default when omitted. A key keeps the company of its first version (409 COMPANY_MISMATCH otherwise). Keys are lowercase slugs; schema, preview and locations are reserved. Bodies over 512 KB are 413 LAYOUT_TOO_LARGE. Positions are linked to the company's MoveManager locations by name, ignoring case and outer spaces; publish never creates or renames a location, and an unlinked position is drawn as not in MoveManager. If the site cannot be reached nothing is saved.",
          tags: ['Warehouse'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '201': { description: 'The published version with its report' },
            '400': { description: 'INVALID_LAYOUT with errors[]' },
            '404': { description: 'COMPANY_NOT_FOUND' },
            '409': { description: 'COMPANY_MISMATCH: the key belongs to another company' },
            '413': { description: 'LAYOUT_TOO_LARGE' },
            '502': { description: 'The site is unreachable; nothing saved' },
            '503': { description: 'The site is not configured or too old; nothing saved' },
          },
        },
      },
      '/api/v1/warehouse-layouts/{key}/rollback/{version}': {
        post: {
          operationId: 'rollbackWarehouseLayout',
          summary:
            'Re-publish an older version, with its saved location links; needs no site (PublishWarehouseLayout)',
          tags: ['Warehouse'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'key', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'version', in: 'path', required: true, schema: { type: 'integer' } },
          ],
          responses: {
            '201': { description: 'The new live version' },
            '404': { description: 'Version not found' },
          },
        },
      },
      '/api/v1/feedback-requests': {
        post: {
          operationId: 'createFeedbackRequest',
          summary: 'Mint a capability link to a published form (CreateFeedbackRequest)',
          description:
            'Body: { formKey, subject: { type, id }, ttlHours?, channel?, to? }. Returns { requestId, url, expiresAt }. Pass channel:"sms" + to to also send the rendered message via the tenant’s RingCentral connection (best-effort; the response always carries the url and a delivery status).',
          tags: ['Feedback'],
          security: [{ ApiKeyAuth: [] }],
          responses: {
            '201': { description: '{data: { requestId, url, expiresAt, delivery? }}' },
            '400': { description: 'Invalid body (e.g. bad E.164 when channel is sms)' },
            '404': { description: 'No published form for the key, or feedback not enabled' },
          },
        },
      },
      '/api/v1/portal/links': {
        put: {
          operationId: 'ensurePortalLink',
          summary: "Ensure an order's customer-portal link (ManagePortalLink)",
          description:
            'Idempotent per orderRef: one link per order. Body: { orderRef, contact: { name, email, phone? }, channel?: "email"|"sms" }. orderRef is 1-64 of [A-Za-z0-9._-]; phone is E.164; channel "sms" needs a phone. Returns the link with its url — the platform does NOT send the url; deliver it yourself. A repeat with the same contact returns the same url. A changed contact keeps the url but cancels codes already sent and ends live sessions. A revoked, locked or expired link gets a NEW url (reissued: true). The platform sends only the one-time code, to the contact on file.',
          tags: ['Customer portal'],
          security: [{ ApiKeyAuth: [] }],
          responses: {
            '201': { description: '{data: { ...link, url, created: true, reissued: false }}' },
            '200': { description: '{data: { ...link, url, created: false, reissued }}' },
            '400': { $ref: '#/components/responses/ValidationError' },
            '404': { description: 'Customer portal not enabled' },
          },
        },
      },
      '/api/v1/document-kinds': {
        get: {
          operationId: 'listDocumentKinds',
          summary: 'List the platform document kinds (public)',
          description:
            'Each kind: kind, title, description, generatable (false for kinds listed but not available yet, with unavailableReason). Also fieldKinds: the e-sign field kinds a template can declare. SDK: PegasusClient.document_kinds.',
          tags: ['Documents'],
          responses: {
            '200': {
              description:
                '{data: [{kind, title, description, generatable, unavailableReason?}], fieldKinds}',
            },
          },
        },
      },
      '/api/v1/document-kinds/{kind}': {
        get: {
          operationId: 'getDocumentKind',
          summary: "A document kind's data contract: JSON Schema and a sample (public)",
          description:
            'schema is the JSON Schema the generate route validates `data` against (null when the kind is not generatable yet); sample is a payload that validates and renders. SDK: PegasusClient.document_kind.',
          tags: ['Documents'],
          parameters: [{ name: 'kind', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': {
              description:
                '{data: {kind, title, description, generatable, schema, sample, fieldKinds}}',
            },
            '404': { description: 'Unknown kind' },
          },
        },
      },
      '/api/v1/generated-documents': {
        post: {
          operationId: 'generateDocument',
          summary: 'Generate and store a document from a platform template (GenerateDocument)',
          description:
            "Body: { kind, data, subjectRef?, requestKey? }. `data` must match the kind's schema (GET /document-kinds/{kind}). The PDF is rendered in a sandbox, stored immutably, hashed, and recorded; `document.generated` fires. requestKey (1-128 of [A-Za-z0-9._:-]) makes retries safe: the same key with the same data returns the stored document (200, created: false); with different data, 409 REQUEST_KEY_CONFLICT. Errors: 422 DATA_INVALID (issues[]), 422 KIND_NOT_AVAILABLE, 422 RENDER_FAILED (renderCode, diagnostics[]), 503 RENDERER_UNAVAILABLE (retry). SDK: PegasusClient.generate_document.",
          tags: ['Documents'],
          security: [{ ApiKeyAuth: [] }],
          responses: {
            '201': {
              description:
                '{data: { ...document, created: true }} - see GET /generated-documents/{id}',
            },
            '200': { description: '{data: { ...document, created: false }} - a requestKey replay' },
            '400': { $ref: '#/components/responses/ValidationError' },
            '404': { description: 'Document generation not enabled' },
            '409': { description: 'REQUEST_KEY_CONFLICT' },
            '422': { description: 'DATA_INVALID | KIND_NOT_AVAILABLE | RENDER_FAILED' },
            '503': { description: 'RENDERER_UNAVAILABLE' },
          },
        },
      },
      '/api/v1/portal/links/{orderRef}/revoke': {
        post: {
          operationId: 'revokePortalLink',
          summary: "Revoke an order's customer-portal link (ManagePortalLink)",
          description:
            'The url stops working at once, with live sessions ended. Ensuring the order again issues a new url.',
          tags: ['Customer portal'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'orderRef', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: '{data: link}' },
            '404': { description: 'No portal link for this order' },
          },
        },
      },
      '/api/v1/portal/links/{orderRef}/esign-tasks': {
        post: {
          operationId: 'createEsignTask',
          summary: "Ask the order's customer to sign a generated document (ManagePortalLink)",
          description:
            "Body: { documentId, title?, dueAt? }. Puts the GeneratedDocument in front of the customer as an `esign` task on the order's portal link; the workflow delivers the link itself. Idempotent per (link, document): a repeat returns the task (200). The customer signs only their pre-move fields; `document.signed` fires when they do. A bill of lading needs its valuation choice and at least 3 days before its load date (49 CFR 375.505(h)), checked again when the customer signs. `warnings` is always present: `SIGNER_NAME_MISMATCH` (`documentName`, `contactName`) when the shipper name printed on the document differs from the link's contact, ignoring case, spacing and punctuation. The task is still created; the signed copy's certificate shows both names. Errors: 404 (no link / document), 409 SUBJECT_MISMATCH (document generated for another order), 409 BOL_TOO_LATE (loadDate, daysBeforeLoad), 422 NOTHING_TO_SIGN | VALUATION_REQUIRED | LOAD_DATE_MISSING. Needs DOCUMENT_GENERATION_ENABLED. SDK: PegasusClient.create_esign_task.",
          tags: ['Customer portal'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'orderRef', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '201': {
              description:
                '{data: { id, kind: "esign", status, title, documentId, dueAt, createdAt, completedAt, orderRef, linkStatus, created: true, warnings: [{ code, message, documentName, contactName }] }}',
            },
            '200': { description: '{data: { ...task, created: false, warnings }} - already asked' },
            '400': { $ref: '#/components/responses/ValidationError' },
            '404': { description: 'No portal link for this order, or no such document' },
            '409': { description: 'SUBJECT_MISMATCH | BOL_TOO_LATE' },
            '422': { description: 'NOTHING_TO_SIGN | VALUATION_REQUIRED | LOAD_DATE_MISSING' },
          },
        },
      },
      '/api/public/v1/portal/{token}/tasks/{taskId}': {
        get: {
          operationId: 'portalEsignTask',
          summary: 'Public: one e-sign task — the document, the customer’s fields, consent state',
          description:
            'The document has a 5-minute URL to the hash-checked original and the fields the customer completes (their pre-move fields, with page boxes in points, top-left origin). `consent` is `{accepted: false, version, text}` until they accept the e-records disclosure. `tooLate` is true for a bill of lading inside its 3-day window.',
          tags: ['Customer portal'],
          parameters: [
            { name: 'token', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'taskId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'X-Portal-Session', in: 'header', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: '{data: { task, document, tooLate, consent, signed }}' },
            '401': { description: 'No or expired session' },
            '404': { description: 'Link inactive, or no such task on this link' },
          },
        },
      },
      '/api/public/v1/portal/{token}/tasks/{taskId}/viewed': {
        post: {
          operationId: 'portalEsignViewed',
          summary: 'Public: the viewer opened the document (audited; consent requires it)',
          tags: ['Customer portal'],
          parameters: [
            { name: 'token', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'taskId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'X-Portal-Session', in: 'header', required: true, schema: { type: 'string' } },
          ],
          responses: { '200': { description: '{data: { viewed: true }}' } },
        },
      },
      '/api/public/v1/portal/{token}/consent': {
        post: {
          operationId: 'portalEsignConsent',
          summary: 'Public: accept the e-records disclosure (15 USC 7001(c))',
          description:
            'Body: { version, documentId }. Refused (409 DOCUMENT_NOT_VIEWED) until that document was opened in the portal, and 409 DISCLOSURE_CHANGED when the version is not the current one. A contact change on the link requires consent again.',
          tags: ['Customer portal'],
          parameters: [
            { name: 'token', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'X-Portal-Session', in: 'header', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: '{data: { accepted: true, version, acceptedAt }}' },
            '409': { description: 'DOCUMENT_NOT_VIEWED | DISCLOSURE_CHANGED' },
          },
        },
      },
      '/api/public/v1/portal/{token}/tasks/{taskId}/sign': {
        post: {
          operationId: 'portalEsignSign',
          summary: 'Public: adopt a signature and sign',
          description:
            'Body: { adoption: {method: "typed", name} | {method: "drawn", aspect, strokes: [[[x,y],...],...] (0..1, at most 2000 points)}, values: { fieldId: true | "text" }, agree: true }. Signatures and the chosen choice option take true; initials and text take a string; dates are set by the server. Every required field and choice group must be answered. The signed copy is stamped, gets a completion certificate and is stored under Object Lock. Errors: 409 CONSENT_REQUIRED | ALREADY_SIGNED | SIGNING_IN_PROGRESS | BOL_TOO_LATE | TASK_CLOSED, 422 VALUES_INVALID (issues[]), 503 RENDERER_UNAVAILABLE (retry).',
          tags: ['Customer portal'],
          parameters: [
            { name: 'token', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'taskId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'X-Portal-Session', in: 'header', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: '{data: { signingRecordId, signedAt, signedSha256 }}' },
            '409': {
              description:
                'CONSENT_REQUIRED | ALREADY_SIGNED | SIGNING_IN_PROGRESS | BOL_TOO_LATE | TASK_CLOSED',
            },
            '422': { description: 'VALUES_INVALID' },
            '503': { description: 'RENDERER_UNAVAILABLE | SIGNING_UNAVAILABLE' },
          },
        },
      },
      '/api/public/v1/portal/{token}/tasks/{taskId}/signed': {
        get: {
          operationId: 'portalEsignSignedCopy',
          summary: 'Public: a 5-minute URL to the signed copy (download)',
          tags: ['Customer portal'],
          parameters: [
            { name: 'token', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'taskId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'X-Portal-Session', in: 'header', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: '{data: { url, signedSha256 }}' },
            '404': { description: 'NOT_SIGNED' },
          },
        },
      },
      '/api/public/v1/portal/{token}/otp': {
        post: {
          operationId: 'portalSendCode',
          summary: 'Public: send a one-time code to the contact on file',
          description:
            'No auth — the opaque link token in the path. The code goes to the email (or phone, for sms links) the link was ensured with; the page never supplies an address. Limits: 3 per link per hour, 10 per address per day.',
          tags: ['Customer portal'],
          parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: '{data: { sent, channel, destinationHint, expiresAt }}' },
            '404': { description: 'Link inactive (unknown, expired, revoked or locked)' },
            '429': { description: 'Too many codes requested' },
            '502': { description: 'The code could not be sent' },
          },
        },
      },
      '/api/public/v1/portal/{token}/verify': {
        post: {
          operationId: 'portalVerifyCode',
          summary: 'Public: trade the code for a session (X-Portal-Session)',
          description: 'Body: { code } (6 digits). Five wrong codes lock the link.',
          tags: ['Customer portal'],
          parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: '{data: { session, expiresAt }}' },
            '400': { description: 'CODE_INCORRECT (with attemptsLeft) or CODE_EXPIRED' },
            '404': { description: 'Link inactive' },
          },
        },
      },
      '/api/public/v1/portal/{token}/home': {
        get: {
          operationId: 'portalHome',
          summary: "Public: the customer's home — company, order reference, open tasks",
          tags: ['Customer portal'],
          parameters: [
            { name: 'token', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'X-Portal-Session', in: 'header', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: '{data: { company, order, customer, tasks[] }}' },
            '401': { description: 'No or expired session' },
            '404': { description: 'Link inactive' },
          },
        },
      },
      '/api/public/v1/feedback/{token}': {
        get: {
          operationId: 'getPublicFeedbackForm',
          summary: 'Public: the form definition to render for a capability token',
          description:
            'No auth — the opaque token in the path resolves the tenant + pinned form version. Leaks no subject PII: returns { status: pending|submitted|expired, title, definition }.',
          tags: ['Feedback'],
          parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: '{data: { status, title, definition }}' },
            '404': { description: 'Invalid/unknown token' },
          },
        },
        post: {
          operationId: 'submitPublicFeedback',
          summary: 'Public: submit a response for a capability token',
          description:
            'Body: { response: { [questionId]: value } } (or the bare response object). Validated against the pinned form; on success records the response (single-submit) and emits the built-in feedback.submitted domain event.',
          tags: ['Feedback'],
          parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '201': { description: '{data: { status: "submitted" }}' },
            '400': { description: 'Response failed validation' },
            '409': { description: 'Already submitted' },
            '410': { description: 'Link expired' },
          },
        },
      },
      '/api/v1/task-facts': {
        get: {
          operationId: 'getTaskFactCatalog',
          summary: 'The task fact catalog: what a task predicate may read (public)',
          description:
            "Every fact a task predicate may read, for a task definition's appliesWhen / satisfiedWhen (PUT /pegii/task-definitions/{key}) and createPegiiTask's satisfiedWhen. " +
            'A predicate is {path, op, value} | {all: [...]} | {any: [...]} (depth <= 4, <= 20 rules); the operators allowed depend on the fact type. A path outside the catalog, or a value of the wrong type, is 400 UNKNOWN_TASK_FACT / VALIDATION_ERROR on write. ' +
            'Three-valued: a fact whose source is unavailable (no MoveManager site, a failed read) or that has no value (no planned date yet) is unknown, and so is any rule over it; the platform acts only on a definite answer. ' +
            'Cloud tasks with a predicate are re-evaluated about every 15 minutes: satisfiedWhen true closes as done (reason "auto: satisfied"); otherwise appliesWhen false cancels (reason "auto: no longer applies"). ' +
            'SDK: PegasusClient.get_task_facts; CLI: pegasus-workflows task-definitions facts; MCP: pegasus://reference/task-facts.',
          tags: ['Workflows'],
          responses: {
            '200': {
              description:
                '{data: {facts: [{pattern, type: "bool"|"number"|"string"|"taskStatus", source: "order"|"cloud", description, values?, example}], operators: {<type>: [op]}, limits: {maxDepth, maxRules, maxInValues}, shape, semantics, evaluation}}',
            },
          },
        },
      },
      '/api/v1/event-catalog': {
        get: {
          operationId: 'listEventCatalog',
          summary: 'List every built-in event a trigger can subscribe to (public)',
          description:
            'The built-in events an EVENT trigger can name: Pegasus domain events (source "domain") and pegII integration events (source "integration"). Each entry has name, source, description, payloadSchema (JSON Schema for the run envelope\'s `payload`; closed for domain events, open for pegII events, whose contract the pegII catalog owns), and optional requires (a tenant setting that must be on) and notes (dedupe keys, purge rules). A run receives {domainEventId, eventType, occurredAt, payload}. Tenant custom events are not listed here; see GET /event-types. SDK: PegasusClient.list_event_catalog; CLI: pegasus-workflows events list; MCP: pegasus://reference/events.',
          tags: ['Workflows'],
          responses: {
            '200': {
              description: 'data: array of event catalog entries, sorted by name',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      data: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/EventCatalogEntry' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/v1/event-catalog/{name}': {
        get: {
          operationId: 'getEventCatalogEntry',
          summary: 'One built-in event: description and payload schema (public)',
          tags: ['Workflows'],
          parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': {
              description: 'The entry',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/EventCatalogEntry' } },
                  },
                },
              },
            },
            '404': { description: 'Unknown event type (NOT_FOUND)' },
          },
        },
      },
      '/api/v1/integrations/floors': {
        get: {
          operationId: 'listFloors',
          summary: 'List built-in integration floors (public)',
          description:
            'Each floor is a per-type, partner-neutral contract. Returns each floor id + its canonicalFields (legal mapping targets) + requiredCanonicalFields (the subset a mapping must produce) + factCatalog (legal rule facts) + factDocs (what each fact means, when documented) + inputFieldRoots (legal mapping source roots, when declared) + defaultAction + projection.',
          tags: ['Integrations'],
          responses: {
            '200': { description: 'data: array of floor detail objects (see /floors/{floorId})' },
          },
        },
      },
      '/api/v1/integrations/floors/{floorId}': {
        get: {
          operationId: 'getFloor',
          summary: 'A floor’s machine-readable contract (public)',
          description:
            'The contract an author writes a config AGAINST: `canonicalFields` are the only legal mapping targets, and `requiredCanonicalFields` is the subset a mapping must produce (the rest may be left out); `factCatalog` are the only legal rule facts; `factDocs` (when present) says what each fact MEANS — read it before choosing between similarly-named facts, since AND-ed count predicates are evaluated independently (a paired fact exists where two dates must belong to the same related record), and counts of related records use the `{op:"lte", value:0}` idiom for "at least one"; `inputFieldRoots` (when present) are the legal mapping SOURCE roots a `$from` may read — a bare entry opens a whole native root, a dotted entry opens only that curated sub-path, and the gate enforces them against every `$from`, composing reads inside `$each` with the array\'s own source path so element-scope reads are checked in order scope.',
          tags: ['Integrations'],
          parameters: [{ name: 'floorId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': {
              description: 'Floor detail',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      data: {
                        type: 'object',
                        properties: {
                          floor: { type: 'string' },
                          canonicalFields: { type: 'array', items: { type: 'string' } },
                          requiredCanonicalFields: {
                            type: 'array',
                            items: { type: 'string' },
                            description:
                              'The subset of canonicalFields a mapping MUST produce. The key must be present, though a nullable one may be null. Any canonicalField not listed here may be left out.',
                          },
                          factCatalog: {
                            type: 'object',
                            additionalProperties: { enum: ['string', 'number', 'boolean'] },
                          },
                          factDocs: {
                            type: 'object',
                            description:
                              'Fact name → one-line meaning. Present when the floor documents its facts; every key is a factCatalog fact.',
                            additionalProperties: { type: 'string' },
                          },
                          inputFieldRoots: { type: 'array', items: { type: 'string' } },
                          defaultAction: { type: 'string' },
                          projection: {
                            type: 'object',
                            properties: {
                              entityType: { type: 'string' },
                              localEntityType: {
                                type: 'string',
                                description:
                                  'The local entity kind a projection on this floor may be correlated to (put_projection local_entity_type). Absent ⇒ correlation is `unsupported`.',
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/integrations/{integrationId}/validate': {
        post: {
          operationId: 'validateIntegration',
          summary: 'Validate a native payload against an integration (API key)',
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'integrationId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['order'],
                  properties: {
                    order: {},
                    prior: {},
                    action: { enum: ['save', 'cancel', 'status-change'] },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: '{ valid, issues[], degraded }' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/integrations/{integrationId}/map-to-external': {
        post: {
          operationId: 'mapToExternal',
          summary: 'Map entity data → partner external body (API key)',
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'integrationId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data'],
                  properties: { data: {}, action: { enum: ['save', 'cancel', 'status-change'] } },
                },
              },
            },
          },
          responses: {
            '200': { description: '{ external, valid, issues[], degraded }' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/integrations/{integrationId}/map-from-external': {
        post: {
          operationId: 'mapFromExternal',
          summary: 'Normalize a native payload → canonical entity (API key)',
          description:
            'Inbound mirror of map-to-external. Returns { canonical, valid, issues[], degraded }; canonical is null only when unmappable. 404 (fails closed) on unknown integration / no floor.',
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'integrationId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', required: ['data'], properties: { data: {} } },
              },
            },
          },
          responses: {
            '200': { description: '{ canonical, valid, issues[], degraded }' },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/integrations/{integrationId}/fetch/{operation}': {
        post: {
          operationId: 'fetchExternal',
          summary: 'Run a published fetch descriptor — pull a source from config alone',
          description:
            'Executes the named operation from the integration\u2019s published `fetch` block (see /integrations/fetch-schema). The CALLER CANNOT name a path, method, header or credential \u2014 those come from the descriptor, which the publish gate already checked; supply only `params` for its {{param}} placeholders. {{config:KEY}} values are read from the tenant\u2019s CONFIG store (only the keys the descriptor references). Transport is identical to call-external \u2014 same AUTH_MODE handling, reserved-header rules, REQUEST_TIMEOUT_MS and 429/503 retry \u2014 and a fetch is always treated as a READ, so a POST descriptor still retries a 429. The response body is decoded per `decode` (use `jsonString` for a double-encoded body) and the records extracted per `recordsPath`, paging per `page.style` up to `page.maxPages` (default 20). Returns {records, recordCount, pages, attempts, status, truncated, source, asOf}; `truncated: true` means the page cap was hit, so the record set is incomplete. FRESHNESS: the result is served through a short-TTL read-through cache. `source` is "cached" or "fetched" and `asOf` is when the partner was actually called, so the payload always states its own provenance. How old is acceptable: `maxAge` (seconds) here beats the descriptor’s `maxAgeSeconds`, which beats the 60s default; `maxAge: 0` or `refresh: true` forces a partner call (and still refreshes the cache). `attempts` and `pages` describe THIS call and are 0 on a cache hit, so summing `attempts` still counts real partner requests; `status`, `truncated` and the records describe the data and come off the cached row. There is deliberately no single-flight — a concurrent duplicate is a wasted idempotent GET, and the TTL bounds it. A cache failure never fails a fetch: an unreadable cache is a miss, an unwritable one still returns the records, and an over-cap result is served uncached. Gated by CallExternal and metered like call-external. An unfillable {{param}} is a 400 and no call is made; an operation the floor no longer declares is a 409.',
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'integrationId', in: 'path', required: true, schema: { type: 'string' } },
            {
              name: 'operation',
              in: 'path',
              required: true,
              description: 'Capability name, e.g. `settlements`. Must be declared by the floor.',
              schema: { type: 'string' },
            },
          ],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    params: {
                      type: 'object',
                      description:
                        'Values for the descriptor\u2019s {{param}} placeholders. A path param may not contain "/", "?" or "#".',
                      additionalProperties: {
                        oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }],
                      },
                    },
                    group: { type: 'string', default: 'global' },
                    maxAge: {
                      type: 'integer',
                      minimum: 0,
                      maximum: 86400,
                      description:
                        'Oldest cached result this caller accepts, in seconds. Overrides the descriptor\u2019s maxAgeSeconds, which overrides the 60s default. 0 forces a partner call.',
                    },
                    refresh: {
                      type: 'boolean',
                      default: false,
                      description:
                        'Call the partner regardless of what is cached, and write the result through.',
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description:
                'Records, with provenance: source ("cached" | "fetched") and asOf (when the partner was called)',
            },
            '400': { description: 'Unfillable template, malformed descriptor, or bad recordsPath' },
            '403': { description: 'Cedar denied (no CallExternal)' },
            '404': {
              description:
                'Unknown integration, no fetch block, unknown operation, or unset config/secret',
            },
            '409': { description: 'The operation is no longer a capability of the floor' },
            '502': { description: 'Partner error or call could not be completed' },
            '504': { description: 'Partner did not respond within the timeout' },
          },
        },
      },
      '/api/v1/integrations/{integrationId}/call-external': {
        post: {
          operationId: 'callExternal',
          summary: 'Call a partner API server-side with the integration’s configured auth',
          description:
            'Performs an authenticated outbound HTTP call against the integration’s BASE_URL so credentials never enter workflow code. Auth comes from CONFIG AUTH_MODE: `oauth2_client_credentials` (default; mints + caches a token, re-mints once on 401), `bearer` (SECRET API_KEY as a bearer), `apikey` (SECRET API_KEY sent as the header named by CONFIG API_KEY_HEADER, default `Ocp-Apim-Subscription-Key` — the Azure API Management convention), or `none`. Extra headers come from `headers` (literal, non-secret) and `secretHeaders` (header name → SECRET key name, resolved server-side); Authorization/Host/Content-Length/Content-Type are reserved and rejected, as are non-token header names and CR/LF-bearing values. 429/503 are retried with `Retry-After` honored (capped at 10s) up to CONFIG MAX_RETRIES (default 2) — but ONLY for idempotent requests (GET/HEAD/OPTIONS, or an explicit `mutating: false`). CONFIG REQUEST_TIMEOUT_MS (default 30000, clamped to [1000, 60000]) bounds each attempt.',
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'integrationId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['method', 'path'],
                  properties: {
                    method: { enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
                    path: { type: 'string', description: 'appended to BASE_URL' },
                    query: { type: 'object', additionalProperties: true },
                    body: { description: 'JSON request body (mutations)' },
                    mutating: {
                      type: 'boolean',
                      description:
                        'Force read (false) / mutation (true) classification. Also gates retry: only non-mutating requests are retried.',
                    },
                    responseToBlob: {
                      type: 'boolean',
                      description:
                        'Land the response body into a blob instead of returning inline.',
                    },
                    headers: {
                      type: 'object',
                      additionalProperties: { type: 'string' },
                      description: 'Literal, NON-SECRET request headers (e.g. On-Behalf-Of).',
                    },
                    secretHeaders: {
                      type: 'object',
                      additionalProperties: { type: 'string' },
                      description:
                        'Header name → SECRET key name; the platform resolves the value from the encrypted store.',
                    },
                    group: { type: 'string', default: 'global' },
                    baseUrlConfig: { type: 'string', default: 'BASE_URL' },
                    authModeConfig: { type: 'string', default: 'AUTH_MODE' },
                    tokenUrlConfig: { type: 'string', default: 'TOKEN_URL' },
                    clientIdSecret: { type: 'string', default: 'CLIENT_ID' },
                    clientSecretSecret: { type: 'string', default: 'CLIENT_SECRET' },
                    bearerSecret: { type: 'string', default: 'API_KEY' },
                    apiKeyHeaderConfig: { type: 'string', default: 'API_KEY_HEADER' },
                    timeoutConfig: { type: 'string', default: 'REQUEST_TIMEOUT_MS' },
                    maxRetriesConfig: { type: 'string', default: 'MAX_RETRIES' },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description:
                '{ status, ok, response | blobId+size, headers (all partner response headers, lowercase, minus set-cookie), attempts, dryRun }',
            },
            '400': { description: 'Bad body, disallowed URL, or a rejected custom header' },
            '404': { $ref: '#/components/responses/NotFound' },
            '502': { description: 'Token mint or outbound call could not be completed' },
            '504': { description: 'Partner did not respond within the timeout' },
          },
        },
      },
      '/api/v1/integrations/{integrationId}/deliver-to-external': {
        post: {
          operationId: 'deliverToExternal',
          summary: 'POST a mapped partner body server-side (API key)',
          description:
            'The single fixed JSON POST counterpart to call-external. Reads the delivery URL from CONFIG (default SEND_URL) and a bearer key from SECRET (default SEND_API_KEY). Extra headers: `headers` (literal, non-secret), `secretHeaders` (header name → SECRET key name, resolved server-side — the safe home for a credential), and the legacy `headersConfig` (a CONFIG row holding a JSON object; NON-SECRET ONLY, since CONFIG values are stored in plaintext). Always a mutation, so it is never auto-retried; CONFIG REQUEST_TIMEOUT_MS still bounds it.',
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'integrationId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['external'],
                  properties: {
                    external: { description: 'The mapped partner payload to POST.' },
                    urlConfig: { type: 'string', default: 'SEND_URL' },
                    apiKeySecret: { type: 'string', default: 'SEND_API_KEY' },
                    headersConfig: {
                      type: 'string',
                      description: 'CONFIG key holding extra headers as JSON. Non-secret only.',
                    },
                    headers: { type: 'object', additionalProperties: { type: 'string' } },
                    secretHeaders: { type: 'object', additionalProperties: { type: 'string' } },
                    timeoutConfig: { type: 'string', default: 'REQUEST_TIMEOUT_MS' },
                    group: { type: 'string', default: 'global' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: '{ delivered, status, response, headers, dryRun }' },
            '400': { description: 'Bad body, disallowed URL, or a rejected custom header' },
            '404': { $ref: '#/components/responses/NotFound' },
            '502': { description: 'The outbound POST could not be completed' },
            '504': { description: 'Partner did not respond within the timeout' },
          },
        },
      },
      '/api/v1/integrations/{integrationId}/config': {
        get: {
          operationId: 'getIntegrationConfig',
          summary: 'Fetch the published config overlay (API key)',
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'integrationId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': {
              description:
                '{ mapping, rules, corpus, floor, displayName, externalShape, externalMapping, inbound }',
            },
            '404': { $ref: '#/components/responses/NotFound' },
          },
        },
        post: {
          operationId: 'publishIntegrationConfig',
          summary: 'Validate (dry-run) or publish a config overlay (API key, platform tenant)',
          description:
            'The full authoring surface. `floor` is required for a new id with no built-in overlay. `inbound` is the ingress ack/validation block (see /integrations/inbound-schema); `fetch` is its PULL counterpart (see /integrations/fetch-schema). Gated by PublishIntegrationConfig.',
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'integrationId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['mapping', 'rules', 'corpus'],
                  properties: {
                    mapping: {
                      description: 'output-shaped mapping DSL (see /integrations/mapping-schema)',
                    },
                    rules: {
                      type: 'array',
                      description: 'rule set; ops eq/ne/gt/gte/lt/lte/in/nin',
                    },
                    corpus: {
                      type: 'array',
                      description: 'gate cases: { input: { order }, expected }',
                    },
                    floor: { type: 'string' },
                    displayName: { type: 'string' },
                    externalShape: { type: 'object' },
                    externalMapping: {},
                    inbound: { type: 'object', description: 'see /integrations/inbound-schema' },
                    fetch: {
                      type: 'object',
                      description:
                        'declarative pull descriptor, capability name → operation; see /integrations/fetch-schema. Gate-checked at publish: operation names must be capabilities the floor declares, reserved headers are refused, and {{secret:…}} is refused outright.',
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'gate report { ok, problems[], corpus }' },
            '400': { $ref: '#/components/responses/ValidationError' },
          },
        },
        delete: {
          operationId: 'deleteIntegrationConfig',
          summary: 'Delete the caller’s published config for an integration (API key)',
          description:
            'Hard-deletes the caller’s ENTIRE version lineage for this integration — the platform tenant’s GLOBAL config, or any other tenant’s own overlay (after which it re-inherits GLOBAL). Irreversible: no version survives in /config/versions. An id that also has a built-in code overlay keeps resolving to that baseline; a config-only id disappears entirely. Deleting a GLOBAL that other tenants still overlay returns 409 unless `force=true` (which never touches their rows). Gated by PublishIntegrationConfig.',
          tags: ['Integrations'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'integrationId', in: 'path', required: true, schema: { type: 'string' } },
            {
              name: 'force',
              in: 'query',
              required: false,
              schema: { type: 'boolean' },
              description:
                'Delete a GLOBAL config even though other tenants still have their own overlay for the id.',
            },
          ],
          responses: {
            '200': { description: '{ data: { integrationId, visibility, deleted } }' },
            '404': { $ref: '#/components/responses/NotFound' },
            '409': {
              description:
                'DEPENDENTS_EXIST — other tenants still overlay this id; retry with force=true',
            },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        ApiKeyAuth: {
          type: 'http',
          scheme: 'bearer',
          description:
            'A Pegasus vendor API key (vnd_…) in `Authorization: Bearer <key>`. The key’s service account holds the required Cedar action (sdk_admin covers everything the SDK publishes; workflow_developer and integration_publisher are narrower).',
        },
      },
      parameters: {
        IdPath: {
          name: 'id',
          in: 'path',
          required: true,
          schema: { type: 'string' },
          description: 'Resource identifier (UUID)',
        },
      },
      schemas: {
        EventCatalogEntry: {
          type: 'object',
          required: ['name', 'source', 'description', 'payloadSchema'],
          properties: {
            name: { type: 'string', example: 'shipment.actual_weight_entered' },
            source: {
              type: 'string',
              enum: ['domain', 'integration'],
              description: 'domain = emitted by Pegasus; integration = arrives from on-prem pegII.',
            },
            description: { type: 'string', description: 'When it fires, and when it does not.' },
            payloadSchema: {
              type: 'object',
              description:
                "JSON Schema for the envelope's payload, in the subset custom event types use (type, properties, required, additionalProperties, items, enum, min/max…).",
            },
            requires: {
              type: 'string',
              description: 'A tenant setting that must be on before the event can fire.',
            },
            notes: { type: 'array', items: { type: 'string' } },
          },
        },
        ChatMessage: {
          type: 'object',
          required: [
            'id',
            'clientMessageId',
            'body',
            'bodyIsPlaceholder',
            'attachments',
            'author',
            'mentionedUserIds',
            'createdAt',
            'deletedAt',
          ],
          properties: {
            id: { type: 'string' },
            clientMessageId: { type: 'string' },
            body: { type: ['string', 'null'], description: 'null once deleted' },
            bodyIsPlaceholder: {
              type: 'boolean',
              description:
                'True when only files were sent: `body` is then a stand-in such as "Photo". Hide it if you show the files.',
            },
            attachments: {
              type: 'array',
              description: 'Files sent with the message; empty once deleted',
              items: {
                type: 'object',
                required: ['id', 'filename', 'mimeType', 'sizeBytes', 'kind'],
                properties: {
                  id: { type: 'string', description: 'For /chat/attachments/{attachmentId}/url' },
                  filename: { type: 'string' },
                  mimeType: { type: 'string' },
                  sizeBytes: { type: 'integer' },
                  kind: { type: 'string', enum: ['image', 'file'] },
                },
              },
            },
            author: {
              type: 'object',
              properties: { id: { type: 'string' }, name: { type: 'string' } },
            },
            mentionedUserIds: { type: 'array', items: { type: 'string' } },
            createdAt: { type: 'string', format: 'date-time' },
            deletedAt: { type: ['string', 'null'], format: 'date-time' },
          },
        },
        LaborCrew: {
          type: 'object',
          description:
            'A crew as the caller sees it — from their own list, their company list, or both. name/email/serviceAreas/packers are shared by every driver who added the number; nickname and myRating are the caller’s own (null unless inMyList); the rating comment is never shown to anyone else, while the stars count toward the averages. companyAverageRating and averageRating give the average stars and the number of reviews, never who rated; each is null until someone has rated.',
          required: ['phone', 'name', 'displayName', 'serviceAreas', 'packerCount'],
          properties: {
            phone: { type: 'string', description: 'E.164 — the crew’s identity' },
            phoneDisplay: { type: 'string' },
            name: { type: 'string' },
            nickname: { type: ['string', 'null'] },
            companyNickname: { type: ['string', 'null'], description: 'The company display name' },
            displayName: { type: 'string', description: 'nickname ?? companyNickname ?? name' },
            email: { type: ['string', 'null'] },
            serviceAreas: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  city: { type: 'string' },
                  region: { type: 'string' },
                  country: { type: 'string', enum: ['US', 'CA'] },
                  geocoded: { type: 'boolean' },
                },
              },
            },
            packerCount: { type: 'integer' },
            myRating: {
              type: ['object', 'null'],
              properties: {
                stars: { type: 'integer', minimum: 1, maximum: 5 },
                comment: { type: ['string', 'null'] },
                updatedAt: { type: 'string', format: 'date-time' },
              },
            },
            companyAverageRating: {
              type: ['object', 'null'],
              description: 'Across raters at the caller’s company',
              properties: { average: { type: 'number' }, count: { type: 'integer' } },
            },
            averageRating: {
              type: ['object', 'null'],
              description: 'Across raters at every company, the caller’s included',
              properties: { average: { type: 'number' }, count: { type: 'integer' } },
            },
            addedAt: { type: 'string', format: 'date-time' },
            inMyList: { type: 'boolean' },
            inCompanyList: { type: 'boolean' },
            canRemoveFromCompany: {
              type: 'boolean',
              description: 'On the company list and the caller holds an Operations role',
            },
            distanceMiles: {
              type: ['number', 'null'],
              description: 'Only on a location search',
            },
          },
        },
        LaborCrewDetail: {
          allOf: [
            { $ref: '#/components/schemas/LaborCrew' },
            {
              type: 'object',
              properties: {
                packers: { type: 'array', items: { $ref: '#/components/schemas/LaborPacker' } },
              },
            },
          ],
        },
        LaborPacker: {
          type: 'object',
          required: ['id', 'firstName', 'lastName'],
          properties: {
            id: { type: 'string' },
            firstName: { type: 'string' },
            lastName: { type: 'string' },
            email: { type: ['string', 'null'] },
            cidNumber: { type: ['string', 'null'] },
            cidIssuedOn: { type: ['string', 'null'], format: 'date' },
            phone: { type: ['string', 'null'] },
            phoneDisplay: { type: ['string', 'null'] },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        LaborCrewMember: {
          type: 'object',
          description: "A packer on the caller's own My Crew.",
          required: ['id', 'firstName', 'lastName', 'everyJob'],
          properties: {
            id: { type: 'string' },
            firstName: { type: 'string' },
            lastName: { type: 'string' },
            email: { type: ['string', 'null'] },
            cidNumber: { type: ['string', 'null'] },
            cidIssuedOn: { type: ['string', 'null'], format: 'date' },
            phone: { type: ['string', 'null'] },
            phoneDisplay: { type: ['string', 'null'] },
            everyJob: {
              type: 'boolean',
              description: 'Added to my labor activities whenever one of my trips is accepted',
            },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        LaborActivity: {
          type: 'object',
          description: 'A legacy longhaul activity with the crews and packers that worked it.',
          required: ['id', 'orderNum', 'editable', 'crews'],
          properties: {
            id: { type: 'integer' },
            orderNum: { type: 'integer' },
            typeCode: { type: ['string', 'null'] },
            typeName: { type: ['string', 'null'] },
            typeAbbreviation: { type: ['string', 'null'] },
            plannedStart: { type: ['string', 'null'], format: 'date' },
            estimatedDate: { type: ['string', 'null'], format: 'date' },
            actualDate: { type: ['string', 'null'], format: 'date' },
            editable: {
              type: 'boolean',
              description: "True when the caller is the activity's driver",
            },
            myCrew: {
              type: 'array',
              items: {
                type: 'object',
                required: ['id', 'firstName', 'lastName', 'everyJob', 'mine', 'selected'],
                properties: {
                  id: { type: 'string' },
                  firstName: { type: 'string' },
                  lastName: { type: 'string' },
                  phoneDisplay: { type: ['string', 'null'] },
                  everyJob: { type: 'boolean' },
                  mine: {
                    type: 'boolean',
                    description: "In the caller's My Crew now — only these may be newly ticked",
                  },
                  selected: { type: 'boolean', description: 'Worked this activity' },
                },
              },
            },
            crews: {
              type: 'array',
              items: {
                type: 'object',
                required: ['phone', 'name', 'displayName', 'inMyBook', 'packers'],
                properties: {
                  phone: { type: 'string' },
                  phoneDisplay: { type: 'string' },
                  name: { type: 'string' },
                  nickname: { type: ['string', 'null'], description: "The caller's private name" },
                  displayName: { type: 'string' },
                  inMyBook: { type: 'boolean' },
                  inCompanyList: { type: 'boolean' },
                  packers: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['id', 'firstName', 'lastName', 'selected'],
                      properties: {
                        id: { type: 'string' },
                        firstName: { type: 'string' },
                        lastName: { type: 'string' },
                        phoneDisplay: { type: ['string', 'null'] },
                        selected: { type: 'boolean' },
                        removed: {
                          type: 'boolean',
                          description:
                            'Removed from the crew since — listed only where they worked it, always selected, and kept by a PUT that omits them',
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        ReportingDataset: {
          type: 'object',
          description:
            'A dataset contract. `id` is a permanent public identifier and `version` bumps on ' +
            'any breaking column change — a stored dashboard records both so it can detect drift.',
          required: ['id', 'version', 'title', 'source', 'permission', 'columns'],
          properties: {
            id: { type: 'string', example: 'moves-by-status' },
            version: { type: 'integer' },
            title: { type: 'string' },
            description: { type: 'string' },
            source: {
              type: 'string',
              enum: ['postgres', 'legacy-mssql'],
              description:
                'Where the data physically lives. `legacy-mssql` datasets are unavailable for a ' +
                'tenant with no on-prem database configured and will return MSSQL_NOT_CONFIGURED ' +
                'in their result slot.',
            },
            permission: {
              type: 'string',
              description: 'The pre-existing permission the caller must also hold.',
              example: 'move:list',
            },
            columns: {
              type: 'array',
              items: {
                type: 'object',
                required: ['key', 'label', 'type'],
                properties: {
                  key: { type: 'string' },
                  label: { type: 'string' },
                  type: {
                    type: 'string',
                    enum: ['string', 'number', 'currency', 'date', 'boolean'],
                  },
                },
              },
            },
            paramsSchema: {
              type: 'object',
              description: 'JSON Schema for this dataset’s params.',
              additionalProperties: true,
            },
          },
        },
        DashboardDocument: {
          type: 'object',
          description:
            'The portable dashboard document. schemaVersion 1 (span-based, phase 1) is ' +
            'accepted and upgraded server-side to 2 (grid layout); both are stored as 2.',
          required: ['schemaVersion', 'widgets'],
          properties: {
            schemaVersion: { type: 'integer', enum: [1, 2] },
            widgets: {
              type: 'array',
              minItems: 1,
              maxItems: 12,
              description: 'Capped at 12 to match the query endpoint’s batch limit.',
              items: {
                type: 'object',
                required: ['datasetId', 'datasetVersion', 'widget', 'title'],
                properties: {
                  datasetId: { type: 'string' },
                  datasetVersion: {
                    type: 'integer',
                    description:
                      'The dataset version this widget was authored against. A mismatch ' +
                      'against the live registry is reported as a drift warning, never an error.',
                  },
                  params: { type: 'object', additionalProperties: true },
                  widget: { type: 'string', enum: ['scalar', 'bar', 'line', 'table'] },
                  title: { type: 'string' },
                  span: {
                    type: 'integer',
                    enum: [1, 2, 3, 4],
                    description: 'v1 geometry, retained for rollback safety.',
                  },
                  layout: {
                    type: 'object',
                    description: 'v2 grid geometry on a 12-column grid.',
                    required: ['x', 'y', 'w', 'h'],
                    properties: {
                      x: { type: 'integer' },
                      y: { type: 'integer' },
                      w: { type: 'integer' },
                      h: { type: 'integer' },
                    },
                  },
                },
              },
            },
          },
        },
        Dashboard: {
          type: 'object',
          required: ['slug', 'version', 'title', 'visibility', 'definition', 'owned'],
          properties: {
            slug: { type: 'string' },
            version: { type: 'integer' },
            title: { type: 'string' },
            description: { type: 'string', nullable: true },
            visibility: { type: 'string', enum: ['GLOBAL', 'TENANT'] },
            definition: { $ref: '#/components/schemas/DashboardDocument' },
            updatedAt: { type: 'string', format: 'date-time' },
            owned: {
              type: 'boolean',
              description: 'Belongs to the calling tenant, rather than being a GLOBAL one.',
            },
            forkable: {
              type: 'boolean',
              description: 'A GLOBAL dashboard this tenant has not forked yet.',
            },
            forkedFrom: {
              type: 'object',
              nullable: true,
              properties: {
                definitionId: { type: 'string' },
                version: { type: 'integer', nullable: true },
              },
            },
            warnings: {
              type: 'array',
              description: 'Dataset-version drift detected at publish. Informational.',
              items: {
                type: 'object',
                properties: {
                  datasetId: { type: 'string' },
                  authoredAgainst: { type: 'integer' },
                  current: { type: 'integer' },
                },
              },
            },
          },
        },
        UserPreferences: {
          type: 'object',
          properties: {
            reporting: {
              type: 'object',
              properties: {
                defaultDashboardSlug: {
                  type: 'string',
                  nullable: true,
                  description:
                    'A SLUG, never a dashboard id: an id would pin the user to one immutable ' +
                    'version. Null clears the default.',
                },
              },
            },
          },
        },
        ReportingResult: {
          type: 'object',
          description: 'One result slot. Carries either `rows` or `error`, never both.',
          required: ['datasetId'],
          properties: {
            datasetId: { type: 'string' },
            rows: {
              type: 'array',
              items: { type: 'object', additionalProperties: true },
            },
            error: {
              type: 'object',
              required: ['message', 'code'],
              properties: {
                message: { type: 'string' },
                code: {
                  type: 'string',
                  enum: ['DATASET_ERROR', 'MSSQL_NOT_CONFIGURED'],
                },
              },
            },
          },
        },
        Customer: {
          type: 'object',
          required: ['id', 'tenantId', 'firstName', 'lastName', 'email'],
          properties: {
            id: { type: 'string' },
            tenantId: { type: 'string' },
            firstName: { type: 'string' },
            lastName: { type: 'string' },
            email: { type: 'string', format: 'email' },
            phone: { type: 'string' },
            accountId: { type: 'string' },
            leadSourceId: { type: 'string' },
          },
        },
        Contact: {
          type: 'object',
          required: ['id', 'customerId', 'firstName', 'lastName', 'email', 'isPrimary'],
          properties: {
            id: { type: 'string' },
            customerId: { type: 'string' },
            firstName: { type: 'string' },
            lastName: { type: 'string' },
            email: { type: 'string', format: 'email' },
            phone: { type: 'string' },
            isPrimary: { type: 'boolean' },
          },
        },
        CreateCustomerBody: {
          type: 'object',
          required: ['userId', 'firstName', 'lastName', 'email', 'primaryContact'],
          properties: {
            userId: { type: 'string', minLength: 1 },
            firstName: { type: 'string', minLength: 1 },
            lastName: { type: 'string', minLength: 1 },
            email: { type: 'string', format: 'email' },
            phone: { type: 'string', minLength: 1 },
            accountId: { type: 'string', minLength: 1 },
            leadSourceId: { type: 'string', minLength: 1 },
            primaryContact: { $ref: '#/components/schemas/ContactBody' },
          },
        },
        UpdateCustomerBody: {
          type: 'object',
          properties: {
            firstName: { type: 'string', minLength: 1 },
            lastName: { type: 'string', minLength: 1 },
            email: { type: 'string', format: 'email' },
            phone: { type: 'string', minLength: 1 },
          },
        },
        ContactBody: {
          type: 'object',
          required: ['firstName', 'lastName', 'email'],
          properties: {
            firstName: { type: 'string', minLength: 1 },
            lastName: { type: 'string', minLength: 1 },
            email: { type: 'string', format: 'email' },
            phone: { type: 'string', minLength: 1 },
            isPrimary: { type: 'boolean' },
          },
        },
        CreateUploadBody: {
          type: 'object',
          required: ['entityType', 'entityId', 'documentType', 'filename', 'mimeType', 'sizeBytes'],
          properties: {
            entityType: { type: 'string', enum: ['customer', 'quote', 'move', 'invoice'] },
            entityId: { type: 'string', minLength: 1 },
            documentType: { type: 'string', minLength: 1 },
            filename: { type: 'string', minLength: 1 },
            mimeType: {
              type: 'string',
              description:
                'Allowed prefixes: image/* (including image/heic, image/heif), application/pdf, application/msword, application/vnd.openxmlformats-officedocument.*, text/*',
            },
            sizeBytes: { type: 'integer', minimum: 1, maximum: 52428800 },
            category: { type: 'string', minLength: 1 },
          },
        },
        Document: {
          type: 'object',
          required: [
            'id',
            'entityType',
            'entityId',
            'documentType',
            'filename',
            'mimeType',
            'sizeBytes',
            'status',
            'uploadedBy',
            'createdAt',
            'updatedAt',
          ],
          properties: {
            id: { type: 'string' },
            entityType: { type: 'string' },
            entityId: { type: 'string' },
            documentType: { type: 'string' },
            filename: { type: 'string' },
            mimeType: { type: 'string' },
            sizeBytes: { type: 'integer' },
            status: {
              type: 'string',
              enum: ['PENDING_UPLOAD', 'ACTIVE', 'ARCHIVED', 'PENDING_DELETION'],
            },
            uploadedBy: { type: 'string' },
            category: { type: 'string' },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        DownloadUrlResponse: {
          type: 'object',
          required: ['data'],
          properties: {
            data: {
              type: 'object',
              required: ['downloadUrl', 'expiresInSeconds', 'variant'],
              properties: {
                downloadUrl: { type: 'string', format: 'uri' },
                expiresInSeconds: { type: 'integer' },
                variant: { type: 'string', enum: ['thumb', 'web', 'original'] },
                variantStatus: {
                  type: 'string',
                  enum: ['pending', 'unavailable'],
                  description:
                    'Present when the requested variant is not yet ready or permanently unavailable. The downloadUrl falls back to the original in these cases.',
                },
              },
            },
          },
        },
        VariantStatusMap: {
          type: 'object',
          required: ['thumb', 'web'],
          properties: {
            thumb: { type: 'string', enum: ['ready', 'pending', 'failed', 'none'] },
            web: { type: 'string', enum: ['ready', 'pending', 'failed', 'none'] },
          },
        },
        DocumentWithVariants: {
          allOf: [
            { $ref: '#/components/schemas/Document' },
            {
              type: 'object',
              required: ['variants'],
              properties: {
                variants: { $ref: '#/components/schemas/VariantStatusMap' },
              },
            },
          ],
        },
        ErrorResponse: {
          type: 'object',
          required: ['error', 'code'],
          properties: {
            error: { type: 'string' },
            code: { type: 'string' },
            correlationId: { type: 'string' },
          },
        },
      },
      responses: {
        ValidationError: {
          description: 'Request body failed validation',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ErrorResponse' },
            },
          },
        },
        NotFound: {
          description: 'Resource not found',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ErrorResponse' },
            },
          },
        },
      },
    },
  } as const
}
