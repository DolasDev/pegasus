# Changelog

All notable changes to `pegasus-workflows-sdk` are documented here. The project
follows [Semantic Versioning](https://semver.org/).

## Unreleased

- `sdk_admin` keys can now read signed customer documents with
  `pegasus-workflows documents signing-record` and `client.get_signing_record`. The API
  changed, not the SDK, so this works on any version that has those calls.

## 0.78.0

### Added — warehouse maps

- `pegasus-workflows warehouse-layout`: describe a commercial warehouse as a `layout.json`,
  preview it and publish it. Staff see it in the web app at `/warehouse` with live
  MoveManager stock. Commands: `init`, `locations`, `preview [--watch]`, `validate`,
  `publish`, `list`, `pull`, `versions`, `rollback`. A publish is live at once; `rollback`
  undoes it.
- `PegasusClient` methods: `get_warehouse_layout_schema`, `list_warehouse_locations`,
  `preview_warehouse_layout`, `validate_warehouse_layout`, `publish_warehouse_layout`,
  `list_warehouse_layouts`, `get_warehouse_layout`, `list_warehouse_layout_versions` and
  `rollback_warehouse_layout`. The offline test harness knows them all.
- `WarehouseLayoutInvalid` (a `PegasusApiError`): a refused layout, with its `errors` and
  `warnings`.
- MCP: resources `pegasus://guide/warehouse-layout` (turning a drawing into a layout) and
  `pegasus://reference/warehouse-layout` (the live format), and tools
  `preview_warehouse_layout` and `validate_warehouse_layout`. There is no publish tool:
  a person publishes.
- Drawing and publishing need `PublishWarehouseLayout`; reading needs `ReadWarehouseMap`.

### Docs — the `sdk_admin` role

- `sdk_admin` ("SDK Admin" in Settings → Developer) is the one API key role for everything
  this SDK publishes. `workflow_developer` and `integration_publisher` still work.

## 0.77.2

### Docs — the `itinerary.act_arrived` event

- A new built-in domain event, `itinerary.act_arrived`: a driver tapped "I've arrived" on
  an act (pack, load, delivery, ...) in the mobile app's My Itinerary. Payload
  `{itemKey, sourceKind, orderNum, actCode, actName, day, arrivedAt, tripId, localJobId,
driverId, localDriverEmployeeId}`. It fires once per arrival: a repeat tap doesn't
  re-fire it and an undo emits nothing, but a new tap after an undo fires again. On a
  two-driver local job, the first tap fires it. No tenant setting gates it. The live
  catalog (`pegasus://reference/events`, `client.list_event_catalog()`,
  `pegasus-workflows events show itinerary.act_arrived`) has the full schema. No code change.

## 0.77.1

### Added

- `create_esign_task` results now carry `warnings`: `SIGNER_NAME_MISMATCH` (with
  `documentName`, `contactName`) when the shipper name printed on the document isn't the
  portal link's contact, ignoring case, spacing and punctuation. The task is still created;
  the signed copy's certificate then shows both names. Documented in the method, the README
  and OpenAPI. Documents generated before this release carry no printed name and never warn.

### Fixed

- Box labels on generated documents (e.g. "Initials") are pinned to the box's top-left
  corner. In a vertically centred layout they drifted down, and the signed copy's stamped
  initials overlapped them. Regenerate affected documents to pick it up.

## 0.77.0

### Added — e-sign in the customer portal

- `PegasusClient.create_esign_task(order_ref, document_id, *, title=None, due_at=None)`:
  ask the order's customer to sign a generated document. It becomes an `esign` task on
  the order's portal link (ensure the link and deliver its url yourself). Idempotent per
  (order, document). Needs `ManagePortalLink`.
- In the portal the customer opens the document, accepts the e-records disclosure the
  first time, adopts a signature (typed or drawn) and signs their **pre-move** fields.
  Carrier fields and in-person (origin/destination) fields stay unsigned.
- `document.signed` fires with `{signingRecordId, documentId, taskId, orderRef, kind,
originalSha256, signedSha256, signers}`. Route it to your Workflow instance with an
  event-routed signal, `correlation_path="payload.orderRef"`.
- `PegasusClient.get_signing_record(id)`: the record and a 5-minute URL to the signed
  copy (stamped, with a completion certificate; held under Object Lock for 3 years).
  Needs `ReadSigningRecord`. CLI `pegasus-workflows documents signing-record ID`.
- The offline test harness serves `get_signing_record` and records `create_esign_task`
  under `ManagePortalLink`.

### Changed

- `bill-of-lading` is now generatable. Its contract requires `bol.loadDate` (YYYY-MM-DD);
  `bol.pickupWindow` and `inventory` are optional. An e-sign task for it is refused with
  409 `BOL_TOO_LATE` when fewer than 3 days remain before loading (49 CFR 375.505(h)),
  and the customer can't sign once the window closes. It is still a layout fixture with
  pending legal text.
- Template fields carry `stage` (`pre-move`, `origin`, `destination`); only `pre-move`
  shipper fields are signed in the portal.

### Not for real customers yet

- The disclosure text, the completion certificate and the templates are drafts pending
  counsel review; e-sign is enabled in staging only.

## 0.76.0

### Added — document generation

- `PegasusClient.generate_document(kind, data, *, subject_ref=None, request_key=None)`:
  render a platform document (`rights-receipt` or `estimate`) from the contract JSON
  your workflow supplies, and store it immutably. Returns the document with its
  `pdfSha256`, template identity and e-sign `fields`. Pass `request_key` so an
  activity retry returns the stored document instead of making a second one. Needs
  `GenerateDocument`. `document.generated` fires for each new document.
- `PegasusClient.get_generated_document(document_id)`: metadata and a 5-minute URL to
  the exact stored PDF, issued only after the bytes match `pdfSha256`. Needs
  `ReadGeneratedDocument`.
- `PegasusClient.document_kinds()` / `document_kind(kind)`: the kinds and each one's
  JSON Schema and sample payload (public).
- CLI `pegasus-workflows documents kinds` / `documents kind NAME [--sample]`, and the
  MCP resource `pegasus://reference/document-kinds`. Both read the live API.
- The offline test harness serves `document_kinds`, `document_kind` and
  `get_generated_document`, and records `generate_document` under `GenerateDocument`.
- The templates are still drafts. Every PDF carries a draft banner, and the
  estimate's liability notice is a placeholder until counsel review, so don't use
  them with real customers yet.

## 0.75.0

### Added — task predicates (task queue 3c-2, cloud tasks)

- `put_task_definition(..., applies_when=, satisfied_when=)`: predicates the platform
  re-evaluates on each open cloud task about every 15 minutes. `satisfied_when` true
  closes the task as done (reason `"auto: satisfied"`); otherwise `applies_when`
  false cancels it (reason `"auto: no longer applies"`). A Workflow in `await_task`
  wakes with that `outcome`.
- `create_task(..., satisfied_when=)` sets or overrides the predicate for one task.
- `get_task_facts()`: the live fact catalog (`GET /api/v1/task-facts`, public): each
  path pattern, its type, its source, and the operators each type allows, plus the
  shape, limits and semantics. CLI `pegasus-workflows task-definitions facts`
  (`--json`); MCP resource `pegasus://reference/task-facts`.
- CLI `task-definitions put --applies-when / --satisfied-when` take JSON inline or
  `@file.json`. `task-definitions list` marks definitions that have predicates.
- Every cloud task row carries `appliesWhen` / `satisfiedWhen`: the copy taken at
  create, which is what it is judged by. A definition edit never changes it.
- Errors: 409 `TASK_NOT_APPLICABLE` (the definition's `applies_when` is already false
  for the order; nothing created or billed); 400 `UNKNOWN_TASK_FACT` (a path outside
  the catalog).

### Semantics

- Three-valued: an unreadable or unset fact is unknown, never false, and the platform
  acts only on a definite answer.
- A put replaces the whole definition, as before. A predicate left out of a put is
  unset in the new version.

## 0.74.0

### Added — customer portal links

- `PegasusClient.ensure_portal_link(order_ref, *, name, email, phone=None, channel="email")`:
  ensure the order's customer-portal link and get its `url`, which your workflow
  delivers. One link per order: a repeat with the same contact returns the same url.
  A changed contact keeps the url, but cancels codes already sent and ends open
  sessions. A revoked, locked or expired link gets a new url (`reissued: True`).
  Needs `ManagePortalLink`.
- `PegasusClient.get_portal_link(order_ref)`: status, contact, tasks and audit trail.
  Needs `ReadPortalLink`.
- `PegasusClient.revoke_portal_link(order_ref)`. Needs `ManagePortalLink`.
- The offline test harness serves `get_portal_link` keyed by `order_ref` and records
  both mutations under `ManagePortalLink`.

## 0.73.0

### Added — diagram conventions for durable Workflows

- For a manifest with `kind = "workflow"`, the diagram prompt (`pegasus-workflows diagram`
  and the MCP `diagram_prompt` tool) now asks for a fixed set of Mermaid shapes and label
  prefixes. They cover timers (`workflow.sleep`), waits on a signal or condition,
  events routed to a running instance, `run_automation` steps, `await_task` waits, wait
  timeouts, signals that only record data, and `asyncio.gather`. Each wait is its own
  node. An event type is named only when the code shows it, since it lives on the
  trigger. Queries are not drawn.
  The legend is `pegasus_workflows.cli.diagram.WORKFLOW_DIAGRAM_CONVENTIONS`, and the MCP
  authoring guide and `pegasus://reference/manifest` include it word for word. It is a
  convention only: nothing checks a published diagram against it. Automation prompts are
  unchanged.
- `build_diagram_prompt(..., kind=...)`, a keyword argument that defaults to `"automation"`.
- `pegasus_workflows.manifest.kind_label(kind)` and `Manifest.kind_label`: `"Workflow"` or
  `"Automation"`.

### Changed

- Diagram messages name the manifest's kind. A durable Workflow with no `workflow.mmd` now
  fails `package`/`push` with `Workflow <name>: … not found` instead of
  `Automation <name>: …`. The diagram has always been required for both kinds.

## 0.72.1

### Changed — docs only

- `create_task` on legacy: a site whose build advertises `pegii.tasks.paperwork.v1` also
  accepts the task type `"Paperwork Submitted"` (the Pegasus driver app creates it when a
  driver says a shipment's paperwork was submitted; a Workflow normally shouldn't). On such
  a site, completing any task the cloud created fires the integration event
  `pegii.task.completed` (in the live event catalog). README, MCP guide and the
  `create_task` docstring no longer say `"Pulse Follow-Up"` is the only type.

## 0.72.0

### Added — event catalog

- `list_event_catalog(include_custom=False)` and `get_event_catalog_entry(name)`: every
  built-in event an EVENT trigger can subscribe to, read live from the API
  (`GET /api/v1/event-catalog`, public). Each entry has `name`, `source` (`domain` for
  Pegasus events, `integration` for pegII), `description`, `payloadSchema` (JSON Schema
  for the envelope's `payload`) and, when relevant, `requires` (a tenant setting that
  must be on) and `notes` (dedupe keys, purge rules). `include_custom=True` appends the
  tenant's custom event types as `source="custom"` (needs `ManageEventTypes`; none where
  custom events are switched off).
- CLI: `pegasus-workflows events list` (`--custom`, `--json`) and `events show NAME`.
- MCP resource `pegasus://reference/events` (live).

### Changed

- The MCP input-contract guide and the README no longer keep their own list of event
  types and payloads; they point at the catalog, which the API keeps in step with the
  events it emits.

## 0.71.0

### Added — task definitions and blocking (task queue 3c-1, cloud tasks)

- `create_task(order_id, definition="confirm-oa")`. `task_type`, `title`, `role`,
  `description`, `priority` and `due_date` (today, UTC, plus the definition's
  `dueInDays`) default from the definition's latest live version, and explicit
  arguments win. `task_type` and `title` are now optional when a definition is given.
  The task keeps `definitionKey` / `definitionVersion`, and an edit never changes open
  tasks. A `dedup_key` replay compares the request as sent, so a retry still matches
  after a new version of the definition (not after it is retired or its role moves to
  legacy: those refuse the retry as below). Errors: 404 `TASK_DEFINITION_NOT_FOUND` (unknown or
  retired); 400 `UNSUPPORTED_ON_LEGACY_STORE` (its role routes to legacy).
- `list_task_definitions(include_retired=False)` and
  `get_task_definition(key, version=None)` read definitions (`ReadTaskDefinition`, which
  runtime keys have).
- `put_task_definition(key, *, title, owning_role, description=None, priority=None,
due_in_days=None)` writes a new, immutable version; the same content is a no-op
  (`created: False`). `retire_task_definition(key)` retires one. Both need
  `ManageTaskDefinitions` (`workflow_developer` / `tenant_admin`).
- CLI: `pegasus-workflows task-definitions put|list|get|retire`.
- `block_task(task_id, reason)` / `unblock_task(task_id)` (`BlockTask`, not billed). A
  blocked cloud task stays `status: "open"` with `blockedAt` / `blockReason`, and the
  first block notifies the assignee or the owning role in Activity. Blocking does not
  wake `await_task`.
- Every task now carries `outcome`: `None` while open, `"done"` or `"cancelled"` once
  closed (legacy only ever closes as `"done"`). Cloud tasks also carry `blockedAt`,
  `blockReason`, `definitionKey` and `definitionVersion`.
- Testing: the new mutations are captured under `--dry-run` and
  `pegasus_workflows.testing` (`BlockTask`, `ManageTaskDefinitions`), and
  `list_task_definitions` / `get_task_definition` are fixture reads.

## 0.70.1

### Docs — the `shipment.actual_weight_entered` event

- The MCP server's trigger guidance and the README list the new built-in
  `shipment.actual_weight_entered` domain event: a driver saved a shipment's actual
  weight in the mobile app. Payload
  `{orderNum, weight, previousWeight, driverId, localDriverEmployeeId}`, weights in whole
  pounds. Dispatch and desktop edits do not fire it. It fires on every save, so
  `previousWeight == weight` is a repeat entry. Use the payload's `weight`: `get_order`'s
  snapshot keeps the old one until the order's next desktop save. No code change.

## 0.70.0

### Added — driver ratings

- `PegasusClient.list_driver_ratings()` (`ReadDriverRating`) and
  `set_driver_ratings({driver_id: rating})` (`WriteDriverRating`, billable once per
  call that changed a rating) read and set the Availability screen's driver rating
  (`GET` / `PUT /api/v1/driver-ratings`). Up to 200 drivers per call; nothing else
  on the driver changes.
- `pegasus_workflows.testing` serves `list_driver_ratings` as a fixture and captures
  `set_driver_ratings` (`"set_driver_ratings": "WriteDriverRating"`).

## 0.69.1

### Fixed — `await_task` error handling

- A legacy (digits) task id on a tenant with no MoveManager site is now refused at
  once: `TaskAwaitRefused(code="LEGACY_STORE_NOT_CONFIGURED")` (the API answers
  `409 LEGACY_STORE_NOT_CONFIGURED`). Before, the API answered
  `503 PEGII_SOURCE_UNAVAILABLE` — the same as a briefly-down site — so the wait was
  retried for the Workflow's life. `PEGII_API_NOT_CONFIGURED`, which 0.69.0 listed as
  a refusal code, never reached the SDK; it is gone from the docs.
