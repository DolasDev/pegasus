# Event catalog: one live list of every event a trigger can subscribe to

Status: approved by Steve 2026-12-02 (public endpoint). Written 2026-12-02 against `origin/main` `ce7fbb1a`.
Branch: `feat/event-catalog` (worktree `pegasus-event-catalog`).

## Problem

Workflow authors (and their agents) have no live way to learn which built-in events exist or
what each payload holds. The names live in `DOMAIN_EVENT_TYPES` and `INTEGRATION_EVENT_TYPES`
in `apps/api/src/lib/domain-events.ts`; the payload shapes live only in code comments there.
Four copies are kept by hand and can drift:

| Copy                      | Where                                                                                                                                                     | Holds                  |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| tenant-web trigger picker | `apps/tenant-web/src/api/workflows.ts` (`DOMAIN_EVENT_TYPES` and `INTEGRATION_EVENT_TYPES`, both "KEEP IN SYNC"; used by `routes/settings.workflows.tsx`) | names                  |
| MCP guide                 | `packages/workflows-sdk-python/pegasus_workflows/cli/mcp_server.py` (input-contract text, "Built-in event types: ...")                                    | names + prose payloads |
| SDK README                | `packages/workflows-sdk-python/README.md`                                                                                                                 | names + prose payloads |
| Authoring repo            | `~/repos/pegasus-workflows/CLAUDE.md`                                                                                                                     | `sms.received` only    |

What exists today does not fill the gap:

- `GET /api/v1/event-types` lists only the tenant's **custom** events, needs `ManageEventTypes`,
  and 404s wherever `CUSTOM_EVENTS_ENABLED` is off (staging included).
- The only live list of built-in names is the 400 error a trigger create returns for an unknown
  `eventType` (`apps/api/src/handlers/workflows.ts`, built from both constants).

The CLAUDE.md rule ("prefer live introspection over static docs where the contract is code")
applies: the event taxonomy is code, so it should be served, not copied.

## Goal

One source of truth in the API that names every subscribable event, says where it comes from
and what its payload is, served live and consumed by the SDK, MCP, CLI and tenant-web.

## Design

### 1. Catalog in the API (source of truth)

New `apps/api/src/lib/event-catalog.ts`:

```ts
type EventCatalogEntry = {
  name: string // 'shipment.actual_weight_entered'
  source: 'domain' | 'integration' // integration = pegII over EventBridge
  description: string // when it fires and when it does not
  payloadSchema: JsonSchema // the subset lib/payload-schema-validator already accepts
  requires?: string // opt-in, e.g. 'Settings -> App -> Operations -> Driver weights'
  notes?: string[] // dedupe key, snapshot vs pointer, purge rules
}
```

- One entry per name in `DOMAIN_EVENT_TYPES` and `INTEGRATION_EVENT_TYPES`. Keep the constants
  (they type `emitDomainEvent`); a unit test fails if the catalog and the constants disagree.
- Move the payload comments in `domain-events.ts` into the entries; leave a pointer comment.
- `payloadSchema` uses the JSON-Schema subset already validated by
  `validatePayloadSchema`, so built-in and custom events describe payloads the same way.

### 2. Endpoint

`GET /api/v1/event-catalog` (and `/event-catalog/:name`), **public, no auth**, same as `GET /api/v1/integrations/floors`
(the MCP server reads that one with `_fetch_public`). Built-in names and schemas are not tenant
data. Response: `{ events: EventCatalogEntry[] }`, sorted by name.

Custom events stay where they are (`/event-types`, auth + flag). The SDK merges the two when
the caller has credentials and the flag is on; the public endpoint never lists tenant data.

Add the route to `apps/api/src/lib/openapi-spec.ts` with a response schema.

### 3. Payload contract test (the part that stops drift for real)

For each of the 10 emit sites (`grep -rn "emitDomainEvent(" apps/api/src`), the existing
handler test that asserts the emitted row also validates its `payload` against that event's
`payloadSchema` (`validatePayload`). A new field in an emit without a schema change then fails
a test. Integration events: validate the mapper output in
`lambda-integration-event-map` tests the same way.

