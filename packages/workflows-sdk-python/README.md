# Pegasus Workflows SDK

`pegasus-workflows-sdk` is the Python SDK and CLI for authoring, packaging, and
publishing **Pegasus Automations** — short, sandboxed Temporal workflows that
automate cross-domain operations (move lifecycle, billing follow-ups, dispatch
decisions) against the Pegasus public API, firing on their own from a trigger
(an event, a schedule, or a manual run).

> Long-running, durable **Workflows** — with timers, waits, and signals, for
> lifecycles that span days or weeks — are published from the same project with
> `kind = "workflow"`; see [Durable Workflows](#durable-workflows-kind--workflow).
> Everything else below is about Automations unless it says otherwise.

The **developer flow**: write an Automation locally, test it against a
Dockerized Temporal, package it, and push it. The platform then runs it in a
per-tenant sandbox — manually, from a trigger, or as a dry run — and you can
inspect its executions from the CLI or the tenant app.

## Install

```
pip install pegasus-workflows-sdk
```

This installs the `pegasus-workflows` CLI. **Python 3.11+** is required. Pin the
version in your project's requirements for reproducible builds, e.g.
`pegasus-workflows-sdk==0.1.0`.

### Supported platforms

**Linux, macOS, and Windows**, on Python 3.11+. Linux and Windows are both
covered by CI on every change; macOS is unexercised but shares the POSIX paths
Linux runs.

Windows notes:

- **Virtualenv activation** is `.venv\Scripts\Activate.ps1` (PowerShell) or
  `.venv\Scripts\activate.bat` (cmd) — the `source .venv/bin/activate` you'll
  see in POSIX-flavored docs is the Linux/macOS form.
- **Credential-file permissions differ.** On Linux/macOS `~/.pegasus/credentials`
  is written `0600`. Windows has no equivalent POSIX mode — `os.fchmod` doesn't
  exist there before CPython 3.13 and is a near-no-op after it — so the file is
  instead protected by the inherited ACL of your per-user profile directory
  under `%USERPROFILE%`, which is not world-readable by default. Wherever this
  README says `0600`, read it as "owner-only, by mode on POSIX and by ACL on
  Windows".
- **`pegasus-workflows test` needs Docker Desktop**, the same way it needs Docker
  on Linux: it auto-starts a local Temporal server via `docker compose` when one
  isn't already listening on `127.0.0.1:7233`. Every other command is pure
  Python plus HTTPS and needs no container runtime.

### Interim / unreleased install (git)

The repository is public, so you can install straight from a tagged commit
without waiting for a PyPI release — useful for an unreleased fix, or before the
first PyPI publish lands:

```
pip install "pegasus-workflows-sdk @ git+https://github.com/DolasDev/pegasus@sdk-python-v0.1.0#subdirectory=packages/workflows-sdk-python"
```

Swap the `@sdk-python-v0.1.0` tag for `@main` to track the latest unreleased
SDK. This clones the whole monorepo to build one subdirectory, so prefer the
PyPI install for everyday use.

## First-run setup

One command does the whole first-run bootstrap — seed a credential profile and
wire the authoring MCP server into your agent host:

```
pip install pegasus-workflows-sdk   # the MCP server ships in the base package
pegasus-workflows setup             # seeds ~/.pegasus/credentials (0600) + writes .mcp.json
```

`setup` is the front door the obvious `--setup` / `--configure` guesses point
at. It:

- seeds/updates a `~/.pegasus/credentials` profile at `0600` (delegates to
  `configure`; pick the profile with `--profile NAME`) — on Windows the
  equivalent protection is the `%USERPROFILE%` ACL, see [Supported
  platforms](#supported-platforms),
- writes the `pegasus` MCP-server stanza into `./.mcp.json` (Claude Code project
  config), never clobbering an existing `pegasus` entry without `--force`, and
- performs **no network calls** and writes the `api_key` **only** to the `0600`
  credentials file — never into `.mcp.json`.

Scriptable (zero prompts) when you pass everything as flags:

```
pegasus-workflows setup --profile qa --api-key vnd_... --api-root https://api.pegasus-qa.dolas.dev
pegasus-workflows setup --print-mcp-config      # emit the stanza to stdout, write nothing
pegasus-workflows setup --skip-mcp              # only seed the credential profile
```

The key needs the **SDK Admin** (`sdk_admin`) role to publish everything the SDK
offers; see [CLI](#cli) for the narrower roles.

Then start authoring (see [Quick start](#quick-start)). For other agent hosts or
manual wiring, see [Using the SDK with an AI coding agent](#using-the-sdk-with-an-ai-coding-agent).

## Quick start

```
pegasus-workflows init demo
cd demo
pegasus-workflows test demo
pegasus-workflows diagram                # prints a prompt — your coding agent draws workflow.mmd
pegasus-workflows package
pegasus-workflows push --profile default
```

> A **diagram** (`<source_dir>/workflow.mmd`) is required to publish, for an
> Automation and for a durable Workflow alike. `init` ships a starter one;
> `pegasus-workflows diagram` prints a prompt you feed to your own coding agent
> (Claude Code, Cursor, …) to draw it — no API key or extra needed. Business users
> view it in the Pegasus tenant UI to confirm it matches their business rules. See
> [Visualizing Automations](#visualizing-automations).

## Authoring

An Automation is authored as a Temporal workflow class — import the Temporal
authoring primitives from `pegasus_workflows` and mark your workflow class with
`@pegasus_workflow`:

```python
from datetime import timedelta
from pegasus_workflows import activity, pegasus_workflow, workflow

@activity.defn
async def greet(name: str) -> str:
    return f"Hello, {name}!"

@pegasus_workflow(name="demo", version="0.1.0")
class HelloWorkflow:
    @workflow.run
    async def run(self, name: str = "world") -> str:
        return await workflow.execute_activity(
            greet, name, start_to_close_timeout=timedelta(seconds=10)
        )
```

`@pegasus_workflow` wraps `temporalio.workflow.defn` and records the
`(name, version)` used by the manifest.

> **What "Automation" means at runtime.** You write a real Temporal workflow
> class, but the platform runs it as a single sandboxed unit with a 900-second
> ceiling — not as a durable, long-lived Temporal workflow. Signals, queries, and
> `workflow.wait_condition` are not supported in Automations; using them will not
> work. For those, publish a [durable Workflow](#durable-workflows-kind--workflow)
> (`kind = "workflow"`).

### Input contract: how `run()` receives its argument

Your `run()` method receives a **single positional argument** whose shape depends on how the Automation
was started:

**1. Trigger-fired (domain-event trigger)** — the dispatcher passes the full event envelope:

```python
{
    "domainEventId": "<uuid>",
    "eventType": "quote.accepted",      # the event type that fired the trigger
    "occurredAt": "<ISO-8601>",
    "payload": {"quoteId": "<id>", "moveId": "<id>"}   # entity ids, camelCase
}
```

Read fields from `arg["payload"]`. Most payloads are pointers, not snapshots: re-fetch authoritative
state from the Pegasus API using those ids. A few carry data you can't re-read later
(see [Receiving an SMS](#receiving-an-sms-smsreceived)).

**Which events exist.** The event catalog lists every built-in event a trigger can subscribe to: when
it fires (and when it doesn't), the JSON Schema of its `payload`, any tenant setting it needs, and
delivery notes such as dedupe keys. It is served live by the API, so it is never behind it:

```python
for e in client.list_event_catalog():           # Pegasus domain events + pegII integration events
    print(e["name"], e["source"], e["description"])
client.get_event_catalog_entry("shipment.actual_weight_entered")["payloadSchema"]
client.list_event_catalog(include_custom=True)  # also your tenant's custom event types
```

The same list is `pegasus-workflows events list` (`--custom`, `--json`) and `events show NAME` on
the CLI, the MCP resource `pegasus://reference/events`, and `GET /api/v1/event-catalog` (public).

**2. Manual run** — `POST /api/v1/workflows/:id/run` passes:

```python
{"executionId": "<uuid>", "input": <user-supplied dict>}
```

Read your business data from `arg["input"]` (e.g. `arg["input"]["quote_id"]`).

**3. CLI test** — `pegasus-workflows test <name>` passes a raw string for local-dev parity.

Your `run()` should handle all three shapes. A module-level helper (not a method) is the recommended
pattern — it stays unit-testable without a Temporal worker context:

```python
def _resolve_quote_id(payload: dict | str) -> str:
    if isinstance(payload, str):
        return payload
    event_payload = payload.get("payload") if isinstance(payload, dict) else None
    if isinstance(event_payload, dict) and event_payload.get("quoteId"):
        return str(event_payload["quoteId"])
    inner = payload.get("input") if isinstance(payload, dict) else None
    if isinstance(inner, dict) and inner.get("quote_id"):
        return str(inner["quote_id"])
    return "quote-unknown"
```

### Sending an SMS

Inside an Automation activity, call `client.send_sms` to send an outbound text message
via the tenant's configured SMS provider. The platform holds the provider credentials —
no credential needs to appear in the Automation source or manifest.

```python
from pegasus_workflows import activity
from pegasus_workflows.api import PegasusClient

@activity.defn
async def send_alert_sms(to: str, message: str) -> dict:
    client = PegasusClient.from_runtime()   # reads the runner-injected env vars
    return client.send_sms(to=to, body=message)
```

> **Build the client with `PegasusClient.from_runtime()`** inside activities. The
> tenant runner injects the API connection as `PEGASUS_API_BASE_URL` and
> `PEGASUS_RUNTIME_TOKEN`; `from_runtime()` reads exactly those and raises a clear,
> named error if run outside the runner. Don't hardcode `os.environ[...]` — and
> note `PEGASUS_WORKFLOW_TOKEN` is the **publish-time CLI** token, _not_ a runtime
> var, so reaching for it here fails at runtime.

Declare the capability in `pegasus-workflows.toml`:

```toml
[[workflow]]
name = "order-saved-notify"
version = "0.1.0"
entry_points = ["order_saved.workflow:OrderSavedWorkflow"]
required_actions = ["SendSms"]
```

**`required_actions` is a declaration, not a grant.** Upload refuses an unknown
action id, and the tenant sees the list on the Automation's page, but nothing
enforces it at run time. Every runtime key has the same fixed `workflow_runtime`
permissions, declared or not, and an action outside them is 403 even when
declared. Declare every action you call, so the tenant sees an honest list.
The `to` number must be E.164 (e.g. `"+16308868537"`).

**Skip cleanly when the tenant has no SMS channel.** If the tenant has no active
RingCentral connection (never connected, token expired, disconnected), `send_sms`
raises `SmsChannelNotConnected` (HTTP 404, `code="SMS_NOT_CONNECTED"`). Catch it so
the run finishes COMPLETED instead of FAILED:

```python
from pegasus_workflows import SmsChannelNotConnected

try:
    return client.send_sms(to=phone, body=text, dedup_key=key)
except SmsChannelNotConnected:
    return {"skipped": "no_sms_channel"}
```

It subclasses `PegasusApiError`, so existing `except PegasusApiError` handlers still
catch it. Other failures stay plain `PegasusApiError`s, including a generic 404
`NOT_FOUND` (a misrouted request) and 503 `SERVICE_UNAVAILABLE` (SMS disabled
platform-wide, an operator fault). Let those fail the run.

**Never text a number twice by accident — pass `dedup_key`.** Activities are
retried, and a retried `send_sms` without a key texts the customer again. With a
key, a repeat call returns the first send (`{"data": {..., "alreadySent": true}}`)
instead:

```python
client.send_sms(to=phone, body=ack_text, dedup_key=f"pulse:{order}:{phase}:ack")
```

| 409 `code`               | Meaning                                         | What to do                                                      |
| ------------------------ | ----------------------------------------------- | --------------------------------------------------------------- |
| `SMS_OPTED_OUT`          | The recipient opted out (see below)             | Don't retry; record it                                          |
| `SMS_SEND_IN_PROGRESS`   | The same key's first attempt is still in flight | Retry later                                                     |
| `SMS_SEND_IN_DOUBT`      | The same key started but its outcome is unknown | Decide from your own records — it is never resent automatically |
| `IDEMPOTENCY_KEY_REUSED` | The key was used for a different `to` or `body` | Use a distinct key per message                                  |

A key whose earlier attempt **failed** is simply retried.

#### Opt-outs (STOP) are enforced for you

When a customer's text **starts with** STOP, STOPALL, UNSUBSCRIBE, CANCEL, END,
QUIT, REVOKE or OPTOUT, the platform records an opt-out for that number (per
tenant); START or UNSTOP opts back in. From then on **every** `send_sms` to that
number is refused with 409 `SMS_OPTED_OUT` — you don't have to check first, but
you can, e.g. to skip quietly:

```python
if client.get_sms_opt_out(phone)["optedOut"]:   # needs ReadSmsOptOut
    return "skipped: opted out"
```

Only the **first word** counts — "Can you cancel the storage?" is conversation,
not an opt-out. A provider refusal (RingCentral `SMS-*-413`) is recorded the
same way. `record_sms_opt_out(phone, opted_out=True|False)` (needs
`ManageSmsOptOut`) records one you detected yourself; it takes effect now and
overrides any earlier keyword.

### Sending an internal email

`client.send_email(to, subject, body, cc=None, body_type="text", dedup_key=None)`
(needs `SendEmail`) sends mail through the tenant's on-premises Pegasus server
and its SMTP account. It is **internal only**: every recipient must be at a
domain the tenant admin allowed under Settings → App → Operations (empty list
⇒ email is disabled, 409 `EMAIL_RECIPIENTS_NOT_CONFIGURED`; any other address ⇒
400 `RECIPIENT_NOT_ALLOWED`). At most 10 recipients, a 100 KB body, and a
per-tenant daily limit (429 `EMAIL_DAILY_LIMIT`).

```python
client.send_email(
    [coordinator_email],
    f"Negative Load Pulse Survey Text Received for Order Number: {order_no}",
    body_text,
    cc=[safety_net_email],
    dedup_key=f"pulse:{order_no}:load:escalation",
)
```

`dedup_key` works exactly like `send_sms`'s: a retry returns the first send
(`alreadySent: true`), 409 `EMAIL_SEND_IN_PROGRESS` means retry later, 409
`EMAIL_SEND_IN_DOUBT` means never resend blindly. 503 `EMAIL_NOT_CONFIGURED`
means the server has no SMTP account; 503 `PEGII_CAPABILITY_MISSING` means its
API build predates email or has no login configured.

**Check a recipient before you send.** `client.check_email_recipients(to, cc=None)`
asks the same recipient question `send_email` would — allowed domains and the
10-recipient cap — without sending, recording or counting anything:

```python
verdict = client.check_email_recipients(coordinator_email, cc=[safety_net_email])
# → {"ok": True, "reason": None, "disallowed": []}
# → {"ok": False, "reason": "RECIPIENT_NOT_ALLOWED", "disallowed": ["x@gmail.com"]}
if not verdict["ok"]:
    coordinator_email = fallback_email      # or skip the email, or record why
```

`reason` is `NOT_CONFIGURED` (the tenant allows no domains: email is off),
`RECIPIENT_NOT_ALLOWED` or `TOO_MANY_RECIPIENTS`. It is side-effect free, so it
runs **live** under a dry run; offline, serve it from
`fake_client(reads={"check_email_recipients": {...}})`.

### Notifying your company's users (Activity)

`client.notify(title, body, to_emails=None, to_roles=None, order_num=None, dedup_key=None)`
(needs `NotifyUsers`) posts one Activity row (type `workflow.message`) to each
recipient. It appears under the bell in the web app and on the Activity screen in
the mobile app. Whether it **also pushes** to their phone is the recipient's choice:
the default for automation messages is **Activity only**, and each person can turn
it up to Push (or Off) in their notification settings. Internal only, and not metered.

Name recipients by **login email** and/or **role** (e.g. `"long_distance_dispatch"`,
`"driver"`, `"operations_admin"`). Every active, human holder of a role gets it, and
service accounts never do. At most 100 people per call.

```python
client.notify(
    "Weight ticket uploaded",
    f"Order {order_no} now has its weight ticket.",
    to_roles=["long_distance_dispatch"],
    order_num=order_no,                     # groups it under the order; a tap opens its chat
    dedup_key=f"weights:{order_no}",        # a retry is a no-op per recipient
)
# → {"recipients": 4, "notified": 4, "pushed": 1}
```

**Nothing is sent on a 400.** `UNKNOWN_RECIPIENT` names any email with no active
user in your tenant, `UNKNOWN_ROLE` lists the valid roles, and `TOO_MANY_RECIPIENTS`
means more than 100 people. In the result, `notified` counts Activity rows written
(the others turned these off), and `pushed` counts phones also pushed.

### Receiving an SMS (`sms.received`)

When a text arrives on the tenant's connected RingCentral number, the platform
emits the built-in **`sms.received`** event — once per inbound message. Bind a
Automation to it with an `EVENT` trigger to parse the reply and automate the next
step (confirm a move date, flag a complaint, answer with `send_sms`). The payload
carries the message text itself; `client.get_text_message(payload["messageId"])`
(needs `ReadTextMessage`) re-reads the authoritative row, including `bodyPurged`
— bodies are purged 72h after the text is forwarded on-prem, so read it in the
run the event starts. For a reply that needs no human attention (e.g. a bare
rating), `client.mark_text_message_read(payload["messageId"])` (needs
`UpdateTextMessage`) marks it read at RingCentral — which is what clears the
coordinator's unread badge in the desktop app (0.53.0+ also mirrors it into the
desktop's own copy at once; `mirroredToDesktop` says whether that happened). To
find the order a customer is replying about,
`client.get_text_message_links(payload["messageId"])` (needs `ReadTextMessage`)
returns the desktop's links for the conversation: `orderIds`, `driverCodes`,
`employeeCodes`. To hand a reply to a person, `client.add_order_memo(...)` (needs
`WriteOrderMemo`) puts it on the coordinator's "Memos I need to acknowledge" list
(see "Order memos" below):

```python
{
    "domainEventId": "<uuid>",
    "eventType": "sms.received",
    "occurredAt": "<ISO-8601>",
    "payload": {
        "messageId": "<uuid>",            # Pegasus message id
        "fromNumber": "+16308868537",     # the sender (E.164)
        "toNumber": "+12015550123",       # the tenant's RingCentral number
        "body": "YES, Tuesday works",     # the text (may be null for an empty MMS-style entry)
        "rcCreationTime": "<ISO-8601>",   # when RingCentral received it
        "threadId": "<id or null>",       # RingCentral conversation, when known
        "source": "THREAD_STORE",         # which RingCentral store it came from
        "externalId": "<RingCentral id>",
        "connectionId": "<uuid>",
    },
}
```

Attach the trigger (a `filter` is optional — this one fires only for replies
containing "YES"; `contains` is case-sensitive):

```python
client.create_trigger(
    workflow_id,
    kind="EVENT",
    event_type="sms.received",
    filter={"path": "body", "op": "contains", "value": "YES"},
)
```

To change a trigger later, `client.update_trigger(workflow_id, trigger_id, ...)`
sends only the fields you pass: `enabled`, `dry_run`, `event_type`/`filter`
(EVENT), or `cron_expression` (SCHEDULE). `kind` is immutable. To pause a trigger
without losing it, use `update_trigger(..., enabled=False)` (or `pegasus-workflows
schedule disable <wf> <trigger-id>`). A disabled trigger is kept but never fires;
`enabled=True` resumes it.

**Validate a trigger before it acts — `dry_run=True`.** A dry-run trigger fires on
every matching event (or cron minute) exactly as a live one does, but each
execution it starts is a **dry run**: reads hit live data, mutations
(`send_sms`, `send_email`, `close_task`, …) are captured in the execution's trace
and never performed. So during a rehearsal every real `sms.received` reply flows
through the reply handler on its own — no hand-feeding — and you read what it
_would_ have done:

```python
trigger = client.create_trigger(
    workflow_id, kind="EVENT", event_type="sms.received", dry_run=True
)
# … let real events arrive, then inspect the runs:
#   pegasus-workflows executions list <wf-id>   (each shows dryRun + its trace)
client.update_trigger(workflow_id, trigger["id"], dry_run=False)   # go live
```

From the CLI: `pegasus-workflows schedule dry-run <wf> <trigger-id>` (any kind)
and `--off` to go live; `schedule create --dry-run` for a new schedule. Tenant-runner
Automations only — a curated workflow can't run dry (400 `DRY_RUN_UNSUPPORTED`).

Guarantees: only **inbound** texts fire it — the outbound SMS your Automation sends
with `send_sms` never re-triggers the Automation. Each text fires **at most once**,
even though the platform receives it via both the webhook and a safety-net sync.
History is not replayed: texts pulled in when a number is first connected (the
initial backfill) do not fire the event. Latency: the Automation typically starts
within about 10–15 seconds of the text arriving, and at most about a minute later
(the platform dispatches as soon as the text is captured, with a once-a-minute
sweep as the fallback). If RingCentral's webhook is missed, the 15-minute
safety-net sync picks the text up and the event fires then. A burst of texts is
never dropped by the 5-run concurrency cap: texts past the cap wait and fire as
earlier runs finish, within seconds of a slot freeing (a text still waiting after
24 hours is dropped). The daily run quota still drops
events once it is reached.

### Soliciting feedback (magic-link surveys)

Ask a customer or driver for feedback via a tokenized link, then act on the
response. You author a versioned form once (via the `feedback-form` CLI), then an
Automation **mints a per-recipient link** and sends it. When the recipient submits,
the platform records the response and emits the built-in `feedback.submitted`
domain event — so a second Automation with an `EVENT` trigger on `feedback.submitted`
picks up and routes it (alert on a low rating, log a testimonial, etc.).

Author the form (once), from a working directory holding `form.json`:

```json
{
  "title": "How did we do?",
  "definition": {
    "questions": [
      {
        "id": "rating",
        "type": "rating",
        "label": "Rate your crew",
        "required": true,
        "display": "faces",
        "scaleLabels": { "1": "Very poor", "5": "Excellent" }
      },
      { "id": "comments", "type": "text", "label": "Anything else?", "maxLength": 500 }
    ]
  }
}
```

```bash
pegasus-workflows feedback-form validate post-move-csat   # dry-run the definition
pegasus-workflows feedback-form publish  post-move-csat   # publish v1
```

Then, inside an Automation activity, mint + send the link:

```python
@activity.defn
async def request_feedback_activity(move: dict) -> dict:
    client = PegasusClient.from_runtime()
    # channel="sms" also sends the form's messageTemplate; omit it to mint-only
    # and send the returned url yourself (e.g. via client.send_sms or email).
    return client.create_feedback_request(
        "post-move-csat",
        subject_type="move",
        subject_id=move["id"],
        ttl_hours=72,
        channel="sms",
        to=move["contactPhone"],
    )
```

`create_feedback_request` needs `required_actions = ["CreateFeedbackRequest"]`;
form authoring (`publish_feedback_form`, …) needs `ManageFeedbackForms`. Every
question takes `id`, `type`, `label` and `required`. The keys each type adds:

| Type      | Keys                                                  |
| --------- | ----------------------------------------------------- |
| `rating`  | `min`, `max` (default 1..5), `display`, `scaleLabels` |
| `number`  | `min`, `max`                                          |
| `text`    | `maxLength`                                           |
| `select`  | `options`                                             |
| `boolean` | none                                                  |

On a `rating`, `display` sets how the hosted form draws the scale:

- `"numeric"` (default): numbered buttons.
- `"faces"`: least to most satisfied, at most 7 points.
- `"stars"`: a star bar.

`scaleLabels` captions points on the scale, and the two ends are shown under it.
The submitted answer is the integer whichever display you pick.

**Keys are strict (0.47.0+):** an unrecognized question key, or a top-level key
other than `questions`, fails `validate` and `publish` with an error naming it. A
`valid` therefore means every field you wrote will be honored.

Poll a request with `client.get_feedback_request(request_id)`.

### Warehouse maps (0.78.0+)

Describe a commercial warehouse as a data file and publish it. Staff see the floor plan in
the web app at `/warehouse`, with live MoveManager stock and an e-ticket search.

```bash
pegasus-workflows warehouse-layout init            # starter layout.json + locations.csv
pegasus-workflows warehouse-layout preview --watch # draw it; redraws on every save
pegasus-workflows warehouse-layout validate main   # match names to MoveManager; no write
pegasus-workflows warehouse-layout publish main    # live at once
pegasus-workflows warehouse-layout rollback main 1 # undo: publish v1 again
```

`main` is the warehouse's key, a lowercase slug you choose. An invented example:

```json
{
  "formatVersion": 1,
  "title": "Example warehouse",
  "units": "ft",
  "racks": [
    {
      "id": "A",
      "name": "{rack}-{n:2}",
      "access": "right",
      "runs": [{ "start": [10, 10], "dir": "right", "bay": [8, 4], "levels": [3, 3, 3, 3] }]
    }
  ],
  "zones": [{ "location": "Staging East", "rect": [50, 10, 14, 20] }],
  "holds": [{ "rack": "A", "level": 1, "label": "Reserved", "kind": "other" }],
  "features": [{ "kind": "door", "at": [0, 20], "label": "Dock 1" }]
}
```

- **Coordinates:** `units` is `in` (default), `ft`, `cm` or `m`. x grows to the right and y
  grows **down**.
- **Racks:** a run is a straight line of bays from `start`. `bay` is
  `[length along the run, depth across it]`, and `levels` has one number per bay. `start` is
  the run's top-left corner going `right` or `down`, its top-right going `left`, and its
  bottom-left going `up`. `access` is
  the side people work from, facing along `dir`.
- **Names:** `{n}` counts from the ground up in a bay, then moves to the next bay. `{rack}`,
  `{bay}` and `{level}` also work; `{n:2}` pads to two digits.
- **Holds** label space as `leased`, `off-limits` or `other`. They block nothing.
- **Names must match MoveManager locations**, ignoring case and outer spaces. Publishing never
  creates or renames a location. A position with no location is drawn as "not in MoveManager",
  and the next publish links it once the location exists.
- **Check the picture against the building.** Names are checked for you, but nothing can tell
  that a rack is drawn in the wrong place.
- **Company:** a key keeps the company of its first version. If that isn't the tenant's
  default company, pass `--company CODE` every time.
- **When the site is down:** `preview`, `pull`, `versions` and `rollback` still work;
  `locations`, `validate` and `publish` don't, and nothing is saved.

The full format is `client.get_warehouse_layout_schema()`, also served to coding agents as
`pegasus://reference/warehouse-layout`; `pegasus://guide/warehouse-layout` explains how to
turn a drawing into a layout. In Python, a refused publish raises `WarehouseLayoutInvalid`
with `errors` and `warnings`. Live stock and search have no helper:

```python
client.api_get("/api/v1/warehouse-layouts/main/stock")
client.api_get("/api/v1/warehouse-layouts/main/find", q="480112")  # an e-ticket
```

Drawing and publishing need `PublishWarehouseLayout`; the rest needs `ReadWarehouseMap`.
`sdk_admin` and `workflow_developer` keys hold both.

### Customer portal links (0.74.0+)

The customer portal is one page per order where the tenant's customer handles
their move. Signing documents arrives in a later release; today the portal is the
sign-in and a home page listing open tasks. Your workflow **ensures** the order's
link and **sends the url itself**. The platform never sends the link. The only
message it sends is the one-time code, to the contact you gave:

```python
@activity.defn
async def portal_link_activity(order: dict) -> str:
    client = PegasusClient.from_runtime()
    link = client.ensure_portal_link(
        str(order["orderNumber"]),
        name=order["shipperName"],
        email=order["shipperEmail"],
        # phone="+14045551212", channel="sms"  # send the code by text instead
    )
    client.send_sms(order["shipperPhone"], f"Your move portal: {link['url']}")
    return link["url"]
```

- **One link per order.** Calling again with the same contact returns the same
  `url`.
- **A changed contact** keeps the `url`, but cancels codes already sent and ends open
  sessions. Only the new contact can sign in.
- **A revoked, locked or expired link** (five wrong codes lock it) gets a **new**
  `url`, with `reissued: True`. Send it again.
- `client.get_portal_link(order_ref)` returns the status, contact, tasks and audit
  trail: codes sent and verified, contact changes, with the customer's IP and user
  agent. Its `url` is always `None`.
- `client.revoke_portal_link(order_ref)` stops the `url` at once.

`ensure_portal_link` and `revoke_portal_link` need
`required_actions = ["ManagePortalLink"]`; `get_portal_link` needs `ReadPortalLink`.
Codes are limited to 3 per link per hour and 10 per address per day. The feature is
server-gated behind `CUSTOMER_PORTAL_ENABLED`; staging only for now.

### Generating documents (0.76.0+)

Pegasus renders move documents from data your workflow supplies. It never reads your
order data itself. Ask what a kind needs, fill it, generate it.

> **Draft templates.** Every PDF carries a "DRAFT TEMPLATE — wording pending counsel
> review" banner, and the estimate's liability notice (the STB released-rates text,
> 49 CFR 375.401(g)) is still a `TEXT PENDING` placeholder. Use these documents to
> build and test workflows, not with real customers yet.

Discover the kinds with `pegasus-workflows documents kinds`, a kind's contract with
`pegasus-workflows documents kind estimate` (`--sample` prints just the sample), or
the MCP resource `pegasus://reference/document-kinds`.

```python
@activity.defn
async def estimate_activity(execution_id: str, order: dict) -> str:
    client = PegasusClient.from_runtime()
    # client.document_kind("estimate") -> {"schema": <JSON Schema>, "sample": {...}}
    doc = client.generate_document(
        "estimate",
        build_estimate_data(order),          # must match the kind's schema
        subject_ref=str(order["orderNumber"]),
        request_key=f"{execution_id}:estimate",  # a retry returns the same document
    )
    return doc["id"]
```

- **Kinds:** `rights-receipt` (49 CFR 375.213(f)), `estimate` (375.401-403) and
  `bill-of-lading` (375.505; 0.77.0+, still a layout fixture with pending legal text).
  A bill of lading needs `bol.loadDate` (YYYY-MM-DD): it drives the 3-day rule below.
- **The contract:** `client.document_kind(kind)` returns the JSON Schema and a sample
  that renders. Amounts are integer cents, and an estimate's `totalCents` must equal
  the sum of its lines. A bad payload raises a 422 `DATA_INVALID` whose `issues`
  name each field.
- **The record:** the stored PDF is never re-rendered. The response carries
  `pdfSha256`, `dataSha256` and the template's own hash, plus the e-sign `fields`
  with their page positions.
- **Reading it back:** `client.get_generated_document(doc_id)["url"]` is valid for 5
  minutes and points at the exact stored bytes.
- **Retries:** the same `request_key` with the same data returns the stored document
  (`created: False`). With different data it raises a 409 `REQUEST_KEY_CONFLICT`.
- **Events:** `document.generated` fires for each new document, so an EVENT trigger
  can react.

`generate_document` needs `required_actions = ["GenerateDocument"]`, and
`get_generated_document` needs `ReadGeneratedDocument`. The feature is server-gated
behind `DOCUMENT_GENERATION_ENABLED`; staging only for now.

### Asking the customer to sign (0.77.0+)

A generated document can be signed by the customer in the customer portal. Ensure the
order's portal link, deliver its url through your own channel, and create an `esign`
task for the document. The platform sends nothing but the one-time code.

```python
@activity.defn
async def ask_to_sign(order_ref: str, document_id: str, contact: dict) -> str:
    client = PegasusClient.from_runtime()
    link = client.ensure_portal_link(order_ref, name=contact["name"], email=contact["email"])
    client.create_esign_task(order_ref, document_id)   # idempotent per (order, document)
    send_my_email(contact["email"], link["url"])        # your channel, not the platform's
    return link["url"]
```

- **What the customer does:** opens the document, accepts the e-records disclosure the
  first time (only after the document was open on their screen), adopts a signature
  (typed in a script font, or drawn), fills their fields and presses Sign. Dates are
  set by the server; every required field and choice group is checked server-side.
- **What gets signed:** only the customer's **pre-move** fields (`signer: "shipper"`,
  `stage: "pre-move"`). Carrier fields and in-person fields (`stage: "origin"` /
  `"destination"`, e.g. a bill of lading's origin signatures) stay unsigned: the record's
  `signers` says `["shipper"]`, and the certificate lists what was not completed.
- **The signed copy:** the original with the values stamped on and a completion
  certificate appended (signer, how they were verified, consent version and hash, the
  audit trail with IPs and user agents, the original's SHA-256). It is stored under S3
  Object Lock (Governance mode) for 3 years and is downloadable in the portal.
- **Bill of lading, 3-day rule (49 CFR 375.505(h)):** `create_esign_task` raises 409
  `BOL_TOO_LATE` (with `loadDate`, `daysBeforeLoad`) when fewer than 3 days remain
  before `bol.loadDate`, and the customer can't sign once the window closes. Its
  valuation choice (Full Value Protection or the released-value waiver) must be chosen.
- **A document for another order** (its `subject_ref` differs) raises 409
  `SUBJECT_MISMATCH`.
- **The printed name vs the signer:** the result's `warnings` lists
  `SIGNER_NAME_MISMATCH` (with `documentName`, `contactName`) when the `shipper.name`
  you rendered isn't the portal link's contact name, ignoring case, spacing and
  punctuation. The task is still created, and the certificate prints both names. Log
  or act on it: generate the document with the contact's name, or fix the link's contact.

Wait for the signature with an event-routed signal on `document.signed`, keyed on the
order (see "Routing events to an instance"):

```python
client.create_trigger(
    workflow_id,
    kind="EVENT",
    event_type="document.signed",
    mode="DELIVER",
    correlation_path="payload.orderRef",
    signal_name="document_signed",
)
```

```python
@workflow.signal
def document_signed(self, event: dict | None = None) -> None:
    if event:
        self.signed[event["payload"]["documentId"]] = event["payload"]["signingRecordId"]

# ... then: await workflow.wait_condition(lambda: doc_id in self.signed)
# and in an activity: client.get_signing_record(signing_record_id)["url"]
```

`create_esign_task` needs `ManagePortalLink`; `get_signing_record` needs
`ReadSigningRecord` (CLI: `pegasus-workflows documents signing-record ID`). E-sign needs
both `CUSTOMER_PORTAL_ENABLED` and `DOCUMENT_GENERATION_ENABLED`: staging only. **Not for
real customers yet:** the disclosure, the certificate and the templates are drafts
pending counsel review.

### Delivering a body to a partner endpoint

To POST a mapped body to a partner API, use `client.deliver_to_external` rather than
calling the partner directly with `httpx` — the platform performs the outbound POST
**server-side**, so the send flows through the one boundary a dry run controls
(captured, never performed) instead of a raw call the runtime can't see or stop. It
pairs with `map_to_external`: map to build the body, deliver to send it.

```python
@activity.defn
async def send_order_to_partner(order: dict) -> dict:
    client = PegasusClient.from_runtime()
    mapped = client.map_to_external("demo_partner", order)   # build the partner body
    if not mapped["valid"]:
        raise RuntimeError(f"refusing to send invalid body: {mapped['issues']}")
    result = client.deliver_to_external("demo_partner", mapped["external"])
    if not result["delivered"]:
        raise RuntimeError(f"partner rejected the delivery: {result['status']}")
    return result
```

The delivery URL and API key come from the Automation's own config/secret (`SEND_URL`
config, `SEND_API_KEY` secret by default — override with `url_config` /
`api_key_secret` / `headers_config` / `group`), so no partner URL or key appears in
the Automation source. Declare `required_actions = ["DeliverToExternal"]` in the
manifest. Returns `{delivered, status, response, dryRun}`; raises `PegasusApiError`
on 403 (missing action), 404 (unknown integration, or the URL config / API-key
secret is not set), or 400 (a delivery URL pointing at a private/loopback host).

**It is one fixed request, on purpose.** A single JSON `POST` to the whole URL in
`SEND_URL`, always sent with `Authorization: Bearer <SEND_API_KEY>` — no
per-request path, and the bearer isn't optional (no `SEND_API_KEY`, no delivery).
That narrowness is what makes it two config entries and one line of Automation code.
Use [`call_external`](#calling-a-partner-api-authenticated-reads--writes) instead
as soon as you need a per-request path, a non-bearer credential (a named header /
`AUTH_MODE=apikey`, OAuth2, or `none`), or more than one credential header —
`call_external(..., method="POST", path=..., body=...)` is the same server-side,
dry-run-capturable boundary with those knobs exposed, so the guarantees are
identical. Not a drop-in swap of the call alone, though: it wants
`required_actions = ["CallExternal"]`, and it builds the endpoint from `BASE_URL`

- `path` with the credential picked by `AUTH_MODE` rather than from `SEND_URL` +
  `SEND_API_KEY`. Delivery for the common case, `call_external` for anything past it.

So the tenant can see which keys to provision, **declare them on the integration
config** via `required_secrets` / `required_configs` (each `{key, group?,
description?}`) — e.g. `required_secrets=[{"key": "SEND_API_KEY", "group": "sirva"}]`,
`required_configs=[{"key": "SEND_URL", "group": "sirva"}]` on
`publish_integration_config`, or as `requiredSecrets`/`requiredConfigs` in the
config directory's `meta.json`. It is informational (the runtime read still resolves
lazily) but surfaces a present/missing view on the integration's detail page and the
Settings → Developer → Configs summary. Read the resolved status back with
`pegasus-workflows requirements --missing-only` or
`PegasusClient.integration_requirements_summary()` (presence only — never values).

### Ingesting a partner payload (inbound: native → canonical)

`map_to_external` is the **outbound** direction (entity → partner body). To go the
other way — normalize a partner's **native** payload into the platform's canonical
entity — use `client.map_from_external`. This is the step an **ingest Automation**
runs on an inbound webhook event (see "Inbound integration ingress"): map the raw
partner payload to the canonical shape, then persist it (e.g. to a projection).

```python
@activity.defn
async def normalize_shipment_event(event: dict) -> dict:
    client = PegasusClient.from_runtime()
    result = client.map_from_external("sirva_ade_shipment", event)   # native → canonical
    if result["canonical"] is None or not result["valid"]:
        raise RuntimeError(f"refusing to ingest an invalid payload: {result['issues']}")
    return result["canonical"]   # the system-of-record entity to persist
```

Returns `{canonical, valid, issues, degraded}`. `canonical` is the normalized
entity (the value the outbound direction discards internally) — `None` only when
the payload can't be mapped/parsed at all, so an ingest can **fail closed**.
`valid`/`issues` are the same gate verdict. Raises `PegasusApiError` (404) on an
unknown integration / no floor — it fails closed so an ingest never proceeds on a
silently-empty entity. Open API-key surface — no `required_actions`.

The integration's mapping + rules are a **published config** on a reusable,
partner-neutral **floor** (`shipment_lifecycle_event`, `sales_lead`,
`financial_settlement`, `document_record`). Partner value sets (allowed brand
codes, statuses, file types) live in the config's rules via the `nin` operator
(`{brandPresent eq true} AND {brand nin [AVL,NVL]}`) — not in platform code — so
the same floor serves any partner of that type.

### Calling a partner API (authenticated reads & writes)

`deliver_to_external` is one fixed JSON `POST`. For arbitrary reads and writes —
`GET` with query params, per-call paths, OAuth2 partners — use
`client.call_external`. You name a `method` + `path` (+ `query`/`body`) and the
platform performs the call **server-side** against the integration's configured
`BASE_URL`, authenticating per its `AUTH_MODE`. For `oauth2_client_credentials` it
mints, caches, and re-mints (on a partner `401`) an OAuth2 token server-side — so
`client_id`/`client_secret` never appear in Automation code.

```python
@activity.defn
async def fetch_shipment(reg: str, year: int) -> dict:
    client = PegasusClient.from_runtime()
    res = client.call_external(
        "sirva_ade_shipment",
        method="GET",
        path="/OM/m1/GetShipmentDetail",
        query={"RegNumber": reg, "RegYear": year},
    )
    return res["response"]          # parsed JSON (or raw text for an XML reply)
```

Config + credentials live in the tenant's config/secret store, read by name +
`group`. Declare `required_actions = ["CallExternal"]`. Returns
`{status, ok, response, headers, attempts, dryRun}`, where `headers` is **every**
partner response header (lowercase keys, `set-cookie` removed) — so `retry-after`,
`etag`, and vendor diagnostics like `x-ms-request-id` are all readable.

| `AUTH_MODE`                           | Credential                                                | Sent as                                                                          |
| ------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `oauth2_client_credentials` (default) | `CLIENT_ID` + `CLIENT_SECRET` secrets, `TOKEN_URL` config | minted bearer, cached, re-minted on `401`                                        |
| `bearer`                              | `API_KEY` secret                                          | `Authorization: Bearer …`                                                        |
| `apikey`                              | `API_KEY` secret                                          | the header named by config `API_KEY_HEADER`, default `Ocp-Apim-Subscription-Key` |
| `none`                                | —                                                         | —                                                                                |

**Dry-run split:** a `GET` is a read and runs **live** under
`pegasus-workflows run --dry-run` (returns real data); a `POST`/`PUT`/… is a
mutation and is **captured, not performed**. Pass `mutating=True`/`False` to
override the method-based default when a partner overloads a verb.

#### Custom request headers

Two maps, split by **trust level** — this split is the point, so pick the right one:

- `headers` — literal values, **non-secret by construction** (they come from your
  Automation code): `{"On-Behalf-Of": "jdoe"}`.
- `secret_headers` — header name → **secret key name**. The platform resolves the
  value from the encrypted store, so the credential never appears in Automation
  source, logs, or a captured dry-run payload:
  `{"X-Partner-Token": "PARTNER_TOKEN"}`.

`Authorization`, `Host`, `Content-Length` and `Content-Type` are owned by the
platform and rejected with a `400` — allowing an override would let an Automation
bypass `AUTH_MODE` entirely. Header names must be RFC 7230 tokens and values may
not contain CR/LF.

An Azure API Management partner (subscription key + a per-request identity
header) looks like this — with tenant config `AUTH_MODE=apikey` and secret
`API_KEY` holding the subscription key:

```python
res = client.call_external(
    "atlas_estimating",
    method="GET",
    path="/Estimating/Order/12345",
    headers={"On-Behalf-Of": "jdoe"},   # identity, not a credential
)
```

#### Timeouts and throttling

Each attempt is bounded by config `REQUEST_TIMEOUT_MS` (default 30s, clamped to
[1000, 60000]); exceeding it raises a `504`. A `429`/`503` is retried up to config
`MAX_RETRIES` times (default 2, clamped to [0, 5]), honoring the partner's
`Retry-After` (capped at 10s) and otherwise backing off exponentially.

**Only idempotent requests are retried** — `GET`/`HEAD`/`OPTIONS`, or any call
with `mutating=False`. A `POST` is never auto-retried, because a repeat could
double-write at the partner. Read `attempts` in the result to see how many HTTP
requests were actually made.

`deliver_to_external` takes the same `headers` / `secret_headers` /
`timeout_config` arguments. Its older `headers_config` (a config key holding a
JSON object) still works but is **non-secret only** — config values are stored in
plaintext, so a credential belongs in `secret_headers`.

**A partner needing two credential headers** — a subscription key plus a client
id, say — is `secret_headers` with two entries, not a new `AUTH_MODE`. Auth modes
name _one_ platform-managed credential scheme; a second header is caller-specific,
so it belongs to the caller:

```python
client.call_external(
    "some_partner",
    method="POST",
    path="/orders",
    body=payload,
    secret_headers={
        "Ocp-Apim-Subscription-Key": "PARTNER_SUB_KEY",
        "X-Client-Id": "PARTNER_CLIENT_ID",
    },
)
```

with `AUTH_MODE=none` if neither header is the integration's configured auth, or
`AUTH_MODE=apikey` if one of them is (then name only the _other_ here). The values
are secret **key names**, resolved server-side from the encrypted store — the
credential itself never enters Automation code, a dry-run capture, or a log.

### Transferring documents (blobs)

An Automation can stage a file to upload or land a file it fetched without holding
the bytes in Automation memory — `put_blob`/`get_blob` stream **runner↔S3 directly**
(presigned URLs), so they aren't bounded by the API payload limit. Declare
`required_actions = ["WriteBlob"]` (put) / `["ReadBlob"]` (get).

```python
@activity.defn
async def file_document(reg: str) -> dict:
    client = PegasusClient.from_runtime()

    # Retrieve: land a partner GET response straight into a blob (not memory).
    got = client.call_external(
        "sirva_ade_document", method="GET", path="/IMAGING/m2/GetImage",
        query={"Id": reg}, response_to_blob=True,
    )
    blob_id = got["blobId"]

    # ...or stage your own bytes:
    handle = client.put_blob(pdf_bytes, content_type="application/pdf")  # {blobId, size}

    # Upload: reference a staged blob; the platform inlines its bytes server-side.
    client.call_external(
        "sirva_ade_document", method="POST", path="/Imaging/m3/AddDocument",
        body={"ReferenceNumber": reg, "FileData": {"$blob": handle["blobId"]}},
    )
    return {"blobId": blob_id}
```

`put_blob` is a mutation (captured under `--dry-run`); `get_blob`/`get_blob_url`
are reads (live). Blobs are tenant-scoped and expire via a TTL. The
`$blob`/`response_to_blob` paths are a **small-file cut** (≤ ~5 MB through the
API); large-file streaming is a follow-up.

### Receiving events (inbound ingress)

For partners that **push** to you (a webhook), provision a platform-hosted ingress
endpoint. The partner POSTs to it with a bearer the platform issues; the endpoint
authenticates, dedups, persists the raw body, emits a domain event, and returns a
partner-shaped ack synchronously.

```
pegasus-workflows ingress create sirva_ade_shipment   # prints URL + one-time token
pegasus-workflows ingress rotate sirva_ade_shipment
pegasus-workflows ingress list   sirva_ade_shipment
```

The Automation that handles the events binds to the emitted domain event with an
ordinary **EVENT trigger**. The emitted event type, the dedup key path, the body
**`validation`**, and the **ack template** (the partner's `Result{…}` envelope)
are published as part of the integration definition — an `inbound` block on the
integration config:

```jsonc
"inbound": {
  "eventType": "sirva_ade.shipment.event",
  "dedupKeyPath": "Events.0.Id",
  // Declarative body checks. A body that fails them gets the `failure` ack (below)
  // at HTTP 200 — the partner records the rejection and does not retry it.
  "validation": {
    "requiredPaths": ["SvcProvDataRecipient"],
    "nonEmptyArrayPaths": ["Events"]
  },
  "ackTemplate": {
    // {{key}} substitutes a whole context value ({{status}} → "Success"/"Failed",
    // {{errorCount}} → the issue count). A number stays a number.
    "success": { "Result": { "Results": "{{status}}", "ResultsMessageCount": "{{errorCount}}",
                             "ResultsMessage": [] } },
    // The `$map` directive builds a per-message array from the structured issues —
    // exactly ADE's ResultsMessage[{Code, Description}] shape. Each element renders
    // the `as` sub-template against one issue ({{code}}, {{message}}).
    "failure": { "Result": { "Results": "{{status}}", "ResultsMessageCount": "{{errorCount}}",
      "ResultsMessage": { "$map": "issues",
        "as": { "ResultsMessageCode": "{{code}}", "ResultsMessageDescription": "{{message}}" } } } }
  }
}
```

The ack is derived from **ingestion** (accepted + durably queued), never from the
bound Automation finishing. Managing ingress needs a `vnd_` key with `ManageIngress`
(the `workflow_developer` / `tenant_admin` role). With no `inbound` block, the
endpoint accepts any body and returns a generic `{status:"accepted"}` ack (no
validation, no partner envelope).

**Multi-shape partners — `validation.oneOf` (0.22.0+).** When one ingress id
receives structurally different bodies (e.g. an ADE Abstract `{…, AgentNbr,
StatementEntry[]}` vs a Statement `{AgentStatementHdr:{AgentNbr}, PostingTickets[]}`),
list each accepted shape under `validation.oneOf`. The body must fully satisfy **at
least one** variant (in addition to any top-level `requiredPaths`/`nonEmptyArrayPaths`);
a body matching none gets the `failure` ack. Pair it with an array `dedupKeyPath`
(each path tried in order, first present wins) so both shapes dedup:

```jsonc
"inbound": {
  "eventType": "sirva_ade.compensation.event",
  "dedupKeyPath": ["StatementEntry.0.ReferenceNbr", "PostingTickets.0.ReferenceNbr"],
  "validation": {
    "oneOf": [
      { "requiredPaths": ["AgentNbr"],                  "nonEmptyArrayPaths": ["StatementEntry"] },
      { "requiredPaths": ["AgentStatementHdr.AgentNbr"], "nonEmptyArrayPaths": ["PostingTickets"] }
    ]
  }
  // ackTemplate as above
}
```

### Secrets & configuration

An Automation reads two kinds of per-tenant key/value data at runtime — **secrets**
(write-once, encrypted at rest; e.g. a third-party API key) and **config** (plain,
editable; e.g. a region or base URL). Both are scoped to the whole tenant, so every
Automation the tenant owns reads the same namespace. Values live in the platform — they
never appear in the Automation source or artifact.

**1. Publish the values once** with a `vnd_` key holding the manage actions (the
`workflow_developer` or `tenant_admin` role), via the CLI:

```
pegasus-workflows secrets set STRIPE_API_KEY "sk_live_…" --token=vnd_… --base-url=…
pegasus-workflows config  set DEFAULT_REGION us-east-1   --token=vnd_… --base-url=…
pegasus-workflows secrets list --token=vnd_…   # metadata only — never values
```

or from Python (`client.set_secret(...)`, `client.set_config(...)`,
`client.list_secrets()`, `client.delete_secret(...)`). Secrets are write-once —
delete then set again to rotate; `set_config` is an idempotent upsert.

**2. Declare the read actions** your Automation needs in `pegasus-workflows.toml`,
and — recommended — the specific keys it reads, so the tenant sees up front which
values to provide and whether they are set:

```toml
[[workflow]]
name = "charge-on-quote-accepted"
version = "0.1.0"
entry_points = ["charge.workflow:ChargeWorkflow"]
required_actions = ["ReadWorkflowSecret", "ReadWorkflowConfig"]
# Which keys this Automation reads. Each is a table with a required `key`, an
# optional `group` (default "global"), and an optional `description`. Purely
# informational — it does not gate execution — but it drives the tenant UI's
# "keys still needed" view in Settings → Developer → Configs and the badges on
# the Automation's detail page.
required_secrets = [{ key = "STRIPE_API_KEY", group = "billing", description = "Stripe secret key" }]
required_configs = [{ key = "DEFAULT_REGION" }]
```

To see which of those keys the tenant has actually set, read the resolved state
back — presence only, never values:

```bash
pegasus-workflows requirements --missing-only --token vnd_... --base-url https://api...
```

`MISSING  billing  STRIPE_API_KEY  secret  workflow:send-quote-followup  Stripe secret key`

or from code, `PegasusClient.requirements_summary()`. Both planes are merged by
the command; if your token can read only one of them it says so rather than
reporting a partial answer as complete.

Every published version is its own row, but only each Automation's **current**
version counts toward what's missing: its newest version, or an older one an
enabled trigger still runs (the summary's `current` flag). Keys a superseded
version declared — and the newer one dropped — are not reported as still needed.
`requirements --all-versions` lists every version anyway, as `name@version`.

**3. Read the values inside an activity** (never in workflow code):

```python
@activity.defn
async def charge_customer(amount_cents: int) -> str:
    client = PegasusClient.from_runtime()
    api_key = client.get_secret("STRIPE_API_KEY")   # needs ReadWorkflowSecret
    region = client.get_config("DEFAULT_REGION")    # needs ReadWorkflowConfig
    ...
```

`get_secret` / `get_config` raise `PegasusApiError` (404) if the key is unset.

### Integration projections (cached external state)

When an Automation syncs an external system, it can cache each record's last-known
state as a **projection** — keyed by `(integration, entity_type, key)` within the
tenant. The Pegasus **integration validator** reads the matching record's cached
`state` back as the `prior` input when pre-validating an update, so transition
rules stay accurate without the caller resupplying prior state.

Declare the actions your Automation needs, then read/write inside an activity:

```toml
[[workflow]]
name = "sync-demo-partner-orders"
version = "0.1.0"
entry_points = ["sync.workflow:SyncDemoPartner"]
required_actions = ["ReadIntegrationProjection", "WriteIntegrationProjection"]
```

```python
@activity.defn
async def cache_order(order: dict) -> None:
    client = PegasusClient.from_runtime()
    # Mirror the partner's record, in the partner's shape (≤ 256 KB serialized).
    client.put_projection("demo_partner", "order", order["serviceOrderNumber"], order)

    prior = client.get_projection("demo_partner", "order", "SO-12345")  # None on miss
    every = client.list_projections("demo_partner", "order")
    client.delete_projection("demo_partner", "order", "SO-12345")
```

`get_projection` returns `None` on a cache miss, and `put_projection` raises 413 if the serialized state exceeds 256 KB.

**Record when the state was true at the partner — `fetched_at` (0.64.0+).** Every
row carries a `fetchedAt` alongside `updatedAt`, and they answer different
questions: `updatedAt` is when the platform last wrote the row, `fetchedAt` is
when the bytes were true at the partner. A reader deciding "is this fresh enough
to act on" needs the second and would be misled by the first, so pass it
whenever you know it — normally a `fetch_external` result's `asOf`:

```python
client.put_projection("demo_partner", "order", order["serviceOrderNumber"], order,
                      fetched_at=result["asOf"])
```

It describes **this** write: omitting it on an overwrite clears the stored value
rather than inheriting the old one, because `state` is replaced wholesale. A
stored `null` means **unknown**, which a reader must treat as stale — never as
`updatedAt`. Rows written before 0.64.0 have `fetchedAt: null`; they were not
backfilled, because there is no honest value to claim for them.

**What the server does and doesn't check:**

- `state` is an **opaque JSON blob**. Cache the partner's record in the partner's
  own shape. For an outbound integration, that is the external body you sent or
  what they acknowledged, not the pegII order you mapped from. Nothing validates
  it against a schema.
- `entity_type` is **free-form**. It isn't checked against the floor's
  `projection.entityType`, so a second type, such as an index, is legal.
- One coupling: the validate endpoint, called without a `prior`, loads this state
  by the floor's projection key and runs it through the integration's input
  mapping as `prior`. If it doesn't fit that mapping it is silently skipped. No
  built-in floor's facts read `prior` today.

#### Reading the cache by YOUR id instead of theirs

A projection is keyed by the **partner's** identifier. That is a problem the
moment you want "the cached settlement for shipment S": you need their key to
read the cache, and you normally learn their key only by fetching — so the cache
does nothing for you on the read path.

Pass a Pegasus entity when you write, and the binding is stored alongside the
state:

```python
client.put_projection(
    "atlas_settlement", "settlement", settlement["Id"], settlement,
    local_entity_type="order", local_entity_id=order_number,
)

found = client.get_correlated_state("atlas_settlement", "settlement", "order", order_number)
```

**The kind is `"order"`, and it is not a free choice** — the floor declares it and
the server rejects anything else. Read it from the floor rather than from this
example: `get_floor("financial_settlement")["projection"]["localEntityType"]`.
There is no Pegasus _shipment_ id to pass; moves are addressed by **pegII order
number**, which is what `shipment_status_update` has always used too.

You supply the local id because the partner's payload does not contain it — it
carries _their_ identifiers. The floor declares which **kind** of entity its
records describe (`get_floor(id)["projection"]["localEntityType"]`), and the
server validates `local_entity_type` against that, so a typo cannot bind a
settlement to a `"vehicle"`. `shipment_status_update` binds to `"order"`, your
pegII order number:

```python
client.put_projection(
    "weichert", "order", body["serviceOrderNumber"], body,
    local_entity_type="order", local_entity_id="490317",
)
client.get_correlated_state("weichert", "order", "order", "490317")
```

Three return states, and the difference between the last two matters:

| Result                      | Meaning                                                                        | What to do                 |
| --------------------------- | ------------------------------------------------------------------------------ | -------------------------- |
| `None`                      | No binding — we have never associated this entity with a record at the partner | Search their API           |
| `{... "projection": None}`  | Binding exists, cached state does not                                          | Fetch `entityKey` directly |
| `{... "projection": {...}}` | Cache hit                                                                      | Use it                     |

`put_projection` never fails because of the binding — the cached state is the
durable artifact and the binding is an index into it. When you pass a
correlation, the returned row carries a `correlation` **object**,
`{"outcome": …, "error": …?}`, reporting what happened to it. The outcomes:

- `created` / `unchanged`: the binding is in place.
- `rebound`: the partner re-issued its key.
- `conflict`: that key is already bound to a different entity.
- `rejected`: the wrong `local_entity_type`.
- `unsupported`: the integration declares no binding.
- `dryRun`: under `--dry-run` or `pegasus_workflows.testing`, where the real
  outcome is unknowable.

**Check `row["correlation"]["outcome"]` if you depend on reading back by local
id.** Comparing `row["correlation"]` to a string is always false. The write can
succeed while the binding did not. Without a requested binding the key is
absent, in a rehearsal too. Supplying only one of the two arguments raises
`ValueError` before any request is made.

### Workflow state (ledgers, claims, reservations)

An Automation often needs durable state of its **own** — a send ledger, a "have
I already done this?" record, a one-per-day reservation — shared by overlapping
runs and by cooperating Automations (a scheduled sender and an event-driven reply
handler reading one ledger). Projections don't fit: they're tied to a partner
integration and every write is last-write-wins, so two overlapping runs can't use
them to decide which one acts.

The workflow-state store is a tenant-wide key/value store with **conditional
writes**:

```toml
required_actions = ["ReadWorkflowState", "WriteWorkflowState"]
```

```python
from pegasus_workflows import PegasusClient, WorkflowStateConflict

@activity.defn
async def send_pack_pulse(order_no: str, phone: str) -> str:
    client = PegasusClient.from_runtime()
    key = f"pulse:{order_no}:pack"

    # 1. Atomic claim — exactly one overlapping run gets past this line.
    try:
        row = client.put_workflow_state("nw_pulse", key, {"status": "pending"}, if_absent=True)
    except WorkflowStateConflict as lost:
        return f"already handled ({lost.current['state']['status']})"

    sms = client.send_sms(to=phone, body="...")

    # 2. Compare-and-set — move OUR claim forward; fails if anyone else wrote since.
    client.put_workflow_state(
        "nw_pulse", key, {"status": "sent", "smsId": sms["id"]},
        expected_version=row["version"],
    )
    return "sent"
```

| Call                                                     | Behaviour                                                                                                                                                  |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_workflow_state(ns, key)`                            | The row `{namespace, key, state, version, …}`, or `None`                                                                                                   |
| `list_workflow_state(ns, prefix=, updated_since=)`       | Every matching row in key order (pages are followed for you)                                                                                               |
| `put_workflow_state(ns, key, state, if_absent=True)`     | Insert only if free; else `WorkflowStateConflict` (`code="STATE_EXISTS"`, `.current` = the existing row)                                                   |
| `put_workflow_state(ns, key, state, expected_version=N)` | Write only while `version == N`; else `WorkflowStateConflict` (`code="STATE_VERSION_CONFLICT"`, `.current` = the stored row, or `None` if the key is gone) |
| `put_workflow_state(ns, key, state)`                     | Unconditional upsert                                                                                                                                       |
| `delete_workflow_state(ns, key, expected_version=None)`  | Delete, optionally only at a version                                                                                                                       |

Every write increments `version`; pass the returned `version` as the next
`expected_version`. Namespaces and keys match `[A-Za-z0-9._:-]{1,256}` — build
hierarchical keys with `:` (`pulse:490317:pack`, `phone:+15555550100:2026-09-29`)
and read a slice back with `prefix`. State is any JSON value ≤ 256 KB.
`WorkflowStateConflict` subclasses `PegasusApiError`.

**Dry-run:** writes are captured, not performed, and a later
`get_workflow_state` in the same run does not see them (reads are live). The
synthetic result reports `version` 1 for a claim and `expected_version + 1` for a
compare-and-set, so a claim → set sequence still runs end to end.

### What counts as a billable action

Automation plans buy an **annual pool** of billable actions (Starter 6,000 /
Growth 15,000 / Scale 50,000 actions per year), pooled across the year so a busy
June draws on a quiet February. The platform meters every Automation and API
client the same way.

**A billable action is a successful, first-time mutation that reaches the outside
world, performed by an Automation or API client.** One each:

| Counts (1 each)                                | SDK call                                                       |
| ---------------------------------------------- | -------------------------------------------------------------- |
| Text sent (`SendSms`)                          | `send_sms`                                                     |
| Email sent (`SendEmail`)                       | `send_email`                                                   |
| Inbound text marked read (`UpdateTextMessage`) | `mark_text_message_read`                                       |
| Task created (`CreateTask`)                    | `create_task`                                                  |
| Order memo added (`WriteOrderMemo`)            | `add_order_memo`                                               |
| Task closed (`CloseTask`)                      | `close_task`                                                   |
| Order written back (`WriteOrder`)              | `update_order` (only when a value changed)                     |
| Driver ratings set (`WriteDriverRating`)       | `set_driver_ratings` (one per call that changed a rating)      |
| Delivery to a partner (`DeliverToExternal`)    | `deliver_to_external` (only when the partner accepted it)      |
| Mutating partner call (`CallExternal`)         | `call_external` with POST/PUT/PATCH/DELETE, or `mutating=True` |

**Free:**

- every read — orders, tasks, texts, opt-outs, salesmen, projections, configs,
  `api_get`, and `call_external` with GET (or `mutating=False`)
- workflow state (`put_workflow_state` ledgers, claims, reservations)
- Automation runs, schedules and triggers; `emit_event` (internal)
- dry runs, and any non-2xx response (a failed send, a 409, a partner error)
- **idempotent replays** — a response with `alreadySent` / `alreadyRead` /
  `alreadyClosed` / `alreadyExists`, so a retry with the same `dedup_key` costs nothing; and an
  `update_order` that changes nothing (`meta.applied: false`)
- opt-out records, and anything a **person** does in the web app

Designing cheaply:

- **Always pass a `dedup_key`** to `send_sms` / `send_email`: retried activities
  and overlapping runs then replay instead of sending (and billing) twice.
- The meter counts **one per subject** (one text, one message marked read, one
  task closed), so a retry that slips through without a replay flag still
  counts once.
- Prefer reads to writes: checking state first is free; an unnecessary write isn't.

### Checking usage — `get_usage_summary`

Requires `ReadUsage` (granted to the Automation runtime; on the web it is the
tenant admin's Settings → Developer → Usage page).

```python
s = client.get_usage_summary()          # the term in effect today
s["plan"]            # {"planCode": "SCALE", "name": "Scale", "annualPoolActions": 50000, …} or None
s["pool"], s["usedTermToDate"], s["remaining"], s["overageActions"]
s["projectedAtTermEnd"]   # linear ESTIMATE for the term; None once the term is over
s["byMonth"]         # [{"month": "2026-10", "actions": 412}, …] — every month of the term
s["byAction"]        # [{"action": "SendSms", "actions": 380}, …]
s["byWorkflow"]      # [{"workflowId": …, "workflowName": "nw_pulse_texting", "actions": 390}, …]

client.get_usage_summary(year=2026)     # the term that started in 2026
```

With no plan assigned, `plan` and `pool` are `None` and the window is the calendar
year. It is a read: served from fixtures by the offline test harness, live under
dry-run. API: `GET /api/v1/usage/summary?year=YYYY`.

### Reading operational entities (inside an Automation)

A running Automation authenticates with its `workflow_runtime` service-account key
(`PegasusClient.from_runtime()`), which is granted read access to the core
operational records. These helpers return `{data, meta: {total, count, limit,
offset}}` and take `limit` (≤100) / `offset`:

```python
client = PegasusClient.from_runtime()
client.list_customers(limit=25)          # ReadCustomer
client.list_quotes()                     # ReadQuote
client.list_moves()                      # ReadMove
client.list_invoices()                   # ReadInvoice
client.list_events("order.completed")    # ReadEvent — poll pending inbound events of a type
```

They read the m2m `/api/v1/runtime/*` surface (the browser `/api/v1/*` CRUD routes
are Cognito-only and reject a `vnd_` key). `list_events` polls the inbound
platform-event queue, which is keyed by type, so an event type is required.
(Inventory has no runtime read grant — an Automation that needs item-level data reads
it from the move it is processing.)

The pegII operational surface (legacy orders + tasks + salesmen) has its own reads/mutation:

```python
client.search_orders("plan_pack", "2026-10-20", "2026-10-20")  # ReadOrder — LIVE from sales, all pages
client.get_order("SO-12345")         # ReadOrder — projected row {id, orderNumber, status, …}
client.update_order("490317", {"Survey": {"SerivceStatus": "In Progress"}})  # WriteOrder — native fragment
client.list_tasks(order_id="490317")    # ReadTask — every task on the order, both stores, MoveManager's own too
client.list_tasks(task_type="Pulse Follow-Up", status="open", due_before=today)  # ReadTask — across orders, one store
client.get_task("1234567")           # ReadTask — digits = legacy, a UUID = cloud
client.get_task_routing()            # ReadTask — which store each role's tasks use here
client.create_task("490317", "Pulse Follow-Up", "Call back", due_date=today, dedup_key="pulse-490317-2026-10-16")  # CreateTask
client.create_task("490317", "Confirm Actuals", "Confirm actuals with PVO", role="operations", dedup_key="actuals-490317")  # → the move's dispatcher
client.close_task(task_id="1234567", reason="Customer replied")  # CloseTask — or order_id= + task_type=
client.add_order_memo("490317", 4, "Pulse reply", "Crew was great", dedup_key="pulse-reply-4455")  # WriteOrderMemo
client.list_memo_types()             # ReadOrder — {company, items: [{code, label}]}, the labels are the company's
client.list_salesmen(active="true")  # ReadSalesman — the whole directory, live from the site
client.list_driver_ratings()         # ReadDriverRating — [{driverId, driverName, agentCode, rating}]
client.set_driver_ratings({75: 4.75})  # WriteDriverRating — rating only, up to 200 drivers
client.get_salesman("213056")        # ReadSalesman — {id, name, email, branch, active, …}
```

#### Tasks (real since 0.52.0; two stores since 0.68.0)

Tasks live in one of two **stores**, and every task says which (`store`):

| `store`    | What it is                                   | Ids                      |
| ---------- | -------------------------------------------- | ------------------------ |
| `"legacy"` | The order's task list in MoveManager (pegII) | digits, e.g. `"1234567"` |
| `"cloud"`  | The platform's own task store                | UUIDs                    |

Legacy calls reach the tenant's pegII site, which must advertise `pegii.tasks.v1`
(else 503 `PEGII_CAPABILITY_MISSING`).

**Which store?** A create's `role` (the task's owner) chooses, per tenant:

- no `role`, or a role with no routing entry → **legacy**, exactly as before 0.68.0;
- a role the tenant routed to `"cloud"` → **cloud**.

A tenant admin routes a role in the web app: **App Settings → Operations → Task
routing**. Switching a role affects new tasks only.

`get_task_routing()` lists every valid role (`operations` plus the platform's role
groups, e.g. `coordinator`, `driver`), which store each uses here, and what each
store supports. A tenant moves a role to the cloud by changing its routing, so
**your workflow code never changes at a switchover**. Reads and closes by id go to
the store the id belongs to.

- **`create_task`** (billable on both stores).
  - On legacy it puts a MoveManager user-defined task on the order. The
    coordinator sees it like one they added: they can edit and complete it there,
    and MoveManager never re-dates it. Its grid text is the title, uppercased and
    cut to 50; the full title is kept. `task_type` must be one the site lets the
    cloud create: `"Pulse Follow-Up"`, plus `"Paperwork Submitted"` on a site
    whose build advertises `pegii.tasks.paperwork.v1` (the driver app creates
    those; a Workflow normally shouldn't). Anything else is 400
    `UNKNOWN_TASK_TYPE`. On such a site, completing a task the cloud created
    also fires the `pegii.task.completed` event (see the event catalog).
  - `due_date` is **required on legacy** (no role and no `due_date` is a
    `ValueError`; a role routed to legacy is 400 `DUE_DATE_REQUIRED`) and optional
    on cloud.
  - `priority` is `low` / `normal` / `high`.
  - `assignee_code` is a MoveManager employee code, **legacy only** (default: the
    order's coordinator). On a cloud-routed role it is 400 `UNSUPPORTED_ON_CLOUD_STORE`.
  - **`role="operations"` goes to the move's dispatcher**
    (`sales.operations_id`):
    - legacy: the dispatcher becomes the `assignee_code` (unless you pass one); an
      order with no dispatcher is 409 `ASSIGNEE_UNRESOLVED`, so pass `assignee_code`;
    - cloud: assigned to the dispatcher's linked Pegasus user; with none it is still
      created, unassigned, and `assigneeUnresolved` says why (`NO_DISPATCHER` or
      `DISPATCHER_NOT_LINKED`);
    - 503 `DISPATCHER_UNAVAILABLE` when the dispatcher couldn't be read.
  - An unknown role is 400 `UNKNOWN_ROLE`, naming the valid ones.
  - **Pass a `dedup_key`.** The same key with the same request returns the original task
    with `alreadyExists: True` and isn't billed. The same key with a different request is
    409 `IDEMPOTENCY_KEY_REUSED`.
- **`close_task`** completes **any** task in either store (on legacy, the way a
  coordinator does). It takes `task_id=` or `order_id=` + `task_type=`, exactly one of
  the two (else `ValueError`).
  - By type, the order's open tasks of that type **in both stores** decide:
    - exactly one → closed;
    - two or more → `TaskAmbiguous` (409, `candidate_ids`, ids of either store), nothing closed;
    - none open but some closed → the newest (a cloud one first), with `alreadyClosed: True`;
    - none at all → 404 `TASK_NOT_FOUND`.
  - On legacy, `reason` is appended to the task's note in MoveManager as `Closed by Pegasus: …`.
  - A repeat close, a 404 and a 409 are never billed.
- **Every task row** carries `store`, `role` (the owner; `None` on legacy) and
  `assigneeUnresolved` (`None` unless a cloud `operations` task found no dispatcher).
  Since 0.71.0 it also carries `outcome` (`None` while open; `"done"` or
  `"cancelled"` once closed, and a legacy task only ever closes as `"done"`), and on
  cloud tasks `blockedAt` / `blockReason` and `definitionKey` / `definitionVersion`.
- **Reads cover MoveManager's own tasks too.** A desktop task reports:
  - its legacy code (e.g. `PACK`) as `taskType`;
  - its grid text as `title`;
  - `priority: None`.

  For a legacy task, `createdAt` is set only when the cloud created it, `closedAt` (UTC)
  only for a close made through the API, and `completedAt` is the site-local time of
  any completion.

- `list_tasks(order_id)` lists the order's tasks from **both** stores, legacy first.
- `list_tasks(task_type=..., role=None)` without `order_id` searches **one** store
  across orders, the one `role` routes to, following every page. Legacy returns only
  cloud-created tasks. `role` with `order_id` is a `ValueError`.
- `list_tasks` needs `order_id` or `task_type`.
- An unknown order is 404 `ORDER_NOT_FOUND`. An order with no tasks is `[]`.
- **Waiting for a close:** in a durable Workflow, `await await_task(task_id)`
  (0.69.0+) returns the task once it is closed — see
  [Waiting for a task to close](#waiting-for-a-task-to-close).

#### Task definitions and blocking (0.71.0+, cloud tasks)

A **task definition** is a recurring task, written down once as data instead of
repeated in every Workflow: `key` (also the tasks' `taskType`), `title`,
`owningRole`, `description`, `priority` and `dueInDays` (days after the task is
created). Publish them with the CLI; a Workflow then creates tasks from them:

```bash
pegasus-workflows task-definitions put confirm-oa --title "Confirm OA services" \
  --role coordinator --priority high --due-in-days 2
pegasus-workflows task-definitions list
```

```python
task = client.create_task(order_id, definition="confirm-oa", dedup_key=f"oa:{order_id}")
# task["taskType"] == "confirm-oa", due today (UTC) + 2 days, owned by coordinator
```

- `create_task(..., definition=key)` takes `task_type`, `title`, `role`,
  `description`, `priority` and `due_date` from the definition's latest live
  version. Anything you pass explicitly wins.
- The task keeps `definitionKey` + `definitionVersion`. **Versions are immutable:**
  editing a definition writes a new version, and open tasks keep theirs.
- A `dedup_key` replay compares what you **sent**, so a retry still matches after
  a new version of the definition. A retry after the definition is retired, or after
  its role moves to legacy, is refused like a new create (below).
- Errors: unknown or retired definition → 404 `TASK_DEFINITION_NOT_FOUND`; a
  definition whose role routes to legacy → 400 `UNSUPPORTED_ON_LEGACY_STORE`.
- **Reading:** `list_task_definitions(include_retired=False)` and
  `get_task_definition(key, version=None)` need `ReadTaskDefinition`, which a
  Workflow's runtime key has.
- **Writing:** `put_task_definition(key, *, title, owning_role, description=None,
priority=None, due_in_days=None, applies_when=None, satisfied_when=None)` writes a
  new version; the same content as the latest live version writes nothing
  (`created: False`). **A put replaces the whole definition:** a field you leave
  out, a predicate included, is unset in the new version. `retire_task_definition(key)`
  stops new tasks from it; open tasks are unaffected, and a later put revives it.
  Both need `ManageTaskDefinitions`, held by `workflow_developer` and
  `tenant_admin`, **not** by a runtime key. Not billed.

**Blocking (andon):** `block_task(task_id, reason)` marks a cloud task Blocked, and
`unblock_task(task_id)` clears it (`BlockTask`, not billed).

- A blocked task stays `status: "open"`, with `blockedAt` and `blockReason` set.
- The first block notifies the task's assignee, or else its owning role
  (`operations`: the operations roles), in their Activity feed. A repeat keeps
  `blockedAt`, takes the new reason, and notifies nobody (`alreadyBlocked: True`).
- Blocking does **not** wake a Workflow waiting in `await_task`; read the task with
  `get_task` if a branch needs to know.
- A legacy (digits) id is 400 `UNSUPPORTED_ON_LEGACY_STORE`; a closed task is 409
  `TASK_CLOSED`.

#### Task predicates: the platform closes tasks for you (0.75.0+, cloud tasks)

A definition can say when its tasks are finished, or no longer needed, and the
platform closes them itself:

```bash
pegasus-workflows task-definitions facts          # what a predicate may read
pegasus-workflows task-definitions put get-bol --title "Get the BOL" --role coordinator \
  --satisfied-when '{"path": "documents.bol", "op": "eq", "value": true}' \
  --applies-when '{"path": "order.delivery.actualSet", "op": "eq", "value": false}'
```

- `satisfied_when` true → the task is closed, `outcome: "done"`, reason
  `"auto: satisfied"`. Otherwise `applies_when` false → `outcome: "cancelled"`,
  reason `"auto: no longer applies"`. Open cloud tasks with a predicate are
  re-evaluated about every 15 minutes. A Workflow in `await_task` wakes with that
  task, so check `outcome`.
- A predicate is `{"path", "op", "value"}`, or `{"all": [...]}` / `{"any": [...]}`
  of predicates (depth ≤ 4, ≤ 20 rules). The paths, their types and the operators each
  type allows are in the **live** fact catalog: `client.get_task_facts()`,
  `pegasus-workflows task-definitions facts`, the MCP resource
  `pegasus://reference/task-facts`, or `GET /api/v1/task-facts` (public). A path
  outside it is 400 `UNKNOWN_TASK_FACT`.
- **Three-valued.** A fact that can't be read (no MoveManager site, a failed order
  read) or has no value yet (no planned date) is _unknown_, never false, and so is any
  rule over it. `all` is unknown unless a child is false; `any` unless a child is
  true. The platform acts only on a definite answer, so an outage never cancels work.
- Each task keeps a **copy** of its predicates (`appliesWhen` / `satisfiedWhen` on
  the task row): editing the definition never changes open tasks.
- `create_task(..., satisfied_when=...)` sets (or overrides) the predicate for one
  task. It is part of what a `dedup_key` replay compares.
- At create, a definition whose `applies_when` is already false for the order is a
  409 `TASK_NOT_APPLICABLE`: nothing is created or billed. That is an expected
  answer, so catch it:

```python
try:
    client.create_task(order_id, definition="get-bol", dedup_key=f"bol:{order_id}")
except PegasusApiError as err:
    if err.code != "TASK_NOT_APPLICABLE":
        raise
```

A `dedup_key` replay returns the original task before `applies_when` is checked.

- Legacy (MoveManager) tasks are never closed by the platform; `satisfied_when` on a
  role that routes to legacy is 400 `UNSUPPORTED_ON_LEGACY_STORE`.

#### Order memos (`add_order_memo`, 0.53.0+)

A memo is MoveManager's note on an order, and the way the desktop asks a person to
act: a memo with a person and a due date sits on their "Memos I need to
acknowledge" list until they tick it. Every call reaches the tenant's pegII site,
which must advertise `pegii.memos.v1` (else 503 `PEGII_CAPABILITY_MISSING`).

- `add_order_memo(order_id, memo_type, subject, text, *, next_action=None,
next_date=None, person_code=None, dedup_key=None)` writes a memo the desktop
  shows like one a user typed:
  - `subject` is its "Re:" (up to 150, stored uppercased).
  - `text` is its "Notes:" (up to 1000), shown in full.
  - `next_action` is its "Next Action" (up to 100).
  - It lands on `person_code`'s list (default: the order's coordinator) from
    `next_date` (default: the site's today).
  - "Who called" is the calling service employee (e.g. `PEGASUS GENERATED`).
- **`memo_type` is a code, 1-7, and its label is the company's.** On NW, 4 is
  "Customer Service" and 5 "Claims"; on QMM, 4 is "General".
  `list_memo_types()` returns this site's `{company, items: [{code, label}]}`, so
  pick by label rather than hard-coding a number.
- A site refuses `text` that its memo trigger would treat as a rejection (it
  contains "rejected") with 400 `MEMO_TEXT_TRIGGERS_REJECTION`. Quote a
  customer's words around that, or reword.
- **Pass a `dedup_key`** (one per logical memo, e.g. `f"pulse-reply-{message_id}"`).
  A replay returns `alreadyExists: True` and isn't billed; the same key with a
  different request is 409 `IDEMPOTENCY_KEY_REUSED`.
- An unknown order is 404 `ORDER_NOT_FOUND`; an unknown `person_code` is 400
  `UNKNOWN_PERSON`.

#### Driver ratings (`set_driver_ratings`, 0.70.0+)

The rating planners see on the Availability screen. Requires a tenant with a legacy
database (else 422 `MSSQL_NOT_CONFIGURED`).

- `list_driver_ratings()` returns `[{driverId, driverName, agentCode, rating}]`.
- `set_driver_ratings({driver_id: rating})` sets 0-5 with at most 2 decimals
  (`None` clears) for 1 to 200 drivers. Nothing else on the driver changes.
- **Ids are the tenant's legacy driver ids.** Map a partner's own ids first; a wrong
  mapping rates the wrong driver.
- An inactive or unknown id is `unknown_driver` in `results`, not an error. Check
  `unknownDriver`.
- Re-sending a current value is `unchanged`, so a failed call is safe to retry.
- **Last writer wins.** Planners can edit the rating too, and a screen opened before
  your call sends its older rating back with its next edit.

#### Selecting orders (`search_orders`, 0.51.0+)

`search_orders(date_field, date_from, date_to, status="A")` finds the orders whose
date column falls in an inclusive range. It reads the pegII site's `sales` table
**live** and follows every page, so a scheduled Automation can select the day's
orders with one call:

```python
import datetime as dt

today = dt.date.today()
for order in client.search_orders("plan_pack", today, today):
    if order["texting"]["status"] != "Allowed":
        continue
    ...
```

**Live, not the snapshot.** `get_order` reads a serialized snapshot that the
desktop writes when it saves an order. DB triggers and direct `UPDATE sales`
paths, such as a delivery actual entered by a trigger or a longhaul trip save,
never reach it. Decide eligibility from `search_orders`, and re-run the search
for a pre-send re-check, rather than reading the snapshot.

Each `date_field` is a `sales` column. Its desktop KeyDate meaning does not
follow the column name:

| `date_field`                           | Meaning                                                     |
| -------------------------------------- | ----------------------------------------------------------- |
| `pack_date` / `load_date` / `del_date` | **Planned** pack / load / delivery date                     |
| `plan_pack` / `plan_load` / `plan_del` | Their **Latest**                                            |
| `del_actual`                           | The actual delivery date                                    |
| `sit_date`                             | The planned SIT **out** date                                |
| `lng_dis_del_plan`                     | The long-distance **Planned** date (the desktop's ETA date) |

`del_date`, `plan_del`, `sit_date` and `lng_dis_del_plan` are 0.63.0+ and need a
site with `pegii.orders.search.v2`; an older site answers 503
`PEGII_CAPABILITY_MISSING` for them.

- `date_from` / `date_to` take a `date` or `"YYYY-MM-DD"`, inclusive, at most 366 days apart.
- `status` is one shipment-status letter (default `"A"`) or `"*"` for every status.
- More than `max_results` (default 5,000) matches raises `ValueError` instead of truncating.

Each item:

```text
{orderNumber, shipmentStatus,
 pack, load, delivery,       # {planned, earliest, latest, actual}
 longDistancePlanned,        # lng_dis_del_plan, the ETA date (pegii.orders.search.v2 sites)
 sitIn, sitOut,              # {planned, actual}
 planSit, actSitOut,
 coordinatorCode, coordinatorName,
 nationalAccountCode, nationalAccountName,
 reloCompanyCode, reloCompanyName,
 moveType, moveTypeLegacy,   # moveType = import_export
 shipperFirstName, shipperCellPhone,
 texting,                    # {status, orderAllows, accountBlocks, parentAccountBlocks}
 shipperZip, shipperState, consigneeZip, consigneeState}
```

Dates are `"YYYY-MM-DD"` or `None`. `longDistancePlanned` is missing entirely
from sites older than `pegii.orders.search.v2`, so read it with `.get`.
`texting.status` is MoveManager's own
shipper-texting verdict: `Allowed`, `NotApprovedOnOrder`, or `BlockedByAccount`
(an account or parent-account block always wins). It is separate from the
platform's SMS opt-out list, so check `get_sms_opt_out` as well.

A site whose pegII API predates `pegii.orders.search.v1` answers 503
`PEGII_CAPABILITY_MISSING`. `list_orders` is **deprecated**: it has always returned
`[]` against a real tenant, now emits a `DeprecationWarning`, and will be removed.

**Reading the native snapshot** (`get_order(id, shape="native")`):

- `SchemaVersion` is the version the snapshot row was stored at.
- `KeyMoveDates` is always keyed by name, whatever the stored version: `Survey`,
  `Pack`, `Wrap`, `Load`, `AVLLoadSpread`, `AutoLoad`, `LocalPickup`,
  `CartonDelivery`, `Rule19In`, `Rule19Out`, `Transport_ETA`, `Departure`,
  `Arrival`, `Clearance`, `Empty_Sealed`, `SIT_PS_In`, `SIT_PS_Out`,
  `DelResidence`, `LongDistance`, `AutoDelivery`, `Unpack`, `OverflowPU`,
  `ExtraPickup`, `ExtraDelivery`, `DebrisPickup`, `OverflowDel`, `O_TPS`,
  `D_TPS`, `Pier_AirPU`, `RTG`, `StorageAccess`, `PierCutoff`, `SetOff`. Each
  is `{Planned, Earliest, Latest, Actual}`. Delivery to the residence is
  `DelResidence`; there is no `Delivery` key.
- `UnusedFields.move_desc` is always `""`; use the search's `moveType`.

#### Writing back onto an order (`update_order`, 0.49.0+)

`update_order(order_id, patch)` writes fields back onto the pegII order in the
same **native** vocabulary `get_order(order_id, shape="native")` reads, and returns
the order in that shape after the write:

```python
updated = client.update_order(
    "490317", {"Survey": {"SerivceStatus": "In Progress", "APIShipmentStatus": "Loaded"}}
)
assert updated["Survey"]["SerivceStatus"] == "In Progress"
```

- **Writable paths** (the pegII site enforces them; values are strings, stored
  verbatim):
  - `Survey.SerivceStatus`: pegII's own spelling; the desktop's "API Service
    Status"; at most 80 characters.
  - `Survey.APIShipmentStatus`: the desktop's "API Shipment Status"; at most 50
    characters.
- **Anything else is a 400 naming the path, and nothing is written.**
  - `Survey.ShipmentStatus` doesn't exist. Use `Survey.APIShipmentStatus`.
  - Top-level `ShipmentStatus` is the order's open/closed flag, and is never
    writable.
- **Omitted fields are unchanged.** Re-sending the current values succeeds,
  writes nothing and isn't billed.
- **No order-saved event fires**, so a write can't re-trigger the workflow that
  made it.
- **404 `ORDER_SNAPSHOT_MISSING`** means the order was never saved by a current
  MoveManager desktop. Save it once there, then retry.
- **Check the site doesn't already own these fields.** NW's database runs its own
  Weichert integration, which sets both fields on delivery and on Weichert's
  replies, and sends them to Weichert. Don't write them from a workflow until that
  integration is moved to the platform.
- Requires `WriteOrder` in the manifest. Under `--dry-run` the write is captured,
  not sent.

To dry-run a **published integration** against a real order id — "does this
production order pass the mapping?" — fetch the order's **native** pegII payload
(the same `{Id, Survey, InvolvedParties, KeyMoveDates, …}` shape a partner posts to
the ingress) and normalize it through the integration's inbound mapping. Two ways:

```python
# One-shot: fetch native + map + gate, server-normalized.
client.dry_run_integration("demo_partner", "490574")   # ReadOrder
# → {canonical, valid, issues, degraded}

# Or compose it yourself from the native payload:
native = client.get_order("490574", shape="native")    # ReadOrder — raw pegII payload
client.map_from_external("demo_partner", native)        # native → canonical + gate
```

No hand-pasting the raw payload. `get_order` without `shape` returns the projected
row; `shape="native"` returns the raw serialized object for mapping.

### Emitting a custom event (Automation-to-Automation chaining)

An Automation can fire a tenant-defined event type, which any Automation bound to it via
an EVENT trigger will run — the in-platform way to chain Automations without an
outside queue. Requires `EmitTenantEvent`.

```python
client.emit_event("quote.followed_up", {"quoteId": "Q-1", "channel": "sms"})
# → {"emitted": True, "eventType": "quote.followed_up", "occurredAt": "…"}
```

The event type must already exist for the tenant. Register it once as an operator
(0.67.1+; needs `ManageEventTypes`, held by `workflow_developer`):

```python
client.create_event_type(
    "billing.delivery_due",
    payload_schema={"type": "object", "required": ["orderNum"],
                    "properties": {"orderNum": {"type": "integer"}}},
    description="An order's delivery date has arrived",
)
client.list_event_types()          # / get_event_type("billing.delivery_due")
```

```
pegasus-workflows event-types create billing.delivery_due --schema schema.json -d "…"
pegasus-workflows event-types list
```

`emit_event` is a mutation — captured, not performed, under the offline test harness
and the server-side `--dry-run`. Where the platform's custom-events switch is off,
every event-types call (and `emit_event`) answers 404 "Custom events are not enabled".

**Starting one durable Workflow per key from a scheduled sweep.** An Automation can't
start a Workflow directly, but it can emit a custom event that a Workflow's EVENT
trigger starts on. Give the event the business key and subscribe with `mode="START"`:

```python
# in the daily sweep Automation (SCHEDULE trigger; required_actions = ["EmitTenantEvent"])
client.emit_event("billing.delivery_due", {"orderNum": 1234})

# once, as an operator: the Workflow's trigger
client.create_trigger(wf_id, kind="EVENT", event_type="billing.delivery_due",
                      mode="START", correlation_path="payload.orderNum",
                      signal_name="delivery_due")
```

Each key starts at most one instance for life; an event for a key whose instance is
open is delivered to it as the `signal_name` signal. Emit each key once (keep a claim in
`put_workflow_state`) rather than re-emitting daily, so closed keys aren't re-started.

### Calling a read endpoint directly (`api_get`)

Most reads have a typed helper, but the API exposes more than the helpers cover —
for example the **projection read-model** (`GET /integrations/{id}/projections/{entityType}`),
which the typed `get_projection` / `list_projections` don't reach: it filters and
keyset-pages. `api_get(path, **params)` is a **read-only** passthrough to any Pegasus
API path with your key; it returns the full JSON body (so `meta` / `nextCursor`
survive). The catalog of paths is the OpenAPI spec (`GET /openapi.json`, or
`pegasus://reference/openapi` in your agent):

```python
# "ADE shipments still stuck at REGISTERED, not touched since 3 days ago" — paged
page = client.api_get(
    "/api/v1/integrations/sirva_ade_shipment/projections/shipment",
    status="REGISTERED", updatedSince="2026-07-14T00:00:00Z", limit=50,
)
for record in page["data"]:
    ...                       # chase the stuck shipment
cursor = page.get("nextCursor")   # keyset-page through the rest
```

Read-only by design: `api_get` only does `GET`, and only against your Pegasus API
(an absolute URL raises — a partner host is `call_external`'s job). For **writes**,
use the typed methods — they route through the dry-run capture path, which a generic
call would bypass. `api_get` is likewise **not** stubbed by the offline test harness
(use a typed read helper there); it's meant for ops/reconciliation on a real client.

**A path that doesn't exist.** Under `/api/v1/pegii/*`, a valid key on a route
that isn't there gets `404 NOT_FOUND` naming the method and path, and a bad key
gets `401`. Elsewhere, a route that doesn't exist can still answer
`401 "Invalid or unverifiable token"` even though your key is fine. If you see
that 401 with a key that works on other calls, check the path against
`/openapi.json` before you debug the key.

## Visualizing Automations

An Automation is published as opaque Python, so the Pegasus tenant UI can't infer
what it does. Instead, each Automation ships a **Mermaid diagram** at
`<source_dir>/workflow.mmd` that business users view to confirm the Automation
matches their business rules. The UI pairs it with a _verified envelope_ drawn
from data the platform actually stores and trusts — the Automation's triggers, its
declared `required_actions`, and the secret/config keys it touches. The
`required_actions` list is author-declared too: the platform checks each id
exists, but does not enforce it at run time.

A diagram is **required to publish** — but how you draw it is up to you. The
`workflow.mmd` file is the source of truth: hand-write it, or have it drawn by
**whatever coding agent you already use** (Claude Code, Cursor, Copilot, …) on
your own subscription. `init` scaffolds a starter `workflow.mmd` so a new project
publishes out of the box.

The `diagram` command never calls an LLM and needs no API key. It assembles a
ready-to-use prompt — your Automation's Python source plus the exact output path and
formatting rules — for your agent to act on:

```
pegasus-workflows diagram                  # print the prompt for every Automation and Workflow
pegasus-workflows diagram -w my-workflow   # just one
pegasus-workflows diagram -o diagram.txt   # write the prompt to a file instead
```

Feed the output to your coding agent (it names the target path, e.g.
`<source_dir>/workflow.mmd`, and asks for a bare `flowchart TD`), then save the
result there. The file is packaged into the bundle, so it is SHA-pinned to the
exact published version — **edit it freely**; a changed diagram only goes live
with a new published version.

### Durable Workflow diagrams (0.73.0+)

A durable Workflow (`kind = "workflow"`) needs a diagram too, and its prompt adds a
fixed vocabulary for the things only a Workflow does, so a business user can see
what it waits for and what happens when each wait ends. The labels carry the
meaning on their own (the tenant UI shows no legend); the shapes reinforce it:

| Construct                                       | Mermaid shape      | Label / example                                      |
| ----------------------------------------------- | ------------------ | ---------------------------------------------------- |
| Start, finish                                   | circle             | `S(("Start"))`, `F(("Done"))`                        |
| Activity / action                               | rectangle          | `A["Send quote email"]`                              |
| Decision                                        | diamond            | `D{"Quote accepted?"}`                               |
| Timer (`workflow.sleep`)                        | hexagon            | `T{{"Wait 3 days"}}`                                 |
| Wait on a signal / condition (`wait_condition`) | stadium            | `W(["Wait for signal: approve"])` or `Wait until: …` |
| Wait on an event routed to the instance         | stadium            | `E(["Wait for event: pegii.shipment.opened"])`       |
| Step (`run_automation`)                         | subroutine         | `R[["Run Automation: price_order"]]`                 |
| Wait for a task (`await_task`)                  | parallelogram      | `K[/"Wait for task: confirm move date"/]`            |
| Signal that only records data                   | flag + dotted edge | `N>"Signal: note"] -.-> A`                           |
| Parallel (`asyncio.gather`)                     | fan out, then join | join node `"When all are done"`                      |

- Label every edge out of a wait with what ended it: `signal: <name>`,
  `event: <type>`, `task closed`, or `timeout: <duration>`.
- Every wait is its own node in the shape above, not a plain edge; decisions stay diamonds.
- The event type is set on the trigger, not in the code, so `Wait for event:` is used only
  when the code names the type; otherwise the wait is drawn as `Wait for signal: <name>`.
- Don't draw queries (`@workflow.query`): they read state and never change the flow.
- Quote every label, and never use lowercase `end` as a node id (it's a Mermaid
  keyword and breaks the diagram).

This is a convention the prompt asks for; nothing checks a published diagram
against it. The full text is `pegasus_workflows.cli.diagram.WORKFLOW_DIAGRAM_CONVENTIONS`
(also in the MCP authoring guide and `pegasus://reference/manifest`).

## Inspecting executions

Read execution status, results, and the Temporal event-history timeline from the
terminal (the same tenant-scoped data the web UI shows):

```
pegasus-workflows executions list <workflow-id> --token=vnd_…
pegasus-workflows executions show <workflow-id> <execution-id> --token=vnd_…
```

`show` prints the run's input/result/error plus a flattened timeline
(`WorkflowExecutionStarted` → per-activity events → the terminal event). The same
data is available programmatically via `client.list_executions`,
`client.get_execution`, and `client.get_execution_history`.

A running durable Workflow can also be signalled from here —
`executions signal <workflow-id> <execution-id> --name <signal> [--payload JSON]`;
see [Sending a signal](#sending-a-signal).

**Which build ran.** Every execution row carries `workflowId` plus
`workflowName` / `workflowVersion` — the published row whose code executed. The
runner installs the artifact for exactly that row and **fails the run** rather
than substituting another version, so publish→run is deterministic: a version
published seconds ago runs on the next execution, and `run name@version` executes
that version even when a newer one exists. A bare `run name` (and `schedule …
name`) works only while exactly one version is visible; with several it is
refused, listing them, so pass `name@version` (0.57.0+; before that a bare name
silently ran the OLDEST version). (Before that fix a runner served
whatever was newest when its task started, for the task's whole life — so a fresh
publish silently ran old code, and only waiting out an idle window or restarting
the runner cleared it.)

Drive an execution from the SDK too (also in the tenant web UI):

```python
client.cancel_execution(workflow_id, execution_id)  # CancelWorkflowExecution — cooperative cancel
client.retry_execution(workflow_id, execution_id)   # RetryWorkflowExecution — new run, same input
client.signal_execution(workflow_id, execution_id, "proceed", {"ok": True})  # durable Workflows only
```

`cancel` signals a running execution (it transitions to CANCELLED when the run
observes it); `retry` starts a **new** execution from the stored input of a
terminal-failed one (FAILED / TIMED_OUT / CANCELLED), leaving the original row
untouched. Both need the `workflow_developer` role.

> ⚠️ **Keep PII out of Automation inputs and results.** Temporal stores execution
> payloads (input, result, and the full event history) and renders them in its
> UI, and platform engineers can read them cross-tenant in the Temporal Cloud
> console. Pass **entity ids**, not raw personal data — look the details up inside
> an activity via the API. (A payload codec would let us encrypt payloads; it's
> deferred until this convention can't hold.)

## The manifest — `pegasus-workflows.toml`

Every project has a `pegasus-workflows.toml` at its root. Each `[[workflow]]`
table is packaged into its own artifact and uploaded as a distinct
`(name, version)` row:

```toml
[[workflow]]
name = "demo"                                   # ^[a-z0-9][a-z0-9_-]{0,63}$
version = "0.1.0"                               # semver
entry_points = ["demo.workflow:HelloWorkflow"]  # non-empty
source_dir = "demo"                             # optional, defaults to name
description = "..."                             # optional
```

These rules mirror the server's `ManifestSchema` exactly, so `package`/`push`
fail fast locally before any HTTP call.

`kind` picks what you publish (0.56.0+). The default, `"automation"`, runs the
whole body as one unit of work within `timeout_seconds` (max 900). `"workflow"`
publishes a [durable Workflow](#durable-workflows-kind--workflow) and takes
fields of its own:

```toml
[[workflow]]
name = "move_lifecycle"
version = "0.1.0"
entry_points = ["move_lifecycle.workflow:MoveLifecycle"]
kind = "workflow"            # default "automation"
signals = ["proceed"]        # optional, Workflows only: @workflow.signal names
queries = ["status"]         # optional, Workflows only: @workflow.query names (0.66.0+)
max_lifetime_days = 30       # optional, Workflows only: 1-365, default 90
```

Each kind's fields are refused on the other kind (`timeout_seconds` on a
Workflow, `signals` / `queries` / `max_lifetime_days` on an Automation), so a manifest never
carries a setting the platform would silently drop.

## Durable Workflows (`kind = "workflow"`)

A durable Workflow is the same `@pegasus_workflow` class as an Automation,
published with `kind = "workflow"`. The platform runs it as a real Temporal
workflow on a dedicated worker in your tenant's own runtime, so it can wait for
days. (0.56.0+)

- **Timers and waits work:** `await workflow.sleep(timedelta(days=3))`,
  `await workflow.wait_condition(lambda: self.approved)`. A Workflow survives
  worker restarts because Temporal **replays** its history, so the determinism
  rule is not optional: workflow code must behave the same on replay (no I/O, no
  `datetime.now()`, no randomness; all I/O in activities).
- **Pinned to its version:** each run stays on the exact published version it
  started on, to the end. Publishing a new version never changes a running
  Workflow; new runs get the new version.
- **Lifetime:** up to `max_lifetime_days` (default 90, max 365).
- **Signals** (0.60.0+): declare the `@workflow.signal` names in `signals`;
  only declared names can be delivered. Send one to a QUEUED / RUNNING
  execution — see [Sending a signal](#sending-a-signal).
- **Queries, list, cancel, terminate** (0.66.0+): declare `@workflow.query` names
  in `queries`, list the tenant's open instances, ask one its status, or stop
  it — see [Inspecting and stopping open Workflows](#inspecting-and-stopping-open-workflows).
- **Steps** (0.65.0+): `await run_automation("name", input)` runs a published
  Automation and returns its result — see
  [Running an Automation as a step](#running-an-automation-as-a-step).
- **Waiting for a task** (0.69.0+): `await await_task(task_id)` returns the task
  once it is closed, in either store — see
  [Waiting for a task to close](#waiting-for-a-task-to-close).
- **Diagram:** required to publish, as for an Automation. Its prompt asks for
  shapes and labels for timers, waits, signals, events, steps and tasks — see
  [Durable Workflow diagrams](#durable-workflow-diagrams-0730).
- **Activities** work as in an Automation (`PegasusClient.from_runtime()`) and
  get Temporal's per-activity retries.
- **No dry runs** (422 `DRY_RUN_UNSUPPORTED`, and no dry-run triggers). Test
  locally against a Temporal dev server.
- **Right after `push`** its worker takes a minute or two to come up; until then
  `run_workflow` / `retry_execution` raise `WorkflowVersionStarting` (HTTP 409
  `code="WORKFLOW_VERSION_STARTING"`, with `retry_after_seconds`). Nothing was
  started, so retry. An event trigger waits and fires once it is ready (dropped
  if still waiting after 24 hours); a schedule tick in that window is skipped.
- **Limits:** not counted toward the 5-run concurrency cap; instead 500 open
  Workflows per tenant (HTTP 429 `code="OPEN_WORKFLOW_LIMIT"`). Starts count
  toward the daily quota.
- **Status:** the execution row is `RUNNING` while the Workflow runs and closes
  (`COMPLETED`, `FAILED`, …) within a few minutes of it finishing.
- **Kill switch:** an operator's "disable new runs" stops new starts only;
  running Workflows keep running and their timers fire.

```python
from pegasus_workflows import WorkflowVersionStarting

try:
    client.run_workflow(workflow_id, {"moveId": "123"})
except WorkflowVersionStarting as err:
    time.sleep(err.retry_after_seconds or 30)  # then try again
```

### Sending a signal

```python
client.signal_execution(workflow_id, execution_id, "note", {"text": "call first"})
client.signal_execution(workflow_id, execution_id, "proceed")   # no argument
```

```
pegasus-workflows executions signal <workflow-id> <execution-id> --name note --payload '{"text":"call first"}'
```

The payload (any JSON, ≤ 128 KiB) is the handler's **single argument**, and
omitted it sends none, so give the handler a default:

```python
@workflow.signal
def note(self, payload: dict | None = None) -> None:
    self.notes.append(payload)
```

- **At-least-once:** a retried call delivers again. Make handlers idempotent
  (e.g. dedupe on an id inside the payload).
- **Not a run:** a signal counts toward no quota or cap, and the kill switch does
  not block it (open Workflows keep running and keep receiving signals).
- **Errors** (`PegasusApiError`): 400 `SIGNAL_NOT_DECLARED` (the message lists
  the declared names) · 409 `EXECUTION_NOT_SIGNALLABLE` (an Automation, a closed
  execution, one not started on Temporal yet, or one Temporal reports is no
  longer running) · 413 `SIGNAL_PAYLOAD_TOO_LARGE` · 502 `TEMPORAL_SIGNAL_FAILED`.
- **`pegasus.` names are the platform's** (0.69.0+): `pegasus.task_closed` is
  how [`await_task`](#waiting-for-a-task-to-close) wakes up. No manifest may
  declare one, and sending one is 400 `SIGNAL_NAME_RESERVED` (an EVENT trigger's
  `signal_name` likewise), so a Workflow can trust it came from the platform.
- Needs `SignalWorkflowExecution` (the `workflow_developer` role).
- `executions show` lists each delivered signal in the timeline
  (`WorkflowExecutionSignaled  signal: note`).

### Routing events to an instance (event-routed signals)

An EVENT trigger normally starts a **new** execution per event. On a durable
Workflow it can instead deliver each event to **one instance per business key**
(0.61.0+), so a single long-lived Workflow follows, say, one order through every
event about it:

```python
client.create_trigger(
    workflow_id,
    kind="EVENT",
    event_type="pegii.shipment.opened",
    mode="START",                       # or "DELIVER"
    correlation_path="payload.orderId", # where the business key is
    signal_name="order_event",          # one of the manifest's `signals`
)
```

```python
@workflow.signal
def order_event(self, event: dict | None = None) -> None:
    if event and event["domainEventId"] not in self.seen:   # at-least-once: dedupe
        self.seen.add(event["domainEventId"])
        self.events.append(event)
```

- **The key** is the value at `correlation_path`, a dot path into the event
  envelope `{domainEventId, eventType, occurredAt, payload}` — a string or an
  integer matching `[A-Za-z0-9._:-]{1,128}`. Each key gets its own instance.
  Key on an **entity id** (an order or shipment number), never personal data
  such as a phone number: the key becomes part of the Temporal workflow id,
  which appears in logs and the Temporal UI.
- **The signal's argument** is that envelope.
- **`START`** creates the key's instance when none is open. The event is then
  both its run input (`arg["input"]`) and its first signal, so dedupe. It counts
  as a start: the kill switch, the open-Workflow cap and the daily quota apply.
- **`DELIVER`** only signals an instance that is already open; with none, the
  event is not delivered.
- **One instance per key, for life:** once a key's instance has finished, later
  events for that key are not delivered (it is not restarted), and the
  instance's execution can't be retried (409 — a retry would start a copy no
  event reaches). An instance whose start never happened (a platform crash) is
  closed as FAILED "Not started" within about 10 minutes, which frees the key:
  the next START event creates it.
- **Delivery is at-least-once** — dedupe on `domainEventId` as above.
- **Undelivered events** (no open instance for `DELIVER`, a missing or invalid
  key, a signal the running version doesn't declare) are counted and logged,
  never retried. A signal to an open instance is not a run: no quota, and the
  kill switch doesn't block it.
- Validation is at create / update: `mode` START / DELIVER needs an EVENT trigger
  on a durable Workflow, both `correlation_path` and `signal_name`, and a declared
  signal (400 otherwise). `update_trigger(..., mode="NEW")` goes back to one run
  per event. There is no CLI command for EVENT triggers — use the client.

### Running an Automation as a step

A Workflow calls a published Automation and waits for its result (0.65.0+):

```python
from pegasus_workflows import AutomationStepFailed, pegasus_workflow, run_automation, workflow

@pegasus_workflow(name="order_lifecycle", version="1.0.0")
class OrderLifecycle:
    @workflow.run
    async def run(self, order: dict) -> dict:
        quote = await run_automation("price_order", {"orderId": order["id"]})
        try:
            await run_automation("notify_crew", {"orderId": order["id"]}, version="0.3.0")
        except AutomationStepFailed as err:
            workflow.logger.warning("crew not notified: %s (%s)", err.error_message, err.status)
        return quote
```

- **Which version:** a bare name runs the newest ACTIVE version **at the moment
  of the call**, so publishing a new version of an Automation changes what a
  running Workflow's later steps run (the Workflow itself stays pinned).
  `version="0.3.0"` pins one. Your own versions win over a GLOBAL one of the same
  name.
- **It is an ordinary Automation run:** its own execution row (trigger source
  `WORKFLOW`, with `parentExecutionId` naming the Workflow's execution; tenant-web
  shows "Workflow step"), counted toward the 5-run concurrency cap and the daily
  quota.
- **"Not now" is waited out, not raised:** the kill switch (423
  `WORKFLOWS_DISABLED`), the concurrency cap and daily quota (429) and a runtime
  move (409) make the step wait and try again, until it starts or `timeout`
  (default 6 hours, the whole step) runs out. On timeout the Workflow gets an
  `ActivityError` (a timeout), not `AutomationStepFailed`.
- **Once per call:** the platform keys the start on the calling activity, so an
  activity retry never starts the Automation twice. Calling `run_automation`
  twice runs it twice.
- **`AutomationStepFailed`** (not retried) when the Automation ends `FAILED`,
  `TIMED_OUT` or `CANCELLED`, or the platform refuses it for good:
  `AUTOMATION_NOT_FOUND` (no ACTIVE version), `STEP_TARGET_NOT_AUTOMATION` (the
  name is a durable Workflow — a step must be an Automation). Fields: `status`,
  `code`, `execution_id`, `error_message`, `automation`. Uncaught, it fails the
  Workflow.
- **Cancelling** the step (e.g. cancelling the Workflow) cancels the Automation.
  A platform runner restart does not: the step keeps waiting on the same run.
- **A runner stop mid-Automation ends the step FAILED.** An Automation runs
  once (it may already have had side effects), so a step whose Automation is
  killed by a platform runner stop is not re-run for you: it raises
  `AutomationStepFailed`. To retry, catch it and call `run_automation` again.
- **Which SDK runs it:** your Workflow runs on the platform runner's SDK, which
  registers the step activity on every Workflow worker. You need 0.65.0+
  locally only to import `run_automation`.
- **Only a durable Workflow can call it.** An Automation's runtime token is
  refused (403 `STEP_CALLER_NOT_WORKFLOW`), so Automations can't start each other.
- **Testing:** in a Temporal test environment, register a stand-in activity named
  `pegasus.run_automation` (it receives `{"automation", "version", "input"}`).

### Waiting for a task to close

A Workflow waits until a task is done (0.69.0+), in either store:

```python
from datetime import timedelta
from pegasus_workflows import TaskAwaitTimeout, await_task, pegasus_workflow, workflow

@pegasus_workflow(name="order_lifecycle", version="1.0.0")
class OrderLifecycle:
    @workflow.run
    async def run(self, order: dict) -> dict:
        try:
            task = await await_task(order["confirmTaskId"], timeout=timedelta(days=3))
        except TaskAwaitTimeout:
            return {"escalated": True}
        return {"closedBecause": task["reason"]}
```

- **Returns the closed task**, the same dict as `get_task` (`status == "closed"`,
  `reason`, `closedAt` / `completedAt`, `store`). A task that is already closed
  returns at once.
- **How soon:** a **cloud** task wakes the Workflow when it closes. A **legacy**
  (MoveManager) task has no close hook, so the platform checks it every 15
  minutes: allow up to ~20 minutes.
- **Several at once:** `asyncio.gather(await_task(a), await_task(b))` works, and
  awaiting the same task twice returns the same result.
- **`timeout`** (default `None`: as long as the Workflow lives) raises
  `TaskAwaitTimeout` (`.task_id`, `.timeout`), including when the store was down
  (and being retried) right up to the deadline (0.69.1+). The wait stays
  registered, so awaiting the same task again picks it up.
- **`TaskAwaitRefused`** (`.code`, `.task_id`, not retried):
  `TASK_NOT_FOUND`, `EXECUTION_NOT_OPEN`, `AWAIT_CALLER_NOT_WORKFLOW` (only a
  durable Workflow can await; an Automation's token is refused), and for a legacy
  id `LEGACY_STORE_NOT_CONFIGURED` (the tenant has no MoveManager site) or
  `PEGII_CAPABILITY_MISSING` (its site has no task API). A store that is briefly
  down (a MoveManager site offline, `PEGII_SOURCE_UNAVAILABLE`) is retried, not
  raised.
- **A legacy task deleted in MoveManager** never closes: its wait is dropped, and
  `timeout` (or the Workflow's lifetime) ends it. Pass a `timeout` when that
  matters.
- **How it works:** a built-in activity (`pegasus.await_task_register`, which the
  platform runner registers on every Workflow worker) registers the wait and
  reads the task; when it closes, the platform sends the Workflow the reserved
  signal `pegasus.task_closed`. Nothing in the manifest declares it; `ReadTask`
  covers it, and it is not billed.
- **Which SDK runs it:** the platform runner's. You need 0.69.0+ locally only to
  import `await_task`.
- **Testing:** in a Temporal test environment, register
  `pegasus_workflows.testing.staged_task_await(tasks)` as the activity (it answers
  from your staged tasks: `{id: {"status": "open", ...}}`), and play the platform
  with `await close_staged_task(handle, task, reason="...")`.

### Inspecting and stopping open Workflows

(0.66.0+.) These address an execution by its **id alone** — no workflow
(version) id — because one open Workflow's instances span every version you
have published.

```python
# Every OPEN durable Workflow in the tenant, newest first (all versions):
for row in client.list_workflow_executions():
    print(row["id"], row["workflowName"], row["workflowVersion"], row["correlationKey"])

# The one instance following order o-42 (event-routed key):
[inst] = client.list_workflow_executions(name="order_lifecycle", correlation_key="o-42")

client.get_execution_by_id(inst["id"])     # + the version's declared "signals" / "queries"
client.list_workflow_executions(parent_execution_id=inst["id"])  # its run_automation() steps (0.66.1+)
client.query_execution(inst["id"], "status")             # run a declared @workflow.query
client.cancel_execution_by_id(inst["id"])                # cooperative
client.terminate_execution(inst["id"], "order voided")   # forcible
```

```
pegasus-workflows executions open [--name order_lifecycle [--key o-42]]
pegasus-workflows executions steps <execution-id>
pegasus-workflows executions query <execution-id> --name status [--args '["x"]'] [--wait 90]
pegasus-workflows executions cancel <execution-id>
pegasus-workflows executions terminate <execution-id> --reason "order voided" [--yes]
```

**Listing.** `list_workflow_executions(kind=None, open=None, name=None,
correlation_key=None, parent_execution_id=None, limit=50, before=None)` —
open-only by default for Workflows; `kind="AUTOMATION"` lists Automation runs
(all statuses unless `open=True`). `parent_execution_id=<Workflow execution id>`
(0.66.1+) lists the step Automations that Workflow's `run_automation()` calls
started (`kind` is implied; `kind="WORKFLOW"` with it is a 400). `correlationKey` is the business key of an event-routed instance
(`None` for one started by hand). Page with `before=<last row's id>`. Needs
`ReadWorkflow` (any tenant role).

**Queries.** Declare each `@workflow.query` method in the manifest's `queries`;
only declared names can be run, so `get_execution_by_id` tells a UI or an agent
what a Workflow can be asked:

```python
@workflow.query
def status(self) -> dict:
    return {"stage": self.stage, "notes": len(self.notes)}
```

- A query is read-only (Temporal rejects state changes in one) and returns the
  method's value as JSON (≤ 256 KiB). Extra arguments go positionally
  (`query_execution(id, "item", "sofa")`).
- **It needs a live worker.** Your tenant's runner exits when idle; every query
  wakes it, and a cold start takes 30–60 s. Until a worker answers, the API
  replies 503 `WORKFLOW_WORKER_STARTING` and `query_execution` retries on its
  `Retry-After`, for up to `wait` seconds (default 90), then raises
  `WorkflowWorkerStarting` (`retry_after_seconds`). **Don't poll queries on a
  timer** — each one keeps the runner awake.
- Not blocked by the kill switch, and not a run (no quota).
- **Errors** (`PegasusApiError`): 422 `QUERY_NOT_DECLARED` (lists the declared
  names) · 422 `NOT_A_WORKFLOW` (an Automation) · 422 `QUERY_FAILED` (your query
  method raised; its message is included) · 422 `QUERY_RESULT_TOO_LARGE` · 409
  `EXECUTION_NOT_QUERYABLE` (closed, not started on Temporal yet, or gone) ·
  502 `TEMPORAL_QUERY_FAILED`.
- Needs `QueryWorkflowExecution` (the `workflow_developer` role).

**Cancel vs terminate.**

- `cancel_execution_by_id` is **cooperative**: Temporal raises cancellation in
  your Workflow, which can catch it and clean up (its `run_automation` steps
  cancel their Automations). The row turns `CANCELLED` once the run ends. Same
  as `cancel_execution(workflow_id, execution_id)`. Needs
  `CancelWorkflowExecution`.
- `terminate_execution(id, reason)` is **forcible**: none of the run's code runs
  again. The row closes at once as `CANCELLED` with `errorMessage`
  `"Terminated: <reason>"`, and a terminated Workflow's open `run_automation()`
  steps are cancelled too. Works on Automations as well. Errors: 400 (no reason)
  · 409 `EXECUTION_NOT_TERMINABLE` (already closed, not started, or gone) · 502.
  Needs `TerminateWorkflowExecution` (the `workflow_developer` role).
- Neither is blocked by the kill switch: both close things.

## Credentials & profiles

Every command that talks to the API needs a `vnd_` token and a base URL. Rather
than pasting them on the command line (where they leak into shell history,
process listings, and agent transcripts), store **named profiles** — AWS-CLI
style — in `~/.pegasus/credentials`:

```
pegasus-workflows configure --profile prod   # prompts for api_key (hidden) + api_root
pegasus-workflows configure --profile qa
pegasus-workflows profile list               # names + api_root only — never the key
```

The file is created `0600` (owner read/write only; on Windows, owner-only via the
`%USERPROFILE%` ACL — see [Supported platforms](#supported-platforms)) and is
**never committed** —
keep it out of repos. Then select a profile per command:

```
pegasus-workflows push --profile prod        # token + root from [prod]
pegasus-workflows run  --profile qa <id>
pegasus-workflows push                        # uses [default] if present
```

`--profile` works on every command that builds a client (`push`, `run`,
`integration-config`, `executions`, `secrets`, `config`). Resolution precedence,
highest first:

| Tier | Source                                                 |
| ---- | ------------------------------------------------------ |
| 1    | explicit `--token` / `--base-url` flags                |
| 2    | `--profile NAME`                                       |
| 3    | `PEGASUS_WORKFLOW_TOKEN` / `PEGASUS_BASE_URL` env vars |
| 4    | the `[default]` profile                                |

`api_root` is optional in a profile and defaults to
`https://api.pegasus.dolas.dev`. With nothing configured at all, the base URL
falls back to `http://localhost:3000` for local dev.

> These are the **publish-time CLI** credentials — distinct from the runtime vars
> (`PEGASUS_API_BASE_URL` / `PEGASUS_RUNTIME_TOKEN`) that the tenant runner injects
> for `PegasusClient.from_runtime()` inside activities.

## Retiring an Automation (renames, bad publishes)

A publish can't be undone, and a rename is really a new publish under a new
name, so the old name would otherwise stay listed and runnable forever. Retire it
(0.48.0+):

```bash
pegasus-workflows retire send_order_to_partner            # every version
pegasus-workflows retire weichert-milestone-update@0.6.3  # one version
```

```python
client.retire_workflow("send_order_to_partner")             # or version="0.6.3"
client.list_workflows(include_retired=True)                 # rows carry status
```

- **Soft.** The rows and their execution history stay readable. A retired
  version is no longer listed (unless you ask for `include_retired=True`),
  fetched, run, forked, downloaded or triggered, so `get_workflow` and
  `run_workflow` return 404.
- **Versions stay immutable.** Re-pushing a retired `name@version` still 409s.
  Publish a new version instead.
- **Only the owner can retire.** A platform (GLOBAL) Automation is retired with a
  platform-tenant key, and any other tenant gets 403. The key needs
  `UploadWorkflow`, the same right as `push`.
- **Refused while in use, all-or-nothing.** If any version you name still has an
  **enabled** trigger, or a queued/running execution, from any tenant, nothing
  is retired. `retire_workflow` raises `WorkflowInUse`, whose
  `enabled_triggers` / `open_executions` name what to disable
  (`pegasus-workflows schedule disable`) or wait for.
- **Forks keep running.** A tenant's fork is its own row; the result's
  `forkCount` says how many exist.

## Runs paused while your Automations move (`TENANT_MIGRATING`)

The platform can move a tenant's Automations into their own isolated Temporal
runtime (a dedicated namespace with its own key). While a move is in
progress, new runs are refused until the runs already in flight finish. That
takes at most about 15 minutes, the execution cap. (0.50.0+)

```python
from pegasus_workflows import TenantMigrating

try:
    client.run_workflow(workflow_id, {"orderId": "123"})
except TenantMigrating as err:
    time.sleep(err.retry_after_seconds or 60)  # then try again
```

- **HTTP 409, `code="TENANT_MIGRATING"`,** with a `Retry-After` header, from
  `POST /workflows/{id}/run` and `POST /workflows/{id}/executions/{id}/retry`
  (`run_workflow`, `retry_execution`, and `pegasus-workflows run`). Dry runs are
  paused too.
- **Nothing was started,** so retrying is safe.
- **Triggers lose nothing.** Event triggers' events wait and fire once the move
  finishes. A schedule tick that falls inside the move is skipped, like any
  missed tick (schedules never catch up).
- **Your code doesn't change.** The same task queue, the same `from_runtime()`
  client, the same broker: only where Temporal runs it changes.

## Your tenant's own runtime (`TENANT_NAMESPACE_*`)

Every tenant's Automations run in the tenant's own isolated Temporal runtime (a
dedicated namespace with its own key). The tenant's first `push` or fork
requests it, and it is ready a few minutes later. `push` tells you, and the
finalize response carries `namespace: {"status", "ready"}`. (0.55.0+)

```python
from pegasus_workflows import TenantNamespaceProvisioning, TenantNamespaceUnavailable

try:
    client.run_workflow(workflow_id, {"orderId": "123"})
except TenantNamespaceProvisioning as err:
    time.sleep(err.retry_after_seconds or 60)  # then try again
except TenantNamespaceUnavailable:
    ...  # provisioning failed; the platform retries it and is alerted
```

- **HTTP 409, `code="TENANT_NAMESPACE_PROVISIONING"`,** with a `Retry-After`
  header, from `POST /workflows/{id}/run` and
  `POST /workflows/{id}/executions/{id}/retry` (`run_workflow`,
  `retry_execution`, and `pegasus-workflows run`), dry runs included, until the
  runtime is ready. Nothing was started, so retrying is safe. Event triggers
  wait and fire once it is ready.
- **HTTP 503, `code="TENANT_NAMESPACE_UNAVAILABLE"`,** if provisioning failed.
  The platform retries every 15 minutes and its team is alerted. While it
  lasts, an event trigger for a tenant-runner Automation is skipped (that run
  is lost); curated triggers are unaffected.
- Both are `PegasusApiError` subclasses and siblings of `TenantMigrating`, not
  subclasses of it. Your code doesn't change.

## Deployment ledger — `deployments.toml`

Automation ids are **environment-specific** — publishing the same Automation to QA and
prod yields different ids. After a successful `push`, the SDK records where each
Automation landed in a `deployments.toml` beside the manifest, so post-publish
actions (`run`, `executions`, fork, rollback) read the id instead of scraping it
from scrollback:

```toml
[prod]
base_url = "https://api.pegasus.dolas.dev"
workflow_id = "f8077342-2e58-4dc1-a47a-797ca394ef72"
version = "0.1.0"
visibility = "GLOBAL"
published_at = "2026-06-29T21:05:48Z"
```

- The environment key is `push --env NAME` when given, else the `--profile` name,
  else the API host. Use a profile (or `--env`) per environment: two tenants can
  share one API root (QA and Prod both on `api.pegasus.dolas.dev`), and keyed by
  host the second push would overwrite the first's record.
- A ledger written by an older SDK is keyed by host (`["api.pegasus.dolas.dev"]`).
  A profile-keyed push leaves that table as it is, writes a sibling, and prints a
  note — rename or delete the old table by hand.
- Re-publishing to the same env **updates the entry in place** (no duplicates);
  a second env adds a table. A multi-Automation project nests each record under the
  Automation name (`[prod.send_order_saved_sms]`).
- The file is **safe to commit** — it holds ids and URLs only, never a token.

## CLI

| Command                                                                            | What it does                                                   |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `pegasus-workflows setup [--profile <name>] [--print-mcp-config]`                  | First-run bootstrap: seed a profile + register the MCP server. |
| `pegasus-workflows init <name>`                                                    | Scaffold a new Automation project.                             |
| `pegasus-workflows configure [--profile <name>]`                                   | Store a credential profile in `~/.pegasus/credentials` (0600). |
| `pegasus-workflows profile list`                                                   | List stored profile names + api_root (never the key).          |
| `pegasus-workflows diagram [-C <dir>] [-w <name>] [-o <file>]`                     | Print a prompt for your coding agent to draw `workflow.mmd`.   |
| `pegasus-workflows package`                                                        | Zip each declared Automation into `dist/<name>-<version>.zip`. |
| `pegasus-workflows push [--profile <name>] [--env <name>] [--token=…]`             | Package → upload → finalize; records `deployments.toml`.       |
| `pegasus-workflows retire <name>[@<version>] [--yes]`                              | Retire every version (or one) your tenant published.           |
| `pegasus-workflows test <workflow>`                                                | Start local Temporal and run the Automation with a stub input. |
| `pegasus-workflows executions list <wf-id> --token=<vnd_…>`                        | List recent executions of an Automation (newest first).        |
| `pegasus-workflows executions show <wf-id> <exec-id> --token=<vnd_…>`              | Show one execution's input/result/error + history timeline.    |
| `pegasus-workflows executions signal <wf-id> <exec-id> --name <n> [--payload …]`   | Deliver a declared signal to a running durable Workflow.       |
| `pegasus-workflows executions open [--name <n> [--key <k>]]`                       | List open durable Workflows (every version) + their keys.      |
| `pegasus-workflows executions query <exec-id> --name <q> [--args JSON] [--wait s]` | Run a declared query on an open Workflow; prints its result.   |
| `pegasus-workflows executions cancel <exec-id>`                                    | Cooperative cancel by execution id.                            |
| `pegasus-workflows executions terminate <exec-id> --reason <r> [--yes]`            | Forcibly end a run; cancels a Workflow's open steps too.       |
| `pegasus-workflows integration-config validate <id> [-C <dir>]`                    | Dry-run the publish gate for a config (no write).              |
| `pegasus-workflows integration-config publish <id> [-C <dir>]`                     | Gate then publish a new config version.                        |
| `pegasus-workflows integration-config pull <id> [-C <dir>] [--stdout]`             | Fetch the active config; write the editable surface to disk.   |
| `pegasus-workflows integration-config versions <id>`                               | List the config version history (newest first).                |
| `pegasus-workflows integration-config rollback <id> <version>`                     | Re-publish a prior version (re-runs the gate).                 |
| `pegasus-workflows integration-config fork <id> [--force] [--yes]`                 | Copy the GLOBAL config into this tenant; `--force` re-syncs.   |
| `pegasus-workflows integration-config delete <id> [--force] [--yes]`               | Permanently remove the caller's config for an integration.     |
| `pegasus-workflows secrets set <key> <value> [-d <desc>]`                          | Publish a secret (write-once, encrypted at rest).              |
| `pegasus-workflows secrets list` / `secrets delete <key>`                          | List secret keys (no values) / delete a secret.                |
| `pegasus-workflows config set <key> <value> [-d <desc>]`                           | Publish a config value (idempotent upsert).                    |
| `pegasus-workflows config list` / `config delete <key>`                            | List config key/values / delete a config entry.                |
| `pegasus-workflows requirements [--missing-only] [--all-versions] [--json]`        | Which declared secret/config keys are set, and what's missing. |
| `pegasus-workflows schedule create <wf-id> --cron "<5-field UTC>" [--dry-run]`     | Attach a cron SCHEDULE trigger that runs the Automation.       |
| `pegasus-workflows schedule list <wf-id>` / `schedule delete <wf-id> <trigger-id>` | List / remove an Automation's schedule triggers.               |
| `pegasus-workflows schedule disable <wf-id> <trigger-id>` / `enable …`             | Pause / resume any trigger (EVENT too) without deleting it.    |
| `pegasus-workflows schedule dry-run <wf-id> <trigger-id> [--off]`                  | Validate any trigger: its runs capture side effects, not act.  |
| `pegasus-workflows ingress create <id>` / `rotate <id>` / `list <id>`              | Provision / rotate / inspect a partner-ingress bearer.         |
| `pegasus-workflows feedback-form validate <key> [-d <dir>]`                        | Dry-run a feedback form definition (no write).                 |
| `pegasus-workflows feedback-form publish <key> [-d <dir>]`                         | Publish a new feedback form version.                           |
| `pegasus-workflows feedback-form pull <key> [-d <dir>]`                            | Fetch the active form; write `form.json` (+ `message.txt`).    |
| `pegasus-workflows feedback-form versions <key>` / `rollback <key> <version>`      | List versions / re-publish a prior version.                    |
| `pegasus-workflows warehouse-layout init [-d <dir>] [--company <code>]`            | Write a starter `layout.json` + `locations.csv`.               |
| `pegasus-workflows warehouse-layout locations [--csv <file>]`                      | List the MoveManager location names to use.                    |
| `pegasus-workflows warehouse-layout preview [-d <dir>] [--watch] [--no-open]`      | Draw the layout as an SVG (no publish).                        |
| `pegasus-workflows warehouse-layout validate <key>` / `publish <key>`              | Check a warehouse map / publish it, live at once.              |
| `pegasus-workflows warehouse-layout list` / `pull <key> [--force]`                 | List published maps / fetch the live `layout.json`.            |
| `pegasus-workflows warehouse-layout versions <key>` / `rollback <key> <version>`   | List versions / re-publish an older one.                       |

Credentials resolve via `--token`/`--base-url`, `--profile`, the
`PEGASUS_WORKFLOW_TOKEN`/`PEGASUS_BASE_URL` env vars, or the `[default]` profile
(see [Credentials & profiles](#credentials--profiles)). The token is a `vnd_*`
Pegasus API key whose service account holds the **`sdk_admin`** role ("SDK Admin"
in Settings → Developer), the one role for everything this SDK publishes: Automations
and Workflows, integration configs, feedback forms, warehouse maps, task definitions,
event types, ingress, and secrets and config.

- Two narrower roles still work: `workflow_developer` (all of the above except
  integration configs, and reading forms back with `feedback-form pull` / `versions`) and `integration_publisher`
  (integration configs only).
- `sdk_admin` can also read signed customer documents (`documents signing-record`). The two
  narrower roles can't.
- `sdk_admin` can't call runtime-only methods such as `send_sms`, `update_order` or
  `get_secret`. Those run inside an Automation, on the key the platform gives it.
- It is a powerful key: code it uploads runs with the Automation runtime's access.
  Give it only to people you trust with all SDK work.

### Authoring an integration-validator config

The `integration-config` group manages an integration's declarative **mapping +
rules** (the DB-backed authoring surface). The working directory (`-C`, default
`.`) holds:

| File                                            | Required | What it is                                                                                                                                  |
| ----------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `mapping.json`                                  | ✓        | native payload → canonical (output-shaped DSL; `GET /api/v1/integrations/mapping-schema`)                                                   |
| `rules.json`                                    | ✓        | behavioral rules; ops `eq ne gt gte lt lte in nin` (use `nin` for "must be one of a set")                                                   |
| `corpus.json`                                   | ✓        | gate cases `{input: {order: <native>}, expected: {valid, ruleIds}}`                                                                         |
| `meta.json`                                     | –        | `{floor, displayName}` — **required for a new id** with no built-in overlay                                                                 |
| `inbound.json`                                  | –        | ingress ack/validation block (`GET /api/v1/integrations/inbound-schema`) — makes the ingress return the partner's `Result{…}` envelope      |
| `fetch.json`                                    | –        | declarative **pull** block (`GET /api/v1/integrations/fetch-schema`) — lets the source be fetched from config alone, no per-source workflow |
| `external-shape.json` / `external-mapping.json` | –        | partner **outbound** body shape + projection                                                                                                |

**`fetch.json` — pulling a source without writing a workflow.** `inbound.json`
describes _push_; nothing described _pull_, so which path to call, which params
select a period and where the records sit in the envelope all lived in workflow
Python. That meant a new source needed a new workflow even when its mapping and
rules were pure config. A `fetch` block maps a **capability name** to one
operation, so every settlement source answers to `settlements`:

```json
{
  "settlements": {
    "method": "GET",
    "path": "/settlement/v1/settlement",
    "query": { "settlementDate": "{{settlementDate}}" },
    "decode": "jsonString",
    "page": { "style": "none" }
  }
}
```

That example omits `recordsPath` deliberately. It is the dot-path to the array of
records in the response, and for this partner **which array that is** is still an
open question — the outer levels of the payload are a _remittance envelope_ (one
payment run spanning many orders) while the per-order record sits nested inside.
Naming the outer array would make every record the envelope, so set `recordsPath`
only once you know where your partner's per-record array actually is; omit it when
the whole body IS the single record.

The operation **names** are not free-form: they must be capabilities the floor
declares. Read them from the floor itself —
`client.get_floor("financial_settlement")["capabilities"]` → `["settlements"]` —
because `get_fetch_schema()` publishes the operation _shape_ and is floor-neutral.
A floor that declares no capabilities cannot be pulled declaratively at all.

The DSL is **deliberately bounded**, and a fetch block is where that discipline
usually dies. Permitted: `{{param}}` and `{{config:KEY}}` substitution, a closed
`page.style` (`none` / `pageNumber` / `cursor`), a closed `decode`
(`none` / `jsonString`), one dot-path `recordsPath`. No arithmetic, no
conditionals, no loops — anything richer is a bespoke workflow, the same escape
hatch the mapping DSL documents.

Two things worth knowing before you write one:

- **`decode: "jsonString"` is for a double-encoded body** — a response that is a
  JSON _string_ whose content is JSON. Without it `recordsPath` has nothing to
  walk and the first call fails. Real partners do this.
- **`{{secret:…}}` is refused at publish, not merely unsupported.** A credential
  must never be templatable into a URL or query string, where it would land in the
  partner's access logs. Put it in `secretHeaders`, whose values are secret _key
  names_ resolved server-side: `{"Ocp-Apim-Subscription-Key": "ATLAS_SUB_KEY"}`.

`page.style: "none"` is the honest answer when the endpoint exposes no paging
parameters, not a shortcut.

**`maxAgeSeconds` (0.64.0+) — the per-capability TTL.** One optional freshness
field per operation, `0`–`86400`, saying how long a fetched result may be served
from the platform cache for that capability. Absent means 60 seconds; `0` means
always call the partner. Raise it for a feed that only changes daily (a
settlement period); leave it alone for anything a user expects to be live. A
caller's own `max_age` overrides it either way.

```jsonc
"settlements": {
  "method": "GET",
  "path": "/settlement/v1/settlement",
  "query": { "settlementDate": "{{settlementDate}}" },
  "decode": "jsonString",
  "maxAgeSeconds": 900        // a settlement period does not change every minute
}
```

One caveat worth declaring rather than discovering: the cache key covers the
whole descriptor and the config group, but **not** the resolved `BASE_URL` —
that is resolved deeper, where the credentials live. So rotating a base URL can
serve the old host for up to `maxAgeSeconds`. Pass `refresh=True` once after a
rotation.

**Running a published descriptor — `fetch_external` (0.59.0+).** Authoring
`fetch.json` is one half; this is the half that runs it:

```python
result = client.fetch_external(
    "atlas_settlement", "settlements",
    params={"settlementDate": "2026-11-06"},
)
for record in result["records"]:
    ...
```

There is deliberately **no `method` or `path` argument** — transport comes from
the published descriptor, so a caller cannot reach an endpoint the publish gate
never saw. That is the difference from `call_external`, which is the escape
hatch for exactly those cases.

Two things to handle in calling code:

- **Check `truncated`.** `True` means the page cap (`page.maxPages`, default 20)
  was reached, so `records` is a PARTIAL read — not an empty tail.
- **An empty result is a 200 with no records**, not an error; an empty period is
  a legitimate answer. An unsupplied `{{param}}`, by contrast, is a 400 and no
  call is made, so a half-filled template never reaches the partner.

### Freshness and provenance (0.64.0+)

A fetch is served through a **short-TTL read-through cache**, so N callers asking
the same question inside the window cost one partner call. Because that happens
on your behalf, **the response always says where its records came from**:

```python
result = client.fetch_external(
    "atlas_settlement", "settlements",
    params={"settlementDate": "2026-11-06"},
    max_age=300,        # I will accept data up to 5 minutes old
)
result["source"]   # "cached" | "fetched"
result["asOf"]     # when the PARTNER was actually called
```

Never infer freshness from when you made the call — `asOf` is the only thing
that knows.

How old is acceptable is **your** decision, because only you know whether you
are painting a dashboard or settling money. Precedence, most specific first:

| Where                           | Wins over            |
| ------------------------------- | -------------------- |
| `max_age=` on the call          | the descriptor       |
| `maxAgeSeconds` in `fetch.json` | the platform default |
| 60 seconds                      | —                    |

`max_age=0` or `refresh=True` forces a partner call, and a forced call still
refreshes the cache for everyone else.

**Mind which fields describe which thing.** `attempts` and `pages` describe THIS
call and are **0 on a cache hit**, so summing `attempts` across calls still
counts real partner requests. `status`, `truncated`, `recordCount` and `records`
describe the DATA, and on a hit they come off the cached row — so a cached
truncated read stays recognizably incomplete.

There is deliberately **no single-flight**. A fetch is an idempotent read, so two
containers fetching at once is a wasted request rather than a wrong answer, and
the TTL bounds how often it can happen. Worth knowing when you fan out over many
keys: the first call populates the cache and the rest hit it.

**Carry the provenance into the projection.** `put_projection` takes
`fetched_at` (0.64.0+) — when the state was true AT THE PARTNER. It is stored
separately from the row's `updatedAt`, which only says when the platform last
wrote, and the two answer different questions. Pass the `asOf` you were given:

```python
result = client.fetch_external(
    "atlas_settlement", "settlements",
    params={"settlementDate": "2026-11-06"},
)
for record in result["records"]:
    client.put_projection(
        "atlas_settlement", "settlement", record["orderNumber"], record,
        local_entity_type="order", local_entity_id=record["orderNumber"],
        fetched_at=result["asOf"],
    )
```

Two rules about that field, both of which will bite otherwise:

- It describes **this** write. Omitting it on an overwrite **clears** the stored
  value rather than keeping the old one — `state` is replaced wholesale, so the
  previous timestamp no longer describes what is stored.
- A stored `null` means **unknown**, and a reader must treat that as stale. It is
  never a licence to fall back to `updatedAt`; that would answer a different
  question than the one asked.

Transport is the same code path as `call_external` — same `AUTH_MODE`, reserved
headers, timeout and 429 retry — with one difference: a fetch is always treated
as a **read**, so a `POST` descriptor still retries a 429. Being side-effect-free
it also runs **live** under `run --dry-run` rather than being captured.

**Reformatting a date is a `coerce`, not a workaround.** Partners document their own
date format while the native payload carries .NET datetimes
(`2026-07-16T00:00:00`), so `mapping.json` has two date coercions —
`toDateOnly` → `YYYY-MM-DD` and `toIsoDateTime` → `YYYY-MM-DDTHH:mm:ss`. Both are
wall-clock truncations (a trailing `Z`/offset is dropped, never applied, so the day
cannot shift) and both are null-safe: `null`, an absent path, `""`, or an
unparseable date yields `null`. `coerce` runs **after** `$map`, so one leaf handles
the .NET min-date sentinel and the format together:

```jsonc
"surveyDate": {
  "$from": "KeyMoveDates.Survey.Planned",
  "$map": {"0001-01-01T00:00:00": null},  // sentinel → null …
  "coerce": "toDateOnly"                  // … every real date → YYYY-MM-DD
}
```

Nothing in the gate compares your output against the _partner's_ documented format
— the canonical contract types these fields as generic dates — so the format is
yours to get right. `client.get_mapping_schema()` is the live vocabulary (each
directive carries a `description`).

**Discover the floor first.** A floor is the contract your config builds on — it
declares the only legal mapping _targets_ and rule _facts_. Author against it:

```python
client.list_floors()                    # [{floor, canonicalFields, factCatalog, factDocs?, …}]
client.get_floor("shipment_lifecycle_event")
#  → canonicalFields:  legal mapping targets    (what a mapping may WRITE)
#  → requiredCanonicalFields: the subset a mapping MUST produce (key present; a
#      nullable one may be null). Anything else may be left out, so omit a field
#      you don't send instead of pointing it at a path that never exists.
#  → projection:       {entityType, localEntityType?}: what put_projection may
#      correlate to (see "Reading the cache by YOUR id")
#  → factCatalog:      legal rule facts         (name → type)
#  → factDocs:         what each fact MEANS     (name → one line), when documented
#  → inputFieldRoots:  legal mapping source roots (what a $from may READ), when declared.
#      bare "Survey" opens a whole native root; dotted "UnusedFields.survey_received"
#      opens ONLY that curated sub-path (siblings stay closed).
```

**The gate enforces `inputFieldRoots`, including inside `$each`.** A read written
in element scope is composed with the array's own `$from` and checked in order
scope — so `{"shipments": {"$from": ".", "$each": {"x": {"$from": "Nope.Thing"}}}}`
is rejected, naming the canonical target it feeds and the roots the floor allows.
Lean on it: an unresolvable `$from` yields `null` at runtime rather than an error,
so a typo'd source produces a partner body with a field quietly missing, and the
corpus only notices when some rule happens to be load-bearing on that field.
(Element-scope reads went unchecked until SDK 0.38.0 / sdk-feedback 0042 — if you
authored a config against an older gate, re-`validate` it.)

**Read `factDocs` before picking a fact.** A name and a type don't say what a fact
counts. Facts that count related records (`shipmentsWith…`) carry "at least one"
semantics, so you forbid the milestone with `{"op": "lte", "value": 0}` — and two
such predicates AND-ed in one rule are evaluated **independently**, so with 2+
related records one may satisfy the first and a different one the second. Where the
values must belong to the _same_ record the floor publishes a paired fact; `factDocs`
is what tells you which is which:

```jsonc
// "at least one shipment has a load actual" — the load-only milestone
"when": [
  {"fact": "serviceStatus", "op": "eq",  "value": "In Progress"},
  {"fact": "shipmentsWithLoadActual", "op": "lte", "value": 0}
]

// load AND delivery on the SAME shipment — use the paired fact, not two predicates
"when": [
  {"fact": "serviceStatus", "op": "in",  "value": ["Delivered", "Completed"]},
  {"fact": "shipmentsWithLoadDeliveryActual", "op": "lte", "value": 0}
]
```

(or public `GET /api/v1/integrations/floors[/{id}]`). Then the round-trip is
pull → edit → validate → publish:

```
pegasus-workflows integration-config pull demo_partner -C ./demo_partner
# …edit mapping.json / rules.json / inbound.json…
pegasus-workflows integration-config validate demo_partner -C ./demo_partner
pegasus-workflows integration-config publish demo_partner -C ./demo_partner
```

#### Forking a platform default — and re-syncing it later

`fork` copies the platform **GLOBAL** config into your tenant as your own overlay
(stamped with fork provenance, after re-running the gate against the current
floor). That overlay then **shadows** GLOBAL for your tenant.

```
pegasus-workflows integration-config fork demo_partner                  # seed my overlay
pegasus-workflows integration-config fork demo_partner --force          # re-sync it (prompts)
```

```python
client.fork_integration_config("demo_partner")               # -> the new TENANT config
client.fork_integration_config("demo_partner", force=True)   # refresh from the current GLOBAL
```

Without `--force` / `force=True` a fork is **one-shot**: if you already own an
overlay you get `409 CONFLICT`, so an overlay forked from an old GLOBAL can never
pick up upstream fixes. `--force` re-seeds it from the **current** GLOBAL as a
**new version** — your previous versions stay in `versions` and remain reachable
via `rollback`, so a refresh you regret is reversible. A stale overlay is easy to
miss (it silently validates against the old contract while GLOBAL is correct), so
re-sync after a platform fix rather than hand-republishing a copy.

Choosing between the two withdrawal/refresh paths:

- **`fork --force`** — you still want your own overlay, just rebased on the latest
  GLOBAL. History preserved; you keep diverging from there.
- **`delete`** (below) — you want _no_ overlay and to re-inherit GLOBAL live from
  then on. The lineage is destroyed.

Either way the gate re-runs against the current floor, so neither can resurrect a
GLOBAL config the contract has outgrown (`422`).

#### Removing an integration

`delete` is the withdrawal path publish/rollback never had — **one verb, scoped by
who calls it**, removing only the config lineage your own tenant owns:

```
pegasus-workflows integration-config delete demo_partner            # prompts first
pegasus-workflows integration-config delete demo_partner --yes --force
```

```python
client.delete_integration_config("demo_partner")               # -> {integrationId, visibility, deleted}
client.delete_integration_config("demo_partner", force=True)   # despite dependent tenant overlays
```

- **Platform tenant → the GLOBAL config.** Retires a placeholder or renamed id
  (e.g. `demo_partner` after a rename to `weichert`) so it stops resolving, drops
  out of `list_integrations()`, and can no longer be forked by tenants.
- **Any other tenant → its own TENANT overlay.** Afterwards
  `get_integration_config(id)` returns the platform GLOBAL again — the supported
  way to drop a stale overlay and re-inherit upstream, rather than
  hand-republishing a copy that never tracks GLOBAL.

It is **irreversible**: the whole version lineage is hard-deleted, so `versions`
comes back empty and `rollback` cannot undo it; a later publish starts again at
`v1`. Deleting a GLOBAL that other tenants still overlay returns `409
DEPENDENTS_EXIST` unless you pass `--force` / `force=True` — which acknowledges
them but never touches their rows. An id that also has a **built-in** definition
in platform code keeps resolving to that code baseline (it stays listed with
`published: false`); a config-only id disappears entirely — `get`,
`map_from_external` and `fork` all 404.

An AI coding agent can do all of this **without platform source**: the MCP
resources `pegasus://reference/integration-config` (the full guide),
`pegasus://reference/floors` (live floors), `pegasus://reference/events` (live event
catalog), and `pegasus://reference/openapi` (the
API's OpenAPI 3.1 spec, also at `GET /openapi.json` / Swagger UI `/docs`) carry the
complete contract.

`publish`/`rollback`/`delete` require the token's tenant to be the **platform
tenant** to write GLOBAL (visibility is derived server-side) and to carry the
`PublishIntegrationConfig` action. `fork` takes the same action
but is the mirror image on tenancy — it writes a TENANT overlay, so the
platform tenant (which owns GLOBAL already) cannot call it. `validate` and `pull`
are read-level and never gated.

## Local Temporal

`pegasus-workflows test` needs a Temporal server. The repo root ships
`docker-compose.temporal.yml` (Temporal server + Temporal UI on `7233` / `8080`)
purely as a local-dev aid — no production connection. `test` runs
`docker compose -f docker-compose.temporal.yml up -d` automatically if Temporal
is not already reachable on `127.0.0.1:7233`. To start it by hand:

```
docker compose -f docker-compose.temporal.yml up -d
```

The Temporal Web UI is then at <http://localhost:8080>.

## Testing activities offline

`pegasus-workflows test` runs an Automation end-to-end against a local Temporal, but
it injects **no** runtime client — so every activity that builds one via
`PegasusClient.from_runtime()` gets nothing and falls back to a hand-written stub,
exercising control flow only. To run an activity's **real** body — a real mapping,
a real read — without any Docker, network, or side effect, use the
`pegasus_workflows.testing` harness:

```python
from pegasus_workflows.testing import fake_client, run_activity
from my_workflow.workflow import fetch_order, send_order_to_partner

# Reads are served from fixtures; keyed reads (get_order, get_secret,
# map_to_external, …) take a {key: value} map, list/whole-value reads take the
# value as-is.
client = fake_client(reads={"get_order": {"S-123": {"orderNumber": "S-123"}}})

# The activity's REAL body runs (inside Temporal's ActivityEnvironment) — not a
# stub — with the fake injected in place of PegasusClient.from_runtime().
order = run_activity(fetch_order, "S-123", client=client)
assert order["orderNumber"] == "S-123"
assert client.captured == []                 # a read — nothing was sent

# Mutations are captured, never performed. Each entry records its Cedar capability.
run_activity(send_order_to_partner, order, client=client)
assert client.captured[0]["capability"] == "SendSms"
```

`activity.info()` and `activity.heartbeat()` work here, and identically on the
platform: the tenant runner runs each activity inside the same
`ActivityEnvironment`. The values are synthetic in both places — `activity_type`
is the activity's registered name, `workflow_id`/`workflow_run_id` are
`"dry-run"`, `attempt` is `1` — so don't key real logic on them.

This retires the `if client is None: return {"stub": True}` pattern: the stub
logic lives in the harness, not in shipped source, so a test exercises the same
code that runs in production. Reads (`get_order`, `map_to_external`,
`get_config`/`get_secret`, `list_*`, …) are benign and served from fixtures;
mutations (`send_sms`, `emit_event`, `close_task`, `put_projection`, …) are
captured to `client.captured` — the platform's own read-vs-mutation split, and
the same `is_dry_run` /
`record_side_effect` surface the server-side dry-run mode exposes.

**Rehearse the real thing with `--dry-run`.** The offline harness runs one
activity; to rehearse a whole Automation end-to-end on the platform — real reads,
mutations captured, nothing performed — start it in dry-run mode:

```
pegasus-workflows run send_order_to_partner --dry-run --input '{"saleId":"S-123"}'
```

The Automation runs on the tenant runner exactly as a live run would, but the
runtime injects a dry-run client (`client.is_dry_run` is `True`), so reads hit
the live API while every mutation is captured instead of performed. The result
carries the per-activity trace and the capture log of would-be side effects.
Only tenant-runner Automations support it (a curated Automation returns 422
`DRY_RUN_UNSUPPORTED`).

## Using the SDK with an AI coding agent

The SDK ships a built-in [MCP](https://modelcontextprotocol.io/) server that
gives any MCP-compatible AI coding agent (Claude Code, Cursor, Windsurf, …)
structured access to SDK rules and safe tooling — without the agent having to
read or guess from source files.

### Install

The MCP server ships in the base package — no extra needed:

```
pip install pegasus-workflows-sdk
```

(A legacy `[mcp]` extra still resolves as a no-op alias, so older
`pip install 'pegasus-workflows-sdk[mcp]'` commands keep working.)

### Configure your agent

For Claude Code, `pegasus-workflows setup` writes the stanza for you (a `pegasus`
entry in project `./.mcp.json`) — see [First-run setup](#first-run-setup). Use
`pegasus-workflows setup --print-mcp-config` to emit the stanza for any other
host, or wire it by hand below.

#### Claude Code (`~/.claude/settings.json` or project `.claude/settings.json`)

```json
{
  "mcpServers": {
    "pegasus-workflows": {
      "command": "pegasus-workflows",
      "args": ["mcp"]
    }
  }
}
```

#### Cursor / Windsurf (`.cursor/mcp.json` or `.windsurf/mcp.json`)

```json
{
  "mcpServers": {
    "pegasus-workflows": {
      "command": "pegasus-workflows",
      "args": ["mcp"]
    }
  }
}
```

Once configured, the agent can call the resources and tools below without
any additional setup.

### Resources (read-only context)

| URI                                    | Description                                                                                                             |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `pegasus://guide/authoring`            | Authoring guide: import surface, determinism rule, input contract pointer.                                              |
| `pegasus://guide/input-contract`       | The three `run()` input shapes (trigger-fired, manual run, CLI test) + a worked resolver example.                       |
| `pegasus://guide/secrets-config`       | How to publish and use per-tenant Automation secrets & configuration (manifest actions, CLI/SDK publish, runtime read). |
| `pegasus://guide/warehouse-layout`     | How to turn a warehouse drawing into a layout file, check it and hand it over to publish.                               |
| `pegasus://reference/warehouse-layout` | The warehouse layout file's JSON Schema and limits, live from the API.                                                  |
| `pegasus://reference/manifest`         | Manifest fields and constraints generated from `manifest.py` constants — stays in sync automatically.                   |
| `pegasus://reference/api`              | `PegasusClient` method signatures and docstrings generated by introspection — stays in sync automatically.              |

### Tools (safe actions — no network writes)

| Tool                                                                                   | Description                                                                                                |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `scaffold_workflow(name, dest)`                                                        | Scaffold a new Automation project at `dest/name`. Wraps `pegasus-workflows init`.                          |
| `validate_manifest(path_or_toml)`                                                      | Validate a manifest file path or raw TOML text. Returns structured errors or the parsed manifest.          |
| `package_project(project_dir)`                                                         | Package declared Automations into `dist/`. Returns `{name, version, zip_path, size_bytes}` per Automation. |
| `validate_integration_config(integration_id, mapping, rules, corpus, base_url, token)` | Dry-run the integration config publish gate. No state change.                                              |
| `preview_warehouse_layout(project_dir, profile=None)`                                  | Draw `layout.json` to `preview.svg`; returns its errors and warnings.                                      |
| `validate_warehouse_layout(key, project_dir, company=None, profile=None)`              | Check `layout.json` and match its names to MoveManager locations. No state change.                         |
| `list_deployments(project_dir)`                                                        | Read a project's `deployments.toml` ledger (no network, no write).                                         |
| `list_profiles()`                                                                      | List credential profile names + api_root. **Never** returns `api_key`.                                     |

Network-mutating operations (`push`, `publish_integration_config`, `warehouse-layout publish`, `run`) are
intentionally **not exposed** — keep those human-gated via the CLI. Secrets never
cross the MCP boundary: `list_profiles` exposes profile names and api_roots only.

### Smoke test (verify the server starts)

```bash
pegasus-workflows mcp --help   # should print the mcp command help
```

Without the extra installed, the command exits non-zero with an install hint.

## Keeping the SDK in sync (maintainers)

The SDK is the **external product boundary** for integration/Automation authors —
they and their AI agents must be able to use the **full** platform functionality
without platform source, via this README, the authoring repo's `CLAUDE.md`, the MCP
`pegasus://reference/*` resources, CLI `--help`, and the API's OpenAPI spec
(`/openapi.json`). The `CLAUDE.md` above is the one in the **workflow-authoring
consumer repo** — a separate repo from `packages/workflows-sdk-python`, so looking
for it inside the SDK or platform source will come up empty. So whenever an
integrations/Automations platform feature is added or changed (a new route, floor,
rule operator, config field, or capability):

1. Expose it in the SDK (a `PegasusClient` method / CLI command / config-file surface).
2. Update its **discovery surfaces in turn** — this README, the authoring repo's
   `CLAUDE.md`, the MCP resources, CLI `--help`, and the OpenAPI spec — preferring
   **live introspection** (e.g. the floor endpoints, and `pegasus://reference/api`,
   which is generated by introspecting `PegasusClient` at serve time) over static
   docs where the contract is code.

A capability that exists in the API but isn't reachable + discoverable through
these is a gap, not a feature.

## Release

The SDK is published to PyPI by `.github/workflows/release-sdk-python.yml` on
`sdk-python-v*` tags via PyPI **trusted publishing** (OIDC — no API token).

To cut a release:

1. Bump `version` in `pyproject.toml` and commit it on `main`.
2. Tag the release commit and push the tag, e.g.
   `git tag sdk-python-v0.1.0 && git push origin sdk-python-v0.1.0`.

The workflow then lints, audits, tests, builds, and uploads the sdist + wheel.

**One-time setup (before the first release):** a PyPI project owner must add a
pending publisher at `pegasus-workflows-sdk` → Publishing → owner `DolasDev`,
repo `pegasus`, workflow `release-sdk-python.yml`, environment `pypi`. Until
that exists the `publish` job fails at the upload step, and tenants must use the
[git install](#interim--unreleased-install-git) above.