- `await_task(..., timeout=X)` now raises `TaskAwaitTimeout` when the store was down
  (retryable failures) right up to the deadline. Before, Temporal ended the activity
  with the last attempt's error, which surfaced as a raw `ActivityError` and failed
  the Workflow.

## 0.69.0

### Added — a durable Workflow can wait for a task to close

- `await_task(task_id, *, timeout=None)`: in a durable Workflow, returns the task
  (`get_task`'s dict, `status == "closed"`) once it is closed, in either store. A task
  already closed returns at once. A cloud task wakes the Workflow when it closes; a
  legacy (MoveManager) task is checked every 15 minutes. Several can be awaited at once,
  and awaiting the same task twice returns the same result.
- `TaskAwaitTimeout` (`timeout` ran out; the wait stays registered) and
  `TaskAwaitRefused` (`.code`: `TASK_NOT_FOUND`, `EXECUTION_NOT_OPEN`,
  `AWAIT_CALLER_NOT_WORKFLOW`, and for a legacy id `PEGII_CAPABILITY_MISSING`; not
  retried; see 0.69.1 for the no-MoveManager-site code). A briefly-down MoveManager site is
  retried. Both fail the Workflow if uncaught.
- A new built-in activity, `pegasus.await_task_register`, in
  `pegasus_workflows.steps.BUILTIN_ACTIVITIES`; the platform runner registers it on
  every Workflow worker. Its transport is `PegasusClient.register_task_await`
  (`POST /api/v1/pegii/tasks/{id}/await`, `ReadTask`, not billed).
- Testing: `pegasus_workflows.testing.staged_task_await(tasks)` stands in for that
  activity in a Temporal test environment, and `close_staged_task(handle, task, ...)`
  sends the close signal the platform would.

### Changed

- Signal and query names starting `pegasus.` are reserved for the platform (it sends
  `pegasus.task_closed`). A manifest declaring one fails to load (`ManifestError`), and
  the API refuses sending one (400 `SIGNAL_NAME_RESERVED`) or binding a trigger to one.
  Dotted names were already invalid identifiers, so no valid manifest changes.

## 0.68.0

### Added — tasks in two stores, routed by role

Tasks now live in one of two stores, and every task says which:

- `"legacy"`: the order's task list in MoveManager. Ids are digits.
- `"cloud"`: the platform's own task store. Ids are UUIDs.

Nothing changes for existing callers. A task created without a role still goes on
the MoveManager list exactly as before.

- `create_task(..., role=None)`: the owner, which also picks the store per tenant. A
  role with no routing entry stays on legacy; a role the tenant routed to `"cloud"`
  goes to the cloud store. `role="operations"` goes to the **move's dispatcher**: on
  legacy as the `assignee_code`, on cloud to their linked Pegasus user. A cloud task
  whose dispatcher can't be found is still created, unassigned, with
  `assigneeUnresolved` saying why.
- `create_task`'s `due_date` is now optional in the signature. It is still required
  on legacy: no role and no `due_date` raises `ValueError`, and a role routed to
  legacy is 400 `DUE_DATE_REQUIRED`.
- `get_task_routing()` (`ReadTask`): every valid role, which store it uses here, and
  what each store supports.
- `list_tasks(task_type=..., role=None)`: the cross-order search reads the store
  `role` routes to. `list_tasks(order_id)` now lists both stores.
- `get_task` / `close_task(task_id=...)` go to the store the id names.
  `close_task(order_id=..., task_type=...)` looks in both stores.
- Every task row gains `store`, `role` and `assigneeUnresolved`.
- New errors:
  - 400: `UNKNOWN_ROLE`, `DUE_DATE_REQUIRED`, `UNSUPPORTED_ON_CLOUD_STORE`
    (`assignee_code` on a cloud-routed role), `UNSUPPORTED_ON_LEGACY_STORE`,
    `INVALID_CURSOR`;
  - 409: `ASSIGNEE_UNRESOLVED` (a legacy `operations` task with no dispatcher; pass
    `assignee_code`);
  - 503: `DISPATCHER_UNAVAILABLE`.

## 0.67.1

### Added — register custom event types from the SDK and CLI

- `PegasusClient.create_event_type(name, *, payload_schema=None, description=None)`,
  `list_event_types()`, `get_event_type(name)`, `update_event_type(name, enabled=…,
description=…, payload_schema=…)` and `delete_event_type(name)` (need `ManageEventTypes`, held by
  `workflow_developer`). Before this, `emit_event` could only fire a type someone had
  registered by hand against the API.
- CLI: `pegasus-workflows event-types create <name> [--schema FILE] [--description …]`
  and `event-types list`.
- Documented pattern: an Automation `emit_event`s a custom event carrying a business
  key, and a durable Workflow's EVENT trigger subscribes with `mode="START"` +
  `correlation_path="payload.<key>"` → one Workflow instance per key. This is how a
  SCHEDULE sweep starts keyed Workflows (an Automation cannot start a Workflow
  directly).
- The whole custom-events surface answers 404 "Custom events are not enabled" where
  the platform switch is off (it is on in staging as of this release).

## 0.67.0

### Added — `notify`: post to your company's users' Activity

- `PegasusClient.notify(title, body, *, to_emails=None, to_roles=None,
order_num=None, dedup_key=None)` (needs the new `NotifyUsers`, granted to
  `workflow_runtime`) posts one Activity row of type `workflow.message` to each
  recipient: the bell in the web app and the Activity screen in the mobile app.
- Recipients are named by login email and/or role. Unknown ones are a 400
  (`UNKNOWN_RECIPIENT` / `UNKNOWN_ROLE`) and nothing is sent; more than 100
  people is `TOO_MANY_RECIPIENTS`.
- Activity only by default. Each recipient chooses whether it also pushes to
  their phone.
- `dedup_key` makes a retry a no-op per recipient.
- Captured under a dry run (capability `NotifyUsers`), like other mutations.
  See the README, "Notifying your company's users (Activity)".

## 0.66.1

### Added — list a Workflow's steps

- `list_workflow_executions(parent_execution_id=...)` lists the step
  Automations one durable Workflow execution started through
  `run_automation()`, newest first, every status unless `open=True`. It
  backs the new `GET /workflow-executions?parentExecutionId=` filter (the
  tenant web UI's Workflow detail page uses it too). `kind` now defaults to
  `None`: the SDK still sends `WORKFLOW` unless you pass
  `parent_execution_id`, when the server implies `AUTOMATION`
  (`kind="WORKFLOW"` with a parent is a 400).
- CLI: `executions steps <execution-id>`.

## 0.66.0

### Added — list, query, cancel and terminate open Workflows

See the README, "Inspecting and stopping open Workflows". All of these
address an execution by its id alone, because one Workflow's instances span
every version you have published.

- `PegasusClient.list_workflow_executions(name=None, correlation_key=None, …)`
  lists the tenant's OPEN durable Workflows (every version, newest first). Each
  row carries `correlationKey`, the business key of an event-routed instance.
  `kind="AUTOMATION"` lists Automation runs.
- `get_execution_by_id(execution_id)` returns one execution plus the
  `signals` and `queries` its version declares.
- `query_execution(execution_id, name, *args, wait=90)` runs a declared
  `@workflow.query` and returns its value. The tenant's runner exits when
  idle, and each query wakes it. Until a worker answers, the API replies 503
  `WORKFLOW_WORKER_STARTING`; this waits that out, then raises the new
  `WorkflowWorkerStarting`.
- `cancel_execution_by_id(execution_id)` is a cooperative cancel.
  `terminate_execution(execution_id, reason)` is a forcible one: the row
  closes as `CANCELLED` with `"Terminated: <reason>"`, and the Workflow's open
  `run_automation()` steps are cancelled too.
- Manifest: `queries = [...]` (Workflows only, the same rules as `signals`).
  Only declared queries can be run.
- CLI: `executions open | query | cancel | terminate`.
- New roles needed: `QueryWorkflowExecution` and `TerminateWorkflowExecution`,
  both in `workflow_developer`.

### Fixed (platform) — cancel reaches a Workflow that continued-as-new

Cancel used to address the Workflow's first run, which closes when the
Workflow continues-as-new, so it failed on long-lived Workflows. It now
addresses the latest run of the chain, as signals already did. This is
server-side; no SDK change is needed.

## 0.65.1

### Fixed — a runner restart no longer cancels a step's Automation

- When the platform runner shut down (a restart or a drain), the in-flight
  `run_automation` activity treated the shutdown as the Workflow cancelling the
  step, and cancelled the Automation. It now leaves the Automation alone. The
  retried activity picks the same run back up, so a step is never started
  twice.
- Documented: a step whose Automation is itself killed by a runner stop ends
  FAILED and raises `AutomationStepFailed`. It is not re-run, because an
  Automation runs once and may already have had side effects. Catch the error
  and call again to retry.

### Corrected — which SDK runs a step

The 0.65.0 note below says to publish with 0.65.0+. That was wrong: a
Workflow runs on the platform runner's SDK, which registers the step activity
on every Workflow worker. You need 0.65.0+ locally only to import
`run_automation`.

## 0.65.0

### Added — a durable Workflow runs Automations as steps: `run_automation()`

`result = await run_automation("price_order", {"orderId": oid})` inside a
`kind = "workflow"` Workflow runs a published Automation and returns its
result. See the README, "Running an Automation as a step".

- A bare name runs the newest ACTIVE version at the moment of the call;
  `version=` pins one. Your own versions win over a GLOBAL one.
- The step is an ordinary Automation run (trigger source `WORKFLOW`, with
  `parentExecutionId`), counted toward the concurrency cap and the daily quota.
  The kill switch, the cap, the quota and a runtime move are waited out until
  the step starts or its `timeout` (default 6 h) ends; they are not raised.
- Started once per call, even across activity retries.
- `AutomationStepFailed` (not retried) when the Automation ends FAILED /
  TIMED_OUT / CANCELLED or is refused for good (`AUTOMATION_NOT_FOUND`,
  `STEP_TARGET_NOT_AUTOMATION`). Cancelling the step cancels the Automation.
- Only a durable Workflow's runtime token may start steps (403
  `STEP_CALLER_NOT_WORKFLOW` otherwise), so Automations can't start each other.
- New transport methods `PegasusClient.start_automation_step` /
  `get_automation_step` / `cancel_automation_step` (used by the built-in
  activity — call `run_automation` instead).
- The tenant runner registers the built-in `pegasus.run_automation` activity on
  every durable Workflow worker whose SDK has it: publish with 0.65.0+.

## 0.64.0

### Added — freshness and provenance on a fetch; `fetched_at` on a projection

Fetches are served through a short-TTL read-through cache, so N callers asking
the same question inside the window cost ONE partner call. Because that happens
on your behalf, the response now always says so.

- `fetch_external` returns two more fields: `source` (`"cached"` | `"fetched"`)
  and `asOf`, when the partner was actually called. Never infer freshness from
  when you made the call.
- `fetch_external(..., max_age=<seconds>, refresh=<bool>)` puts freshness at the
  call site, where it belongs — only the caller knows whether it is painting a
  dashboard or settling money. `max_age` beats the descriptor's `maxAgeSeconds`,
  which beats the 60s default; `max_age=0` or `refresh=True` forces a partner
  call and still refreshes the cache for everyone else.
- **`attempts` and `pages` are 0 on a cache hit.** They describe THIS call, so
  summing `attempts` still counts real partner requests. `status`, `truncated`,
  `recordCount` and `records` describe the DATA and come off the cached row — a
  cached truncated read stays recognizably incomplete.
- `fetch.json` operations take an optional `maxAgeSeconds` (0–86400): the TTL for
  that capability. Absent ⇒ 60s; `0` ⇒ always call the partner.
- `put_projection(..., fetched_at=<ISO instant>)` records when the state was true
  AT THE PARTNER, and every projection row now reports `fetchedAt` alongside
  `updatedAt`. The two answer different questions — `updatedAt` is when the
  platform last wrote — so pass a `fetch_external` result's `asOf` through.

Two rules that will bite otherwise:

- `fetched_at` describes **this** write. Omitting it on an overwrite CLEARS the
  stored value rather than inheriting it, because `state` is replaced wholesale.
- A `fetchedAt` of `null` means **unknown**, and must be read as stale. It is
  never a licence to fall back to `updatedAt`. Rows written before 0.64.0 are
  `null` and were not backfilled, because there is no honest value to claim.

There is deliberately **no single-flight**: a fetch is an idempotent read, so a
concurrent duplicate is a wasted request rather than a wrong answer, and the TTL
bounds it. One caveat declared rather than discovered: the cache key covers the
descriptor and the config group but NOT the resolved `BASE_URL`, so rotating a
base URL can serve the old host for up to `max_age` — pass `refresh=True` once
after a rotation.

No breaking change: every argument is optional and every new response field is
additive.

## 0.63.0

### Added — `search_orders` on the delivery and SIT dates; the long-distance ETA date (sdk-feedback/0050)

- `search_orders` takes four more `date_field` values: `del_date` (planned
  delivery), `plan_del` (latest delivery), `sit_date` (planned SIT out) and
  `lng_dis_del_plan` (the long-distance planned date, the desktop's "ETA Date").
  They need a site with `pegii.orders.search.v2`; an older site answers 503
  `PEGII_CAPABILITY_MISSING` for them. The existing five are unchanged.
- Each item now carries `longDistancePlanned` (`sales.lng_dis_del_plan`), next to
  `delivery`. Missing from items served by older sites, so read it with `.get`.

## 0.62.1

### Docs — keyed Workflow instances: no retry, and stranded starts free their key

- `retry_execution` documents the new 409 `EXECUTION_NOT_RETRYABLE` for the
  instance of an event-routed key (a retry would start a copy no event for the
  key reaches).
- README "Routing events to an instance": an instance whose start never happened
  (a platform crash) is closed FAILED "Not started" within about 10 minutes,
  freeing its key — the next START event creates it. No API change for callers.

## 0.62.0

### Changed — `financial_settlement` correlates to `"order"`, not `"shipment"`

- **Breaking for anyone who passed `local_entity_type="shipment"`** on a
  `financial_settlement` projection: the server now rejects it. Pass `"order"`
  with the pegII order number.
- There is no Pegasus _shipment_ id to supply — moves live in pegII and are
  addressed by order number, which is what `shipment_status_update` has always
  used. `financial_settlement` asking for `"shipment"` named a kind no caller
  could produce, and disagreed with the only other floor declaring a
  correlation. Every floor that declares one now binds to `"order"`.
- Read the kind from the floor rather than from docs:
  `get_floor(id)["projection"]["localEntityType"]`.
- The README example and the `get_correlated_state` docstring taught
  `"shipment"`; both are corrected. If you copied that example, update it.

Safe to change rather than deprecate: a read-only audit of prod AND staging on
2026-11-10 found **zero** correlation rows in either (prod had zero projections
too), so no stored binding is orphaned and no migration is required.

## 0.61.0

### Added — event-routed signals: one durable Workflow instance per business key

- `create_trigger` / `update_trigger` take `mode` (`"NEW"` default, `"START"`,
  `"DELIVER"`), `correlation_path` and `signal_name`. In START / DELIVER an EVENT
  trigger on a durable Workflow delivers each matching event — the envelope
  `{domainEventId, eventType, occurredAt, payload}` — as the declared signal to
  the instance for the event's business key (the value at `correlation_path`,
  e.g. `"payload.orderId"`). START creates the instance when none is open (the
  event is also its run input) and is gated like any start; DELIVER only signals
  an open one. One instance per key for life.
- Delivery is at-least-once (dedupe on `domainEventId`); undelivered events are
  counted and logged, not retried. `update_trigger(..., mode="NEW")` clears the
  binding. Trigger rows now carry `mode`, `correlationPath`, `signalName`.
- README "Routing events to an instance", the MCP authoring guide and input
  contract (Shape 5), and OpenAPI document it. No CLI command creates EVENT
  triggers yet — use the client.

## 0.60.0

### Added — deliver signals to running durable Workflows

- New `PegasusClient.signal_execution(workflow_id, execution_id, name,
payload=None)` → `POST /api/v1/workflows/{id}/executions/{executionId}/signal`.
  `name` must be declared in the Workflow version's manifest `signals`; `payload`
  (any JSON, ≤ 128 KiB) is the handler's single argument, `None` sends none.
  Errors: 400 `SIGNAL_NOT_DECLARED`, 409 `EXECUTION_NOT_SIGNALLABLE`, 413
  `SIGNAL_PAYLOAD_TOO_LARGE`, 502 `TEMPORAL_SIGNAL_FAILED`. Needs the new
  `SignalWorkflowExecution` action (in the `workflow_developer` role).
- New CLI command `pegasus-workflows executions signal <workflow-id>
<execution-id> --name <signal> [--payload JSON]`.
- `executions show` prints a delivered signal's name in the timeline; the
  timeline also labels workflow-task, cancel-request and marker events that
  printed `Unknown` before.
- Delivery is at-least-once and a signal is not a run: no quota or cap charge,
  and the kill switch does not block it. README ("Sending a signal") and the MCP
  authoring guide / manifest reference document all of it.

## 0.59.0

### Added — `fetch_external`: run a published fetch descriptor

- `fetch_external(integration_id, operation, *, params=None, group="global")`
  executes the named operation from the integration's published `fetch` block.
  0.58.0 shipped the authoring half; this is the half that runs it, so a
  `fetch` block is now executable end to end.
- **The caller cannot name a method, path, header or credential** — those come
  from the descriptor, which the publish gate already checked. You supply only
  `params` for its `{{param}}` placeholders; `{{config:KEY}}` values are read
  from the tenant's CONFIG store (only the keys the descriptor references).
  `operation` must be a capability the floor declares — read the legal names
  from `get_floor(id)["capabilities"]`.
- Transport is the SAME code path as `call_external` (identical `AUTH_MODE`
  handling, reserved-header rules, `REQUEST_TIMEOUT_MS`, 429/503 retry). One
  difference: **a fetch is always treated as a READ**, so a `POST` descriptor
  still retries a 429 where `call_external` would not.
- Being side-effect-free it **runs live under `run --dry-run`** and returns real
  data; it is never captured.
- Returns `{operation, records, recordCount, pages, attempts, status,
truncated}`. **Check `truncated`** — `True` means the page cap
  (`page.maxPages`, default 20) was hit and the record set is incomplete.
- An empty result is a 200 with no records, not an error: an empty period is a
  legitimate answer, and failing would make "nothing settled" indistinguishable
  from a broken descriptor. An unsupplied `{{param}}` IS an error (400) and no
  call is made, so a template never reaches the partner.

## 0.58.0

### Added — declarative pull: the `fetch` block (authoring half)

- A config may now publish a **`fetch`** block: the PULL counterpart to
  `inbound`, which only ever described push. It maps a **capability name** to one
  operation (`{method, path, query?, body?, headers?, secretHeaders?, decode?,
recordsPath?, page?}`), so a new source can be fetched from config alone
  instead of needing its own workflow.
- `publish_integration_config` / `validate_integration_config` take `fetch=`, and
  the CLI reads it from **`fetch.json`** in the working directory. `pull` writes
  the file back, so the block round-trips rather than being stripped by the next
  publish.
- New `get_fetch_schema()` — live introspection of the block's JSON Schema,
  mirroring `get_inbound_schema()`.
- `get_floor()` / `list_floors()` now report **`capabilities`**: the legal
  operation names for that floor. `financial_settlement` declares
  `["settlements"]`. A floor declaring none cannot be pulled declaratively, and
  the publish gate refuses any operation it does not declare — so naming a
  capability is a floor change, never a schema migration.
- The DSL is deliberately bounded and **gate-checked at publish**: only
  `{{param}}` / `{{config:KEY}}` substitution, a closed `page.style`
  (`none`/`pageNumber`/`cursor`), a closed `decode` (`none`/`jsonString`, for a
  double-encoded body — a JSON string whose content is JSON), one dot-path
  `recordsPath`. `{{secret:…}}` is **refused**, not merely unsupported: a
  credential must never reach a URL or query string. Use `secretHeaders`.

### Not yet in this release

- **Running** a fetch (`fetch_external`) is not here — this release ships the
  authoring + discovery half only. A published `fetch` block is validated and
  stored, and is not yet executable.

## 0.57.0

### Changed — a bare name no longer picks a version for you

- `pegasus-workflows run <name>` and `pegasus-workflows schedule … <name>`
  refuse a bare name when more than one version of it is visible, and list the
  versions: `accept_3c has 2 visible versions (0.1.0, 0.2.0); pass name@version,
e.g. accept_3c@0.2.0` (exit code 2, nothing started or attached). Until now a
  bare name silently resolved the OLDEST version — right after a push, `run
<name>` ran the previous build. A bare name still works when only one version
  is visible, and a TENANT fork still wins over a GLOBAL row of the same
  `name@version`. Scripts that relied on the old pick must pass `name@version`.

## 0.56.0

### Added — durable Workflows (`kind = "workflow"`)

- The manifest takes `kind = "workflow"` to publish a durable, long-running
  Temporal workflow (timers, `wait_condition`, signals, replay), pinned for
  life to the version it started on. Workflow-only fields: `signals` (the
  `@workflow.signal` names, declared now; delivery through the API comes later)
  and `max_lifetime_days` (1-365, default 90). `timeout_seconds` stays
  Automation-only, and each kind's fields are refused on the other, locally
  (`package` / `push`) and by the server.
- `Manifest` gains `kind`, `signals`, `max_lifetime_days` and `is_workflow`;
  `to_api_manifest` sends `kind` only for a Workflow, so an Automation's
  manifest is unchanged.
- `run_workflow` / `retry_execution` raise the new `WorkflowVersionStarting`
  (HTTP 409 `code="WORKFLOW_VERSION_STARTING"`, `retry_after_seconds`) while a
  just-published Workflow version's worker comes up. Exported from the package
  root.
- `push` says when it published a durable Workflow; `run --help`, the MCP
  authoring guide and the manifest reference document Workflows, including
  `OPEN_WORKFLOW_LIMIT` (HTTP 429, 500 open per tenant).

## 0.55.0

### Added — your tenant's own runtime (`TENANT_NAMESPACE_*`)

- The platform retired its shared Automation runner: every tenant's
  Automations now run in the tenant's own isolated Temporal namespace, which the
  tenant's first publish (or fork) requests automatically.
- `run_workflow` and `retry_execution` raise the new
  `TenantNamespaceProvisioning` (a `PegasusApiError`) for HTTP 409
  `code="TENANT_NAMESPACE_PROVISIONING"`: the runtime isn't ready yet (a few
  minutes after the first publish). Nothing was started; retry after
  `retry_after_seconds` (from `Retry-After`, 60 today). Event triggers wait and
  fire once it is ready.