### 4. SDK 0.72.0

- `PegasusClient.list_event_catalog()` and `get_event_catalog_entry(name)` (public GET, sent
  with the client's token like `list_floors`). `list_event_catalog(include_custom=True)` appends the
  tenant's custom types (`list_event_types()`), tagged `source: 'custom'`; a 404 from the
  flag-off surface is treated as "no custom events", not an error.
- MCP: new resource `pegasus://reference/events`, built like `pegasus://reference/floors`
  (live fetch, header text, fallback message when unreachable). Replace the hand-kept
  "Built-in event types: ..." list and per-event prose in the input-contract guide with a
  pointer to the resource; keep only the envelope shape there.
- CLI: `pegasus-workflows events list` and `events show <name>` (prints the schema).
- README: replace the per-event list with a short section pointing at the three surfaces above.
- `create_trigger(kind="EVENT", event_type=...)` docstring points at the catalog.

### 5. tenant-web

The trigger picker in `routes/settings.workflows.tsx` fetches the catalog instead of its copies
of `DOMAIN_EVENT_TYPES` and `INTEGRATION_EVENT_TYPES`; delete both copies and their "KEEP IN
SYNC" comments. Show each event's `description` in the picker.

### 6. Authoring repo

One line in `~/repos/pegasus-workflows/CLAUDE.md`: "Event types and payloads: MCP
`pegasus://reference/events`, or `pegasus-workflows events list`." Remove the
`sms.received` paragraph's payload list, keeping its behavioral warnings (72h purge, dedupe on
`messageId`) only if they are also in the catalog `notes`. Ask before editing that repo.

## Order of work (TDD, one PR)

1. Catalog module + constants-agreement test (red, then green).
2. Payload contract assertions in the 10 emit-site tests and the integration mapper test.
   Expect some to fail on first run; each failure is real drift to fix in the schema.
3. Endpoint + OpenAPI + handler test (public, no auth header, sorted, every constant present).
4. SDK client methods + MCP resource + CLI + README; pytest with the HTTP layer mocked, and a
   test that the input-contract guide no longer names individual event types.
5. tenant-web picker on the catalog; component test.
6. SDK bump to 0.72.0 + CHANGELOG; publish tag after merge and a staging curl.

## Out of scope

- Versioned payload schemas or breaking-change detection across releases.
- Changing any event's payload.
- Making custom event types public or un-gating `CUSTOM_EVENTS_ENABLED`.

## Risks

- The public endpoint reveals the platform's event names and payload field names. Same exposure
  class as the public floors catalog; no tenant data. Flag in review.
- Writing schemas for the older events (`quote.accepted`, `move.status_changed`, ...) means
  reading each emit site; the contract test will surface any payload that differs by tenant path.

## Decisions

- Endpoint is public, like floors (Steve, 2026-12-02).

## As built (2026-12-02)

- Path is `/api/v1/event-catalog`, not `/events/catalog`: the existing
  `GET /events/:eventType` would read "catalog" as an event type. Mounted on m2mV1
  right after `/internal`, ahead of the root handlers that apply dual-auth.
- No `since` field: no reliable record of which SDK version documented each event.
- Payload contract checks are test-only (`checkEventPayload` in each emit site's test,
  both `trip.accepted` branches). Not validated on the live emit path: a schema slip
  must not fail a write that already happened (the weight save commits to MSSQL first).
- pegII payload schemas are open and list only the fields known here; the pegII
  catalog owns that contract. No mapper-test check, since the mapper passes the
  payload through untouched.
- The catalog module imports the event lists type-only (`satisfies` gives the
  compile-time coverage check), because six handler tests mock `domain-events`.
- tenant-web: one `EventTypeSelect` component backs both the trigger picker and the
  custom event "derive from" picker; both hand-kept lists are deleted.
- The CLI `events` commands need credentials like every other command; the MCP
  resource is the no-credential surface.