- They raise `TenantNamespaceUnavailable` for HTTP 503
  `code="TENANT_NAMESPACE_UNAVAILABLE"`: provisioning failed. The platform
  retries on its own and is alerted.
- Both are siblings of `TenantMigrating`, not subclasses, and exported from the
  package root.
- `push` prints whether the tenant's runtime is ready, from the finalize
  response's new `namespace: {"status", "ready"}` field.

## 0.54.2

### Docs — event triggers start in seconds

- The README's text-reply section now says an Automation triggered by
  `sms.received` typically starts within about 10–15 seconds of the text
  arriving (at most about a minute), not "within about a minute". When a burst
  waits behind the 5-run concurrency cap, the next text fires within seconds of
  a run finishing. The platform now dispatches as soon as a text is captured or
  a run finishes, with the once-a-minute sweep as the fallback. The SDK has no
  code change.

## 0.54.1

### Docs — event triggers wait behind the concurrency cap

- The README's text-reply section now says an event-triggered run over the
  5-run tenant concurrency cap is delayed, not dropped. The platform holds the
  event and fires it as earlier runs finish; an event still waiting after 24
  hours is dropped. The daily quota still drops events. The platform behaviour
  changed (before, events past the cap were lost); the SDK has no code change.

## 0.54.0

### Added — dry-run triggers

- `create_trigger(..., dry_run=True)` / `update_trigger(..., dry_run=...)`: a
  dry-run trigger fires on every matching event or cron minute, but each
  execution it starts is a dry run — reads live, mutations captured in the
  execution trace, never performed. Validate a trigger's wiring (e.g. every real
  `sms.received` reply reaching the reply handler) before letting it act.
  Tenant-runner Automations only: 400 `DRY_RUN_UNSUPPORTED` for a curated one.
- CLI: `schedule dry-run <wf> <trigger-id> [--off]` (EVENT or SCHEDULE),
  `schedule create --dry-run`; `schedule list` shows live / dry-run.

### Added — email recipient pre-check

- `PegasusClient.check_email_recipients(to, *, cc=None)` → `{ok, reason,
disallowed}`: the same allowed-domain + recipient-cap check `send_email`
  applies, without sending or recording anything. Side-effect free, so it runs
  live under a dry run; offline it is a `fake_client` read
  (`reads={"check_email_recipients": {...}}`). Needs `SendEmail`.

### Changed — `deployments.toml` keyed by profile

- `push` now records under `--env`, else the **`--profile` name**, else the API
  host (previously `--env`, else host). QA and Prod tenants share one API root,
  so a host-keyed Prod push overwrote the QA record. An existing host-keyed
  table is left as is; the push writes a sibling and prints a note.

### Changed — requirements count current versions only

- `requirements_summary()` rows carry `current` (the newest version of its
  owner + name, or an older one an enabled trigger still runs) and
  `totalMissing` counts current rows only. `pegasus-workflows requirements`
  skips superseded versions by default; `--all-versions` lists them as
  `name@version`. A superseded version's keys (e.g. a curated workflow's
  long-removed `SEND_*` secrets) no longer show as still needed.

### Fixed — `activity.info()` on the tenant runner

- The runner now runs each activity inside `temporalio.testing.ActivityEnvironment`,
  as the offline harness does, so `activity.info()` / `activity.heartbeat()` no
  longer raise "Not in activity context" on the first dry run after tests pass.
  The values are synthetic. (Runner-side; no SDK code change needed.)

## 0.53.1

### Docs — the `trip.accepted` event

- The MCP server's trigger guidance and the README list the new built-in
  `trip.accepted` domain event: a longhaul trip confirmed for its driver in
  Pegasus (Pending/Offered → Accepted/In-Progress). Payload
  `{tripId, driverId, fromStatusId, toStatusId, assigned: [{activityId, memberIds}]}`,
  `assigned` being the driver's "Every job" My Crew members the platform just put
  on the trip's PACK/LOAD/UNPK/RDEL/XDEL activities. When that step fails the
  event still fires, with `assigned: []` and `assignFailed: true`. No code change.

## 0.53.0

### Added — order memos and text-message links (NW pulse Phase 7)

- `PegasusClient.add_order_memo(order_id, memo_type, subject, text, *,
next_action=None, next_date=None, person_code=None, dedup_key=None)`, gated by
  the new `WriteOrderMemo` action and billable. It writes a MoveManager order memo
  that lands on `person_code`'s "Memos I need to acknowledge" list (default: the
  order's coordinator) from `next_date` (default: today).
  - `memo_type` is the code 1-7; its label is the company's. Anything else is a
    `ValueError` before any request.
  - `subject` is the memo's "Re:" (up to 150, stored uppercased); `text` its
    "Notes:" (up to 1000).
  - `dedup_key` makes it idempotent: a replay returns `alreadyExists: True` and is
    not billed.
  - 400 `MEMO_TEXT_TRIGGERS_REJECTION` when the site refuses text its memo trigger
    would treat as a rejection.
- `list_memo_types()` (`ReadOrder`): this site's `{company, items: [{code, label}]}`.
- `get_text_message_links(message_id)` (`ReadTextMessage`): the desktop's links
  for a captured text's conversation, `{id, externalId, conversationId,
desktopReadStatus, orderIds, driverCodes, employeeCodes}`. A message the desktop
  hasn't archived yet answers nulls and empty lists.
- `pegasus_workflows.testing` captures `add_order_memo`
  (`"add_order_memo": "WriteOrderMemo"`) and serves `get_text_message_links` /
  `list_memo_types` from fixtures.

### Changed

- `mark_text_message_read` also mirrors the read, best-effort, into the legacy
  desktop's own copy of the message (pegII, `pegii.text-messages.v1`), so the
  desktop's badge clears before its next RingCentral sync. The result gains
  `mirroredToDesktop`. The mirror never fails the call and isn't billed
  separately.

## 0.52.0

### Added — real pegII tasks: create, close by id (NW pulse Phase 6)

- `PegasusClient.create_task(order_id, task_type, title, *, due_date,
description=None, priority=None, assignee_code=None, dedup_key=None)`, gated by
  the new `CreateTask` action and billable. It puts a MoveManager user-defined
  task on the order (the coordinator sees, edits and completes it like their
  own).
  - `task_type` must be one the site registers. Today that is only `"Pulse Follow-Up"`.
  - `due_date` is required.
  - `dedup_key` makes it idempotent. The same key with the same request returns
    `alreadyExists: True`, which is not billed; with a different request it is 409
    `IDEMPOTENCY_KEY_REUSED`.
  - A `priority` outside `low`/`normal`/`high` is a `ValueError` before any request.
- `close_task(task_id=...)`: close by the task's id. `close_task(order_id=,
task_type=)` still works; exactly one of the two forms, else `ValueError`.
  - Two or more OPEN tasks of the type raise the new **`TaskAmbiguous`**, a 409
    `PegasusApiError` with `candidate_ids`. Nothing is closed.
  - If none of that type is open but some are closed, the latest comes back as
    `alreadyClosed: True`.
- `list_tasks(order_id=None, *, task_type=None, status=None, due_before=None,
max_results=1000)`. With `order_id` it returns every task on the order. With
  `task_type` alone it returns cloud-created tasks of that type across orders,
  following every page.
- Exported from the package root: `from pegasus_workflows import TaskAmbiguous`.
- `pegasus_workflows.testing` captures `create_task` (`"create_task": "CreateTask"`).

### Changed — tasks are real (the stub is gone)

- Every task call reaches the tenant's pegII site, which must advertise
  `pegii.tasks.v1`; without it every task call is 503 `PEGII_CAPABILITY_MISSING`.
- The synthesized rows (`date_confirmation` / `survey_scheduling` for any order) are
  gone. A task id is pegII's own, never `task_<order>_<type>`.
- Task rows:
  - no longer carry `stub` or `updatedAt`;
  - gain `title`, `description`, `priority`, `dueDate`, `assigneeCode`,
    `createdByApi`, `active`, `completedAt`, `completedBy` and `actualDate`;
  - set `createdAt` only for a task the cloud created.

  A MoveManager task reports its legacy code (e.g. `PACK`) as `taskType`.

- `list_tasks()` with neither `order_id` nor `task_type` is now a `ValueError`. It used to
  return whatever the stub had made in this process.
- An unknown order is 404 `ORDER_NOT_FOUND`. An order with no tasks is `[]`.

## 0.51.0

### Added — select pegII orders live (`search_orders`, NW pulse Phase 5)

- `PegasusClient.search_orders(date_field, date_from, date_to, *, status="A",
max_results=5000)`, gated by `ReadOrder` (a read, not billable). It returns
  every order whose `date_field` falls in the inclusive range, read **live**
  from the site's `sales` table, following every page.
  - `date_field`: `plan_pack` / `plan_load` (the desktop KeyDate "Latest"),
    `pack_date` / `load_date` ("Planned"), or `del_actual`. Anything else is a
    `ValueError` before any request.
  - Each item carries the pack/load/delivery KeyDates, SIT dates, coordinator,
    national account, relo company, move type, shipper first name and cell,
    origin/destination zip + state, and `texting`: MoveManager's own
    shipper-texting verdict (`Allowed` / `NotApprovedOnOrder` /
    `BlockedByAccount`).
  - More than `max_results` matches raises `ValueError` rather than truncating.
  - 503 `PEGII_CAPABILITY_MISSING` when the site's pegII API predates
    `pegii.orders.search.v1`.
- Why not the snapshot: `get_order` reads the serialized snapshot the desktop
  writes on save, which DB triggers and direct `sales` updates never touch.
- Docs: README, MCP guide and OpenAPI (`searchPegiiOrders`) now spell out the
  live-vs-snapshot split, the native `KeyMoveDates` key list (delivery is
  `DelResidence`), `SchemaVersion`, and that `UnusedFields.move_desc` is always
  empty.

### Deprecated

- `list_orders()` emits a `DeprecationWarning`. It has always returned `[]`
  against a real tenant (pegII has no snapshot collection), and the route is
  marked `deprecated` in OpenAPI. It will be removed in a later minor.

## 0.50.0

### Added — `TenantMigrating` (Automations moving to their own namespace)

- `run_workflow` and `retry_execution` raise the new `TenantMigrating` (a
  `PegasusApiError`) for HTTP 409 `code="TENANT_MIGRATING"`: the platform is
  moving the tenant's Automations to (or back from) their own isolated Temporal
  namespace, and refuses new runs until in-flight runs finish (at most ~15
  minutes). Nothing was started; retry after `retry_after_seconds` (from the
  `Retry-After` header, 60 today). Dry runs are paused too.
- Event triggers lose nothing: their events wait and fire after the move. A
  schedule tick inside the move is skipped (schedules never catch up).
- Exported from the package root: `from pegasus_workflows import TenantMigrating`.

## 0.49.0

### Added — write back onto a pegII order (sdk-feedback 0044 A/B)

- `PegasusClient.update_order(order_id, patch)`, gated by the new `WriteOrder`
  action and billable. `patch` is a **native-shape** fragment, the vocabulary
  `get_order(order_id, shape="native")` reads, for example
  `{"Survey": {"SerivceStatus": "In Progress", "APIShipmentStatus": "Loaded"}}`.
  It returns the order in native shape after the write.
- **Writable paths**, enforced by the pegII site:
  - `Survey.SerivceStatus` (pegII's own spelling), at most 80 characters.
  - `Survey.APIShipmentStatus`, at most 50 characters.
- **Anything else is a 400 naming the path**, and nothing is written. That
  includes `Survey.ShipmentStatus`, which does not exist in the native order:
  the field is `Survey.APIShipmentStatus`.
- **Values** are strings, stored verbatim. `null` is rejected and `""` blanks a
  field. Omitted fields are unchanged.
- **Idempotent**: re-sending the current values succeeds with `meta.applied:
false` and isn't billed.
- **Errors:**
  - 404 `ORDER_NOT_FOUND`.
  - 404 `ORDER_SNAPSHOT_MISSING`: the order was never saved by a current
    MoveManager desktop.
  - 503 `PEGII_CAPABILITY_MISSING`: the site's API predates the write.
- **Mutation contract:** it is a mutation in the benign-test split, so it is
  captured, not sent, under `run --dry-run` and in `pegasus_workflows.testing`
  (`"update_order": "WriteOrder"`).
- **Requires** pegII API `pegii.orders.write.v1` on the site (movemanager
  `79b3a355`).

## 0.48.1

### Fixed — the pegII task stub is honest about what it is

- `close_task` on a task type the order doesn't have now raises
  `PegasusApiError` 404 `TASK_NOT_FOUND`. Before, the server invented the task,
  closed it in the same millisecond and answered 200, so a caller couldn't tell
  a real close from a miss, and the miss was billed as a `CloseTask` action
  (sdk-feedback 0046 B). A 404 creates nothing and isn't billed. A genuine
  repeat close still succeeds with `alreadyClosed: True` and still isn't
  billed.
- Every task row from `list_tasks` / `get_task` / `close_task` carries
  `stub: True` (0046 C, interim). The rows are synthesized, not read from
  pegII. Treat the data as placeholder until the flag is gone.
- No SDK code changed. The behavior change is server-side; this release
  documents it in the docstrings and README.

## 0.48.0

### Added — retire a published workflow

- `retire_workflow(name, version=None)` and the CLI command
  `pegasus-workflows retire <name>[@version]` retire every version of a
  workflow your tenant published, or one version (sdk-feedback 0032).
- Retiring is soft. The rows and their execution history stay. A retired
  version is no longer listed, fetched, run, forked, downloaded or triggered,
  and re-pushing the same `name@version` still 409s.
- Only the owning tenant can retire. A platform (GLOBAL) workflow needs a
  platform-tenant key with `UploadWorkflow`; any other tenant gets 403.
- The server refuses, retiring nothing, while any named version has an
  **enabled** trigger or a queued/running execution from any tenant. The new
  `WorkflowInUse` error (a `PegasusApiError`, exported from the package)
  carries `enabled_triggers` / `open_executions` naming them.
- Tenant forks are separate rows and keep running; the result reports
  `forkCount`.
- `list_workflows(include_retired=True)` also lists retired rows. Every row now
  carries `status` (`ACTIVE` | `RETIRED`) and `retiredAt`.

## 0.47.0

### Added — rating `display` and `scaleLabels` on feedback forms

- A `rating` question takes an optional `display` (sdk-feedback 0033 A):
  - `"numeric"` (the default, numbered buttons, as before).
  - `"faces"`: least to most satisfied, at most 7 points. A wider scale fails
    `validate`.
  - `"stars"`: a star bar.
- An optional `scaleLabels` captions scale points, e.g.
  `{"1": "Very poor", "5": "Excellent"}`. The two ends show under the scale,
  and each labelled point's caption is part of its accessible name.
- The submitted answer is still the integer, so `feedback.submitted` consumers
  are unaffected. Forms without `display` render exactly as before.

### Changed — feedback form keys are strict

- `validate_feedback_form` / `publish_feedback_form` (and the CLI) now reject
  an unrecognized question key for its type (e.g. `display` on a `text`
  question, or a typo) and any top-level definition key other than
  `questions`. The error names the key (sdk-feedback 0033 B).
- Before, such keys validated clean and were ignored, so a `valid` result said
  nothing about whether a field would be honored.
- **Already-published versions are not re-validated** and keep working. Only
  the next `validate`/`publish` of a definition carrying a stray key fails.
- Nothing dropped `display` on publish or pull before this release either: the
  definition is stored and returned as authored. The field simply had no
  effect.

## 0.46.0

### Changed — `shipment_status_update`: optional cost components + an order binding

- **The six `shipments[].surveyed*` cost components are optional** on the
  `shipment_status_update` canonical contract (sdk-feedback 0043). A partner
  that sends one total maps `estimatedTotalCost` and leaves all six out. You no
  longer have to point each one at a path that never exists. An omitted
  component counts as nothing in the fallback sum, exactly like `null`.
  Configs that map all six behave the same as before. **This is canonical-only:**
  the external mapping is untouched. A partner body that still reads a
  component gets `null` for it, as before, so nothing changes on the wire unless
  you also drop it from `external-mapping.json`.
- **`get_floor` / `list_floors` return `requiredCanonicalFields`**: the subset of
  `canonicalFields` a mapping must produce. Anything else may be left out.
- **`shipment_status_update` declares a correlation binding to `"order"`**
  (sdk-feedback 0045). `put_projection(..., local_entity_type="order",
local_entity_id=<pegII order number>)` now returns `outcome: "created"`
  instead of `unsupported`, and `get_correlated_state(id, "order", "order", n)`
  reads the cache by your order number. The floor publishes it as
  `get_floor(...)["projection"]["localEntityType"]`.
- **Under `--dry-run` and `pegasus_workflows.testing`, `put_projection` with a
  binding returns `correlation: {"outcome": "dryRun"}`.** Before, the key was
  missing, so an author's correlation check could never fire in a rehearsal.
  Without a binding the key is still absent.

### Fixed — `put_projection` docs

- `correlation` is documented as the object the server returns,
  `{"outcome", "error"?}`. It was documented as the bare outcome string, so
  `row["correlation"] == "created"` was always false.
- `state` is documented as an opaque blob in the partner's own shape (for an
  outbound integration, the external body). `entity_type` and `state` are both
  documented as free-form: neither is validated.
- **`prior` stays in the docs, because it is real.** sdk-feedback 0045 D found
  no `prior` parameter on `PegasusClient` and concluded nothing implements it.
  There is no client parameter, but the coupling is real on the server: the
  validate endpoint, called without `prior`, loads the cached state by the
  floor's projection key and runs it through the integration's input mapping
  as `prior`. A state that doesn't fit is silently treated as no prior. The
  docstring now says that, and that no built-in floor's facts read `prior`
  today.

## 0.45.1

### Changed — `list_salesmen` returns the live directory

- `list_salesmen()` used to return an empty list: the platform had no pegII
  directory to read. It now reads every salesman in the tenant's default
  company, live from the site (`GET /api/v1/pegii/salesmen`, all pages). No
  SDK code changed; this release documents the new behaviour.
- **It can now fail where it used to return `[]`:** 503
  `PEGII_CAPABILITY_MISSING` on a site whose pegII API build predates
  `pegii.salesmen.list.v1`, and 502 on a site that is unreachable or not yet
  set up to accept the platform's credential. Catch `PegasusApiError` if an
  Automation should carry on without it.
- Directory rows carry no `avlCode`, `title`, `extension`, `agencyCode`,
  `roles` or `startDate` (null). `get_salesman(id)` still returns the full
  record.

## 0.45.0

### Added — update or pause a trigger without deleting it

- `update_trigger(workflow_id, trigger_id, enabled=, event_type=, filter=,
cron_expression=)` (`ManageWorkflowTriggers`). It sends only the fields you
  pass to `PATCH /api/v1/workflows/{id}/triggers/{triggerId}`. `kind` is
  immutable. Passing no fields raises `ValueError` without calling the API.
- CLI: `pegasus-workflows schedule disable|enable <workflow> <trigger-id>`
  pauses or resumes any trigger, EVENT as well as SCHEDULE. A disabled
  trigger is kept but never fires.
- Before this, the only way to stop a trigger from the SDK was to delete it.

## 0.44.0

### Added — skip cleanly when the tenant has no SMS channel

- `SmsChannelNotConnected` (a `PegasusApiError` subclass, exported from
  `pegasus_workflows`). `send_sms` raises it when the tenant has no active
  RingCentral connection (HTTP 404 `SMS_NOT_CONNECTED`). Catch it so an
  Automation can skip the text and end COMPLETED instead of FAILED. Existing
  `except PegasusApiError` handlers still catch it.
- Other failures are unchanged plain `PegasusApiError`s, deliberately including
  the router's generic 404 `NOT_FOUND` (a misroute) and 503
  `SERVICE_UNAVAILABLE` (SMS disabled platform-wide).

### Changed — API

- `POST /api/v1/sms/send` returns `code: "SMS_NOT_CONNECTED"` (was the generic
  `"NOT_FOUND"`) for "no active RingCentral connection". The status is still 404.
  Code that matched `NOT_FOUND` on this endpoint should catch
  `SmsChannelNotConnected` instead.

## 0.43.0

### Added — usage summary and the billable-action contract

- `get_usage_summary(year=None)` (`ReadUsage`) — the tenant's billable automated
  actions against its plan: `plan`, `pool`, `usedTermToDate`, `remaining`,
  `overageActions`, a linear `projectedAtTermEnd` (an estimate), and
  `byMonth` / `byAction` / `byWorkflow`. A read: fixture-served by the offline
  harness, live under dry-run. API: `GET /api/v1/usage/summary?year=YYYY`.
- README + MCP guidance: **"What counts as a billable action"** — counted:
  `send_sms`, `send_email`, `mark_text_message_read`, `close_task`,
  `deliver_to_external` (partner accepted), mutating `call_external`; free:
  reads, workflow state, runs, `emit_event`, dry runs, non-2xx responses and
  idempotent replays (so a retry with the same `dedup_key` is free).

## 0.42.0

### Added

- `send_email(to, subject, body, cc=, body_type=, dedup_key=)` (`SendEmail`) —
  internal email through the tenant's on-premises Pegasus server (its SMTP
  account). Recipients must be on the tenant's allowed domains (Settings →
  App → Operations); ≤ 10 recipients, ≤ 100 KB body, a per-tenant daily limit;
  `dedup_key` idempotency like `send_sms`. API: `POST /api/v1/email/send`.

## 0.41.0

### Added

- `mark_text_message_read(message_id)` (`UpdateTextMessage`) — mark a captured
  inbound text read at RingCentral, which owns read state (the desktop app
  mirrors it, so this clears a coordinator's unread badge). Idempotent
  (`alreadyRead`). API: `POST /api/v1/sms/messages/{id}/read`.

## 0.40.0

### Added — SMS opt-outs, send idempotency, inbound message read

- **Opt-outs are enforced platform-wide.** An inbound text whose first word is
  STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, REVOKE or OPTOUT records an
  opt-out for that number (per tenant); START / UNSTOP opts back in. Every send
  to an opted-out number is refused with HTTP 409 `SMS_OPTED_OUT`, as is a
  send RingCentral rejects as opted out (`SMS-*-413`, then recorded).
  New: `get_sms_opt_out(phone)` (`ReadSmsOptOut`) and
  `record_sms_opt_out(phone, opted_out=, source=)` (`ManageSmsOptOut`).
- `send_sms(..., dedup_key=)` — a retried send with the same key returns the
  first send (`alreadySent: true`) instead of texting again. New 409 codes:
  `SMS_SEND_IN_PROGRESS`, `SMS_SEND_IN_DOUBT`, `IDEMPOTENCY_KEY_REUSED`. Calls
  without a key behave exactly as before (the response gains `alreadySent`).
- `get_text_message(message_id)` (`ReadTextMessage`) — re-read the message an
  `sms.received` event points at; `None` if unknown; `bodyPurged` after 72h.
- API: `POST /api/v1/sms/send` (now in `/openapi.json`), `GET
/api/v1/sms/messages/{id}`, `GET /api/v1/sms/opt-outs/{phone}`, `POST
/api/v1/sms/opt-outs`.

### Changed

- Sends to an opted-out number now fail with 409 where they previously went to
  the provider. This applies to feedback-request SMS too.

## 0.39.0

### Added — workflow state with atomic claims and compare-and-set

A tenant-wide key/value store for state an Automation keeps for itself (send
ledgers, idempotency claims, per-day reservations), shared across overlapping
runs and cooperating Automations. Requires `ReadWorkflowState` /
`WriteWorkflowState` in `required_actions`.

- `get_workflow_state(namespace, key)` → row or `None`.
- `list_workflow_state(namespace, prefix=, updated_since=, page_size=)` — follows
  every page.
- `put_workflow_state(namespace, key, state, if_absent=, expected_version=)` —
  `if_absent=True` is an atomic claim (exactly one concurrent caller wins);
  `expected_version=N` is a compare-and-set. A lost condition raises the new
  `WorkflowStateConflict` (a `PegasusApiError`, HTTP 409) carrying `.current`.
- `delete_workflow_state(namespace, key, expected_version=)`.
- API: `GET/PUT/DELETE /api/v1/workflow-state/{namespace}/{key}` and
  `GET /api/v1/workflow-state/{namespace}` (in `/openapi.json`).

### Changed — "workflow" the product is now "Automation"

The platform is introducing a new, separate capability — long-running,
durable, event-driven **Workflows** (real Temporal workflows with signals,
queries, and waits) — and reserving the word "Workflow" for it. What this SDK
has always published and run is being renamed, in user-facing text only, to
**Automation**: a short, sandboxed run (≤900 s, one unit of work, no
signals/queries/`wait_condition`) fired from a trigger (event, schedule, or
manual run).

This is a **presentation-only** rename. Nothing that code depends on changed:
the `pegasus-workflows` PyPI package and CLI binary, the `pegasus_workflows`
module, the `pegasus-workflows.toml` manifest (including its `[[workflow]]`
table), decorators (`@pegasus_workflow`, `@workflow.run`), CLI command and
flag names, `pegasus://` MCP resource URIs, JSON field names (`workflowId`,
`consumerKind: "workflow"`, …), and Cedar-style action/role names
(`ReadWorkflowSecret`, `workflow_developer`, …) are all unchanged. Updated:
the README, CLI `--help` text and error messages, and the MCP server's
guide/reference resources, which now say "Automation" wherever they mean the
published/run thing, and reserve "workflow" for the underlying Temporal
construct. The README's authoring guide also gains an explicit note that an
Automation is authored as a Temporal workflow class but runs as a single
sandboxed unit, so the "coming later" long-running Workflow capability isn't
confused with what ships today.

## 0.38.2

### Documented — the `sms.received` event

The platform now emits a built-in `sms.received` event for every new inbound text
on a tenant's connected RingCentral number; bind a workflow to it with an `EVENT`
trigger (`create_trigger(..., kind="EVENT", event_type="sms.received")`). The
payload carries `fromNumber`, `toNumber`, `body`, `rcCreationTime` and ids. See
README → "Receiving an SMS". No API/CLI behavior change: `create_trigger` already
accepted any event name. What ships is discoverability — the README and the MCP
`pegasus://guide/input-contract` resource now list every built-in event type and
document the `sms.received` payload.

## 0.38.1

### Fixed — the CLI now runs on Windows

`pegasus-workflows setup` crashed on Windows with
`AttributeError: module 'os' has no attribute 'fchmod'`, on the **first command a
new author runs**. `write_profile` re-tightened the credentials file through
`os.fchmod`, which does not exist on Windows before CPython 3.13 — and this
package supports 3.11+. No credential file could be written at all, so `setup`,
`configure`, and everything downstream of a stored profile were unusable; the
only workaround was hand-authoring `~/.pegasus/credentials`.

`os.fchmod` is now called only where it exists. On Windows the credentials file
is protected by the inherited ACL of the per-user `%USERPROFILE%` directory
instead of a POSIX mode. The POSIX behavior is unchanged and still verified: a
fresh file is `0600`, and a pre-existing looser file is re-tightened to `0600`
before the token is written.

Two latent Windows bugs found alongside it and fixed in the same pass:

- **Credentials could be written unreadable.** `os.open` without `O_BINARY`
  returns a text-mode fd on Windows whose CRT layer translates `\n`, while the
  `TextIOWrapper` above it translates as well — the file lands with `\r\r\n`,
  and `tomllib` then rejects the stray `\r`. Every command after `setup` would
  have failed to read the profile that `setup` had just written.
- **Non-ASCII text could be mangled or raise.** Eight `read_text()` /
  `write_text()` calls in `feedback-form` and `integration-config` omitted
  `encoding=`, falling back to the platform locale — UTF-8 on Linux/macOS but
  cp1252 on Windows. A non-ASCII form title or message template raised
  `UnicodeDecodeError` on read or was silently corrupted on write.

### Added

- **Windows CI.** A `windows-latest` job now runs ruff + the full SDK test suite
  on every change, so the platform claim is gated rather than asserted. It
  deliberately does not force `PYTHONUTF8`, since the runner's default codepage
  is what catches a missing `encoding=`.
- **`Operating System ::` classifiers** on the package, and a **Supported
  platforms** section in the README covering PowerShell venv activation, the
  Windows credential-permission model, and Docker Desktop for
  `pegasus-workflows test`.

## 0.38.0

### Fixed — the publish gate now enforces `inputFieldRoots` (sdk-feedback 0042)

`get_floor` documented the floor's input roots as enforced ("a `$from` reading an
un-listed sibling … is rejected by the gate"). They were checked only at **order
scope**, and every read inside `$each` was skipped by construction — which is
where most of a real mapping lives, since the common shape builds the array from
`{"$from": "."}` (the order IS the single element). A `$from` pointing at a root
the floor never declares validated clean and published.

Element-scope reads are now composed with the array's own `$from` and checked like
any other, nested arrays composing left to right. A rejection names the canonical
**target** it feeds, the source as written, where it resolves to when that differs,
and the roots the floor allows. Floors that declare no `inputFieldRoots` are
unchanged — their source side stays unchecked, as documented.

This matters because the failure it catches is otherwise invisible: an
unresolvable `$from` yields `null` rather than an error, so the field is simply
absent from the partner body at runtime, and the golden corpus only notices when
some rule happens to be load-bearing on that exact field.

**Re-`validate` any config authored against an older gate** — a source typo that
passed before is a gate failure now, and was always a silently-null field.

### Added — `estimatedTotalCost` is mappable on `shipment_status_update` (sdk-feedback 0041)

The floor's fact summed six per-shipment **add-on** components (storage,
third-party, crate/uncrate). A partner sending ONE core-transport total could not
express it: no order-level target existed, the sum came to 0, and
`submit-requires-estimated-total-cost` refused the order with advice that could
not fix it.

The canonical order now carries an optional `estimatedTotalCost`, and the fact
prefers it over the sum. `??`, not `||` — an explicit `0` is honored rather than
falling back. A config that does not map the new field derives exactly what it
derived before, so this is backward-compatible by construction. `factDocs` now
describes the mapped-value-wins behavior; read it before choosing.

## 0.37.0

### Added — read a cached projection by YOUR entity id

`get_correlated_state(integration, entity_type, local_entity_type, local_entity_id)`
resolves a Pegasus entity to the partner key its cached state is stored under and
returns that state with it.

A projection is keyed by the **partner's** identifier, so "the cached settlement
for shipment S" was previously inexpressible: you needed their key to read the
cache and only learned it by fetching, which made the cache dead weight on the
read path.

`put_projection` gained optional `local_entity_type` + `local_entity_id`, which
write the binding alongside the state. You supply the local id because the
partner's payload does not contain it; the floor declares which **kind** of
entity its records describe and the server validates the type against that, so a
typo cannot bind a settlement to a `"vehicle"`.

Three return states from `get_correlated_state`, and the last two are
deliberately distinct: `None` (no binding — searching the partner's API is the
only way to find one), a row with `"projection": None` (binding outlived its
cached state — you know `entityKey`, so fetch it directly), or a row with the
cached state.

Correlation never fails the write. The cached state is the durable artifact and
the binding is an index into it, so when a correlation is requested the returned
row carries a `correlation` key reporting `created` / `unchanged` / `rebound` /
`conflict` / `rejected` / `unsupported`. **Check it if you depend on reading back
by local id.** Supplying only one of the two arguments raises `ValueError` before
any request is made — a half-binding would report success while leaving the cache
unreachable by local id.

`fake_client` serves `get_correlated_state` keyed by the local entity id, and
returns `None` for an unstaged id so the miss path is exercisable without a
fixture — the same contract `get_projection` already had.

Requires the platform side (`#648`). Against an older API the call 404s, which
the SDK surfaces as `None`.

## 0.36.3

Documentation only — no API, CLI, or behavioral change in the SDK itself. The
behavior it documents is a platform fix shipping alongside (sdk-feedback 0034).

### Documented — publish→run is deterministic, and `@version` is honored

A tenant runner used to prepare workflows **once, at task startup** — the latest
version per workflow _name_ — and serve every execution from that memo for the
task's whole life. Since the dispatcher reuses one runner task per tenant, that
meant a version published while a task was warm could not run at all, an explicit
`@version` was quietly ignored, a brand-new workflow name failed outright, and the
only remedy was to end the task (wait out its idle window, during which every
check you made renewed the lease, or have an operator stop it). Every signal —
`push`, `get_workflow`, the downloaded artifact, a `COMPLETED` execution — said
the new code was live while old bytes ran.

The runner now resolves the published row **per execution** and installs that
artifact on demand, so:

- a version published seconds ago runs on the next execution, with no waiting;
- `pegasus-workflows run name@version` executes that version even when a newer
  one exists;
- a workflow name first published after the runner started is runnable;
- and a row that cannot be installed **fails the run** rather than silently
  executing whatever else is on disk.

Execution rows now also carry `workflowName` / `workflowVersion` alongside
`workflowId`, so the build that ran is readable straight off
`client.get_execution(...)` / `pegasus-workflows executions show` instead of
requiring a second `get_workflow` call — or, as it took in the field, diffing
runtime behavior against a downloaded zip.

## 0.36.2

Documentation only — no API, CLI, or behavioral change. Discovery surfaces for two
platform changes shipping alongside this release (sdk-feedback 0039 + 0040).

### Documented — dates are expressible in `mapping.json`

`coerce` gained `toDateOnly` (→ `YYYY-MM-DD`) and `toIsoDateTime`
(→ `YYYY-MM-DDTHH:mm:ss`), which closes sdk-feedback 0039: a partner documenting its
own date format was previously unreachable from a published config, because `$map`
is a finite lookup and "truncate any datetime to its date part" would need one entry
per representable date. Both coercions are wall-clock truncations — a trailing
`Z`/offset is dropped rather than applied, so the day can never shift — and both are
null-safe (`null`, an absent path, `""`, or an unparseable date yields `null`).
`coerce` runs after `$map`, so one leaf nulls the .NET min-date sentinel and formats
every real date.

The vocabulary itself is fetched live: `client.get_mapping_schema()` /
`GET /api/v1/integrations/mapping-schema` now carries a `description` on the
`coerce` directive spelling out those semantics, and the schema `$id` is bumped to
`…/integration-mapping/v3.json` so a validator pinned to v2 rejects (rather than
ignores) a document it cannot reproduce. The README's authoring section and the
`pegasus://reference/integration-config` MCP resource enumerate the leaf directives
and the date rules.

### Documented — milestone `estimated` halves are mappable

The `shipment_status_update` floor modeled `packDate1`/`loadDate1`/`deliveryDate1`
as `{actual}` only, so the estimated half a partner documents (and the native
`KeyMoveDates.<milestone>.Planned` supplies) had no canonical home; a per-shipment
`surveyDate` had none either. Both are now declared (sdk-feedback 0040), so
`client.get_floor("shipment_status_update")` lists
`shipments[].{surveyDate,packDate1,loadDate1,deliveryDate1}.estimated` among
`canonicalFields`. No SDK change was needed — `canonicalFields` is served from the
floor's live contract.

**Facts are unchanged.** Every `shipmentsWith…Actual` count still derives from
`.actual` alone, so a planned-but-not-actual date still counts as absent and a
milestone rule keeps its exact meaning. An `estimated`-bearing fact, if ever wanted,
would be a separate additive catalog entry.

## 0.36.1

Documentation only — no API, CLI, or behavioral change.

### Documented — when delivery stops being the right tool, and reaching for `call_external`

Resolves sdk-feedback 0037, which asked for a per-request `path` on
`deliver_to_external` so a partner needing a sub-route could be reached. Adding it
would not have unblocked the case that prompted it: delivery always sends
`Authorization: Bearer <SEND_API_KEY>` and fails outright when that secret is
unset, so a partner authenticated by two credential headers and no bearer stays
unreachable with or without `path`. The coherent version — path _plus_ optional
auth — is `call_external` with `method="POST"`, which already exists and already
satisfies every criterion the item lists.

So the answer is a documented boundary rather than a second way to spell the same
call. `deliver_to_external` is now explicit that it is **deliberately** one fixed
`POST` to one URL with one bearer, that this narrowness is what buys its two-entry
setup, and that `call_external` is the move the moment you need a per-request path,
a non-bearer credential, or more than one credential header. Stated in the method
docstring (which is also what `pegasus://reference/api` serves, by introspection)
and in the README's delivery section.

The item's open question — whether two credential headers should become an
`AUTH_MODE=client_id_secret_headers` — is answered in the README: no. Auth modes
name one platform-managed credential scheme; a second header is caller-specific
and belongs in `secret_headers`, which has taken caller-supplied credential headers
since 0.35.0. There is a worked two-header example there now.

The header half of 0037 needed no change: `headers` / `secret_headers` shipped on
both `call_external` and `deliver_to_external` in 0.35.0, after the item was filed
against 0.34.0. Its remaining criteria hold and are covered by platform tests — a
missing secret key 404s naming the key, `AUTH_MODE=none` sends no `Authorization`,
and dry-run capture cannot leak a value because `secret_headers` carries key
_names_ resolved server-side, so the credential never reaches the SDK at all.

### Documented — the authoring repo's `CLAUDE.md` is a discovery surface again

0.36.0 dropped it from the README's four-surface list, on the mistaken belief that
no such file existed — it does, in the workflow-authoring consumer repo, which a
search of platform source cannot see. Restored, and now worded to say where it
lives so the lookup isn't repeated.

## 0.36.0

### Added — read back which declared secret/config keys are actually set

Since 0.32.0 a workflow manifest could declare `required_secrets` /
`required_configs`, and since 0.33.0 an integration config could too. But that was
only the **write** half: the platform resolves those declarations against the
tenant's store and answers which keys are still missing, and the SDK had no way to
ask. The resolved state was reachable only through the generic `api_get()` escape
hatch, and the docs printed a raw endpoint URL — a capability in the API that was
not reachable through the SDK is a gap, not a feature.

- `PegasusClient.requirements_summary()` — every visible workflow's declared keys,
  each tagged present/missing.
- `PegasusClient.integration_requirements_summary()` — the integration twin.
- `pegasus-workflows requirements [--missing-only] [--json]` — merges both planes
  into one listing. When your token can read only one of them the command **says
  so** instead of reporting a partial answer as complete; when it can read neither
  it exits non-zero rather than printing a reassuring empty result.

Presence only — a value is never returned by either endpoint. Provision what is
missing with `pegasus-workflows secrets set` / `config set`.

### Fixed — forking or rolling back an integration config dropped fields

`POST /integrations/:id/config/fork` and `.../config/rollback/:version` both
re-publish a source row as a new version, but neither carried `inbound`,
`requiredSecrets`, or `requiredConfigs` — each was added to the direct publish path
without updating the two copy-forward paths. Consequences:

- a forked overlay declared **no** required keys, so the tenant's present/missing
  view went blank for the integration they had just adopted;
- worse, a forked or rolled-back overlay lost its `inbound` block, and since a
  tenant overlay wins over GLOBAL at resolve time, that **downgraded the partner's
  ingress ack** to the generic `{status:'accepted'}`.

Both paths now carry every stored field. No backfill is needed: re-fork with
`--force` (`fork_integration_config(force=True)`) to re-sync an overlay that was
created while the fields were being dropped.

## 0.35.0

### Added — custom request headers, `AUTH_MODE=apikey`, timeouts and 429 retry

Before this release, `call_external` sent a fixed header set: `Accept`,
`Authorization`, `Content-Type`. Nothing else was expressible. That made an entire
class of partner uncallable — one fronted by **Azure API Management**, where the
credential is a _named header_ (`Ocp-Apim-Subscription-Key`) rather than a bearer,
and per-request identity headers are routine.

**`AUTH_MODE=apikey`** sends the `API_KEY` secret as the header named by config
`API_KEY_HEADER`, defaulting to `Ocp-Apim-Subscription-Key`. The full set is now
`oauth2_client_credentials` (default) · `bearer` · `apikey` · `none`.

**Two header maps on `call_external` and `deliver_to_external`**, split by trust
level — pick by whether the value is a credential:

```python
client.call_external(
    "atlas_estimating",
    method="GET",
    path="/Estimating/Order/12345",
    headers={"On-Behalf-Of": "jdoe"},                  # literal, non-secret
    secret_headers={"X-Partner-Token": "PARTNER_TOKEN"},  # secret KEY NAME
)
```

`secret_headers` values are secret _key names_; the platform resolves them from
the encrypted store, so a credential never appears in workflow source, logs, or a
captured dry-run payload.

`Authorization`, `Host`, `Content-Length` and `Content-Type` are rejected with a
`400` through either map — allowing an override would let a workflow bypass
`AUTH_MODE`. Header names must be RFC 7230 tokens and values may not contain
CR/LF.

**Full response headers.** `headers` in the result is now _every_ partner response
header (lowercase keys, `set-cookie` removed), not just `content-type`. That makes
`retry-after`, `etag`, and vendor diagnostics like `x-ms-request-id` /
`ocp-apim-trace-location` readable — the last of which is often the only
identifier a gateway operator can act on.

**Timeouts.** Every attempt is bounded by config `REQUEST_TIMEOUT_MS` (default
30s, clamped to [1000, 60000]) and raises a **`504`** on expiry. Previously there
was no timeout at all: a partner that accepted the connection and went quiet burned
the whole request budget.

**Throttling.** A `429`/`503` is retried up to config `MAX_RETRIES` (default 2,
clamped to [0, 5]), honoring `Retry-After` capped at 10s, else exponential backoff.
**Only idempotent requests are retried** — `GET`/`HEAD`/`OPTIONS`, or an explicit
`mutating=False`. A `POST` is never auto-retried, because a repeat could
double-write at the partner. The new `attempts` field reports how many HTTP
requests were actually made.

### Changed

- `deliver_to_external` now returns `headers` alongside `{delivered, status,
response, dryRun}`.
- `deliver_to_external`'s `headers_config` is documented as **non-secret only** —
  it reads a config row, whose value is stored in plaintext. Use `secret_headers`
  for credentials. The argument still works unchanged.
- Both methods send a `timeoutConfig` field, so the request payload differs from
  0.34.0. No caller-visible behavior change.

## 0.34.0

### Added — a floor now says what each fact MEANS (`factDocs`)

`get_floor()` / `list_floors()` (and the `pegasus://reference/floors` MCP resource)
now carry `factDocs` — fact name → one line — alongside `factCatalog`. A name and a
type don't say what a fact counts, and floors have grown families of
near-identically-named facts, so an author picking between them was guessing.

Read it before writing a rule. Two things it tells you that nothing else could:

- Facts that **count related records** carry "at least one" semantics, so you forbid
  the milestone with `{"op": "lte", "value": 0}`.
- Two count predicates AND-ed in one rule are evaluated **independently** — with 2+
  related records, one may satisfy the first and a _different_ one the second. Where
  the values must belong to the same record, the floor publishes a **paired** fact
  (e.g. `shipmentsWithLoadDeliveryActual` rather than AND-ing
  `shipmentsWithLoadActual` + `shipmentsWithDeliveryActual`).

The `shipment_status_update` floor also gained per-date milestone facts
(`shipmentsWithPackActual`, `shipmentsWithLoadActual`, `shipmentsWithDeliveryActual`,
and the paired `shipmentsWithLoadDeliveryActual`), so a config can require the dates a
partner actually has — a load-without-pack move (the shipper packed) can reach
`In Progress` without a fabricated pack date. Purely additive: the composite
`shipmentsWithPackLoad…` facts are unchanged and every published config keeps working.

Server-side (no SDK change needed to consume it): `GET /api/v1/integrations/floors`
and `/floors/{floorId}` include `factDocs` when the floor documents its facts.
Addresses sdk-feedback 0035.

## 0.33.0

### Added — declare an integration's required secrets/configs

The integration-config counterpart to 0.32.0's workflow feature. An integration
config can now declare the specific secret/config **keys** it reads at runtime —
e.g. the `SEND_API_KEY` + `SEND_URL` that `deliver_to_external` uses — via
`required_secrets` / `required_configs` on `validate_integration_config` /
`publish_integration_config` (each a list of `{key, group?, description?}`), or as
`requiredSecrets` / `requiredConfigs` in the config directory's `meta.json` (the CLI
`pull` round-trips them). Informational — the runtime read still resolves lazily —
but it surfaces a present/missing view on the integration's detail page and the
Settings → Developer → Configs summary.

- Resolved status for every integration is served at
  `GET /api/v1/integrations/requirements-summary` (presence only — never values).

## 0.32.0

### Added — declare a workflow's required secrets/configs

A workflow manifest can now declare the specific secret/config **keys** it reads
at runtime, via `required_secrets` / `required_configs` in `pegasus-workflows.toml`
(each a table with a required `key`, optional `group` defaulting to `"global"`,
and optional `description`). This is informational — the runtime read still
resolves lazily via `get_secret`/`get_config` — but it lets the tenant see up
front which values a workflow needs and whether they are set, surfaced as badges
on the workflow's detail page and a "keys still needed" summary in
Settings → Developer → Configs.

- New `Requirement` dataclass and `Manifest.required_secrets` / `required_configs`
  (validated in lockstep with the server's `RequirementSchema`).
- `Manifest.to_api_manifest()` emits `requiredSecrets` / `requiredConfigs`.
- Resolved present/missing state for all visible workflows is served at
  `GET /api/v1/workflows/requirements-summary` (presence only — never values).

## 0.31.0

### Added — feedback (magic-link surveys)

Solicit feedback from customers/drivers via a tokenized capability link, parse the
response, and route it into a workflow. A tenant authors a versioned form; a
workflow mints a per-recipient link and sends it; a submitted response emits the
built-in `feedback.submitted` domain event a workflow EVENT trigger fires on.

- **`PegasusClient.create_feedback_request(form_key, *, subject_type, subject_id,
ttl_hours=None, channel=None, to=None)`** — the mint primitive. Returns
  `{requestId, url, expiresAt}`; pass `channel="sms"` + `to` to also send the
  rendered link through the tenant's RingCentral connection (the response then
  carries a `delivery` sub-object; a send failure never loses the link). Gated by
  the new `CreateFeedbackRequest` action (granted to `workflow_runtime`).
- **`PegasusClient.get_feedback_request(request_id)`** — poll a request's status
  (`PENDING` → `SUBMITTED`, with the `response` payload).
- **Form authoring** — `validate_feedback_form` / `publish_feedback_form` /
  `get_feedback_form` / `list_feedback_forms` / `list_feedback_form_versions` /
  `rollback_feedback_form`, gated by the new `ManageFeedbackForms` action. Question
  types: `rating`, `number`, `text`, `select`, `boolean`.
- **New CLI group `pegasus-workflows feedback-form`** — `validate` / `publish` /
  `pull` / `versions` / `rollback`, mirroring `integration-config`. The editable
  surface is `form.json` (`{title, definition}`) + optional `message.txt`.

The whole surface is server-gated behind `FEEDBACK_ENABLED` (404 when off). Email
delivery is not in this release (SMS only).

## 0.30.0

### Added — re-sync a forked integration config (`fork_integration_config(force=True)`)

Completes the withdrawal/refresh story 0.29.0 started: a tenant overlay could be
_dropped_ (`delete_integration_config`) but never _rebased_ on a newer GLOBAL
(sdk-feedback 0030 part B).

- **`PegasusClient.fork_integration_config(integration_id, force=False)`** — the new
  `force` flag turns the one-shot fork into a re-sync. Without it, a tenant that
  already owns an overlay gets `409 CONFLICT`, so an overlay forked from an old
  GLOBAL could never pick up upstream fixes except by hand-republishing a copy that
  then tracks nothing. With it the overlay is re-seeded from the **current** GLOBAL
  as a **new version** — prior versions stay in
  `list_integration_config_versions` and remain reachable via
  `rollback_integration_config`, so a refresh you regret is reversible. (Contrast
  `delete_integration_config`, which hard-drops the whole lineage so the tenant
  re-inherits GLOBAL live.) The `409` now names `force=true` as the way forward.
- **`pegasus-workflows integration-config fork <id> [--force] [--yes]`** — fork had
  no CLI surface at all; it is now alongside `publish`/`pull`/`versions`/`rollback`/
  `delete`. A plain fork is additive and runs unprompted; `--force` confirms first
  (it demotes the tenant's current config), and `--yes` skips that for CI.
- The publish gate re-runs against the current floor either way, so neither a fork
  nor a refresh can resurrect a GLOBAL config the contract has outgrown (`422`), and
  the platform tenant still cannot fork its own GLOBAL (`400`).
- Platform: `POST /api/v1/integrations/{integrationId}/config/fork?force=true`, gated
  by `PublishIntegrationConfig` + `INTEGRATION_CONFIG_PUBLISH_ENABLED` (the same gate
  as publish) and documented in the OpenAPI spec, including the `409`. A forced
  refresh logs `refreshedFromVersion` so a re-sync is distinguishable from a seed.

## 0.29.0

### Added — delete a published integration config (`delete_integration_config`)

Closes the gap that a published integration config could never be withdrawn — only
superseded (sdk-feedback 0031, plus 0030's tenant-overlay half).

- **`PegasusClient.delete_integration_config(integration_id, force=False)`** and
  **`pegasus-workflows integration-config delete <id> [--force] [--yes]`** — ONE
  verb, scoped by _who_ calls it, removing only the config lineage the caller's own
  tenant owns:
  - **platform tenant → the GLOBAL config.** Retires a placeholder or renamed id
    (e.g. `demo_partner` after a rename to `weichert`) so it stops resolving, drops
    out of `list_integrations()`, and can no longer be forked — instead of living
    forever as an orphan next to the real id.
  - **any other tenant → its own TENANT overlay.** Afterwards
    `get_integration_config(id)` returns the platform GLOBAL again, so a tenant on a
    stale overlay can re-inherit upstream instead of hand-republishing a copy that
    never tracks GLOBAL.
- **Irreversible by design**: the ENTIRE version lineage is hard-deleted, so
  `list_integration_config_versions` comes back empty and `rollback` cannot undo it;
  a later publish starts again at `v1`. The CLI confirms before acting (`--yes`
  skips it for CI).
- **Dependency guard**: deleting a GLOBAL that other tenants still overlay is
  refused with `409 DEPENDENTS_EXIST` (reporting the count) unless `force=True` /
  `--force`, which acknowledges them but never touches their rows.
- An id that also has a **built-in** definition in platform code keeps resolving to
  that code baseline afterwards (still listed, `published: false`) — a built-in is
  code, not configuration. A config-only id disappears entirely: `get`,
  `map_from_external` and `fork` all return 404.
- Platform: `DELETE /api/v1/integrations/{integrationId}/config`, gated by
  `PublishIntegrationConfig` + `INTEGRATION_CONFIG_PUBLISH_ENABLED` (the same gate
  as publish) and documented in the OpenAPI spec. Dry-run captures the call as a
  `PublishIntegrationConfig` mutation instead of sending it.

## 0.28.0

### Added — pegII salesman reads (`get_salesman` / `list_salesmen`)

- **`PegasusClient.get_salesman(salesman_id)`** and **`list_salesmen(**params)`** —
  read the legacy pegII (MoveManager) **salesman** (the sales user / employee tied
  to an order) over the WireGuard tunnel, alongside the existing `get_order`/`get_task`pegII bridge.`get_salesman`re-fetches authoritative salesman detail
  from the code carried on an order;`list_salesmen`accepts an`active` filter.
  Both require the new **`ReadSalesman`** action in the workflow manifest
  `required_actions`. Returns `{id, avlCode, firstName, lastName, name, title,
email, extension, branch, agencyCode, roles, employeeType, active, startDate,
dateTerminated}`. Single-salesman reads are LIVE (`GET
/api/v1/pegii/salesmen/:id`); listing is reachability-probed but stub-backed
  until pegII exposes a salesman collection endpoint, mirroring `list_orders`.

## 0.27.0

### Added — dry-run a published integration against a real order id (`shape="native"`, `dry_run_integration`)

- **`get_order(order_id, shape="native")`** now returns an order's RAW serialized
  pegII payload (`{Id, Survey, InvolvedParties, KeyMoveDates, …}`) — the same shape
  a partner posts to the ingress — instead of the projected row. Feed it to
  `map_from_external` to validate a published mapping against a real order id with
  no hand-pasting. Omitting `shape` is unchanged (projected row).
- **`dry_run_integration(integration_id, order_id)`** — one call that fetches the
  native payload and normalizes it through a published integration's inbound
  mapping, returning `{canonical, valid, issues, degraded}`. Requires `ReadOrder`;
  the map step needs no manifest action.
- Platform: `GET /api/v1/pegii/orders/{id}?shape=native` exposes the raw payload
  (same `ReadOrder` gate); documented in the OpenAPI spec.

### Fixed — pegII order projection returned an `"undefined"` stub as a 200

- `get_order` (default projected shape) previously returned
  `{id:"undefined", orderNumber:"SO-undefined", customerName:null, …}` as a **200**
  for fully-populated orders — the bridge mapper read guessed native keys
  (`SaleId`, `OrderNumber`, …) that don't exist on the wire. It now reads the real
  keys (`Id`, `Survey.SerivceStatus`, `Survey.ShipperName`,
  `InvolvedParties.ShipperEmployer.Identity.Description`, `KeyMoveDates.*`) and a
  payload with no resolvable `Id` yields an honest **404**, never an `"undefined"`
  stub (sdk-feedback 0029).

## 0.26.0

### Added — floors advertise their legal mapping _source_ roots (`inputFieldRoots`)

- **`get_floor` / `list_floors` now surface `inputFieldRoots`** — the legal mapping
  source roots a `$from` may READ, present when the floor declares them. A bare
  entry (`"Survey"`) opens a whole native root; a **dotted** entry
  (`"UnusedFields.survey_received"`) opens ONLY that curated sub-path, leaving
  un-listed siblings under the same root closed. Authors can now discover which
  specific native fields are mappable instead of hitting the publish gate blind
  (`reads undeclared input field "…"`).
- Platform: the `shipment_status_update` floor opens the vetted survey-date fields
  `UnusedFields.survey_received` / `UnusedFields.survey_confirm` out of Pegii's
  `UnusedFields` junk-drawer, so an overlay can map `surveyDate` straight from
  them — no pre-map enrichment lift into `Survey.SurveyReceived`. The rest of
  `UnusedFields` stays closed. (sdk-feedback 0028)

## 0.25.0

### Added — generic read passthrough (`api_get`)

- **`PegasusClient.api_get(path, **params)`** — a read-only escape hatch that GETs
  any Pegasus API path with the caller's key and returns the full JSON body (so
  `meta`/`nextCursor`survive). Reaches endpoints without a dedicated helper —
  notably the **projection read-model**`GET /integrations/{id}/projections/{entityType}`
  (`status`/`updatedSince`/ keyset`cursor`), which `get_projection`/`list_projections` (the runtime cache) don't cover. GET-only and Pegasus-host-only
  by design (an absolute URL raises); for writes use the typed methods, which route
  through the dry-run capture path a generic call would bypass. Not stubbed by the
  offline test harness — use a typed read helper there.

### Changed — OpenAPI now documents the full `vnd_` read surface

- The served spec (`GET /openapi.json`, `pegasus://reference/openapi`) is widened
  from the authoring surface to **every `vnd_`-reachable GET route** (workflows /
  executions / triggers, pegII orders+tasks, secrets/config reads, the projection
  cache + 0026 read-model, events, blobs, integration reads), so `api_get`'s
  catalog is discoverable. A **route-coverage test** now fails CI if a new m2m GET
  route is added without a spec entry (or an explicit allowlist), keeping the spec
  from drifting.

## 0.24.0

### Added — SDK completeness (discoverability punch-list P2)

New `PegasusClient` methods for platform capabilities that existed server-side but
had no SDK accessor (all on already-granted persona actions — no policy change):

- **`cancel_execution(workflow_id, execution_id)`** / **`retry_execution(...)`** —
  drive an execution from the SDK (previously tenant-web only). `CancelWorkflowExecution` / `RetryWorkflowExecution` (workflow_developer).
- **`fork_integration_config(integration_id)`** — fork the platform GLOBAL config
  into the tenant scope (the config analog of `fork_workflow`). `PublishIntegrationConfig`.
- **`list_integrations()`** — list the tenant's configured integration ids +
  active-config summary. Backed by a new m2m route `GET /api/v1/integrations/configs`
  (the vnd\_-reachable sibling of the Cognito-only `GET /integrations`). `ReadIntegrationConfig`.
- **`get_mapping_schema()`** / **`get_inbound_schema()`** — fetch the published
  JSON Schemas for live introspection (validate a mapping / inbound block before publishing).

### Docs (P3)

- README: `schedule` + `ingress` CLI commands; a worked `emit_event` (custom-event
  chaining) example; pegII orders/tasks reads; SDK `cancel`/`retry` on executions.
- Fleshed out thin docstrings (`list_workflows`, `get_workflow`, `list_triggers`,
  `delete_trigger`, `download_artifact`) so they render fully in MCP
  `pegasus://reference/api`.
- OpenAPI gains the new SDK-relevant paths (executions cancel/retry, config fork,
  `/integrations/configs`).

## 0.23.0

### Fixed — the operational-entity read helpers now actually work under a `vnd_` key

The `list_customers` / `list_quotes` / `list_moves` / `list_invoices` helpers hit
the browser `/api/v1/*` CRUD routes, which are Cognito-only and **reject the
`vnd_` workflow-runtime key** (`from_runtime`) every SDK caller uses — so they
401'd in practice. They now read a new m2m surface **`GET /api/v1/runtime/*`**
(RBAC: `ReadCustomer` / `ReadQuote` / `ReadMove` / `ReadInvoice`, already granted
to the `workflow_runtime` persona — no policy change). Response shape is unchanged
(`{data, meta}`).

### Changed

- **`list_events(event_type)`** now takes a required event type and reads
  `GET /api/v1/events/{event_type}` (the inbound platform-event queue is keyed by
  type). The old no-arg call hit a route that did not exist.

### Removed

- **`list_inventory`** — inventory has no runtime read grant (the `workflow_runtime`
  persona deliberately omits it) and is nested under moves, so the method never
  worked. A workflow reads item-level data from the move it is processing. (No real
  caller breaks — the method 401/404'd before.)

### Added — multi-shape push partners

- **`validation.oneOf`** on the ingress `inbound` block. A partner that POSTs
  structurally different bodies to a single ingress id (e.g. ADE Abstract
  `{…, AgentNbr, StatementEntry[]}` vs Statement `{AgentStatementHdr:{AgentNbr},
PostingTickets[]}`) can now be validated: list each accepted shape under
  `validation.oneOf` and the body must fully satisfy at least one (in addition to
  any top-level `requiredPaths`/`nonEmptyArrayPaths`); a body matching none gets
  the `failure` ack. Closes the last authoring gap for ADE agent-compensation.
- **Array `dedupKeyPath`.** `dedupKeyPath` now accepts a list of dot-paths (each
  tried in order, first present wins), so each `oneOf` variant can dedup on its
  own id path.

These are platform + doc changes; the `inbound=` param is unchanged (free-form),
so no SDK signature change. Documented in the README `inbound` section, the MCP
`pegasus://reference/integration-config` guide, and the served
`GET /api/v1/integrations/inbound-schema`.

## 0.21.0

### Added — self-serve config authoring (no platform source needed)

- **Publish the ingress `inbound` block.** `publish_integration_config` /
  `validate_integration_config` gain an `inbound=` param, and the CLI
  `integration-config` reads/writes an **`inbound.json`** in the working directory
  (round-tripped by `pull`). This is the missing authoring path for the ADE
  `Result` ack + body validation (sdk-feedback 0021): the API accepted `inbound`,
  but nothing could publish it. Now `pull → edit → validate → publish` carries it.
- **Floor introspection.** `PegasusClient.list_floors()` / `get_floor(floor_id)`
  return a floor's machine-readable contract — `canonicalFields` (the only legal
  mapping _targets_) + `factCatalog` (the only legal rule _facts_) + `defaultAction`
  - `projection`. Author `mapping.json`/`rules.json` against these so the gate
    accepts them. Backed by public `GET /api/v1/integrations/floors[/{id}]`.
- **Discovery schemas.** `GET /api/v1/integrations/inbound-schema` (the publishable
  `inbound` block's JSON Schema) joins the existing `mapping-schema`.
- **MCP resources** for AI coding agents: `pegasus://reference/integration-config`
  (the full authoring guide — files, floors, `nin`, the `inbound` block, the publish
  gate), `pegasus://reference/floors` (live floor list), and
  `pegasus://reference/openapi` (the API's live OpenAPI 3.1 spec). The
  `validate_integration_config` MCP tool now accepts `floor` + `inbound`.
- **OpenAPI**: the served spec (`GET /openapi.json`, Swagger UI at `/docs`) now
  covers the integration-authoring surface (validate / map-to / map-from / config /
  floors / schemas) with the `vnd_` Bearer security scheme.

## 0.20.0

### Added

- **Runtime inbound mapping — `PegasusClient.map_from_external(integration_id, payload)`**
  (sdk-feedback/0024). The inbound mirror of `map_to_external`: runs a published
  integration's mapping _native → canonical_ and returns the normalized
  **canonical entity** plus the gate verdict — `{canonical, valid, issues, degraded}`.
  An ingest workflow (the consumer of an 0021 inbound event) uses `canonical` as
  the entity to persist and `valid` to fail closed. **Fails closed** (`404`) on an
  unknown integration / no floor, so an ingest never proceeds on an empty entity.
  Open API-key surface — no manifest action. Auto-surfaces in
  `pegasus://reference/api`.
- **Generic, reusable inbound-ingest floors** (sdk-feedback/0024) — four
  partner-neutral type floors any partner can build on via a published config
  overlay (the mapping + rules live in **configuration**, not code):
  `shipment_lifecycle_event`, `sales_lead`, `financial_settlement`,
  `document_record`. Sirva ADE is the first partner to use them (its
  `sirva_ade_*` configs reference these floors).
- **`nin` (not-in) rule operator** — the symmetric complement of `in`, so a
  config can express _"a field must be one of an allowed set"_ (the forbidden
  condition is "outside the set", e.g. `{brandPresent eq true} AND {brand nin [AVL,NVL]}`)
  without baking the value set into floor code. This is what keeps the floors
  partner-neutral: value vocabularies (brand codes, statuses, file types) live in
  the published rules, not the API.

### Changed

- **Inbound ingress ack now supports the full partner envelope** (sdk-feedback/0021):
  - The `inbound` block gains an optional **`validation`** sub-block
    (`{requiredPaths, nonEmptyArrayPaths}`): a malformed/rejected body now returns
    the partner's **failure** ack (e.g. ADE `Result{Results:"Failed", …}`) instead
    of a generic accepted ack.
  - The `ackTemplate` renderer gains a **`$map`** array directive
    (`{ "$map": "issues", "as": {…} }`) so the failure ack can shape a per-message
    array like ADE's `ResultsMessage: [{ResultsMessageCode, ResultsMessageDescription}]`
    from the structured validation issues. The success envelope
    (`Result{Results:"Success", ResultsMessageCount:0, ResultsMessage:[]}`) was
    already expressible via whole-value substitution.

## 0.19.0

### Added

- **Inbound integration ingress** (sdk-feedback/0021) — a platform-hosted endpoint
  a third party (e.g. Sirva ADE) POSTs events to, so push-only partner APIs are
  authorable without an off-platform daemon:
  - **`pegasus-workflows ingress create|rotate|list <integration>`** provisions the
    per-integration bearer (`PegasusClient.create_ingress` / `rotate_ingress` /
    `get_ingress`, gated by a new `ManageIngress` action). `create`/`rotate` print
    the URL + a **one-time token** to register partner-side.
  - The endpoint authenticates the bearer (resolving the tenant), **dedups** on an
    id derived from the payload, persists the raw body, **emits a domain event**
    (an ordinary EVENT trigger fires the bound workflow), and returns a
    **synchronous, partner-shaped ack** derived from ingestion — never waiting on
    the workflow.
  - The ack shape, dedup path, and emitted event type are **published as part of
    the integration definition** (a new `inbound` block on the integration config:
    `{ eventType, dedupKeyPath, ackTemplate: {success, failure} }`), so a tenant
    defines its partner's ADE `Result{…}` envelope itself. A definition with no
    `inbound` block falls back to a generic `{status:"accepted"}` ack.

## 0.18.0

### Added

- **Workflow blob transfer** (sdk-feedback/0025) — a workflow can stage binary
  files to upload and land binary files it fetches, without holding the bytes in
  workflow memory:
  - `PegasusClient.put_blob(bytes, content_type)` → `{blobId, size}` and
    `get_blob(blob_id)` → `bytes` / `get_blob_url(blob_id)`. Bytes stream
    **runner↔S3 directly via presigned URLs**, so they are not bounded by the API
    Lambda payload limit (up to the platform blob cap; over-cap → 413). Requires
    `WriteBlob` (put) / `ReadBlob` (get) — new Cedar actions granted to
    `workflow_runtime`. `put_blob` is a mutation (captured under `--dry-run`);
    `get_blob`/`get_blob_url` are reads (live).
  - `call_external(..., response_to_blob=True)` lands the partner response into a
    blob (returns `{blobId, ...}`), and a request `body` may reference a staged
    blob as `FileData: {"$blob": blob_id}`, resolved to the blob's bytes
    server-side. **Small-file cut** — these two paths still round-trip the bytes
    through the API Lambda (≤ ~5 MB); true 200 MB/2 GB streaming is a follow-up.
  - Blobs are tenant-scoped (a tenant can only address its own) and expire via an
    S3 lifecycle TTL.

## 0.17.0

### Added

- **`pegasus-workflows schedule` — attach cron schedules to a workflow**
  (sdk-feedback/0023). A terminal wrapper over the workflow-trigger API for the
  on-platform replacement of an external cron calling `pegasus-workflows run`:
  - `schedule create <workflow> --cron "*/5 * * * *"` / `schedule list <workflow>`
    / `schedule delete <workflow> <trigger-id>`.
  - New `PegasusClient.create_trigger` / `list_triggers` / `delete_trigger`
    (management surface, needs the `workflow_developer`/`tenant_admin`
    `ManageWorkflowTriggers` action — not a `workflow_runtime` key).
- **Documented fourth `run()` input shape — the scheduled tick** (input-contract
  guide, Shape 4): a SCHEDULE firing passes
  `arg["input"] = {"scheduledAt": "<ISO>", "schedule": "<cron>", "triggerId": …}`,
  detected by the `scheduledAt` key and distinct from event/manual/CLI-test runs.

### Note

- The platform dispatcher (already cron-aware) now emits the `scheduledAt`
  envelope (was `scheduledFor`) and applies an **overlap policy** — a scheduled
  tick is skipped while a prior run of the same trigger is still in-flight, so a
  slow run never piles up concurrent duplicates.

## 0.16.0

### Added

- **`PegasusClient.call_external` — a generic authenticated outbound HTTP caller**
  (sdk-feedback/0022). The read/arbitrary-method counterpart to
  `deliver_to_external`'s single fixed JSON `POST`: name a `method` + `path` (+
  `query`/`body`) and the platform performs the call **server-side** against the
  integration's configured `BASE_URL`, authenticating per its `AUTH_MODE`.
  - `AUTH_MODE=oauth2_client_credentials` mints, caches, and **re-mints on a
    partner `401`** an OAuth2 client-credentials token server-side (the RingCentral
    token-cache pattern, generalized), parsing an **XML `<Access>`** or JSON token
    body — so `client_id`/`client_secret` never appear in workflow code.
    `AUTH_MODE=bearer` uses a static `API_KEY` secret; `none` sends no auth.
  - Config + credentials are read from the tenant's workflow config/secret store
    by name + `group` (`BASE_URL`/`AUTH_MODE`/`TOKEN_URL` configs;
    `CLIENT_ID`/`CLIENT_SECRET` or `API_KEY` secrets).
  - **Dry-run split (sdk-feedback/0015):** a `GET` is a read and runs **live** under
    `run --dry-run`; a `POST`/`PUT`/… is a mutation and is **captured, not
    performed**. A `mutating` flag overrides the method-based default. The offline
    `fake_client` serves a `GET` from a path-keyed `reads={"call_external": …}`
    fixture and captures a mutation via the shared dry-run path.
  - Requires `required_actions = ["CallExternal"]` (a new Cedar action granted to
    the `workflow_runtime` persona). Returns `{status, ok, response, headers,
dryRun}`; auto-documented in the `pegasus://reference/api` MCP resource.

## 0.15.0

### Added

- **Integration overlays carry a floor + displayName + external shape**
  (sdk-feedback/0019 + 0020). The platform split an integration "floor" into a
  reusable per-_type_ fact abstraction and a per-_partner_ overlay that owns the
  external output shape. The `integration-config` surface now round-trips the new
  overlay fields:
  - `PegasusClient.validate_integration_config` / `publish_integration_config`
    accept optional `floor`, `display_name`, `external_shape`, `external_mapping`
    and send them (camelCase) only when provided — a plain publish is
    byte-identical.
  - The CLI reads an optional `meta.json` (`{floor, displayName}`),
    `external-shape.json` and `external-mapping.json` alongside
    `mapping.json`/`rules.json`/`corpus.json`, and `pull` now **writes** them, so a
    `pull → edit → publish` cycle no longer silently strips the floor/displayName/
    external shape. A NEW partner on an existing type is now authorable from a
    working directory alone: set `floor` in `meta.json` and `publish` a new id.
  - `map_to_external(id, data)` is unchanged — the server resolves `id → floor`.

## 0.14.0

### Fixed

- **Offline capture records now match the server-side dry-run shape**
  (sdk-feedback/0016). `pegasus_workflows.testing.fake_client` recorded a
  mutation's arguments as a positional `args` tuple plus a separate `kwargs`
  dict, with a snake_case `would_return` key — while the server-side dry-run
  client (the shape the web-UI trace renders) records a curated named `args`
  dict and a camelCase `wouldReturn`, with no `kwargs`. An offline
  `client.captured` assertion therefore did not describe a real dry-run trace.
  The fake now delegates each mutation to a real dry-run `PegasusClient`, so both
  emit the **identical** record `{method, capability, args: <named dict>,
wouldReturn}` by construction — a single helper reading `record["args"]["body"]`
  works against either. **Breaking for tests** that asserted the old offline
  shape: replace `entry["kwargs"]`/`entry["would_return"]` with
  `entry["args"]`/`entry["wouldReturn"]` (args is now a named dict). A parity
  test now guards the two shapes against future drift.

## 0.13.0

### Added

- **Dry-run execution** (spec 0015, Part A). `pegasus-workflows run <name>
--dry-run` (and `PegasusClient.run_workflow(id, input, dry_run=True)`) starts a
  benign rehearsal: the real workflow runs on the tenant runner with reads live
  but every mutation **captured, never performed**. The runtime enables this by
  setting `PEGASUS_DRY_RUN`, which `PegasusClient.from_runtime()` reads to return
  a dry-run client: `client.is_dry_run` is `True`, mutating methods append a
  capture record and return a synthetic success, and `client.record_side_effect`
  logs effects the SDK can't infer. Only tenant-runner workflows support it — a
  curated workflow returns 422 `DRY_RUN_UNSUPPORTED`. Author code needs no
  changes: the same activity body runs; the injected client makes it benign.

## 0.12.0

### Added

- **`PegasusClient.deliver_to_external(integration_id, body, …)`** (spec 0015,
  Part B). The mutating counterpart to `map_to_external`: build the partner body
  with `map_to_external`, then deliver it here instead of a raw `httpx.post`. The
  platform performs the outbound POST **server-side**, using the workflow's own
  delivery URL (config `SEND_URL`) and API key (secret `SEND_API_KEY`) — so the
  send flows through the one boundary a dry run controls (captured, not
  performed) rather than a raw call the runtime can't see. `integration_id` is
  validated against the registry (404 if unknown) and recorded; the
  URL/key/headers config keys and group are overridable. Requires the manifest to
  declare `required_actions = ["DeliverToExternal"]` (a new Cedar action granted
  to `workflow_runtime`). Returns `{delivered, status, response, dryRun}`.
  Auto-surfaces in the `pegasus://reference/api` MCP resource, and the offline
  test harness captures it with capability `DeliverToExternal`.

## 0.11.0

### Added

- **`pegasus_workflows.testing` — an offline activity harness** (spec 0015,
  Part C). `fake_client(reads={...})` returns a `PegasusClient`-shaped double that
  serves reads from canned fixtures and **captures** mutations (`send_sms`,
  `emit_event`, `close_task`, `put_projection`/`delete_projection`, …) to
  `client.captured` instead of performing them — each entry carries its Cedar
  `capability`, so a test asserts _what would have been sent_ without sending it.
  `run_activity(activity_fn, *args, client=...)` runs an activity's **real** body
  inside Temporal's own `temporalio.testing.ActivityEnvironment` (no Docker, no
  network), injecting the fake by patching `PegasusClient.from_runtime` for the
  call — so activity code that does `PegasusClient.from_runtime()` runs its real
  logic against the fake and the `if client is None: return {"stub": True}` stub
  branch is retired from shipped source. The fake exposes the same `is_dry_run` /
  `record_side_effect` surface as the forthcoming server-side `--dry-run` mode, so
  author code behaves identically offline and server-side. A drift guard asserts
  every `PegasusClient` runtime method is classified read-vs-mutation, so a new
  SDK method can't slip through unclassified.

## 0.8.1

### Fixed

- **The MCP server now ships in the base package** (spec 0012). `mcp` was an
  optional `[mcp]` extra, so a clean `pip install pegasus-workflows-sdk` produced
  an SDK whose `pegasus-workflows mcp` server could not start — which broke the
  0.8.0 onboarding promise: `pegasus-workflows setup` registers a `pegasus` MCP
  server in `.mcp.json`, but on a fresh install that server dead-ended at launch
  with an `ImportError`. `mcp>=1,<2` is now a base dependency, so a plain install
  yields a working server. The `[mcp]` extra is kept as a **no-op alias** so
  existing `pip install 'pegasus-workflows-sdk[mcp]'` commands still resolve. Docs
  (README) updated to match; the `mcp` command's missing-dependency message now
  points at a base reinstall rather than the extra.

## 0.8.0

### Added

- **`pegasus-workflows setup` — one guided first-run bootstrap** (spec 0010). Seeds
  a `~/.pegasus/credentials` profile at `0600` (delegating to `configure`) and
  registers the bundled MCP server by writing a `pegasus` entry into the agent
  host's `.mcp.json` (Claude Code project config). Never clobbers an existing
  `pegasus` entry without `--force`; `--print-mcp-config` emits the stanza to
  stdout for other hosts/CI; `--skip-mcp` seeds only the profile. Performs no
  network calls and writes the `api_key` only to the `0600` credentials file —
  never into `.mcp.json`. Fully scriptable (zero prompts) when inputs are passed
  as flags. The obvious `--setup` / `--configure` guesses now point at it, and
  the onboarding flow is documented in the README.
- **Order + task reads on `PegasusClient`** (spec 0009). New activity-side methods
  `get_order` / `list_orders` (gated `ReadOrder`), `list_tasks` / `get_task`
  (gated `ReadTask`), and an idempotent `close_task(*, order_id, task_type,
reason=None)` (gated `CloseTask`) for lifecycle workflows that advance or close
  out an order's operational tasks. All auto-surface in the
  `pegasus://reference/api` MCP resource.

### Changed

- **MCP authoring guidance synced to 0.6.0 behavior** (spec 0011). The
  `pegasus://guide/authoring` Activities example (and the secrets-config runtime
  example) now build the client with `PegasusClient.from_runtime()` instead of a
  hardcoded `base_url`/`token`, and reference the `PEGASUS_API_BASE_URL` /
  `PEGASUS_RUNTIME_TOKEN` runtime contract. `pegasus://reference/manifest` now
  documents the `workflow.mmd` packaging requirement, and the MCP
  `package_project` tool's missing-diagram error names the in-MCP remedy (the
  `diagram_prompt` tool) so a non-Claude agent isn't dead-ended at a shell command.

> **Platform note (spec 0009):** the SDK's order/task methods target a namespaced
> `/api/v1/pegii/*` legacy-bridge surface (like the retired `/onprem/longhaul/*`
> handlers) — `get_order`/`list_orders` → `/api/v1/pegii/orders`,
> `list_tasks`/`get_task`/`close_task` → `/api/v1/pegii/tasks`. That surface + the
> `ReadOrder`/`ReadTask`/`CloseTask` Cedar actions ship in `apps/api` backed by
> in-memory **stubs** (`services/pegii-orders.ts` + `services/pegii-tasks.ts`) that
> bridge to the pegII API later — the same cutover pattern the retired longhaul
> surface used. `close_task` is idempotent today against the stub. This is distinct
> from the untouched M2M `/api/v1/orders` reporting view of cloud moves.

## 0.7.0

### Added

- **MCP `diagram_prompt` tool + authoring-guide coverage.** The `pegasus-workflows
mcp` server now exposes a read-only `diagram_prompt(project_dir, workflow=None)`
  tool — the MCP-native equivalent of the CLI command — returning each workflow's
  source plus its `workflow.mmd` output path and Mermaid rules so an AI coding
  agent draws the diagram itself. The `pegasus://guide/authoring` resource now
  documents that a `workflow.mmd` is required to publish and that the agent (not
  any AI service) draws it. No new mutating/network tools; the no-write invariant
  holds.

### Changed

- **`pegasus-workflows diagram` is now bring-your-own-agent.** The command no
  longer calls the Anthropic API. Instead it prints a ready-to-use prompt — the
  workflow's Python source plus the exact `<source_dir>/workflow.mmd` output path
  and formatting rules — for **whatever coding agent the developer already uses**
  (Claude Code, Cursor, Copilot, …) to act on, on their own subscription. No
  `ANTHROPIC_API_KEY`, no provider lock-in. `--out/-o FILE` writes the prompt to a
  file; `--workflow/-w` scopes to one workflow. What's required to publish is
  unchanged: the `workflow.mmd` file must exist — its contents may be hand-written
  or produced by any tool.

### Removed

- **The `[diagram]` extra** (the bundled `anthropic` dependency) and the
  `--model` / `--force` flags and `$PEGASUS_DIAGRAM_MODEL` env var — the command
  no longer generates or writes the diagram itself, so none apply. Anyone who
  installed `pegasus-workflows-sdk[diagram]` should drop the extra; the command
  works with no extras.

## 0.6.0

### Added

- **`PegasusClient.from_runtime()`.** A classmethod that builds a client from the
  env vars the tenant runner injects (`PEGASUS_API_BASE_URL` /
  `PEGASUS_RUNTIME_TOKEN`) and raises a clear, named error when run outside the
  runner. Prefer it over hardcoding `os.environ[...]` in activities — a future
  rename of the runtime contract becomes a one-line SDK fix. (Fixes the README's
  prior SMS/activity example, which named non-existent runtime vars and failed
  100% of the time at first execution.)
- **Named credential profiles.** Store `vnd_` tokens + API roots in
  `~/.pegasus/credentials` (AWS-CLI style) instead of pasting them on the command
  line. `pegasus-workflows configure [--profile NAME]` writes the file `0600`;
  `pegasus-workflows profile list` shows names + api_root only (never a key).
  Every API command accepts `--profile NAME`. Resolution precedence: explicit
  `--token`/`--base-url` > `--profile` > `PEGASUS_WORKFLOW_TOKEN` /
  `PEGASUS_BASE_URL` env vars > the `[default]` profile. A profile's `api_root`
  defaults to `https://api.pegasus.dolas.dev`.
- **Post-publish deployment ledger.** `push` now records each published workflow
  in a `deployments.toml` beside the manifest — `(env, workflow) → {workflow_id,
version, visibility, base_url, published_at}` — so environment-specific ids are
  a deterministic file read, not a scrollback scrape. The env key derives from the
  API host or `push --env NAME`; re-publishing upserts in place; multi-workflow
  projects nest by name. The file holds ids/URLs only (safe to commit).
- **Two read-only MCP tools.** `list_deployments(project_dir)` reads the ledger;
  `list_profiles()` lists profile names + api_root (never `api_key`). Both are
  network-free; the no-mutation MCP invariant still holds.

### Changed

- API commands (`push`, `run`, `integration-config`, `executions`, `secrets`,
  `config`) now resolve credentials through the shared profile-aware path. Behavior
  is unchanged when no profile is used (explicit flags / `PEGASUS_WORKFLOW_TOKEN`
  still work); `--base-url` now also reads `PEGASUS_BASE_URL`.
- README activity examples (SMS, secrets/config, projections) use
  `PegasusClient.from_runtime()`.

## 0.5.0

### Added

- **Integration projections (cached external state).** New runtime
  `PegasusClient` methods let a workflow maintain a per-record cache of an
  external system's last-known state: `get_projection(integration, entity_type,
key)` (returns `None` on miss), `put_projection(...)` (idempotent upsert,
  bumps `version`), `list_projections(integration, entity_type)`, and
  `delete_projection(...)`. State is the integration's native payload shape and
  is capped at 256 KB serialized. Declare `required_actions =
["ReadIntegrationProjection", "WriteIntegrationProjection"]` in the manifest.
  The Pegasus integration validator reads the matching record's cached `state`
  back as the `prior` input when pre-validating an update, so a workflow that
  syncs the external system keeps transition-rule validation accurate without
  the caller resupplying prior state.

## 0.4.0

### Added

- **Workflow diagrams (`pegasus-workflows diagram`).** AI-generates a Mermaid
  flowchart from a workflow's Python source via the Anthropic API and writes it
  to `<source_dir>/workflow.mmd` (author-editable). Needs the new `[diagram]`
  extra and `ANTHROPIC_API_KEY`. Defaults to `claude-opus-4-8`; override with
  `--model` or `$PEGASUS_DIAGRAM_MODEL`. Business users view the diagram in the
  Pegasus tenant UI to confirm a workflow matches their business rules.
- **Execution inspection CLI.** `pegasus-workflows executions list <wf-id>` and
  `executions show <wf-id> <exec-id>` (input/result/error + the Temporal
  event-history timeline). New `PegasusClient.get_execution_history` backs the
  timeline; `list_executions` / `get_execution` already existed.

### Changed

- **A workflow diagram is now required to publish.** `package` / `push` fail
  fast if `<source_dir>/workflow.mmd` is missing, and `Manifest.to_api_manifest`
  takes the diagram contents (the server's `ManifestSchema` now requires
  `diagram`). `init` scaffolds a starter `workflow.mmd`.

### Notes

- **Keep PII out of execution payloads.** Temporal stores and renders inputs,
  results, and history; pass entity ids, not personal data. (Documented in the
  README; a payload codec is deferred.)

## 0.3.0

### Added

- **Workflow secrets & configuration.** New `PegasusClient` methods for the
  per-tenant key/value store:
  - Runtime use (inside an activity): `get_secret(name)`, `get_config(name)` —
    require `ReadWorkflowSecret` / `ReadWorkflowConfig` in the manifest
    `required_actions`.
  - Management/publish: `set_secret` / `delete_secret` / `list_secrets` and
    `set_config` / `delete_config` / `list_configs` — require
    `ManageWorkflowSecrets` / `ManageWorkflowConfigs`. Secrets are write-once
    (delete then set to rotate); `set_config` is an idempotent upsert. Secret
    values are never returned by `list_secrets`.
- **CLI:** `pegasus-workflows secrets set|list|delete` and
  `pegasus-workflows config set|list|delete` for publishing values from the
  command line.
- **MCP server:** new `pegasus://guide/secrets-config` resource documenting how
  to publish and use secrets/config; the auto-generated `pegasus://reference/api`
  resource now includes the new client methods.

## 0.2.0

- `pegasus-workflows mcp` stdio MCP server (`[mcp]` extra).
- Outbound SMS: `PegasusClient.send_sms`.

## 0.1.0

- Initial release: authoring, packaging, and publishing of Pegasus workflows;
  domain reads; custom-event emit; integration-validator config authoring.
