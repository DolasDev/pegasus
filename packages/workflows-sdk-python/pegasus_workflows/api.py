"""Hand-rolled REST client for the Pegasus public API.

The OpenAPI document at ``/openapi.json`` does not yet cover the workflows
surface, so this client is written by hand against the contract in
``apps/api/src/handlers/workflows.ts``.

Two responsibilities:

1. The workflow publish flow — ``request_upload_url`` → ``upload_artifact``
   (raw S3 PUT) → ``finalize`` — plus ``list_workflows``, ``get_workflow``,
   and ``get_download_url``.
2. Thin read helpers (``list_customers`` etc.) for use *inside* workflow
   activities, where a workflow needs to read Pegasus domain data.
"""

from __future__ import annotations

import datetime as _dt
import os
import time
import warnings
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import quote as _urlquote

import httpx

__all__ = [
    "PegasusApiError",
    "PegasusClient",
    "MAX_ARTIFACT_BYTES",
    "ARTIFACT_MIME_TYPE",
    "RUNTIME_BASE_URL_ENV_VAR",
    "RUNTIME_TOKEN_ENV_VAR",
    "DRY_RUN_ENV_VAR",
    "get_dry_run_captures",
    "reset_dry_run_captures",
]

#: Maximum artifact size accepted by ``POST /upload-url`` (mirrors the server).
MAX_ARTIFACT_BYTES = 25 * 1024 * 1024

#: Content-Type the presigned PUT is signed for. Must match exactly.
ARTIFACT_MIME_TYPE = "application/zip"

#: Env vars the tenant runner injects so workflow activities can reach the API.
#: These are the RUNTIME contract — distinct from the publish-time CLI token
#: (``PEGASUS_WORKFLOW_TOKEN``). See ``PegasusClient.from_runtime``.
RUNTIME_BASE_URL_ENV_VAR = "PEGASUS_API_BASE_URL"
RUNTIME_TOKEN_ENV_VAR = "PEGASUS_RUNTIME_TOKEN"

#: Env var the tenant runner sets for a dry-run execution. When truthy,
#: ``PegasusClient.from_runtime()`` returns a client in dry-run mode: reads hit
#: the live API as normal, but mutating calls perform NO external effect — they
#: append a record to the capture log and return a synthetic success. This is the
#: server-side half of the benign test capability (sdk-feedback/0015 Part A); the
#: read-vs-mutation split matches ``pegasus_workflows.testing.fake_client``.
DRY_RUN_ENV_VAR = "PEGASUS_DRY_RUN"
_DRY_RUN_TRUTHY = frozenset({"1", "true", "True", "yes", "on"})

#: Process-global dry-run capture sink. Each dry-run execution runs in its own
#: subprocess (the tenant runner's driver), so a module-level list is effectively
#: execution-scoped — the driver resets it before the run and reads it after, to
#: attach the capture log to the execution result the web-UI trace renders.
_dry_run_captures: list[dict[str, Any]] = []


def reset_dry_run_captures() -> None:
    """Clear the process-global dry-run capture sink (driver calls this pre-run)."""
    _dry_run_captures.clear()


def get_dry_run_captures() -> list[dict[str, Any]]:
    """Return a copy of the captured side effects recorded this process."""
    return list(_dry_run_captures)


#: Returned by the mutation-capture helper when NOT in dry-run, signaling the
#: caller to proceed with the real HTTP call. Distinct from any real return.
_NOT_CAPTURED: Any = object()


@dataclass
class PegasusApiError(Exception):
    """Raised when the Pegasus API returns a non-2xx response.

    Attributes:
        status_code: HTTP status code.
        code: Machine-readable ``code`` from the error body, if present.
        message: Human-readable ``error`` from the error body, if present.
        correlation_id: ``correlationId`` from the body (5xx responses only).
    """

    status_code: int
    code: str | None
    message: str | None
    correlation_id: str | None = None

    def __str__(self) -> str:  # noqa: D105 - dataclass repr is enough context
        parts = [f"HTTP {self.status_code}"]
        if self.code:
            parts.append(self.code)
        if self.message:
            parts.append(self.message)
        if self.correlation_id:
            parts.append(f"correlationId={self.correlation_id}")
        return " — ".join(parts)


@dataclass
class WorkflowStateConflict(PegasusApiError):
    """A conditional workflow-state write lost (HTTP 409).

    Raised by :meth:`PegasusClient.put_workflow_state` and
    :meth:`PegasusClient.delete_workflow_state` when the condition did not hold:
    ``code`` is ``"STATE_EXISTS"`` (an ``if_absent`` claim found the key taken) or
    ``"STATE_VERSION_CONFLICT"`` (``expected_version`` no longer matches).

    Attributes:
        current: The row as it is stored now, or ``None`` when the key does not
            exist (a compare-and-set against a deleted key). Use it to decide
            whether to back off or retry against the new ``version``.
    """

    current: dict[str, Any] | None = None


@dataclass
class SmsChannelNotConnected(PegasusApiError):
    """The tenant has no SMS channel (HTTP 404 ``SMS_NOT_CONNECTED``).

    Raised by :meth:`PegasusClient.send_sms` when the tenant has no active
    RingCentral connection — never connected, token expired, or disconnected.
    Catch it to skip the text and let the run finish instead of failing; any
    other non-2xx (including the router's generic 404 ``NOT_FOUND``) stays a
    plain :class:`PegasusApiError`.
    """


@dataclass
class WarehouseLayoutInvalid(PegasusApiError):
    """A warehouse layout was refused (HTTP 400 ``INVALID_LAYOUT``). Nothing was saved.

    Attributes:
        errors: ``[{code, message, rack?}]``: what to fix.
        warnings: ``[{code, message, rack?}]``: these alone never block a publish.
    """

    errors: list[dict[str, Any]] = field(default_factory=list)
    warnings: list[dict[str, Any]] = field(default_factory=list)


@dataclass
class WorkflowInUse(PegasusApiError):
    """A retire was refused because the workflow is still in use (HTTP 409).

    Raised by :meth:`PegasusClient.retire_workflow` with ``code``
    ``"WORKFLOW_IN_USE"``. Nothing was retired.

    Attributes:
        enabled_triggers: ``[{id, workflowId, version}]``: enabled triggers, from
            any tenant, bound to a version you tried to retire. Disable them.
        open_executions: ``[{id, workflowId, version}]``: QUEUED/RUNNING
            executions of such a version. Let them finish, or cancel them.
    """

    enabled_triggers: list[dict[str, Any]] = field(default_factory=list)
    open_executions: list[dict[str, Any]] = field(default_factory=list)


@dataclass
class TenantMigrating(PegasusApiError):
    """New runs are paused while the tenant's Automations move (HTTP 409).

    Raised by :meth:`PegasusClient.run_workflow` and
    :meth:`PegasusClient.retry_execution` with ``code`` ``"TENANT_MIGRATING"``:
    the platform is moving this tenant's Automations into their
    own isolated Temporal runtime, and refuses new runs until the runs already
    in flight finish. Nothing was started. Transient: a move is bounded by the
    15-minute execution cap, so retry after ``retry_after_seconds``. Event
    triggers are not lost — their events wait and fire once the move finishes.

    Attributes:
        retry_after_seconds: From the ``Retry-After`` header (60 today), or
            ``None`` if the server sent none.
    """

    retry_after_seconds: int | None = None


@dataclass
class TenantNamespaceProvisioning(PegasusApiError):
    """The tenant's own Automation runtime is still being created (HTTP 409).

    Raised by :meth:`PegasusClient.run_workflow` and
    :meth:`PegasusClient.retry_execution` with ``code``
    ``"TENANT_NAMESPACE_PROVISIONING"`` (0.55.0+). Every tenant's Automations
    run in their own isolated Temporal namespace; a tenant's first publish
    requests it, and it takes a few minutes to become ready. Nothing was
    started. Transient: retry after ``retry_after_seconds``. Event triggers are
    not lost while it provisions: their events wait and fire once it is ready.

    A sibling of :class:`TenantMigrating`, not a subclass: catch both to retry
    either kind of pause.

    Attributes:
        retry_after_seconds: From the ``Retry-After`` header (60 today), or
            ``None`` if the server sent none.
    """

    retry_after_seconds: int | None = None


@dataclass
class WorkflowVersionStarting(PegasusApiError):
    """A just-published durable Workflow version isn't ready to start yet (HTTP 409).

    Raised by :meth:`PegasusClient.run_workflow` and
    :meth:`PegasusClient.retry_execution` with ``code``
    ``"WORKFLOW_VERSION_STARTING"`` (0.56.0+), for a ``kind = "workflow"``
    Workflow only. Each run is pinned to the exact version it starts on, and a
    new version's worker takes a minute or two after publish to come up.
    Nothing was started. Transient: retry after ``retry_after_seconds``. An
    event trigger waits and fires once the version is ready; a schedule tick
    in that window is skipped.

    A sibling of :class:`TenantNamespaceProvisioning`: catch both to retry
    either kind of not-ready-yet.

    Attributes:
        retry_after_seconds: From the ``Retry-After`` header (30 today), or
            ``None`` if the server sent none.
    """

    retry_after_seconds: int | None = None


@dataclass
class WorkflowWorkerStarting(PegasusApiError):
    """No worker answered a query yet: the tenant's runner is starting (HTTP 503).

    Raised by :meth:`PegasusClient.query_execution` with ``code``
    ``"WORKFLOW_WORKER_STARTING"`` (0.66.0+) once its ``wait`` is spent. A
    query is answered by the tenant's worker, which exits when idle; the API
    wakes it on every query, and a cold start takes 30–60 s. Transient: retry
    after ``retry_after_seconds``.

    Attributes:
        retry_after_seconds: From the ``Retry-After`` header (15 today), or
            ``None`` if the server sent none.
    """

    retry_after_seconds: int | None = None


#: Indirections so tests can drive :meth:`PegasusClient.query_execution`'s wait
#: without sleeping.
_sleep = time.sleep
_monotonic = time.monotonic


@dataclass
class TenantNamespaceUnavailable(PegasusApiError):
    """The tenant's own Automation runtime failed to provision (HTTP 503).

    Raised by :meth:`PegasusClient.run_workflow` and
    :meth:`PegasusClient.retry_execution` with ``code``
    ``"TENANT_NAMESPACE_UNAVAILABLE"`` (0.55.0+). Not a retry-in-a-minute
    condition: the platform retries the provision on its own and its team is
    alerted. Nothing was started. While it lasts, an event trigger for a
    tenant-runner Automation is skipped (that run is lost); curated triggers are
    unaffected.
    """


@dataclass
class TaskAmbiguous(PegasusApiError):
    """A close by ``(order_id, task_type)`` matched two or more open tasks (HTTP 409).

    Raised by :meth:`PegasusClient.close_task` with ``code`` ``"TASK_AMBIGUOUS"``.
    Nothing was closed, and nothing was billed. Close one by ``task_id`` instead.

    Attributes:
        candidate_ids: The open tasks of that type on the order.
    """

    candidate_ids: list[str] = field(default_factory=list)


def _raise_for_task_ambiguous(response: httpx.Response) -> None:
    """Raise :class:`TaskAmbiguous` for a 409 ``TASK_AMBIGUOUS``."""
    if response.status_code != 409:
        return
    try:
        body = response.json()
    except ValueError:
        return
    if isinstance(body, dict) and body.get("code") == "TASK_AMBIGUOUS":
        ids = body.get("candidateIds")
        raise TaskAmbiguous(
            status_code=409,
            code="TASK_AMBIGUOUS",
            message=body.get("error"),
            candidate_ids=[str(i) for i in ids] if isinstance(ids, list) else [],
        )


def _raise_for_tenant_migrating(response: httpx.Response) -> None:
    """Raise :class:`TenantMigrating` for a 409 ``TENANT_MIGRATING``."""
    if response.status_code != 409:
        return
    try:
        body = response.json()
    except ValueError:
        return
    if isinstance(body, dict) and body.get("code") == "TENANT_MIGRATING":
        retry_after = response.headers.get("Retry-After")
        raise TenantMigrating(
            status_code=409,
            code="TENANT_MIGRATING",
            message=body.get("error"),
            retry_after_seconds=int(retry_after) if retry_after and retry_after.isdigit() else None,
        )


def _raise_for_tenant_namespace(response: httpx.Response) -> None:
    """Raise the typed error for a run refused because the tenant's namespace isn't ready."""
    if response.status_code not in (409, 503):
        return
    try:
        body = response.json()
    except ValueError:
        return
    if not isinstance(body, dict):
        return
    code = body.get("code")
    if response.status_code == 409 and code == "TENANT_NAMESPACE_PROVISIONING":
        retry_after = response.headers.get("Retry-After")
        raise TenantNamespaceProvisioning(
            status_code=409,
            code="TENANT_NAMESPACE_PROVISIONING",
            message=body.get("error"),
            retry_after_seconds=int(retry_after) if retry_after and retry_after.isdigit() else None,
        )
    if response.status_code == 409 and code == "WORKFLOW_VERSION_STARTING":
        retry_after = response.headers.get("Retry-After")
        raise WorkflowVersionStarting(
            status_code=409,
            code="WORKFLOW_VERSION_STARTING",
            message=body.get("error"),
            retry_after_seconds=int(retry_after) if retry_after and retry_after.isdigit() else None,
        )
    if response.status_code == 503 and code == "TENANT_NAMESPACE_UNAVAILABLE":
        raise TenantNamespaceUnavailable(
            status_code=503,
            code="TENANT_NAMESPACE_UNAVAILABLE",
            message=body.get("error"),
        )


def _raise_for_workflow_in_use(response: httpx.Response) -> None:
    """Raise :class:`WorkflowInUse` for a 409 ``WORKFLOW_IN_USE``."""
    if response.status_code != 409:
        return
    try:
        body = response.json()
    except ValueError:
        return
    if isinstance(body, dict) and body.get("code") == "WORKFLOW_IN_USE":
        raise WorkflowInUse(
            status_code=409,
            code="WORKFLOW_IN_USE",
            message=body.get("error"),
            enabled_triggers=list(body.get("enabledTriggers") or []),
            open_executions=list(body.get("openExecutions") or []),
        )


def _raise_for_sms_channel_not_connected(response: httpx.Response) -> None:
    """Raise :class:`SmsChannelNotConnected` for a 404 ``SMS_NOT_CONNECTED``."""
    if response.status_code != 404:
        return
    try:
        body = response.json()
    except ValueError:
        return
    if isinstance(body, dict) and body.get("code") == "SMS_NOT_CONNECTED":
        raise SmsChannelNotConnected(
            status_code=404, code="SMS_NOT_CONNECTED", message=body.get("error")
        )


#: ``date_field`` values :meth:`PegasusClient.search_orders` accepts (the site's whitelist).
#: The last four need a site with ``pegii.orders.search.v2`` (SDK 0.63.0+).
ORDER_SEARCH_DATE_FIELDS = (
    "plan_pack",
    "plan_load",
    "del_actual",
    "pack_date",
    "load_date",
    "del_date",
    "plan_del",
    "sit_date",
    "lng_dis_del_plan",
)


#: ``create_task`` priorities (the pegII site's vocabulary).
TASK_PRIORITIES = ("low", "normal", "high")


def _iso_day(value: str | _dt.date) -> str:
    """A ``date`` (or ``datetime``, whose time is dropped) as ``YYYY-MM-DD``; a string as-is."""
    if isinstance(value, _dt.datetime):
        return value.date().isoformat()
    if isinstance(value, _dt.date):
        return value.isoformat()
    return value


def _seg(value: str) -> str:
    """One URL path segment: a ``/`` or ``?`` in *value* can't reach another route."""
    return _urlquote(str(value), safe="")


def _raise_for_status(response: httpx.Response) -> None:
    """Raise :class:`PegasusApiError` if *response* is not 2xx."""
    if response.is_success:
        return
    code: str | None = None
    message: str | None = None
    correlation_id: str | None = None
    try:
        body = response.json()
        if isinstance(body, dict):
            code = body.get("code")
            message = body.get("error")
            correlation_id = body.get("correlationId")
    except ValueError:
        message = response.text or None
    raise PegasusApiError(
        status_code=response.status_code,
        code=code,
        message=message,
        correlation_id=correlation_id,
    )


def _raise_for_invalid_layout(response: httpx.Response) -> None:
    """Raise :class:`WarehouseLayoutInvalid` for a 400 ``INVALID_LAYOUT``."""
    if response.status_code != 400:
        return
    try:
        body = response.json()
    except ValueError:
        return
    if isinstance(body, dict) and body.get("code") == "INVALID_LAYOUT":
        raise WarehouseLayoutInvalid(
            status_code=400,
            code="INVALID_LAYOUT",
            message=body.get("error"),
            errors=body.get("errors") or [],
            warnings=body.get("warnings") or [],
        )


def _raise_for_workflow_state_conflict(response: httpx.Response) -> None:
    """Raise :class:`WorkflowStateConflict` for a 409 from the workflow-state API."""
    if response.status_code != 409:
        return
    body: Any = {}
    try:
        body = response.json()
    except ValueError:
        pass
    data = body.get("data") if isinstance(body, dict) else None
    raise WorkflowStateConflict(
        status_code=409,
        code=body.get("code") if isinstance(body, dict) else None,
        message=body.get("error") if isinstance(body, dict) else None,
        current=data.get("current") if isinstance(data, dict) else None,
    )


def _warehouse_layout_body(layout: dict[str, Any], company: str | None) -> dict[str, Any]:
    return {"layout": layout, **({"company": company} if company else {})}


def _integration_config_body(
    mapping: Any,
    rules: Any,
    corpus: Any,
    floor: str | None,
    display_name: str | None,
    external_shape: Any | None,
    external_mapping: Any | None,
    inbound: Any | None = None,
    required_secrets: Any | None = None,
    required_configs: Any | None = None,
    *,
    fetch: Any | None = None,
) -> dict[str, Any]:
    """Assemble the integration-config request body, omitting unset overlay fields.

    ``mapping``/``rules``/``corpus`` are the editable surface; the rest are the
    floor/overlay fields (sdk-feedback 0019 + 0020), the ``inbound`` ingress block
    (0021), the ``fetch`` declarative-pull block, and the declared
    ``required_secrets``/``required_configs`` keys — each sent only when provided,
    so an older-style publish is byte-identical.

    ``fetch`` is KEYWORD-ONLY deliberately: the existing call sites pass the
    earlier parameters positionally, so appending it positionally would silently
    shift ``required_secrets``/``required_configs`` by one.
    """
    body: dict[str, Any] = {"mapping": mapping, "rules": rules, "corpus": corpus}
    if floor is not None:
        body["floor"] = floor
    if display_name is not None:
        body["displayName"] = display_name
    if external_shape is not None:
        body["externalShape"] = external_shape
    if external_mapping is not None:
        body["externalMapping"] = external_mapping
    if inbound is not None:
        body["inbound"] = inbound
    if fetch is not None:
        body["fetch"] = fetch
    if required_secrets is not None:
        body["requiredSecrets"] = required_secrets
    if required_configs is not None:
        body["requiredConfigs"] = required_configs
    return body


class PegasusClient:
    """Authenticated client for the Pegasus public API.

    Args:
        base_url: API origin, e.g. ``http://localhost:3000``.
        token: A ``vnd_`` API key whose service account holds the
            ``workflow_developer`` role.
        timeout: Per-request timeout in seconds.
    """

    def __init__(
        self,
        base_url: str,
        token: str,
        *,
        timeout: float = 30.0,
        transport: httpx.BaseTransport | None = None,
        dry_run: bool = False,
    ) -> None:
        if not token:
            raise ValueError("a Pegasus API token is required")
        self._base_url = base_url.rstrip("/")
        self._token = token
        self._timeout = timeout
        # Optional transport override — used by tests to mock HTTP traffic.
        self._transport = transport
        #: When True, mutating methods perform no external effect — they append
        #: to the capture log and return a synthetic success. Reads run live.
        self.is_dry_run = dry_run
        #: Side effects captured on THIS client (mirrors the process-global sink).
        self.captured: list[dict[str, Any]] = []

    @classmethod
    def from_runtime(cls, *, timeout: float = 30.0) -> PegasusClient:
        """Build a client from the env vars the tenant runner injects.

        Inside a workflow activity, prefer this over hardcoding
        ``os.environ[...]`` — it reads the runner's contract
        (:data:`RUNTIME_BASE_URL_ENV_VAR` / :data:`RUNTIME_TOKEN_ENV_VAR`) so a
        future rename of those vars is a one-line SDK fix, not a per-workflow
        break. Raises a clear, named error when run outside the runner (so the
        failure is obvious locally instead of a bare ``KeyError`` in prod).

        Raises:
            RuntimeError: If either runtime env var is missing or empty.
        """
        base_url = os.environ.get(RUNTIME_BASE_URL_ENV_VAR)
        token = os.environ.get(RUNTIME_TOKEN_ENV_VAR)
        missing = [
            name
            for name, value in (
                (RUNTIME_BASE_URL_ENV_VAR, base_url),
                (RUNTIME_TOKEN_ENV_VAR, token),
            )
            if not value
        ]
        if missing:
            raise RuntimeError(
                "PegasusClient.from_runtime() requires the tenant-runner-injected "
                f"env var(s) {', '.join(missing)}; they are unset. (Note: "
                "PEGASUS_WORKFLOW_TOKEN is the publish-time CLI token, not a "
                "runtime var.)"
            )
        dry_run = os.environ.get(DRY_RUN_ENV_VAR, "") in _DRY_RUN_TRUTHY
        # base_url and token are non-empty here (else they'd be in `missing`).
        return cls(  # type: ignore[arg-type]
            base_url=base_url, token=token, timeout=timeout, dry_run=dry_run
        )

    # -- dry-run capture ----------------------------------------------------

    def _capture_mutation(
        self,
        capability: str,
        method: str,
        args: dict[str, Any],
        would_return: Any,
    ) -> Any:
        """In dry-run, record a mutation and return its synthetic result.

        Returns :data:`_NOT_CAPTURED` when NOT in dry-run, signaling the caller
        to proceed with the real HTTP call. The record is appended both to this
        client's :attr:`captured` and the process-global sink the runner reads.
        """
        if not self.is_dry_run:
            return _NOT_CAPTURED
        record = {
            "method": method,
            "capability": capability,
            "args": args,
            "wouldReturn": would_return,
        }
        self.captured.append(record)
        _dry_run_captures.append(record)
        return would_return

    def record_side_effect(self, label: str, payload: Any = None) -> None:
        """Record an effect the platform can't infer (e.g. a raw outbound call).

        A no-op outside dry-run. Use this when an activity performs a side effect
        the SDK doesn't mediate, so the dry-run trace still shows it would happen.
        """
        if not self.is_dry_run:
            return
        record = {
            "method": "record_side_effect",
            "capability": "custom",
            "label": label,
            "payload": payload,
        }
        self.captured.append(record)
        _dry_run_captures.append(record)

    # -- internals ----------------------------------------------------------

    def _client(self) -> httpx.Client:
        return httpx.Client(
            base_url=self._base_url,
            headers={"Authorization": f"Bearer {self._token}"},
            timeout=self._timeout,
            transport=self._transport,
        )

    def _bare_client(self) -> httpx.Client:
        """An httpx client with no base URL — for absolute S3 URLs."""
        return httpx.Client(timeout=self._timeout, transport=self._transport)

    def _get_json(self, path: str, **params: Any) -> Any:
        with self._client() as client:
            response = client.get(path, params=params or None)
        _raise_for_status(response)
        return response.json()

    # -- workflow publish flow ---------------------------------------------

    def request_upload_url(self, name: str, version: str, size_bytes: int) -> dict[str, Any]:
        """Request a presigned S3 PUT URL for a workflow artifact.

        Args:
            name: Workflow name.
            version: Workflow version.
            size_bytes: Exact byte size of the zip about to be uploaded.

        Returns:
            The ``data`` object: ``{workflowId, uploadUrl, expiresInSeconds}``.

        Raises:
            PegasusApiError: On 409 (duplicate) or any other non-2xx.
            ValueError: If *size_bytes* exceeds :data:`MAX_ARTIFACT_BYTES`.
        """
        if size_bytes <= 0 or size_bytes > MAX_ARTIFACT_BYTES:
            raise ValueError(f"sizeBytes must be 1..{MAX_ARTIFACT_BYTES} (got {size_bytes})")
        with self._client() as client:
            response = client.post(
                "/api/v1/workflows/upload-url",
                json={"name": name, "version": version, "sizeBytes": size_bytes},
            )
        _raise_for_status(response)
        return response.json()["data"]

    def upload_artifact(self, upload_url: str, artifact: bytes) -> None:
        """PUT a workflow artifact to its presigned S3 URL.

        The ``Content-Type`` and ``Content-Length`` are signed into the URL
        by the server, so they must be sent verbatim or S3 rejects the PUT.

        Args:
            upload_url: The presigned URL from :meth:`request_upload_url`.
            artifact: The raw zip bytes.

        Raises:
            PegasusApiError: If S3 rejects the upload.
        """
        with self._bare_client() as client:
            response = client.put(
                upload_url,
                content=artifact,
                headers={
                    "Content-Type": ARTIFACT_MIME_TYPE,
                    "Content-Length": str(len(artifact)),
                },
            )
        if not response.is_success:
            raise PegasusApiError(
                status_code=response.status_code,
                code="S3_UPLOAD_FAILED",
                message=response.text or "S3 rejected the artifact upload",
            )

    def finalize(self, workflow_id: str, manifest: dict[str, Any]) -> dict[str, Any]:
        """Finalize an upload, creating the ``Workflow`` row.

        Args:
            workflow_id: The id returned by :meth:`request_upload_url`.
            manifest: The manifest dict (camelCase, see
                :meth:`Manifest.to_api_manifest`).

        Returns:
            The created ``WorkflowResponse`` object.

        Raises:
            PegasusApiError: On 409 (duplicate) or any other non-2xx.
        """
        with self._client() as client:
            response = client.post(
                "/api/v1/workflows",
                json={"workflowId": workflow_id, "manifest": manifest},
            )
        _raise_for_status(response)
        return response.json()["data"]

    def run_workflow(
        self,
        workflow_id: str,
        input: dict[str, Any] | None = None,
        *,
        dry_run: bool = False,
    ) -> dict[str, Any]:
        """Start a server-side execution of *workflow_id*.

        Triggers ``POST /api/v1/workflows/{id}/run``. The workflow must be
        in the curated executable allowlist (Phase 2: only stdlib workflows
        run server-side) — non-curated names raise with code
        ``WORKFLOW_NOT_EXECUTABLE``.

        Args:
            workflow_id: The workflow to run (GLOBAL or a TENANT fork of one).
            input: JSON-shaped input dict the worker passes to the workflow.
                Defaults to an empty dict.
            dry_run: When True, request ``mode=dry_run`` — a benign rehearsal
                that runs the real workflow with reads live but mutations
                captured (never performed). Only tenant-runner workflows support
                it; a curated workflow returns 422 ``DRY_RUN_UNSUPPORTED``.

        Returns:
            The freshly-created ``WorkflowExecutionResponse`` object in its
            initial state (``QUEUED`` or ``RUNNING`` depending on whether
            the Temporal start round-trip has completed).

        Raises:
            TenantMigrating: 409 ``TENANT_MIGRATING`` — new runs are paused
                while the tenant's Automations move to (or from) their own
                runtime. Transient; retry after ``retry_after_seconds``.
            TenantNamespaceProvisioning: 409 ``TENANT_NAMESPACE_PROVISIONING``
                (0.55.0+) — the tenant's own runtime is still being created
                (a few minutes after its first publish). Transient; retry
                after ``retry_after_seconds``.
            TenantNamespaceUnavailable: 503 ``TENANT_NAMESPACE_UNAVAILABLE``
                (0.55.0+) — the tenant's runtime failed to provision; the
                platform retries on its own.
            WorkflowVersionStarting: 409 ``WORKFLOW_VERSION_STARTING``
                (0.56.0+) — a durable Workflow version published moments ago
                isn't ready yet; retry after ``retry_after_seconds``.
            PegasusApiError: On 400 (not in allowlist), 404, 422
                (``DRY_RUN_UNSUPPORTED``: a curated workflow or a durable
                Workflow), 429 (``CONCURRENCY_LIMIT``, ``DAILY_QUOTA_EXCEEDED``,
                ``OPEN_WORKFLOW_LIMIT``), 502 (Temporal start failed), or any
                other non-2xx.
        """
        payload: dict[str, Any] = {"input": input or {}}
        if dry_run:
            payload["mode"] = "dry_run"
        with self._client() as client:
            response = client.post(
                f"/api/v1/workflows/{workflow_id}/run",
                json=payload,
            )
        _raise_for_tenant_migrating(response)
        _raise_for_tenant_namespace(response)
        _raise_for_status(response)
        return response.json()["data"]

    def list_executions(
        self,
        workflow_id: str,
        *,
        limit: int = 50,
        before: str | None = None,
    ) -> list[dict[str, Any]]:
        """List recent executions of *workflow_id*, newest first.

        Args:
            workflow_id: The workflow whose executions to list.
            limit: Page size (1..200; default 50).
            before: Optional ``execution_id`` of the last row on the
                previous page — keyset pagination, robust to inserts.

        Returns:
            A list of ``WorkflowExecutionResponse`` objects.

        Raises:
            PegasusApiError: On 404 (workflow not visible) or any other
                non-2xx.
        """
        params: dict[str, Any] = {"limit": limit}
        if before:
            params["before"] = before
        return self._get_json(f"/api/v1/workflows/{workflow_id}/executions", **params)["data"]

    def get_execution(
        self,
        workflow_id: str,
        execution_id: str,
    ) -> dict[str, Any]:
        """Fetch one execution.

        Raises:
            PegasusApiError: On 404 (workflow not visible or execution not
                part of this workflow).
        """
        return self._get_json(
            f"/api/v1/workflows/{workflow_id}/executions/{execution_id}",
        )["data"]

    def get_execution_history(
        self,
        workflow_id: str,
        execution_id: str,
    ) -> list[dict[str, Any]]:
        """Fetch the Temporal event-history timeline for one execution.

        Returns the flattened timeline the server derives from the run's
        Temporal history — ``WorkflowExecutionStarted``, per-activity
        scheduled/started/completed/failed, and the terminal workflow event.

        Args:
            workflow_id: The workflow the execution belongs to.
            execution_id: The execution to inspect.

        Returns:
            A list of ``{id, type, timestamp, activityType?, attempt?, failure?}``
            events. Empty when the run never started on Temporal.

        Raises:
            PegasusApiError: On 404 (not visible, or history no longer available)
                or 502 (Temporal unavailable).
        """
        return self._get_json(
            f"/api/v1/workflows/{workflow_id}/executions/{execution_id}/history",
        )["data"]["events"]

    def fork_workflow(self, workflow_id: str) -> dict[str, Any]:
        """Fork a GLOBAL platform-library workflow into the caller's tenant.

        Copies the source workflow's artifact and manifest into a new
        TENANT-visibility row owned by the caller — the one-click replacement
        for the download-and-reupload workaround.

        Args:
            workflow_id: The GLOBAL source workflow's id.

        Returns:
            The created ``WorkflowResponse`` object.

        Raises:
            PegasusApiError: On 404 (source not found or not GLOBAL),
                409 (a workflow with the same name@version already exists),
                or any other non-2xx.
        """
        with self._client() as client:
            response = client.post(f"/api/v1/workflows/{workflow_id}/fork")
        _raise_for_status(response)
        return response.json()["data"]

    def cancel_execution(self, workflow_id: str, execution_id: str) -> dict[str, Any]:
        """Request cancellation of a running (non-terminal) execution.

        Cancellation is cooperative: the call signals Temporal and returns once the
        request is accepted; the execution transitions to CANCELLED when the run
        observes the signal. Requires ``CancelWorkflowExecution`` (the
        ``workflow_developer`` role).

        Args:
            workflow_id: The workflow the execution belongs to.
            execution_id: The execution to cancel.

        Returns:
            The updated ``ExecutionResponse``.

        Raises:
            PegasusApiError: 404 (unknown execution), 409 (already terminal),
                502 (Temporal signal failed), or any non-2xx.
        """
        with self._client() as client:
            response = client.post(
                f"/api/v1/workflows/{workflow_id}/executions/{execution_id}/cancel"
            )
        _raise_for_status(response)
        return response.json()["data"]

    def signal_execution(
        self,
        workflow_id: str,
        execution_id: str,
        name: str,
        payload: Any = None,
    ) -> dict[str, Any]:
        """Deliver a signal to a running durable Workflow (manifest ``kind = "workflow"``).

        ``name`` must be one of the signals the execution's Workflow version declares
        (manifest ``signals``) — it is the ``@workflow.signal`` method's name. ``payload``
        (any JSON value, ≤ 128 KiB) is passed as the signal's single argument; ``None``
        sends no argument, so declare the handler
        ``def name(self, payload: dict | None = None)``.

        A signal is not a run: it counts toward no quota or cap, and the tenant kill
        switch does not block it. Delivery is at-least-once (a retried call delivers
        again) — make the handler idempotent. Requires ``SignalWorkflowExecution``
        (the ``workflow_developer`` role).

        Args:
            workflow_id: The Workflow (version) id the execution belongs to.
            execution_id: The QUEUED / RUNNING execution to signal.
            name: The declared signal name.
            payload: The signal's argument, or ``None`` for none.

        Returns:
            The (unchanged) ``ExecutionResponse``.

        Raises:
            PegasusApiError: 400 ``SIGNAL_NOT_DECLARED`` (the message lists the
                declared names) or ``VALIDATION_ERROR``; 404 (unknown execution);
                409 ``EXECUTION_NOT_SIGNALLABLE`` (an Automation, terminal, not
                started yet, or no longer running); 413
                ``SIGNAL_PAYLOAD_TOO_LARGE``; 502 ``TEMPORAL_SIGNAL_FAILED``; or any
                non-2xx.
        """
        body: dict[str, Any] = {"name": name}
        if payload is not None:
            body["payload"] = payload
        with self._client() as client:
            response = client.post(
                f"/api/v1/workflows/{workflow_id}/executions/{execution_id}/signal",
                json=body,
            )
        _raise_for_status(response)
        return response.json()["data"]

    # -- open Workflows by execution id (0.66.0) ----------------------------

    def list_workflow_executions(
        self,
        *,
        kind: str | None = None,
        open: bool | None = None,  # noqa: A002 - mirrors the API's query param
        name: str | None = None,
        correlation_key: str | None = None,
        parent_execution_id: str | None = None,
        limit: int = 50,
        before: str | None = None,
    ) -> list[dict[str, Any]]:
        """List executions tenant-wide — by default the OPEN durable Workflows (0.66.0+).

        Spans every version of every workflow, newest first. Each row is the
        execution plus ``kind`` and ``correlationKey`` (the business key of an
        event-routed instance; ``None`` for a manual run). Requires
        ``ReadWorkflow`` (any tenant role).

        Args:
            kind: ``"WORKFLOW"`` or ``"AUTOMATION"``. ``None`` (default) means
                ``"WORKFLOW"``, or ``"AUTOMATION"`` with ``parent_execution_id``.
            open: Only QUEUED / RUNNING rows. ``None`` lets the server default:
                open-only for Workflows, everything for Automations.
            name: Only this workflow name.
            correlation_key: With ``name``, the one instance of that key.
            parent_execution_id: A durable Workflow execution id: list the step
                Automations its ``run_automation()`` calls started, all
                statuses unless ``open=True`` (0.66.1+). Can't be combined with
                ``kind="WORKFLOW"`` (400). Another tenant's id lists nothing.
            limit: Page size (1..200; default 50).
            before: The last row's ``id`` from the previous page.

        Returns:
            A list of execution dicts.
        """
        params: dict[str, Any] = {}
        if kind is not None:
            params["kind"] = kind
        elif parent_execution_id is None:
            params["kind"] = "WORKFLOW"
        if open is not None:
            params["open"] = "true" if open else "false"
        if name is not None:
            params["name"] = name
        if correlation_key is not None:
            params["correlationKey"] = correlation_key
        if parent_execution_id is not None:
            params["parentExecutionId"] = parent_execution_id
        params["limit"] = limit
        if before:
            params["before"] = before
        return self._get_json("/api/v1/workflow-executions", **params)["data"]

    def get_execution_by_id(self, execution_id: str) -> dict[str, Any]:
        """Fetch one execution by id alone (0.66.0+).

        Includes ``kind``, ``correlationKey`` and, for a durable Workflow, the
        ``signals`` and ``queries`` its version declares — what you can send it
        and ask it.

        Raises:
            PegasusApiError: 404 (not in the caller's tenant).
        """
        return self._get_json(f"/api/v1/workflow-executions/{execution_id}")["data"]

    def query_execution(
        self,
        execution_id: str,
        name: str,
        *args: Any,
        wait: float = 90.0,
    ) -> Any:
        """Run a declared ``@workflow.query`` on an open durable Workflow (0.66.0+).

        ``name`` must be one of the queries the execution's Workflow version
        declares (manifest ``queries``); ``args`` are passed to the query method
        positionally. A query is answered by the tenant's worker, which exits
        when idle: the API wakes it, and until it answers the API replies 503
        ``WORKFLOW_WORKER_STARTING``. This method waits that out, sleeping the
        server's ``Retry-After`` between tries, for up to ``wait`` seconds.

        A query is read-only and isn't blocked by the kill switch, but each one
        wakes the runner — don't poll on a timer. Requires
        ``QueryWorkflowExecution`` (the ``workflow_developer`` role).

        Args:
            execution_id: The QUEUED / RUNNING durable Workflow execution.
            name: The declared query name.
            *args: Query arguments (JSON values; ≤ 20, ≤ 128 KiB).
            wait: Seconds to keep retrying while the worker starts; ``0`` makes
                one attempt.

        Returns:
            The query method's return value.

        Raises:
            WorkflowWorkerStarting: No worker answered within ``wait``.
            PegasusApiError: 422 ``QUERY_NOT_DECLARED`` (the message lists the
                declared names), ``NOT_A_WORKFLOW``, ``QUERY_FAILED`` (the query
                method raised; its message is included) or
                ``QUERY_RESULT_TOO_LARGE``; 409 ``EXECUTION_NOT_QUERYABLE``
                (closed, not started, or gone); 404; 502.
        """
        deadline = _monotonic() + max(wait, 0.0)
        while True:
            with self._client() as client:
                response = client.post(
                    f"/api/v1/workflow-executions/{execution_id}/query",
                    json={"name": name, "args": list(args)},
                )
            if response.status_code != 503:
                _raise_for_status(response)
                return response.json()["data"]["result"]
            try:
                body = response.json()
            except ValueError:
                body = None
            if not isinstance(body, dict) or body.get("code") != "WORKFLOW_WORKER_STARTING":
                _raise_for_status(response)
            retry_after = response.headers.get("Retry-After")
            retry_seconds = int(retry_after) if retry_after and retry_after.isdigit() else None
            remaining = deadline - _monotonic()
            if remaining <= 0:
                raise WorkflowWorkerStarting(
                    status_code=503,
                    code="WORKFLOW_WORKER_STARTING",
                    message=body.get("error") if isinstance(body, dict) else None,
                    retry_after_seconds=retry_seconds,
                )
            _sleep(min(retry_seconds or 15, remaining))

    def cancel_execution_by_id(self, execution_id: str) -> dict[str, Any]:
        """Request a cooperative cancel of an execution by id alone (0.66.0+).

        Same as :meth:`cancel_execution` without the workflow id. The Workflow's
        code sees the cancellation and decides what to do; the row turns
        CANCELLED once Temporal reports it. Requires ``CancelWorkflowExecution``.

        Raises:
            PegasusApiError: 404; 409 ``EXECUTION_NOT_CANCELLABLE``; 502.
        """
        with self._client() as client:
            response = client.post(f"/api/v1/workflow-executions/{execution_id}/cancel")
        _raise_for_status(response)
        return response.json()["data"]

    def terminate_execution(self, execution_id: str, reason: str) -> dict[str, Any]:
        """Forcibly end an execution (0.66.0+).

        Unlike :meth:`cancel_execution_by_id`, none of the run's code runs again.
        The row closes at once as CANCELLED with ``errorMessage``
        ``"Terminated: <reason>"``, and a terminated Workflow's open
        ``run_automation()`` steps are cancelled too. Works on Automations as
        well. Requires ``TerminateWorkflowExecution`` (the ``workflow_developer``
        role).

        Args:
            execution_id: The QUEUED / RUNNING execution.
            reason: Why (1–500 chars); recorded on Temporal and on the row.

        Raises:
            PegasusApiError: 400 (no reason); 404; 409
                ``EXECUTION_NOT_TERMINABLE`` (already closed, not started, or
                gone); 502.
        """
        with self._client() as client:
            response = client.post(
                f"/api/v1/workflow-executions/{execution_id}/terminate",
                json={"reason": reason},
            )
        _raise_for_status(response)
        return response.json()["data"]

    def start_automation_step(
        self,
        automation: str,
        input: dict[str, Any] | None = None,
        *,
        version: str | None = None,
        parent_workflow_id: str,
        parent_run_id: str,
        activity_id: str,
    ) -> tuple[int, dict[str, Any]]:
        """Start an Automation as a step of the calling durable Workflow (0.65.0+).

        The transport under :func:`pegasus_workflows.run_automation` — call that
        from a Workflow instead. Only a durable Workflow's runtime token may call
        this (403 ``STEP_CALLER_NOT_WORKFLOW`` otherwise), for an open instance of
        that Workflow (``parent_workflow_id`` / ``parent_run_id`` are its Temporal
        ids). Idempotent on (``parent_workflow_id``, ``parent_run_id``,
        ``activity_id``): a repeat returns the step already started.

        Args:
            automation: The Automation's name.
            input: JSON-shaped input dict. Defaults to ``{}``.
            version: Exact version; ``None`` takes the newest ACTIVE version.
            parent_workflow_id: The calling Workflow's Temporal workflow id.
            parent_run_id: The calling Workflow's Temporal run id.
            activity_id: The calling activity's id.

        Returns:
            ``(status_code, execution)`` — 201 when this call started the step,
            200 when an earlier attempt of the same activity already had.

        Raises:
            TenantMigrating, TenantNamespaceProvisioning: 409, transient.
            PegasusApiError: 403 ``STEP_CALLER_NOT_WORKFLOW``; 404
                ``PARENT_NOT_OPEN`` / ``AUTOMATION_NOT_FOUND``; 422
                ``STEP_TARGET_NOT_AUTOMATION``; 423 ``WORKFLOWS_DISABLED``; 429
                ``CONCURRENCY_LIMIT`` / ``DAILY_QUOTA_EXCEEDED``; 502; 503; or any
                other non-2xx.
        """
        body: dict[str, Any] = {
            "automation": automation,
            "input": input or {},
            "parentTemporalWorkflowId": parent_workflow_id,
            "parentTemporalRunId": parent_run_id,
            "activityId": activity_id,
        }
        if version is not None:
            body["version"] = version
        with self._client() as client:
            response = client.post("/api/v1/automation-steps", json=body)
        _raise_for_tenant_migrating(response)
        _raise_for_tenant_namespace(response)
        _raise_for_status(response)
        return response.status_code, response.json()["data"]

    def get_automation_step(self, execution_id: str) -> dict[str, Any]:
        """Fetch a step this Workflow started: ``status``, ``result``, ``errorMessage`` (0.65.0+).

        Raises:
            PegasusApiError: 404 unless an execution of the calling Workflow
                started it.
        """
        return self._get_json(f"/api/v1/automation-steps/{execution_id}")["data"]

    def cancel_automation_step(self, execution_id: str) -> dict[str, Any]:
        """Request cancellation of a step this Workflow started (0.65.0+).

        Raises:
            PegasusApiError: 404 (not this Workflow's step); 409
                ``EXECUTION_NOT_CANCELLABLE`` (finished, or not started on
                Temporal yet); 502 ``TEMPORAL_CANCEL_FAILED``.
        """
        with self._client() as client:
            response = client.post(f"/api/v1/automation-steps/{execution_id}/cancel")
        _raise_for_status(response)
        return response.json()["data"]

    def retry_execution(self, workflow_id: str, execution_id: str) -> dict[str, Any]:
        """Retry a terminal-failed execution as a brand-new run with the same input.

        Starts a fresh execution through the same path as ``run_workflow`` (identical
        limit/quota/Temporal handling); the original row is left untouched. Only a
        FAILED / TIMED_OUT / CANCELLED execution can be retried — and not the
        instance of an event-routed key (``mode`` START / DELIVER trigger): a
        retry would start a copy no event for the key reaches (409
        ``EXECUTION_NOT_RETRYABLE``). Requires ``RetryWorkflowExecution`` (the
        ``workflow_developer`` role).

        Args:
            workflow_id: The workflow the execution belongs to.
            execution_id: The terminal execution to re-run.

        Returns:
            The new ``ExecutionResponse``.

        Raises:
            TenantMigrating: 409 ``TENANT_MIGRATING`` — new runs are paused
                while the tenant's Automations move; retry shortly.
            TenantNamespaceProvisioning: 409 ``TENANT_NAMESPACE_PROVISIONING``
                (0.55.0+) — the tenant's own runtime is still being created;
                retry after ``retry_after_seconds``.
            TenantNamespaceUnavailable: 503 ``TENANT_NAMESPACE_UNAVAILABLE``
                (0.55.0+) — the tenant's runtime failed to provision.
            WorkflowVersionStarting: 409 ``WORKFLOW_VERSION_STARTING``
                (0.56.0+) — the durable Workflow version isn't ready yet; retry.
            PegasusApiError: 404 (unknown execution), 409 (execution not in a
                retryable terminal state), or any non-2xx.
        """
        with self._client() as client:
            response = client.post(
                f"/api/v1/workflows/{workflow_id}/executions/{execution_id}/retry"
            )
        _raise_for_tenant_migrating(response)
        _raise_for_tenant_namespace(response)
        _raise_for_status(response)
        return response.json()["data"]

    def list_workflows(self, *, include_retired: bool = False) -> list[dict[str, Any]]:
        """List every workflow visible to the caller's tenant (its own ∪ GLOBAL).

        Args:
            include_retired: Also list RETIRED rows (0.48.0+). Off by default, so
                the list is the live catalog. See :meth:`retire_workflow`.

        Returns:
            A list of ``WorkflowResponse`` objects (id, name, version, visibility,
            status, retiredAt, createdAt, …). ``status`` is ``"ACTIVE"`` or
            ``"RETIRED"``. Requires ``ReadWorkflow``.
        """
        path = "/api/v1/workflows" + ("?includeRetired=true" if include_retired else "")
        return self._get_json(path)["data"]

    def retire_workflow(self, name: str, version: str | None = None) -> dict[str, Any]:
        """Retire a published workflow: every version of ``name``, or one (0.48.0+).

        The fix for a rename or a bad publish (sdk-feedback 0032). Retiring is
        **soft**. The rows stay for audit and their execution history stays
        readable, but a retired version is no longer listed (unless
        ``list_workflows(include_retired=True)``), fetched, run, forked,
        downloaded or triggered (``get_workflow`` / ``run_workflow`` → 404).
        Versions stay immutable, so re-pushing a retired ``name@version`` still
        409s; publish a new version instead.

        Only the **owning** tenant can retire. A platform (GLOBAL) workflow is
        retired by the platform tenant, and another tenant that can see it gets
        403. Gated like a publish: the key needs ``UploadWorkflow``.

        **Refused while in use, all-or-nothing:** if any matching version has an
        ENABLED trigger, or a QUEUED/RUNNING execution, from ANY tenant, nothing
        is retired. The 409 ``WORKFLOW_IN_USE`` error names the blockers.
        Disable those triggers (``pegasus-workflows schedule disable``) and let
        the runs finish, then retry. Tenant forks are independent rows and keep
        running; ``forkCount`` reports how many there are.

        Args:
            name: The workflow name.
            version: One version to retire. Omit it to retire every version.

        Returns:
            ``{retired: [{id, name, version}], alreadyRetired: [...],
            forkCount}``. Idempotent: versions that were already retired are
            listed in ``alreadyRetired``.

        Raises:
            WorkflowInUse: 409 ``WORKFLOW_IN_USE``. Its ``enabled_triggers`` /
                ``open_executions`` name what to disable or wait for. Subclasses
                :class:`PegasusApiError`.
            PegasusApiError: 403 (not the owner, or no ``UploadWorkflow``), 404
                (nothing visible by that name/version), or any other non-2xx.
        """
        body: dict[str, Any] = {"name": name}
        if version is not None:
            body["version"] = version
        with self._client() as client:
            response = client.post("/api/v1/workflows/retire", json=body)
        _raise_for_workflow_in_use(response)
        _raise_for_status(response)
        return response.json()["data"]

    def get_workflow(self, workflow_id: str) -> dict[str, Any]:
        """Fetch a single workflow's metadata by id.

        Args:
            workflow_id: The workflow id.

        Returns:
            The ``WorkflowResponse`` (id, name, version, visibility, …).

        Raises:
            PegasusApiError: 404 if no such workflow is visible to the caller.
        """
        return self._get_json(f"/api/v1/workflows/{workflow_id}")["data"]

    # -- workflow triggers (schedule / event bindings; CLI management) ------
    #
    # Management surface (needs ``ManageWorkflowTriggers``, held by the
    # workflow_developer / tenant_admin roles — NOT a workflow_runtime key).
    # The dispatcher Lambda fires stored triggers: SCHEDULE rows are cron-
    # evaluated each minute, EVENT rows match the domain-event outbox.

    def create_trigger(
        self,
        workflow_id: str,
        *,
        kind: str,
        cron_expression: str | None = None,
        event_type: str | None = None,
        filter: dict[str, Any] | None = None,
        enabled: bool = True,
        dry_run: bool = False,
        mode: str | None = None,
        correlation_path: str | None = None,
        signal_name: str | None = None,
    ) -> dict[str, Any]:
        """Attach a trigger to a workflow. Requires ``ManageWorkflowTriggers``.

        **Event-routed signals** (SDK 0.61.0+; EVENT triggers on a durable
        Workflow): ``mode="START"`` or ``"DELIVER"`` delivers each matching
        event to ONE Workflow instance per business key instead of starting a
        new execution per event::

            client.create_trigger(
                wf_id, kind="EVENT", event_type="pegii.shipment.opened",
                mode="START", correlation_path="payload.orderId",
                signal_name="order_event",
            )

        The key is the value at ``correlation_path`` — a dot path into the
        event envelope ``{domainEventId, eventType, occurredAt, payload}``; a
        string or integer matching ``[A-Za-z0-9._:-]{1,128}``. The signal
        (``signal_name``, one the Workflow version declares) carries the
        envelope as its single argument. ``START`` creates the key's instance
        when none is open (the event is then both its run input and its first
        signal) and is gated like any start (kill switch, open-Workflow cap,
        daily quota); ``DELIVER`` only signals an open instance. One instance
        per key for life: a key whose instance already closed is not
        restarted. Delivery is at-least-once — dedupe on
        ``payload["domainEventId"]`` in the handler. Failed deliveries (no open
        instance, missing key, …) are counted and logged, not retried.

        Args:
            workflow_id: The workflow row id to bind the trigger to.
            kind: ``"SCHEDULE"`` (cron) or ``"EVENT"`` (domain-event subscription).
            cron_expression: 5-field UTC cron (SCHEDULE only), e.g. ``"*/5 * * * *"``.
            event_type: Domain/custom event name (EVENT only).
            filter: Optional payload-match object (EVENT only).
            enabled: Whether the trigger fires (default ``True``).
            dry_run: Validate the trigger without letting it act (default
                ``False``). It still fires on every matching event / cron
                minute, but each execution it starts runs in **dry-run** mode:
                reads run live, mutations (``send_sms``, ``send_email``, …) are
                captured in the execution's trace and never performed. Read the
                trace with ``pegasus-workflows executions``. Turn it off with
                :meth:`update_trigger` once the wiring is right. Tenant-runner
                Automations only — a curated workflow can't run dry (400
                ``DRY_RUN_UNSUPPORTED``).
            mode: ``"NEW"`` (default: a new execution per event), ``"START"`` or
                ``"DELIVER"`` (event-routed signals, see above).
            correlation_path: START / DELIVER: where the business key is, e.g.
                ``"payload.orderId"``.
            signal_name: START / DELIVER: the declared signal to deliver.

        Returns:
            The created trigger row ``{id, workflowId, kind, cronExpression,
            eventType, filter, enabled, dryRun, mode, correlationPath,
            signalName, ...}``.

        Raises:
            PegasusApiError: On 400 (invalid cron / shape, an incomplete or
                invalid signal binding — Automation target, undeclared signal,
                bad path — or ``DRY_RUN_UNSUPPORTED``), 403 (missing action),
                404 (unknown workflow).
        """
        body: dict[str, Any] = {"kind": kind, "enabled": enabled}
        if dry_run:
            body["dryRun"] = True
        if mode is not None:
            body["mode"] = mode
        if correlation_path is not None:
            body["correlationPath"] = correlation_path
        if signal_name is not None:
            body["signalName"] = signal_name
        if cron_expression is not None:
            body["cronExpression"] = cron_expression
        if event_type is not None:
            body["eventType"] = event_type
        if filter is not None:
            body["filter"] = filter
        with self._client() as client:
            response = client.post(f"/api/v1/workflows/{workflow_id}/triggers", json=body)
        _raise_for_status(response)
        return response.json()["data"]

    def list_triggers(self, workflow_id: str) -> list[dict[str, Any]]:
        """List a workflow's triggers (SCHEDULE + EVENT), the caller-tenant's rows.

        Args:
            workflow_id: The workflow whose triggers to list.

        Returns:
            A list of trigger objects (id, kind, eventType/schedule, filter,
            enabled, …). Requires ``ReadWorkflow``.
        """
        return self._get_json(f"/api/v1/workflows/{workflow_id}/triggers")["data"]

    def update_trigger(
        self,
        workflow_id: str,
        trigger_id: str,
        *,
        enabled: bool | None = None,
        event_type: str | None = None,
        filter: dict[str, Any] | None = None,
        cron_expression: str | None = None,
        dry_run: bool | None = None,
        mode: str | None = None,
        correlation_path: str | None = None,
        signal_name: str | None = None,
    ) -> dict[str, Any]:
        """Partially update one of a workflow's triggers. Requires ``ManageWorkflowTriggers``.

        Only the fields you pass are sent; the rest are left as stored. The
        common use is pausing a trigger without losing it:
        ``update_trigger(wf_id, trg_id, enabled=False)`` (a disabled trigger is
        kept but never fires; ``enabled=True`` resumes it).

        ``kind`` is immutable — to change it, delete and recreate the trigger.

        Args:
            workflow_id: The workflow the trigger belongs to.
            trigger_id: The trigger to update.
            enabled: Fire (``True``) or pause (``False``) the trigger. Either kind.
            event_type: New domain/custom event name (EVENT triggers only).
            filter: New payload-match object (EVENT triggers only).
            cron_expression: New 5-field UTC cron (SCHEDULE triggers only).
            dry_run: ``True`` makes every execution the trigger starts run in
                dry-run mode (mutations captured, never performed) — see
                :meth:`create_trigger`; ``False`` lets it act for real.
            mode: ``"NEW"``, ``"START"`` or ``"DELIVER"`` (event-routed signals —
                see :meth:`create_trigger`). The binding is validated on the
                stored row merged with this update, so switching to START /
                DELIVER needs ``correlation_path`` and ``signal_name`` (sent here
                or already stored). ``mode="NEW"`` alone sends both as null
                (clearing the stored binding); passing either with ``"NEW"``
                is a 400.
            correlation_path: New business-key path (START / DELIVER).
            signal_name: New declared signal (START / DELIVER).

        Returns:
            The updated trigger row ``{id, workflowId, kind, cronExpression,
            eventType, filter, enabled, dryRun, mode, correlationPath,
            signalName, ...}``.

        Raises:
            ValueError: If no field is given (nothing to update).
            PegasusApiError: 400 (a field that doesn't fit the trigger's kind,
                an unknown event type, an invalid cron or filter, or an invalid
                signal binding — checked on EVERY update of a START / DELIVER
                trigger, so re-enabling one whose Workflow version no longer
                declares its signal is refused), 403 (missing action), 404 (no
                such workflow, or the trigger is not this tenant's or not on
                this workflow).
        """
        body: dict[str, Any] = {}
        if enabled is not None:
            body["enabled"] = enabled
        if event_type is not None:
            body["eventType"] = event_type
        if filter is not None:
            body["filter"] = filter
        if cron_expression is not None:
            body["cronExpression"] = cron_expression
        if dry_run is not None:
            body["dryRun"] = dry_run
        if mode is not None:
            body["mode"] = mode
        if correlation_path is not None:
            body["correlationPath"] = correlation_path
        if signal_name is not None:
            body["signalName"] = signal_name
        if mode == "NEW" and correlation_path is None and signal_name is None:
            # Back to a new execution per event: the binding fields must be cleared.
            body["correlationPath"] = None
            body["signalName"] = None
        if not body:
            raise ValueError(
                "update_trigger needs at least one of enabled, event_type, filter, "
                "cron_expression, dry_run, mode, correlation_path, signal_name"
            )
        with self._client() as client:
            response = client.patch(
                f"/api/v1/workflows/{workflow_id}/triggers/{trigger_id}", json=body
            )
        _raise_for_status(response)
        return response.json()["data"]

    def delete_trigger(self, workflow_id: str, trigger_id: str) -> None:
        """Delete one of a workflow's triggers.

        Args:
            workflow_id: The workflow the trigger belongs to.
            trigger_id: The trigger to delete.

        Raises:
            PegasusApiError: 404 if the trigger does not exist for this tenant, or
                any non-2xx. Requires ``ManageWorkflowTriggers``.
        """
        with self._client() as client:
            response = client.delete(f"/api/v1/workflows/{workflow_id}/triggers/{trigger_id}")
        _raise_for_status(response)

    # -- inbound ingress credentials (CLI management) -----------------------
    #
    # The bearer a third party POSTs to the platform ingress endpoint. Managed
    # (create/rotate/inspect) with a vnd_ key holding ``ManageIngress``
    # (workflow_developer / tenant_admin). The plaintext token is returned ONCE
    # by create/rotate — store it immediately (register it Sirva-side).

    def create_ingress(self, integration_id: str) -> dict[str, Any]:
        """Mint the ingress credential for an integration. Requires ``ManageIngress``.

        Returns ``{integrationId, url, token, tokenPrefix, enabled}`` — ``token``
        is shown only here. Raises ``PegasusApiError`` (409) if one already exists
        (rotate instead).
        """
        with self._client() as client:
            response = client.post(f"/api/v1/integrations/{integration_id}/ingress")
        _raise_for_status(response)
        return response.json()["data"]

    def rotate_ingress(self, integration_id: str) -> dict[str, Any]:
        """Rotate an integration's ingress token (old token stops working).

        Requires ``ManageIngress``. Returns ``{integrationId, url, token, ...}``
        with the NEW token (shown once). Raises ``PegasusApiError`` (404) if none.
        """
        with self._client() as client:
            response = client.post(f"/api/v1/integrations/{integration_id}/ingress/rotate")
        _raise_for_status(response)
        return response.json()["data"]

    def get_ingress(self, integration_id: str) -> dict[str, Any]:
        """Fetch an integration's ingress metadata (never the token). ``ManageIngress``.

        Returns ``{integrationId, url, tokenPrefix, enabled, createdAt, rotatedAt}``.
        """
        return self._get_json(f"/api/v1/integrations/{integration_id}/ingress")["data"]

    def get_download_url(self, workflow_id: str) -> dict[str, Any]:
        """Get a presigned GET URL for a workflow's source zip.

        Returns:
            ``{downloadUrl, expiresInSeconds}``.
        """
        return self._get_json(f"/api/v1/workflows/{workflow_id}/download-url")["data"]

    def download_artifact(self, workflow_id: str) -> bytes:
        """Download a workflow's published source zip as raw bytes.

        Resolves a short-lived presigned URL (:meth:`get_download_url`) and streams
        the object directly from storage. The counterpart to publishing — e.g. to
        inspect or re-fork a GLOBAL workflow's source.

        Args:
            workflow_id: The workflow whose artifact to fetch.

        Returns:
            The zip archive bytes. Requires ``ReadWorkflow``.
        """
        download_url = self.get_download_url(workflow_id)["downloadUrl"]
        with self._bare_client() as client:
            response = client.get(download_url)
        _raise_for_status(response)
        return response.content

    # -- domain read helpers (for use inside activities) -------------------
    # These read core operational entities from inside a running workflow, on the
    # ``workflow_runtime`` service-account key (``from_runtime``), which is granted
    # ReadCustomer/ReadQuote/ListMoves/ReadInvoice/ReadEvent. They hit the m2m
    # ``/api/v1/runtime/*`` surface (0.23.0+) — the browser ``/api/v1/*`` CRUD
    # routes are Cognito-only and reject a ``vnd_`` key. Each accepts ``limit`` /
    # ``offset`` query params and returns ``{data, meta:{total,count,limit,offset}}``.

    def list_customers(self, **params: Any) -> Any:
        """Read the customers list (requires ``ReadCustomer``)."""
        return self._get_json("/api/v1/runtime/customers", **params)

    def list_quotes(self, **params: Any) -> Any:
        """Read the quotes list (requires ``ReadQuote``)."""
        return self._get_json("/api/v1/runtime/quotes", **params)

    def list_moves(self, **params: Any) -> Any:
        """Read the moves list (requires ``ListMoves``)."""
        return self._get_json("/api/v1/runtime/moves", **params)

    def list_invoices(self, **params: Any) -> Any:
        """Read the invoices list (requires ``ReadInvoice``)."""
        return self._get_json("/api/v1/runtime/invoices", **params)

    def list_events(self, event_type: str, **params: Any) -> Any:
        """Poll the pending inbound events of ``event_type`` (requires ``ReadEvent``).

        The inbound platform-event queue is keyed by type, so an event type is
        required. Returns the events awaiting processing for the caller's tenant.
        """
        return self._get_json(f"/api/v1/events/{event_type}", **params)

    # -- generic read passthrough ------------------------------------------

    def api_get(self, path: str, **params: Any) -> Any:
        """GET any Pegasus API path with the caller's key; return the full JSON body.

        A read-only escape hatch for endpoints that have no dedicated helper — e.g.
        the paginated, filtered projection read-model
        ``/api/v1/integrations/{id}/projections/{entityType}`` (``status`` /
        ``updatedSince`` / keyset ``nextCursor``). The catalog of reachable paths
        is the OpenAPI spec (``GET /openapi.json`` / ``pegasus://reference/openapi``).

        Args:
            path: An API path beginning with ``/`` (e.g.
                ``/api/v1/integrations/x/projections/shipment``). Query params are
                passed as keyword args. An absolute URL is rejected — this only
                calls the caller's Pegasus API, never an arbitrary host (that is
                :meth:`call_external`'s job).

        Returns:
            The decoded response body verbatim (NOT unwrapped to ``["data"]``), so
            ``meta`` / ``nextCursor`` / bare-schema envelopes are preserved.

        Raises:
            ValueError: If ``path`` is not a root-relative path (no scheme/host).
            PegasusApiError: On any non-2xx response.

        Note:
            **Read-only by design.** For writes use the typed methods, which route
            through the dry-run capture path; a generic write would bypass it and
            silently break offline rehearsal. Not stubbed by the offline test
            harness (:class:`~pegasus_workflows.testing.FakeClient`) — use a typed
            read helper there, or a real client.
        """
        if not path.startswith("/") or "://" in path:
            raise ValueError(
                f"api_get expects a root-relative API path starting with '/', got {path!r}. "
                "Use call_external to reach a partner host."
            )
        return self._get_json(path, **params)

    def emit_event(
        self,
        name: str,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Emit an instance of a tenant-defined custom event by name.

        Fires a custom event into the tenant's workflow engine — the same
        DomainEvent outbox the dispatcher drains — so any workflow whose EVENT
        trigger subscribes to ``name`` will run. This is the workflow-to-workflow
        chaining primitive: one workflow emits ``name`` and another, triggered on
        it, picks up the work.

        The event type must already be registered in the tenant's event-type
        registry. If that type declares a payload JSON Schema, ``payload`` is
        validated against it server-side and a mismatch raises ``PegasusApiError``
        (400).

        Requires the workflow's manifest to declare
        ``required_actions = ["EmitTenantEvent"]``.

        Args:
            name: The registered ``TenantEventType`` name (e.g. ``"lead.qualified"``).
            payload: Arbitrary JSON payload. Defaults to ``{}``.

        Returns:
            ``{emitted: True, eventType: name, occurredAt: <ISO-8601>}``.

        Raises:
            PegasusApiError: On 400 (payload fails the type's schema),
                404 (event type not found or disabled), or any other non-2xx.
        """
        captured = self._capture_mutation(
            "EmitTenantEvent",
            "emit_event",
            {"name": name, "payload": payload or {}},
            {
                "emitted": True,
                "eventType": name,
                "occurredAt": "1970-01-01T00:00:00.000Z",
                "dryRun": True,
            },
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(
                f"/api/v1/event-types/{_seg(name)}/emit",
                json={"payload": payload or {}},
            )
        _raise_for_status(response)
        return response.json()["data"]

    # -- custom event types (0.67.1) --------------------------------------

    def create_event_type(
        self,
        name: str,
        *,
        payload_schema: dict[str, Any] | None = None,
        description: str | None = None,
    ) -> dict[str, Any]:
        """Register a tenant custom event type (0.67.1+). Requires ``ManageEventTypes``.

        An operator step (``workflow_developer`` / ``tenant_admin`` key), not a
        runtime one. Once registered, an Automation can :meth:`emit_event` it and an
        EVENT trigger can subscribe to it, including ``mode="START"`` with a
        ``correlation_path`` into the payload to start ONE durable Workflow per key
        (e.g. ``"payload.orderNum"``).

        Args:
            name: Dotted lowercase name, e.g. ``"billing.delivery_due"``. Must not
                collide with a built-in event type.
            payload_schema: Optional JSON Schema; :meth:`emit_event` payloads are
                validated against it server-side (400 on mismatch).
            description: Optional human note.

        Returns:
            The created event-type row.

        Raises:
            PegasusApiError: 404 ``NOT_FOUND`` "Custom events are not enabled" when
                the platform's custom-events switch is off for this environment;
                400 (bad name / schema), 403 (lacks ``ManageEventTypes``), 409 (name
                taken).
        """
        body: dict[str, Any] = {"name": name}
        if payload_schema is not None:
            body["payloadSchema"] = payload_schema
        if description is not None:
            body["description"] = description
        with self._client() as client:
            response = client.post("/api/v1/event-types", json=body)
        _raise_for_status(response)
        return response.json()["data"]

    def list_event_catalog(self, include_custom: bool = False) -> list[dict[str, Any]]:
        """Every built-in event an EVENT trigger can subscribe to (0.72.0+). Public read.

        Each entry is ``{name, source, description, payloadSchema, requires?, notes?}``:
        ``source`` is ``"domain"`` (emitted by Pegasus) or ``"integration"`` (pegII);
        ``payloadSchema`` is JSON Schema for the run envelope's ``payload`` (the
        envelope is ``{domainEventId, eventType, occurredAt, payload}``); ``requires``
        names a tenant setting that must be on before the event can fire.

        With ``include_custom=True`` the tenant's registered custom event types
        (:meth:`list_event_types`, needs ``ManageEventTypes``) are appended as
        ``source="custom"`` entries. Where custom events are switched off for the
        environment (404) there are none to add, and that is not an error.
        """
        entries: list[dict[str, Any]] = self._get_json("/api/v1/event-catalog")["data"]
        if not include_custom:
            return entries
        try:
            custom = self.list_event_types()
        except PegasusApiError as exc:
            if exc.status_code == 404:
                return entries
            raise
        for row in custom:
            entry: dict[str, Any] = {
                "name": row["name"],
                "source": "custom",
                "description": row.get("description") or "",
                "payloadSchema": row.get("payloadSchema") or {"type": "object"},
            }
            if row.get("enabled") is False:
                entry["notes"] = ["Disabled: emits are refused until it is enabled."]
            entries.append(entry)
        return entries

    def get_event_catalog_entry(self, name: str) -> dict[str, Any]:
        """One built-in event's catalog entry (0.72.0+). Public read.

        Raises:
            PegasusApiError: 404 ``NOT_FOUND`` when ``name`` is not a built-in event
                (a tenant custom event is read with :meth:`get_event_type`).
        """
        return self._get_json(f"/api/v1/event-catalog/{_seg(name)}")["data"]

    def list_event_types(self) -> list[dict[str, Any]]:
        """List the tenant's custom event types (0.67.1+). Requires ``ManageEventTypes``."""
        return self._get_json("/api/v1/event-types")["data"]

    def get_event_type(self, name: str) -> dict[str, Any]:
        """One custom event type by name (0.67.1+). Requires ``ManageEventTypes``."""
        return self._get_json(f"/api/v1/event-types/{_seg(name)}")["data"]

    def update_event_type(
        self,
        name: str,
        *,
        enabled: bool | None = None,
        description: str | None = None,
        payload_schema: dict[str, Any] | None = None,
        clear_schema: bool = False,
    ) -> dict[str, Any]:
        """Change a custom event type (0.67.1+). Requires ``ManageEventTypes``.

        Only the arguments you pass are sent. ``enabled=False`` stops new emits
        (404) without deleting the type; ``clear_schema=True`` removes the payload
        schema. The name can't change.
        """
        body: dict[str, Any] = {}
        if enabled is not None:
            body["enabled"] = enabled
        if description is not None:
            body["description"] = description
        if payload_schema is not None or clear_schema:
            body["payloadSchema"] = payload_schema
        with self._client() as client:
            response = client.patch(f"/api/v1/event-types/{_seg(name)}", json=body)
        _raise_for_status(response)
        return response.json()["data"]

    def delete_event_type(self, name: str) -> None:
        """Delete a custom event type (0.67.1+). Requires ``ManageEventTypes``.

        Triggers that subscribe to it are left in place (they stop matching).
        """
        with self._client() as client:
            response = client.delete(f"/api/v1/event-types/{_seg(name)}")
        _raise_for_status(response)

    def send_sms(self, to: str, body: str, *, dedup_key: str | None = None) -> dict[str, Any]:
        """Send an outbound SMS via the tenant's configured provider.

        For use inside workflow activities only (never in workflow code —
        httpx is sandboxed there). Requires the workflow's manifest to declare
        ``required_actions = ["SendSms"]``.

        **Opt-outs are enforced by the platform.** A number that has opted out
        (it texted STOP or a similar keyword, the provider refused it as opted
        out, or an opt-out was recorded) is refused with HTTP 409
        ``SMS_OPTED_OUT`` — for every caller, not just this method. Check first
        with :meth:`get_sms_opt_out` if you want to skip quietly.

        **Pass ``dedup_key`` for any text you must not send twice.** Activities
        are retried; without a key a retry texts the customer again. With one,
        a repeat call returns the first send (``alreadySent: True``) instead.
        The same key with a different ``to``/``body`` is refused (409
        ``IDEMPOTENCY_KEY_REUSED``); a key whose first attempt is still in flight
        returns 409 ``SMS_SEND_IN_PROGRESS`` (retry later), and one whose outcome
        is unknown returns 409 ``SMS_SEND_IN_DOUBT`` (it is never resent
        automatically — decide from your own records). A key whose previous
        attempt failed is retried.

        **No SMS channel → skip cleanly.** When the tenant has no active
        RingCentral connection, this raises :class:`SmsChannelNotConnected`
        (404 ``SMS_NOT_CONNECTED``). Catch it and return instead of failing the
        run. A 503 ``SERVICE_UNAVAILABLE`` (SMS disabled platform-wide) is an
        operator fault and is deliberately *not* this exception.

        Args:
            to: Destination phone number in E.164 form (e.g. ``"+16308868537"``).
            body: Message text (1–1000 characters).
            dedup_key: Optional idempotency key, ``[A-Za-z0-9._:-]{1,200}``,
                e.g. ``"pulse:490317:pack:ack"``.

        Returns:
            The API's parsed JSON, e.g. ``{"data": {"id": ..., "status": ...,
            "alreadySent": False}}``. ``id`` is the provider's message id.

        Raises:
            SmsChannelNotConnected: The tenant has no SMS channel (a
                ``PegasusApiError`` subclass).
            PegasusApiError: On 409 (codes above), 403 (manifest lacks
                ``SendSms``), 429 (rate limited), 503 (SMS disabled
                platform-wide) or any other non-2xx.
        """
        args: dict[str, Any] = {"to": to, "body": body}
        payload: dict[str, Any] = {"to": to, "body": body}
        if dedup_key is not None:
            args["dedup_key"] = dedup_key
            payload["dedupKey"] = dedup_key
        captured = self._capture_mutation(
            "SendSms",
            "send_sms",
            args,
            {"data": {"id": "dry-run", "status": "captured", "dryRun": True}},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post("/api/v1/sms/send", json=payload)
        _raise_for_sms_channel_not_connected(response)
        _raise_for_status(response)
        return response.json()

    def send_email(
        self,
        to: str | list[str],
        subject: str,
        body: str,
        *,
        cc: list[str] | None = None,
        body_type: str = "text",
        dedup_key: str | None = None,
    ) -> dict[str, Any]:
        """Send an internal email. Requires ``SendEmail``.

        Delivered through the tenant's on-premises Pegasus server and its SMTP
        account, from that server's configured default address.

        **Internal only.** Every ``to``/``cc`` address must be at a domain the
        tenant admin allowed (Settings → App → Operations); an unset list
        disables email (409 ``EMAIL_RECIPIENTS_NOT_CONFIGURED``) and any other
        address is refused (400 ``RECIPIENT_NOT_ALLOWED``). At most 10
        recipients and a 100 KB body; a per-tenant daily limit applies (429
        ``EMAIL_DAILY_LIMIT``). To learn whether an address would be accepted
        BEFORE composing, call :meth:`check_email_recipients`.

        **Pass ``dedup_key`` for any email you must not send twice** — a retry
        with the same key returns the first send (``alreadySent: True``); 409
        ``EMAIL_SEND_IN_PROGRESS`` → retry later; 409 ``EMAIL_SEND_IN_DOUBT`` →
        never resend blindly; 409 ``IDEMPOTENCY_KEY_REUSED`` → the key was used
        for a different email.

        Args:
            to: One address or a list.
            subject: A single line, ≤ 300 characters.
            body: The message body.
            cc: Optional list of addresses.
            body_type: ``"text"`` (default) or ``"html"``.
            dedup_key: Optional idempotency key, ``[A-Za-z0-9._:-]{1,200}``.

        Returns:
            ``{"id": ..., "alreadySent": bool}``.

        Raises:
            PegiiApiError: See above; also 503 ``EMAIL_NOT_CONFIGURED`` (the
                server has no SMTP account), 503 ``PEGII_CAPABILITY_MISSING``
                (the server's API predates email), 502 ``EMAIL_SEND_FAILED``.
        """
        payload: dict[str, Any] = {
            "to": to,
            "subject": subject,
            "body": body,
            "bodyType": body_type,
        }
        args: dict[str, Any] = {"to": to, "subject": subject, "body": body, "body_type": body_type}
        if cc is not None:
            payload["cc"] = cc
            args["cc"] = cc
        if dedup_key is not None:
            payload["dedupKey"] = dedup_key
            args["dedup_key"] = dedup_key
        captured = self._capture_mutation(
            "SendEmail",
            "send_email",
            args,
            {"id": "dry-run", "alreadySent": False, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post("/api/v1/email/send", json=payload)
        _raise_for_status(response)
        return response.json()["data"]

    def notify(
        self,
        title: str,
        body: str,
        *,
        to_emails: str | list[str] | None = None,
        to_roles: str | list[str] | None = None,
        order_num: int | str | None = None,
        dedup_key: str | None = None,
    ) -> dict[str, Any]:
        """Post to your company's users' Activity feeds. Requires ``NotifyUsers``.

        Each recipient gets one Activity row (type ``workflow.message``) in the
        web app's bell and the mobile app's Activity screen. Whether it ALSO
        pushes to their phone is the recipient's choice: the default for
        automation messages is **Activity only**, and each person can switch it to
        Push (or Off) in their notification settings. Internal-only: there is no
        way to reach anyone outside the tenant, and it is not metered.

        **Name recipients** by login email (``to_emails``) and/or role
        (``to_roles``, e.g. ``"long_distance_dispatch"``, ``"driver"``). Every
        active, human holder of a role gets it; service accounts never do. At
        least one recipient is required.

        **Nothing is sent on a 400:** ``UNKNOWN_RECIPIENT`` names any email with
        no active user in your tenant, ``UNKNOWN_ROLE`` lists the valid roles,
        ``TOO_MANY_RECIPIENTS`` means more than 100 people.

        **Pass ``dedup_key`` for anything you must not post twice:** a retry with
        the same key is a no-op for each recipient who already has it.

        Args:
            title: One line, ≤ 120 characters.
            body: ≤ 500 characters.
            to_emails: One login email or a list.
            to_roles: One role name or a list.
            order_num: The order it is about. Groups it under that order and
                makes a tap open the order's chat.
            dedup_key: Optional idempotency key, ``[A-Za-z0-9._:-]{1,200}``.

        Returns:
            ``{"recipients": n, "notified": n, "pushed": n}``. ``notified`` is how
            many got an Activity row (the rest turned these off); ``pushed`` is how
            many phones were also pushed.

        Raises:
            PegasusApiError: 400 as above, 403 without ``NotifyUsers``.
        """
        payload: dict[str, Any] = {"title": title, "body": body}
        args: dict[str, Any] = {"title": title, "body": body}
        if to_emails is not None:
            emails = [to_emails] if isinstance(to_emails, str) else list(to_emails)
            payload["toEmails"] = emails
            args["to_emails"] = emails
        if to_roles is not None:
            roles = [to_roles] if isinstance(to_roles, str) else list(to_roles)
            payload["toRoles"] = roles
            args["to_roles"] = roles
        if order_num is not None:
            payload["orderNum"] = str(order_num)
            args["order_num"] = str(order_num)
        if dedup_key is not None:
            payload["dedupKey"] = dedup_key
            args["dedup_key"] = dedup_key
        captured = self._capture_mutation(
            "NotifyUsers",
            "notify",
            args,
            {"recipients": 0, "notified": 0, "pushed": 0, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post("/api/v1/notifications/notify", json=payload)
        _raise_for_status(response)
        return response.json()["data"]

    def check_email_recipients(
        self, to: str | list[str], *, cc: list[str] | None = None
    ) -> dict[str, Any]:
        """Would :meth:`send_email` accept these recipients? Requires ``SendEmail``.

        Asks the exact recipient question ``send_email`` applies — the tenant's
        allowed-domain list and the 10-recipient cap — without sending,
        recording or counting anything. Use it to pick a fallback recipient (or
        skip the email) up front instead of catching ``RECIPIENT_NOT_ALLOWED``.

        Side-effect free, so it runs **live** under a dry run (it is a read, not
        a captured mutation). Offline, serve it from
        ``fake_client(reads={"check_email_recipients": {...}})``.

        Args:
            to: One address or a list.
            cc: Optional list of addresses (checked together with ``to``).

        Returns:
            ``{"ok": bool, "reason": str | None, "disallowed": [address, ...]}``
            — ``reason`` is ``None`` when ``ok``, else ``"NOT_CONFIGURED"`` (the
            tenant allows no domains, so email is off), ``"RECIPIENT_NOT_ALLOWED"``
            (``disallowed`` lists the refused addresses) or
            ``"TOO_MANY_RECIPIENTS"``.

        Raises:
            PegasusApiError: 400 ``VALIDATION_ERROR`` for a malformed address,
                403 without ``SendEmail``.
        """
        payload: dict[str, Any] = {"to": to}
        if cc is not None:
            payload["cc"] = cc
        with self._client() as client:
            response = client.post("/api/v1/email/check-recipients", json=payload)
        _raise_for_status(response)
        return response.json()["data"]

    def get_text_message(self, message_id: str) -> dict[str, Any] | None:
        """Read one captured SMS by the ``messageId`` an ``sms.received`` event carries.

        Requires ``ReadTextMessage``. Use it to re-read the authoritative message
        instead of trusting the event payload.

        Returns:
            ``{id, source, externalId, threadId, direction, fromNumber, toNumber,
            body, bodyPurged, createdAt, capturedAt}`` — ``externalId`` is the
            provider (RingCentral) message id. The body is purged 72h after the
            message is forwarded on-prem (``body`` ``None``, ``bodyPurged``
            ``True``), so read it in the run the event triggers. ``None`` when
            the id is unknown.

        Raises:
            PegasusApiError: On 400 (not a uuid), 403, or other non-2xx besides 404.
        """
        with self._client() as client:
            response = client.get(f"/api/v1/sms/messages/{message_id}")
        if response.status_code == 404:
            return None
        _raise_for_status(response)
        return response.json()["data"]

    def mark_text_message_read(self, message_id: str) -> dict[str, Any]:
        """Mark a captured inbound text read. Requires ``UpdateTextMessage``.

        The write goes to RingCentral, which owns read state — the legacy
        desktop mirrors it, so this is what clears the unread badge a
        coordinator sees. Use it for replies that need no human attention (e.g.
        a rating-only reply). Idempotent.

        Since 0.53.0 the read is also mirrored, best-effort, into the desktop's
        own copy of the message on the tenant's pegII site, so its badge clears
        before the desktop's next RingCentral sync. ``mirroredToDesktop`` says
        whether that happened. It is ``False`` when the tenant has no pegII site,
        the site predates ``pegii.text-messages.v1``, the desktop hasn't archived
        the message yet, or the mirror failed. The mirror never fails the call.

        Args:
            message_id: The ``messageId`` from an ``sms.received`` event.

        Returns:
            ``{id, readStatus, alreadyRead, mirroredToDesktop}``.

        Raises:
            PegasusApiError: On 404 (unknown message), 409
                ``UNSUPPORTED_SOURCE`` / ``NO_CONNECTION``, 403, 429 or other non-2xx.
        """
        captured = self._capture_mutation(
            "UpdateTextMessage",
            "mark_text_message_read",
            {"message_id": message_id},
            {
                "id": message_id,
                "readStatus": "Read",
                "alreadyRead": False,
                "mirroredToDesktop": False,
                "dryRun": True,
            },
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(f"/api/v1/sms/messages/{message_id}/read")
        _raise_for_status(response)
        return response.json()["data"]

    def get_text_message_links(self, message_id: str) -> dict[str, Any]:
        """Which orders and employees a captured text belongs to. Requires ``ReadTextMessage``.

        Reads the legacy desktop's own conversation links, live from the
        tenant's pegII site (``pegii.text-messages.v1``). This is how a workflow
        reacting to ``sms.received`` finds the order a customer is replying about.

        Args:
            message_id: The ``messageId`` from an ``sms.received`` event.

        Returns:
            ``{id, externalId, conversationId, desktopReadStatus, orderIds,
            driverCodes, employeeCodes}``:

            - ``orderIds``: the conversation's shipper links, one per order
              (strings, pegII order numbers). Usually one; more than one means
              the customer has several orders and the workflow must choose.
            - ``driverCodes``: the conversation's driver links, raw. A driver is
              not resolved to an order.
            - ``employeeCodes``: the MoveManager employees following it.
            - ``desktopReadStatus``: ``"Read"``, ``"Unread"`` or ``None``; the
              desktop's copy, which RingCentral overwrites on each sync.

            The desktop archives a message on its next sync pass, so a very new
            message answers ``None`` and empty lists. Retry a little later
            rather than treating that as "no order".

        Raises:
            PegasusApiError: On 400 (not a uuid), 404 (unknown message), 409
                ``UNSUPPORTED_SOURCE`` (not a RingCentral message-store message),
                403, 503 ``PEGII_CAPABILITY_MISSING`` (the site predates the
                links), 502/503 ``PEGII_SOURCE_*``, or any other non-2xx.
        """
        return self._get_json(f"/api/v1/sms/messages/{message_id}/links")["data"]

    def get_sms_opt_out(self, phone: str) -> dict[str, Any]:
        """Opt-out state for one E.164 number. Requires ``ReadSmsOptOut``.

        Opt-outs are recorded by the platform automatically: an inbound text
        whose FIRST word is STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT,
        REVOKE or OPTOUT opts the number out; START or UNSTOP opts it back in.
        State is per tenant and ordered by when the customer texted.

        Returns:
            ``{phone, optedOut, source, keyword, updatedAt}``. ``source`` is
            ``"KEYWORD"``, ``"PROVIDER"``, ``"MANUAL"`` or ``None`` (the number
            has never opted out).
        """
        return self._get_json(f"/api/v1/sms/opt-outs/{phone}")["data"]

    def record_sms_opt_out(
        self, phone: str, *, opted_out: bool = True, source: str = "MANUAL"
    ) -> dict[str, Any]:
        """Record an opt-out (or, with ``opted_out=False``, an opt-in) for a number.

        Requires ``ManageSmsOptOut``. Takes effect now, overriding any earlier
        keyword; idempotent. You rarely need this — STOP/START keywords are
        recorded automatically — but it lets a workflow honour an opt-out it
        detected some other way.

        Args:
            phone: E.164 number.
            opted_out: ``False`` to re-subscribe the number.
            source: ``"MANUAL"`` (default) or ``"KEYWORD"``.

        Returns:
            The resulting ``{phone, optedOut, source, keyword, updatedAt}``.
        """
        captured = self._capture_mutation(
            "ManageSmsOptOut",
            "record_sms_opt_out",
            {"phone": phone, "opted_out": opted_out, "source": source},
            {"phone": phone, "optedOut": opted_out, "source": source, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(
                "/api/v1/sms/opt-outs",
                json={"phone": phone, "optedOut": opted_out, "source": source},
            )
        _raise_for_status(response)
        return response.json()["data"]

    # -- feedback (magic-link surveys) ---------------------------------------
    #
    # A tenant authors a versioned FeedbackForm (validate/publish/pull/versions/
    # rollback — mirrors the integration-config surface), then a running workflow
    # mints a per-recipient capability link (create_feedback_request) and sends it
    # (e.g. via send_sms, or the built-in SMS sugar). A submitted response emits
    # the built-in ``feedback.submitted`` domain event a workflow EVENT trigger
    # subscribes to. See apps/api/src/handlers/feedback-*.ts.

    def validate_feedback_form(
        self, form_key: str, *, title: str, definition: Any
    ) -> dict[str, Any]:
        """Dry-run a feedback form definition. No write.

        Checks the ``definition`` (a ``{questions: [...]}`` object) against the
        supported question-list subset and returns ``{valid, errors}``. A usable
        pre-check before :meth:`publish_feedback_form`.

        Args:
            form_key: The form's stable key/slug (e.g. ``"post-move-csat"``).
            title: Human-facing title shown on the rendered form.
            definition: ``{questions: [{id, type, label, required?, ...}]}``. Every
                question takes ``id``, ``type``, ``label`` and ``required``.
                The keys each type adds:

                - ``rating``: an integer answer in ``min..max`` (default 1..5).
                  Optional ``display`` sets how the hosted form draws it:
                  ``"numeric"`` (default, numbered buttons), ``"faces"``
                  (least to most satisfied, at most 7 points) or ``"stars"``.
                  Optional ``scaleLabels`` maps a scale point to a caption,
                  e.g. ``{"1": "Very poor", "5": "Excellent"}``. The ends are
                  shown under the scale. The answer is the integer whichever
                  display you pick (0.47.0+).
                - ``number``: ``min`` / ``max``.
                - ``text``: ``maxLength``.
                - ``select``: ``options[]``.
                - ``boolean``: no extra keys.

                **Keys are strict** (0.47.0+). A question key not listed for its
                type, or a top-level key other than ``questions``, is an error
                naming the key, never a silent no-op. A ``valid`` result
                therefore means every field you wrote is honored.

        Returns:
            ``{valid: bool, errors: [str]}``.

        Raises:
            PegasusApiError: On 400 (bad form key) or any other non-2xx.
        """
        with self._client() as client:
            response = client.post(
                f"/api/v1/feedback-forms/{form_key}/validate",
                json={"title": title, "definition": definition},
            )
        _raise_for_status(response)
        return response.json()["data"]

    def publish_feedback_form(
        self,
        form_key: str,
        *,
        title: str,
        definition: Any,
        message_template: str | None = None,
    ) -> dict[str, Any]:
        """Publish a new immutable feedback form version.

        The server validates the definition and writes nothing if it is invalid
        (400). A publish supersedes the prior published version for the key.
        Requires the ``ManageFeedbackForms`` action.

        Args:
            form_key: The form's stable key/slug.
            title: Human-facing title shown on the rendered form.
            definition: The question list (see :meth:`validate_feedback_form`).
            message_template: Optional SMS/email body rendered at MINT time for the
                send sugar. ``{{url}}`` and ``{{subjectId}}`` substitute. Omit for
                mint-only (the workflow sends the link itself).

        Returns:
            The published form row: ``{id, formKey, version, status, title,
            definition, messageTemplate, publishedBy, createdAt}``.

        Raises:
            PegasusApiError: On 400 (invalid key/definition), 404 (feature
                disabled), or any other non-2xx.
        """
        captured = self._capture_mutation(
            "ManageFeedbackForms",
            "publish_feedback_form",
            {"form_key": form_key},
            {"formKey": form_key, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        body: dict[str, Any] = {"title": title, "definition": definition}
        if message_template is not None:
            body["messageTemplate"] = message_template
        with self._client() as client:
            response = client.post(f"/api/v1/feedback-forms/{form_key}", json=body)
        _raise_for_status(response)
        return response.json()["data"]

    def get_feedback_form(self, form_key: str) -> dict[str, Any]:
        """Fetch the active (latest published) feedback form for a key.

        The full projection — including the editable ``definition`` — so a pulled
        form can be edited and republished (round-trip).

        Raises:
            PegasusApiError: On 404 (no published form / feature disabled).
        """
        return self._get_json(f"/api/v1/feedback-forms/{form_key}")["data"]

    def list_feedback_forms(self) -> list[dict[str, Any]]:
        """List the tenant's active (latest published) feedback forms."""
        return self._get_json("/api/v1/feedback-forms")["data"]

    def list_feedback_form_versions(self, form_key: str) -> list[dict[str, Any]]:
        """List the version history for a feedback form key, newest first."""
        return self._get_json(f"/api/v1/feedback-forms/{form_key}/versions")["data"]

    def rollback_feedback_form(self, form_key: str, version: int) -> dict[str, Any]:
        """Re-publish a prior feedback form version as a new version.

        Requires ``ManageFeedbackForms``.

        Raises:
            PegasusApiError: On 404 (version not found / feature disabled).
        """
        captured = self._capture_mutation(
            "ManageFeedbackForms",
            "rollback_feedback_form",
            {"form_key": form_key, "version": version},
            {"formKey": form_key, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(f"/api/v1/feedback-forms/{form_key}/rollback/{version}")
        _raise_for_status(response)
        return response.json()["data"]

    # -- warehouse maps -------------------------------------------------------
    #
    # A tenant describes a commercial warehouse as a layout (data only) and
    # publishes it; staff see it in the web app with live MoveManager stock.
    # See apps/api/src/handlers/warehouse-layouts.ts.

    def get_warehouse_layout_schema(self) -> dict[str, Any]:
        """The warehouse layout format, live from the API.

        Returns:
            ``{schema, limits}``: the layout file's JSON Schema, and the limits the
            schema can't express (positions, levels per bay, name length, bytes).
        """
        return self._get_json("/api/v1/warehouse-layouts/schema")["data"]

    def list_warehouse_locations(self, *, company: str | None = None) -> list[dict[str, Any]]:
        """A company's MoveManager warehouse locations, read live from its site.

        Use the names in a layout: positions are linked to locations by name, ignoring
        case and outer spaces. Requires ``ReadWarehouseMap``.

        Args:
            company: Company code. Omit for the tenant's default company.

        Returns:
            ``[{id, code, name, onHandUnits}]``, every location.

        Raises:
            PegasusApiError: 404 ``COMPANY_NOT_FOUND``; 502/503 when the MoveManager
                site is unreachable, not configured or too old.
        """
        params = {"company": company} if company else {}
        return self._get_json("/api/v1/warehouse-layouts/locations", **params)["data"]

    def preview_warehouse_layout(self, layout: dict[str, Any]) -> dict[str, Any]:
        """Draw a layout as SVG. No write, and no call to the MoveManager site.

        Requires ``PublishWarehouseLayout``.

        Args:
            layout: The layout (see :meth:`get_warehouse_layout_schema`).

        Returns:
            ``{svg, positions, zones, errors, warnings}``. ``positions`` and ``zones``
            are counts. A layout can be drawn and still have ``errors``
            (``[{code, message, rack?}]``) that would block a publish.

        Raises:
            WarehouseLayoutInvalid: The layout doesn't fit the format, so it can't be
                drawn. Its ``errors`` say where.
            PegasusApiError: On any other non-2xx (413 over 512 KB).
        """
        with self._client() as client:
            response = client.post("/api/v1/warehouse-layouts/preview", json={"layout": layout})
        _raise_for_invalid_layout(response)
        _raise_for_status(response)
        return response.json()["data"]

    def validate_warehouse_layout(
        self, key: str, layout: dict[str, Any], *, company: str | None = None
    ) -> dict[str, Any]:
        """Check a layout and match its names to MoveManager locations. No write.

        Requires ``PublishWarehouseLayout`` and a reachable MoveManager site (a layout
        with errors is answered without calling the site).

        Args:
            key: The warehouse's key, a lowercase slug you choose (e.g. ``"main"``).
            layout: The layout (see :meth:`get_warehouse_layout_schema`).
            company: Company code. Omit for the tenant's default company.

        Returns:
            ``{valid: True, company, report}`` or ``{valid: False, errors, warnings}``.
            ``report`` is ``{positions, zones, linked, unmatched, ambiguous,
            locationsNotOnMap, warnings}``; its warnings don't block a publish.

        Raises:
            PegasusApiError: 400 (bad key), 404 ``COMPANY_NOT_FOUND``, 502/503 (site).
        """
        with self._client() as client:
            response = client.post(
                f"/api/v1/warehouse-layouts/{_seg(key)}/validate",
                json=_warehouse_layout_body(layout, company),
            )
        _raise_for_status(response)
        return response.json()["data"]

    def publish_warehouse_layout(
        self, key: str, layout: dict[str, Any], *, company: str | None = None
    ) -> dict[str, Any]:
        """Publish a new version of a warehouse map. It is live at once.

        Links positions to the company's MoveManager locations by name. It never creates
        or renames a location; a position with no location is drawn as "not in
        MoveManager" and linked by the next publish. :meth:`rollback_warehouse_layout` is
        the undo. Requires ``PublishWarehouseLayout``.

        Args:
            key: The warehouse's key. It keeps the company of its first version.
            layout: The layout (see :meth:`get_warehouse_layout_schema`).
            company: Company code. Omit for the tenant's default company.

        Returns:
            ``{key, version, status, title, companyId, publishedBy, createdAt, report}``.

        Raises:
            WarehouseLayoutInvalid: The layout has errors. Nothing was saved.
            PegasusApiError: 409 ``COMPANY_MISMATCH`` (pass the key's own ``company``);
                502/503 when the site is unreachable (nothing was saved); other non-2xx.
        """
        captured = self._capture_mutation(
            "PublishWarehouseLayout",
            "publish_warehouse_layout",
            {"key": key, "company": company},
            {"key": key, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(
                f"/api/v1/warehouse-layouts/{_seg(key)}",
                json=_warehouse_layout_body(layout, company),
            )
        _raise_for_invalid_layout(response)
        _raise_for_status(response)
        return response.json()["data"]

    def list_warehouse_layouts(self) -> list[dict[str, Any]]:
        """List the tenant's published warehouses. Requires ``ReadWarehouseMap``.

        Returns:
            ``[{key, version, status, title, companyId, publishedBy, createdAt}]``.
        """
        return self._get_json("/api/v1/warehouse-layouts")["data"]

    def get_warehouse_layout(self, key: str) -> dict[str, Any]:
        """Fetch a warehouse's live version. Requires ``ReadWarehouseMap``.

        Live stock and search have no helper; read them with :meth:`api_get`:
        ``/api/v1/warehouse-layouts/{key}/stock``, ``.../stock/{code}`` and
        ``.../find?q=``.

        Returns:
            The :meth:`list_warehouse_layouts` fields plus ``definition`` (the layout you
            published, ready to edit and publish again), ``bindings`` (position name to
            ``{code, locationId}``), ``report``, ``positions``, ``zones`` and ``drawing``.

        Raises:
            PegasusApiError: On 404 (no published warehouse with that key).
        """
        return self._get_json(f"/api/v1/warehouse-layouts/{_seg(key)}")["data"]

    def list_warehouse_layout_versions(self, key: str) -> list[dict[str, Any]]:
        """List a warehouse's versions, newest first. Requires ``ReadWarehouseMap``."""
        return self._get_json(f"/api/v1/warehouse-layouts/{_seg(key)}/versions")["data"]

    def rollback_warehouse_layout(self, key: str, version: int) -> dict[str, Any]:
        """Publish an older version again, as a new version. It is live at once.

        Reuses that version's saved location links, so it works while the MoveManager
        site is down. Requires ``PublishWarehouseLayout``.

        Raises:
            PegasusApiError: On 404 (version not found).
        """
        captured = self._capture_mutation(
            "PublishWarehouseLayout",
            "rollback_warehouse_layout",
            {"key": key, "version": version},
            {"key": key, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(f"/api/v1/warehouse-layouts/{_seg(key)}/rollback/{version}")
        _raise_for_status(response)
        return response.json()["data"]

    def create_feedback_request(
        self,
        form_key: str,
        *,
        subject_type: str,
        subject_id: str,
        ttl_hours: int | None = None,
        channel: str | None = None,
        to: str | None = None,
    ) -> dict[str, Any]:
        """Mint a per-recipient capability link to a published feedback form.

        The mint is the primitive: returns ``{requestId, url, expiresAt}`` and the
        workflow sends ``url`` however it likes (typically :meth:`send_sms`). Pass
        ``channel="sms"`` + ``to`` to also fire one SMS with the form's rendered
        ``messageTemplate`` through the tenant's RingCentral connection — the
        response then carries a ``delivery`` sub-object, and a delivery failure
        never loses the link. Requires the ``CreateFeedbackRequest`` action.

        Args:
            form_key: A published form's key.
            subject_type: Opaque correlation type (e.g. ``"move"``).
            subject_id: Opaque correlation id (e.g. the move id).
            ttl_hours: Link lifetime in hours (1..2160; default 72).
            channel: Pass ``"sms"`` to also send the link; omit for mint-only.
            to: Destination E.164 number, required when ``channel="sms"``.

        Returns:
            ``{requestId, url, expiresAt, delivery?}``.

        Raises:
            PegasusApiError: On 400 (bad body / E.164), 404 (no published form or
                feature disabled), or any other non-2xx.
        """
        captured = self._capture_mutation(
            "CreateFeedbackRequest",
            "create_feedback_request",
            {
                "form_key": form_key,
                "subject_type": subject_type,
                "subject_id": subject_id,
                "ttl_hours": ttl_hours,
                "channel": channel,
                "to": to,
            },
            {
                "requestId": "dry-run",
                "url": "https://dry-run.invalid/f/dry-run",
                "expiresAt": "1970-01-01T00:00:00.000Z",
                "dryRun": True,
            },
        )
        if captured is not _NOT_CAPTURED:
            return captured
        body: dict[str, Any] = {
            "formKey": form_key,
            "subject": {"type": subject_type, "id": subject_id},
        }
        if ttl_hours is not None:
            body["ttlHours"] = ttl_hours
        if channel is not None:
            body["channel"] = channel
        if to is not None:
            body["to"] = to
        with self._client() as client:
            response = client.post("/api/v1/feedback-requests", json=body)
        _raise_for_status(response)
        return response.json()["data"]

    def get_feedback_request(self, request_id: str) -> dict[str, Any]:
        """Fetch the status of a minted feedback request (poll for the response).

        Returns ``{id, formKey, formVersion, subject, status, expiresAt,
        respondedAt, response, createdAt}``. ``status`` is ``PENDING`` until a
        response lands, then ``SUBMITTED`` (with ``response`` populated).

        Raises:
            PegasusApiError: On 404 (unknown id / feature disabled).
        """
        return self._get_json(f"/api/v1/feedback-requests/{request_id}")["data"]

    # -- customer portal --------------------------------------------------------
    # One link per order where the tenant's customer handles their move (signing
    # documents arrives next). The workflow ensures the link with the customer's
    # contact and DELIVERS THE URL ITSELF (send_sms, email, ...); the platform
    # only sends the one-time code, to the contact given here. See
    # apps/api/src/handlers/portal-links.ts.

    def ensure_portal_link(
        self,
        order_ref: str,
        *,
        name: str,
        email: str,
        phone: str | None = None,
        channel: str = "email",
    ) -> dict[str, Any]:
        """Ensure the customer-portal link for an order; returns it with its ``url``.

        Idempotent per ``order_ref`` (one link per order). Calling again with the
        same contact returns the same ``url``. A changed contact keeps the
        ``url`` but cancels codes already sent and ends open sessions, so only
        the new contact can get in. A revoked, locked (too many wrong codes) or
        expired link gets a NEW url (``reissued: True``). The platform does not
        send the url: deliver it yourself. When the customer opens it, a
        one-time code goes to ``email`` (or to ``phone`` by SMS when
        ``channel="sms"``, through the tenant's RingCentral connection).
        Requires the ``ManagePortalLink`` action.

        Args:
            order_ref: The order's reference, 1-64 of ``[A-Za-z0-9._-]``
                (usually the legacy order number).
            name: The customer's name, shown on the portal.
            email: Where the one-time code goes (``channel="email"``).
            phone: E.164 phone, e.g. ``"+14045551212"``. Required for ``channel="sms"``.
            channel: ``"email"`` (default) or ``"sms"``.

        Returns:
            ``{id, orderRef, url, status, channel, contact, expiresAt, revokedAt,
            createdAt, created, reissued}``.

        Raises:
            PegasusApiError: On 400 (bad body), 404 (portal not enabled), or any
                other non-2xx.
        """
        captured = self._capture_mutation(
            "ManagePortalLink",
            "ensure_portal_link",
            {
                "order_ref": order_ref,
                "name": name,
                "email": email,
                "phone": phone,
                "channel": channel,
            },
            {
                "orderRef": order_ref,
                "url": "https://dry-run.invalid/portal/dry-run",
                "status": "active",
                "created": False,
                "reissued": False,
                "dryRun": True,
            },
        )
        if captured is not _NOT_CAPTURED:
            return captured
        contact: dict[str, Any] = {"name": name, "email": email}
        if phone is not None:
            contact["phone"] = phone
        body = {"orderRef": order_ref, "contact": contact, "channel": channel}
        with self._client() as client:
            response = client.put("/api/v1/portal/links", json=body)
        _raise_for_status(response)
        return response.json()["data"]

    def get_portal_link(self, order_ref: str) -> dict[str, Any]:
        """Fetch an order's customer-portal link: status, contact, tasks, audit trail.

        ``url`` is always ``None`` here; :meth:`ensure_portal_link` returns it.
        ``status`` is ``active``, ``revoked``, ``locked`` (too many wrong codes)
        or ``expired``. ``audit`` lists the newest 200 events (``link.created``,
        ``otp.sent``, ``otp.verified``, ``contact.changed``, ...) with the
        customer's IP and user agent. Requires ``ReadPortalLink``.

        Raises:
            PegasusApiError: On 404 (no link for the order, or portal not enabled).
        """
        return self._get_json(f"/api/v1/portal/links/{order_ref}")["data"]

    def revoke_portal_link(self, order_ref: str) -> dict[str, Any]:
        """Revoke an order's customer-portal link; the url stops working at once.

        Open sessions end. Ensuring the order again issues a new url. Requires
        ``ManagePortalLink``.

        Raises:
            PegasusApiError: On 404 (no link for the order, or portal not enabled).
        """
        captured = self._capture_mutation(
            "ManagePortalLink",
            "revoke_portal_link",
            {"order_ref": order_ref},
            {"orderRef": order_ref, "status": "revoked", "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(f"/api/v1/portal/links/{order_ref}/revoke")
        _raise_for_status(response)
        return response.json()["data"]

    def document_kinds(self) -> dict[str, Any]:
        """List the platform document kinds a workflow can generate.

        Each kind has ``kind``, ``title``, ``description`` and ``generatable``.
        A kind listed with ``generatable: False`` also has
        ``unavailableReason``.
        ``fieldKinds`` lists the e-sign field kinds templates declare. Public:
        needs no particular action.

        Returns:
            ``{"data": [{kind, title, description, generatable, ...}], "fieldKinds": [...]}``.
        """
        return self._get_json("/api/v1/document-kinds")

    def document_kind(self, kind: str) -> dict[str, Any]:
        """A document kind's data contract: its JSON Schema and a sample payload.

        ``schema`` is the JSON Schema :meth:`generate_document` validates
        ``data`` against (``None`` while the kind isn't generatable). ``sample``
        is a payload that validates and renders: start from it. Public.

        Raises:
            PegasusApiError: On 404 (unknown kind).
        """
        return self._get_json(f"/api/v1/document-kinds/{kind}")["data"]

    def generate_document(
        self,
        kind: str,
        data: dict[str, Any],
        *,
        subject_ref: str | None = None,
        request_key: str | None = None,
    ) -> dict[str, Any]:
        """Render a platform document from your data and store it immutably.

        The data must match the kind's contract (:meth:`document_kind`). The PDF
        is rendered in a sandbox, hashed and stored; the stored bytes are the
        record and are never re-rendered. ``document.generated`` fires for each
        NEW document. Requires the ``GenerateDocument`` action.

        Pass ``request_key`` from an activity so a retry is safe: the same key
        with the same data returns the stored document (``created: False``);
        the same key with different data raises a 409
        (``REQUEST_KEY_CONFLICT``).

        Args:
            kind: A generatable kind, e.g. ``"rights-receipt"`` or ``"estimate"``.
            data: The contract JSON for that kind. Amounts are integer cents.
            subject_ref: What the document is about, usually the order
                reference: 1-64 of ``[A-Za-z0-9._-]``.
            request_key: Idempotency key, 1-128 of ``[A-Za-z0-9._:-]``, unique
                per tenant (e.g. ``f"{execution_id}:estimate"``).

        Returns:
            ``{id, kind, subjectRef, requestKey, pageCount, sizeBytes, pdfSha256,
            dataSha256, template: {source, sha256, typstVersion,
            rendererPackageVersion}, fields, createdBy, createdAt, created}``.
            ``fields`` are the e-sign fields with their page positions.

        Raises:
            PegasusApiError: 422 ``DATA_INVALID`` (``issues`` lists each bad
                field), ``KIND_NOT_AVAILABLE`` or ``RENDER_FAILED``
                (``diagnostics``); 409 ``REQUEST_KEY_CONFLICT``; 503
                ``RENDERER_UNAVAILABLE`` (retry); 404 when generation isn't
                enabled.
        """
        captured = self._capture_mutation(
            "GenerateDocument",
            "generate_document",
            {
                "kind": kind,
                "data": data,
                "subject_ref": subject_ref,
                "request_key": request_key,
            },
            {"id": "dry-run", "kind": kind, "created": False, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        body: dict[str, Any] = {"kind": kind, "data": data}
        if subject_ref is not None:
            body["subjectRef"] = subject_ref
        if request_key is not None:
            body["requestKey"] = request_key
        with self._client() as client:
            response = client.post("/api/v1/generated-documents", json=body)
        _raise_for_status(response)
        return response.json()["data"]

    def get_generated_document(self, document_id: str) -> dict[str, Any]:
        """Fetch a generated document's metadata and a short-lived download URL.

        ``url`` points at the exact stored PDF and expires after
        ``urlExpiresInSeconds`` (5 minutes). The stored bytes are checked
        against ``pdfSha256`` before the URL is issued. Requires
        ``ReadGeneratedDocument``.

        Raises:
            PegasusApiError: On 404 (no such document, or generation not enabled)
                or 500 ``INTEGRITY_FAILED``.
        """
        return self._get_json(f"/api/v1/generated-documents/{document_id}")["data"]

    def create_esign_task(
        self,
        order_ref: str,
        document_id: str,
        *,
        title: str | None = None,
        due_at: str | None = None,
    ) -> dict[str, Any]:
        """Ask the order's customer to sign a generated document in the portal.

        Puts the document (from :meth:`generate_document`) in front of the
        customer as an ``esign`` task on the order's portal link. Ensure the link
        first (:meth:`ensure_portal_link`) and deliver its url yourself: the
        platform sends nothing but the one-time code. In the portal the customer
        opens the document, accepts the e-records disclosure the first time,
        adopts a signature (typed or drawn) and signs their **pre-move** fields;
        carrier fields and in-person (origin/destination) fields stay unsigned.
        The signed copy, with a completion certificate, is stored under Object
        Lock and ``document.signed`` fires (route it to your Workflow instance
        with ``correlation_path="payload.orderRef"``).

        Idempotent per (order, document): asking again returns the same task
        (``created: False``). Requires ``ManagePortalLink``.

        A bill of lading must be signed at least 3 days before its
        ``bol.loadDate`` (49 CFR 375.505(h)): the task is refused with fewer
        days left, and the customer can't sign once the window closes.

        Check ``warnings`` in the result. ``SIGNER_NAME_MISMATCH`` (with
        ``documentName`` and ``contactName``) means the shipper name printed on
        the document isn't the link's contact, ignoring case, spacing and
        punctuation. The task is still created, and the signed copy's
        certificate will show both names; regenerate the document or update the
        link's contact if they should match.

        Args:
            order_ref: The order whose portal link gets the task.
            document_id: A generated document's ``id``. If it was generated with
                a ``subject_ref``, that must be this ``order_ref``.
            title: What the customer sees; defaults by document kind.
            due_at: ISO-8601 datetime with offset, shown to the customer.

        Returns:
            ``{id, kind: "esign", status, title, documentId, dueAt, createdAt,
            completedAt, orderRef, linkStatus, created, warnings}``;
            ``warnings`` is a list of ``{code, message, documentName,
            contactName}`` (empty when there is nothing to flag).

        Raises:
            PegasusApiError: 404 (no link for the order, no such document, or
                portal/generation not enabled); 409 ``SUBJECT_MISMATCH`` or
                ``BOL_TOO_LATE`` (with ``loadDate``, ``daysBeforeLoad``); 422
                ``NOTHING_TO_SIGN``, ``VALUATION_REQUIRED`` or
                ``LOAD_DATE_MISSING``.
        """
        captured = self._capture_mutation(
            "ManagePortalLink",
            "create_esign_task",
            {"order_ref": order_ref, "document_id": document_id, "title": title, "due_at": due_at},
            {
                "id": "dry-run",
                "kind": "esign",
                "status": "open",
                "documentId": document_id,
                "orderRef": order_ref,
                "created": False,
                "warnings": [],
                "dryRun": True,
            },
        )
        if captured is not _NOT_CAPTURED:
            return captured
        body: dict[str, Any] = {"documentId": document_id}
        if title is not None:
            body["title"] = title
        if due_at is not None:
            body["dueAt"] = due_at
        with self._client() as client:
            response = client.post(f"/api/v1/portal/links/{order_ref}/esign-tasks", json=body)
        _raise_for_status(response)
        return response.json()["data"]

    def get_signing_record(self, signing_record_id: str) -> dict[str, Any]:
        """Fetch a signed e-sign record and a short-lived URL to the signed copy.

        The id arrives in ``document.signed`` (``payload.signingRecordId``). The
        signed copy is the original with the customer's values stamped on and a
        completion certificate appended (signer, how they were verified, consent,
        audit trail). ``url`` expires after ``urlExpiresInSeconds`` (5 minutes)
        and is issued only after the stored bytes match ``signedSha256``. The
        copy is held under S3 Object Lock until ``retainUntil`` (3 years).
        ``signers`` says whose fields it completed, e.g. ``["shipper"]``: it is
        not fully executed unless every party is listed. Requires
        ``ReadSigningRecord``.

        Returns:
            ``{id, documentId, kind, taskId, orderRef, signers, signer: {name,
            verifiedChannel, verifiedTo}, adoption: {method, name}, values,
            consent: {version, textSha256, acceptedAt}, originalSha256,
            signedSha256, pageCount, sizeBytes, retainUntil, signedAt, url,
            urlExpiresInSeconds}``.

        Raises:
            PegasusApiError: On 404 (no such signed record, or not enabled) or
                500 ``INTEGRITY_FAILED``.
        """
        return self._get_json(f"/api/v1/signing-records/{signing_record_id}")["data"]

    def map_to_external(
        self, integration_id: str, data: Any, *, action: str | None = None
    ) -> dict[str, Any]:
        """Map entity data into a published integration's external JSON shape.

        A published integration's mapping projects Pegasus/entity data into the
        partner's payload shape (its "canonical" structural contract IS that
        external shape). This runs that mapping and returns the result, so an
        activity can build the body for the partner API. The same validation
        verdict the integration's ``/validate`` gate produces is returned too, so
        the caller can decide whether the payload is safe to send.

        For use inside workflow activities. No manifest action required (same open
        API-key surface as ``/validate``).

        To reconcile against an external system's last-known state, compose this
        with the projection cache in your own code: ``get_projection`` (the cached
        external state) → ``map_to_external`` (the new payload) → merge in Python →
        ``put_projection`` (write it back). No merge happens server-side.

        Args:
            integration_id: Integration slug, e.g. ``"demo_partner"``.
            data: The entity data to map (any JSON-serializable object; the
                mapping's source paths resolve against it).
            action: Optional action driving action-scoped rules
                (``"save"`` | ``"cancel"`` | ``"status-change"``); defaults to the
                integration's default action.

        Returns:
            ``{external, valid, issues, degraded}``. ``external`` is the mapped
            partner payload — always present unless the mapping itself errored
            (then ``null``). ``valid``/``issues`` report whether ``external``
            passed the integration's structural contract + rules; ``degraded`` is
            true when the gate failed open internally.

        Raises:
            PegasusApiError: On 404 (unknown integration) or any other non-2xx.
        """
        body: dict[str, Any] = {"data": data}
        if action is not None:
            body["action"] = action
        with self._client() as client:
            response = client.post(
                f"/api/v1/integrations/{integration_id}/map-to-external", json=body
            )
        _raise_for_status(response)
        return response.json()

    def map_from_external(self, integration_id: str, payload: Any) -> dict[str, Any]:
        """Normalize a partner's NATIVE payload into the canonical entity (inbound).

        The inbound mirror of :meth:`map_to_external`. A published integration's
        mapping runs *native → canonical*; this returns that normalized CANONICAL
        entity (the system-of-record shape), plus the same gate verdict. An ingest
        workflow — the consumer of an inbound webhook event — uses ``canonical`` as
        the entity to persist (e.g. to a projection) and ``valid`` to fail closed
        on a bad payload.

        Unlike ``map_to_external`` (which returns the partner-external body), this
        returns the CANONICAL entity — the value the outbound direction computes
        internally and discards.

        For use inside workflow activities. No manifest action required (same open
        API-key surface as ``/validate`` and ``map_to_external``).

        Args:
            integration_id: Integration slug, e.g. ``"sirva_ade_shipment"``.
            payload: The partner's native payload (any JSON-serializable object;
                the mapping's source paths resolve against it).

        Returns:
            ``{canonical, valid, issues, degraded}``. ``canonical`` is the mapped
            entity — ``null`` only when the payload can't be mapped/parsed at all,
            so an ingest can fail closed rather than persist an empty entity.
            ``valid``/``issues`` report whether it passed the integration's
            structural contract + rules; ``degraded`` is true when the gate failed
            open internally.

        Raises:
            PegasusApiError: On 404 (unknown integration / no floor — fails closed
                so an ingest never proceeds on a silently-empty entity) or any
                other non-2xx.
        """
        with self._client() as client:
            response = client.post(
                f"/api/v1/integrations/{integration_id}/map-from-external",
                json={"data": payload},
            )
        _raise_for_status(response)
        return response.json()

    def deliver_to_external(
        self,
        integration_id: str,
        body: Any,
        *,
        url_config: str = "SEND_URL",
        api_key_secret: str = "SEND_API_KEY",
        headers_config: str | None = None,
        headers: dict[str, str] | None = None,
        secret_headers: dict[str, str] | None = None,
        timeout_config: str = "REQUEST_TIMEOUT_MS",
        group: str = "global",
    ) -> dict[str, Any]:
        """POST a mapped external body to a partner endpoint, server-side.

        The mutating counterpart to :meth:`map_to_external`: build the partner
        body with ``map_to_external``, then deliver it here. The platform performs
        the outbound POST using the workflow's own delivery URL (config
        ``url_config``) and API key (secret ``api_key_secret``), so the send flows
        through the platform — captured, not performed, under a dry run — instead
        of a raw ``httpx.post`` the runtime can neither see nor stop. Prefer this
        over calling the partner directly from an activity.

        **Deliberately one fixed request** (sdk-feedback 0037). It is a single
        JSON ``POST`` to the whole URL in config ``url_config``, always
        authenticated with ``Authorization: Bearer <api_key_secret>`` — there is
        no per-request ``path`` argument, and the bearer is not optional (a
        missing ``api_key_secret`` returns ``404``, it does not send unauthed).
        That is the trade for how little it takes to configure: two entries and
        one line of workflow code.

        Reach for :meth:`call_external` instead when you need any of:

        - **a per-request path** — a resource id or sub-route in the URL, rather
          than every send going to one endpoint;
        - **a non-bearer credential** — a named header (``AUTH_MODE=apikey``,
          e.g. an Azure APIM ``Ocp-Apim-Subscription-Key``), OAuth2 client
          credentials, or no credential at all (``AUTH_MODE=none``);
        - **more than one credential header** — a subscription key plus a client
          id, say, which is ``secret_headers`` on a call whose own auth mode you
          control.

        ``call_external(integration_id, method="POST", path=..., body=...)`` is
        the same server-side, dry-run-capturable boundary with those knobs
        exposed — the guarantees are identical, so nothing is lost by switching.
        It is **not** a drop-in swap of the call alone, though: declare
        ``required_actions = ["CallExternal"]`` instead, and the endpoint comes
        from config ``BASE_URL`` + ``path`` with the credential chosen by config
        ``AUTH_MODE``, rather than from ``SEND_URL`` + ``SEND_API_KEY``.

        Use this method for the common case — one partner endpoint, one bearer —
        and ``call_external`` for anything beyond it.

        Requires the workflow's manifest to declare
        ``required_actions = ["DeliverToExternal"]``.

        Args:
            integration_id: Integration slug the delivery is for, e.g.
                ``"demo_partner"``. Validated against the registry (404 if
                unknown) and recorded; the endpoint/credentials come from config.
            body: The mapped external payload to POST (typically a
                ``map_to_external`` result's ``external``).
            url_config: Config key holding the delivery URL (default ``SEND_URL``).
            api_key_secret: Secret key holding the bearer API key (default
                ``SEND_API_KEY``).
            headers_config: Optional config key holding extra headers as a JSON
                object string (e.g. ``SEND_HEADERS``). **Non-secret only** — a
                config value is stored in plaintext. Use ``secret_headers`` for
                anything that is a credential.
            headers: Extra request headers with literal, **non-secret** values
                (e.g. ``{"On-Behalf-Of": "jdoe"}``).
            secret_headers: Extra request headers whose values are **secret key
                names**, resolved server-side from the encrypted store — e.g.
                ``{"Ocp-Apim-Subscription-Key": "ATLAS_SUB_KEY"}``. The credential
                never appears in workflow code.
            timeout_config: Config key holding the per-request timeout in ms
                (default ``REQUEST_TIMEOUT_MS``; 30s default, clamped to
                [1000, 60000]).
            group: The config/secret group the entries live in (default
                ``"global"``).

        Returns:
            ``{delivered, status, response, headers, dryRun}``. On a real run
            ``delivered`` reflects the partner's 2xx-ness, ``status``/``response``
            carry the partner reply, and ``headers`` is every response header
            (lowercase keys, ``set-cookie`` removed). On a dry run:
            ``{delivered: False, dryRun: True}`` and nothing is sent.

        Raises:
            PegasusApiError: On 403 (manifest lacks ``DeliverToExternal``), 404
                (unknown integration, or the URL config / API-key secret / a
                ``secret_headers`` secret is not set), 400 (disallowed delivery
                URL, or a reserved/malformed custom header), 502 (delivery
                failed), 504 (partner did not respond in time), or any other
                non-2xx.

        Note:
            ``Authorization``, ``Host``, ``Content-Length`` and ``Content-Type``
            are set by the platform and cannot be overridden through either
            header map — a 400 is returned if you try.
        """
        payload: dict[str, Any] = {
            "external": body,
            "urlConfig": url_config,
            "apiKeySecret": api_key_secret,
            "timeoutConfig": timeout_config,
            "group": group,
        }
        if headers_config is not None:
            payload["headersConfig"] = headers_config
        if headers:
            payload["headers"] = headers
        if secret_headers:
            payload["secretHeaders"] = secret_headers
        captured = self._capture_mutation(
            "DeliverToExternal",
            "deliver_to_external",
            {"integration_id": integration_id, "external": body},
            {"delivered": False, "status": None, "response": None, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(
                f"/api/v1/integrations/{integration_id}/deliver-to-external", json=payload
            )
        _raise_for_status(response)
        return response.json()["data"]

    def call_external(
        self,
        integration_id: str,
        *,
        method: str,
        path: str,
        query: dict[str, Any] | None = None,
        body: Any = None,
        mutating: bool | None = None,
        response_to_blob: bool = False,
        headers: dict[str, str] | None = None,
        secret_headers: dict[str, str] | None = None,
        timeout_config: str = "REQUEST_TIMEOUT_MS",
        max_retries_config: str = "MAX_RETRIES",
        group: str = "global",
    ) -> dict[str, Any]:
        """Call a partner API server-side with the integration's configured auth.

        The read/arbitrary-method counterpart to :meth:`deliver_to_external`
        (which is one fixed JSON ``POST``). You name a ``method`` + ``path`` (+
        ``query``/``body``) and the platform performs the call against the
        integration's ``BASE_URL``, authenticating per its ``AUTH_MODE`` — for
        ``oauth2_client_credentials`` it mints an OAuth2 token server-side and
        re-mints once on a partner ``401``, so ``client_id``/``client_secret``
        never appear in workflow code. Config + credentials live in the tenant's
        workflow config/secret store (``BASE_URL``/``AUTH_MODE``/``TOKEN_URL``
        configs, ``CLIENT_ID``/``CLIENT_SECRET`` or ``API_KEY`` secrets), read by
        name + ``group``.

        **AUTH_MODE values:**

        - ``oauth2_client_credentials`` (default) — mint + cache a token.
        - ``bearer`` — send secret ``API_KEY`` as ``Authorization: Bearer …``.
        - ``apikey`` — send secret ``API_KEY`` as the header named by config
          ``API_KEY_HEADER``, defaulting to ``Ocp-Apim-Subscription-Key``. This is
          the Azure API Management convention, and the mode to use for a partner
          whose whole catalog is subscription-key authenticated.
        - ``none`` — no credential.

        **Azure APIM partners.** An APIM gateway needs a named-header credential
        (``apikey`` mode) and frequently a second per-request identity header. For
        example, against Atlas World Group::

            client.call_external(
                "atlas_estimating",
                method="GET",
                path="/Estimating/Order/12345",
                headers={"On-Behalf-Of": "jdoe"},
            )

        with tenant config ``AUTH_MODE=apikey`` and secret ``API_KEY`` holding the
        subscription key. Put credentials in ``secret_headers``, never ``headers``.

        **Timeout + throttling.** Each attempt is bounded by config
        ``REQUEST_TIMEOUT_MS`` (default 30s, clamped to [1000, 60000]); exceeding
        it raises a ``504``. A ``429``/``503`` is retried up to config
        ``MAX_RETRIES`` times (default 2, clamped to [0, 5]), honoring the
        partner's ``Retry-After`` header capped at 10s, else exponential backoff.
        **Only idempotent requests are retried** — ``GET``/``HEAD``/``OPTIONS``, or
        any call with ``mutating=False``. A ``POST`` is never auto-retried, because
        a repeat could double-write at the partner. The returned ``attempts``
        tells you how many HTTP requests were actually made.

        **Token caching is best-effort, not a guarantee** (sdk-feedback 0027).
        A minted token is reused until 60s before its ``expires_in``, but the
        platform runs on horizontally-scaled infrastructure: consecutive calls may
        be served by different instances, and an instance that has not minted yet
        mints its own. Do **not** size a rate-limited partner credential on the
        assumption of one mint per token lifetime — assume up to one mint per call
        and treat anything better as a bonus. A partner ``401`` always discards the
        token before retrying, so a token the partner has killed early is never
        presented twice by the same call.

        Requires the workflow's manifest to declare
        ``required_actions = ["CallExternal"]``.

        **Dry-run split (sdk-feedback/0015):** a ``GET`` (or any method with
        ``mutating=False``) is a *read* — it runs **live** under
        ``run --dry-run`` and returns real data. A ``POST``/``PUT``/… (or
        ``mutating=True``) is a *mutation* — it is **captured, not performed**
        under a dry run. Pass ``mutating`` to override the method-based default
        when a partner overloads a verb (e.g. a ``POST`` that only reads).

        Args:
            integration_id: Integration slug the call is for (e.g.
                ``"sirva_ade_shipment"``). Validated against the registry (404 if
                unknown); the endpoint/credentials come from config.
            method: HTTP method — ``GET``/``POST``/``PUT``/``PATCH``/``DELETE``.
            path: Path appended to ``BASE_URL`` (e.g. ``/OM/m1/GetShipmentDetail``).
            query: Optional query params (values are stringified).
            body: Optional JSON request body (mutations).
            mutating: Force read (``False``) / mutation (``True``) classification.
            response_to_blob: Land the partner response body into a **blob** and
                return ``{blobId, ...}`` instead of the body inline — for binary
                payloads (e.g. an ADE ``GetImage``) that shouldn't sit in workflow
                memory. Small-file cut (bytes still round-trip the API Lambda);
                pairs with ``FileData: {"$blob": blob_id}`` in a request ``body``,
                which the platform resolves to the blob's bytes server-side.
            headers: Extra request headers with literal, **non-secret** values
                (e.g. ``{"On-Behalf-Of": "jdoe"}``). These come from workflow
                code, so never put a credential here.
            secret_headers: Extra request headers whose values are **secret key
                names**, resolved server-side from the tenant's encrypted store —
                e.g. ``{"X-Partner-Token": "PARTNER_TOKEN"}``. This is how a
                credential reaches the wire without entering workflow code.
            timeout_config: Config key holding the per-attempt timeout in ms
                (default ``REQUEST_TIMEOUT_MS``).
            max_retries_config: Config key holding the retry budget (default
                ``MAX_RETRIES``).
            group: Config/secret group the entries live in (default ``"global"``).

        Returns:
            ``{status, ok, response, headers, attempts, dryRun}`` — or, with
            ``response_to_blob=True``, ``{status, ok, blobId, size, headers,
            attempts, dryRun}``. ``response`` is the parsed JSON body, or the raw
            text for a non-JSON (e.g. XML) partner reply. ``headers`` is **every**
            partner response header, lowercase-keyed, with ``set-cookie`` removed
            — so ``retry-after``, ``etag`` and vendor diagnostics like
            ``x-ms-request-id`` are all readable. On a captured mutation under
            dry-run: ``{status: None, response: None, ok: False, dryRun: True}``.

        Raises:
            PegasusApiError: On 403 (manifest lacks ``CallExternal``), 404 (unknown
                integration, or an unset ``BASE_URL``/``TOKEN_URL``/credential/
                ``secret_headers`` secret), 400 (disallowed resolved URL,
                unsupported ``AUTH_MODE``, or a reserved/malformed custom header),
                502 (token mint or outbound call failed), 504 (partner did not
                respond within the timeout), or any other non-2xx.

        Note:
            ``Authorization``, ``Host``, ``Content-Length`` and ``Content-Type``
            are owned by the platform and cannot be set through either header map
            — allowing that would let a workflow bypass ``AUTH_MODE``. Header
            names must be RFC 7230 tokens and values may not contain CR/LF.
        """
        method_upper = method.upper()
        is_mutation = (
            mutating if mutating is not None else method_upper not in ("GET", "HEAD", "OPTIONS")
        )
        payload: dict[str, Any] = {
            "method": method_upper,
            "path": path,
            "group": group,
            "timeoutConfig": timeout_config,
            "maxRetriesConfig": max_retries_config,
        }
        if query is not None:
            payload["query"] = query
        if body is not None:
            payload["body"] = body
        if mutating is not None:
            payload["mutating"] = mutating
        if response_to_blob:
            payload["responseToBlob"] = True
        if headers:
            payload["headers"] = headers
        if secret_headers:
            payload["secretHeaders"] = secret_headers

        if is_mutation:
            captured = self._capture_mutation(
                "CallExternal",
                "call_external",
                {"integration_id": integration_id, "method": method_upper, "path": path},
                {"status": None, "response": None, "ok": False, "dryRun": True},
            )
            if captured is not _NOT_CAPTURED:
                return captured

        with self._client() as client:
            response = client.post(
                f"/api/v1/integrations/{integration_id}/call-external", json=payload
            )
        _raise_for_status(response)
        return response.json()["data"]

    def fetch_external(
        self,
        integration_id: str,
        operation: str,
        *,
        params: dict[str, Any] | None = None,
        group: str = "global",
        max_age: int | None = None,
        refresh: bool = False,
    ) -> dict[str, Any]:
        """Run a PUBLISHED ``fetch`` descriptor — pull a source from config alone.

        The declarative counterpart to :meth:`call_external`. There you name the
        ``method`` and ``path`` yourself, which means partner transport knowledge
        lives in workflow code and a NEW SOURCE NEEDS A NEW WORKFLOW even when
        its mapping and rules are pure config. Here the transport comes from the
        integration's published ``fetch`` block, so one generic workflow serves
        every source that publishes the same capability.

        **You cannot name a path, method, header or credential.** Those are in
        the descriptor, which the publish gate already checked. You supply only
        ``params`` for its ``{{param}}`` placeholders; ``{{config:KEY}}`` values
        come from the tenant's CONFIG store (only the keys the descriptor
        actually references).

        ``operation`` is a **capability name**, not a free-form string — it must
        be one the floor declares. Read the legal names from the floor itself::

            client.get_floor("financial_settlement")["capabilities"]  # ["settlements"]

        Authoring the descriptor is a separate step: see
        :meth:`get_fetch_schema` for its shape and ``fetch.json`` in the
        integration-config working directory.

        Example — pull a settlement period from whichever source the tenant uses::

            result = client.fetch_external(
                "atlas_settlement", "settlements",
                params={"settlementDate": "2026-11-06"},
            )
            for record in result["records"]:
                ...

        **Transport is identical to** :meth:`call_external` — the same
        ``AUTH_MODE`` handling, reserved-header rules, ``REQUEST_TIMEOUT_MS`` and
        ``429``/``503`` retry policy, because it is literally the same code path.
        One difference matters: **a fetch is always treated as a READ**, so a
        descriptor whose ``method`` is ``POST`` (some partners expose reads that
        way) still retries a ``429``, where ``call_external`` would not.

        Being side-effect-free, a fetch **runs LIVE under ``run --dry-run``** and
        returns real data, like a ``GET`` through ``call_external``. It is never
        captured. A rehearsal does populate the platform's fetch cache, which is
        harmless — the cached bytes are an idempotent read either way.

        The response body is decoded per the descriptor's ``decode`` (use
        ``jsonString`` for a partner that returns a JSON *string* containing
        JSON), records are extracted per ``recordsPath``, and pages are followed
        per ``page.style``.

        **FRESHNESS — the result may come from a cache, and the response always
        says so.** Fetches are served through a short-TTL read-through cache, so
        N callers asking the same question inside the window cost ONE partner
        call. Every response carries ``source`` (``"cached"`` or ``"fetched"``)
        and ``asOf`` — when the partner was actually called. Never infer
        freshness from when you made the call::

            result = client.fetch_external(
                "atlas_settlement", "settlements",
                params={"settlementDate": "2026-11-06"},
            )
            if result["source"] == "cached":
                log(f"serving data read at {result['asOf']}")

        How old is acceptable is YOUR decision, because only you know whether
        you are painting a dashboard or settling money. ``max_age`` (seconds)
        here beats the descriptor's own ``maxAgeSeconds``, which beats the 60s
        platform default. ``max_age=0`` or ``refresh=True`` forces a partner
        call; a forced call still refreshes the cache for everyone else.

        There is deliberately **no single-flight**: a fetch is an idempotent
        read, so two containers fetching at once is a wasted request rather than
        a wrong answer, and the TTL bounds how often that can happen. Worth
        knowing if you are about to fan out over many keys — the first call
        populates the cache and the rest hit it.

        Args:
            integration_id: The integration whose descriptor to run.
            operation: The capability name, e.g. ``"settlements"``.
            params: Values for the descriptor's ``{{param}}`` placeholders. A
                value substituted into the PATH may not contain ``/``, ``?`` or
                ``#`` — a descriptor constrains which endpoint is called, and
                allowing those would defeat that.
            group: Config/secret group the descriptor's ``BASE_URL``, credential
                and any ``{{config:KEY}}`` values live in.
            max_age: Oldest cached result you will accept, in seconds (0 to
                86400). ``0`` forces a partner call. Omit to accept the
                descriptor's ``maxAgeSeconds``, or the 60s default.
            refresh: Call the partner regardless of what is cached. Use it after
                rotating a ``BASE_URL`` — the cache key covers the descriptor
                and the config group but NOT the resolved base URL, so a rotation
                can otherwise serve the old host until the TTL lapses.

        Returns:
            ``{operation, records, recordCount, pages, attempts, status,
            truncated, source, asOf}``. ``records`` is the flattened list across
            pages. **Check ``truncated``**: ``True`` means the page cap
            (``page.maxPages``, default 20) was reached, so the record set is
            INCOMPLETE — treat it as a partial read, not an empty tail.

            Mind which fields describe WHICH thing. ``attempts`` and ``pages``
            describe THIS call and are **0 on a cache hit**, so summing
            ``attempts`` across calls still counts real partner requests.
            ``status``, ``truncated``, ``recordCount`` and ``records`` describe
            the DATA, and on a hit they come off the cached row — so a cached
            truncated read stays recognizably incomplete.

        Raises:
            PegasusApiError: On 400 (a ``{{param}}`` you did not supply — the
                call is NOT made, so a template never reaches the partner; a
                malformed stored descriptor; or a ``recordsPath`` that resolved
                to a non-array), 403 (manifest lacks ``CallExternal``), 404
                (unknown integration, no published ``fetch`` block, unknown
                operation, or an unset config/secret), 409 (the operation is no
                longer a capability the floor declares — republish the config),
                502 (partner error, or the call could not be completed), 504
                (partner did not respond within the timeout).

        Note:
            An empty result is a **200 with no records**, not an error: a period
            with nothing in it is a legitimate answer, and failing would make
            "nothing settled" indistinguishable from a broken descriptor.
        """
        payload: dict[str, Any] = {"params": params or {}, "group": group}
        # `refresh` only when asked and `max_age` only when given, so a caller
        # with no freshness opinion leaves the descriptor's own default in force.
        if max_age is not None:
            payload["maxAge"] = max_age
        if refresh:
            payload["refresh"] = True
        with self._client() as client:
            response = client.post(
                f"/api/v1/integrations/{integration_id}/fetch/{operation}", json=payload
            )
        _raise_for_status(response)
        return response.json()["data"]

    # -- blobs (opaque byte storage for document transfer) ------------------
    #
    # A workflow stages a file to upload or lands a file it fetched, without
    # holding the bytes in workflow memory — put/get stream runner<->S3 directly
    # via presigned URLs, so they are NOT bounded by the API Lambda's payload
    # limit. Requires ``required_actions = ["WriteBlob"]`` (put) / ``["ReadBlob"]``
    # (get). ``put_blob`` is a mutation (captured under dry-run); ``get_blob`` /
    # ``get_blob_url`` are reads (live).

    def put_blob(
        self, content_bytes: bytes, content_type: str = "application/octet-stream"
    ) -> dict[str, Any]:
        """Store bytes as a tenant-scoped blob; returns ``{blobId, size}``.

        Mints a blob id + presigned S3 PUT server-side, then uploads the bytes
        directly to S3 (never through the API), so files far larger than a JSON
        body are fine (up to the platform blob cap; over-cap raises 413). Use the
        returned ``blobId`` in a later ``call_external`` upload
        (``FileData: {"$blob": blobId}``). A **mutation** — captured, not
        performed, under ``run --dry-run``.
        """
        captured = self._capture_mutation(
            "WriteBlob",
            "put_blob",
            {"size": len(content_bytes), "content_type": content_type},
            {"blobId": None, "size": len(content_bytes), "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(
                "/api/v1/blobs/upload-url",
                json={"contentType": content_type, "sizeBytes": len(content_bytes)},
            )
        _raise_for_status(response)
        issued = response.json()["data"]
        with self._bare_client() as client:
            put = client.put(
                issued["uploadUrl"],
                content=content_bytes,
                headers={
                    "Content-Type": content_type,
                    "Content-Length": str(len(content_bytes)),
                },
            )
        if not put.is_success:
            raise PegasusApiError(
                status_code=put.status_code,
                code="S3_UPLOAD_FAILED",
                message=put.text or "S3 rejected the blob upload",
            )
        return {"blobId": issued["blobId"], "size": len(content_bytes)}

    def get_blob(self, blob_id: str) -> bytes:
        """Fetch a blob's bytes. Requires ``ReadBlob``. A read (runs live).

        Resolves a short-lived presigned GET server-side, then downloads the
        bytes directly from S3. Raises ``PegasusApiError`` (404) if the blob is
        unknown or its TTL has expired.
        """
        url = self.get_blob_url(blob_id)["downloadUrl"]
        with self._bare_client() as client:
            response = client.get(url)
        if not response.is_success:
            raise PegasusApiError(
                status_code=response.status_code,
                code="S3_DOWNLOAD_FAILED",
                message=response.text or "S3 rejected the blob download",
            )
        return response.content

    def get_blob_url(self, blob_id: str) -> dict[str, Any]:
        """Return a short-lived presigned GET URL for a blob (``{downloadUrl,
        expiresInSeconds, size}``). Requires ``ReadBlob``. A read (runs live)."""
        return self._get_json(f"/api/v1/blobs/{blob_id}/download-url")["data"]

    # -- pegII order + task reads (for use inside activities) ---------------
    #
    # Orders and their operational tasks live in the legacy pegII (MoveManager)
    # system, exposed to running workflows under ``/api/v1/pegii`` — a namespaced
    # legacy-bridge surface like the retired ``/onprem/longhaul`` cloud handlers.
    # (This is distinct from the M2M ``/api/v1/orders`` reporting view of cloud
    # moves.) A workflow started from an ``order.*`` domain event gets only a
    # pointer in the envelope payload — re-fetch authoritative state here.

    def list_orders(self, **params: Any) -> list[dict[str, Any]]:
        """**Deprecated** — use :meth:`search_orders`. Requires ``ReadOrder``.

        pegII has no snapshot collection to list, so this has always returned
        ``[]`` against a real tenant. It now emits a ``DeprecationWarning`` and
        will be removed in a later minor. The route still fails with 502/503
        when the pegII source is down, exactly like :meth:`get_order`.

        Returns:
            ``[]``.

        Raises:
            PegasusApiError: On 403 (manifest lacks ``ReadOrder``), 502/503 when
                the pegII source is unreachable or unconfigured, or any other
                non-2xx.
        """
        warnings.warn(
            "list_orders() is deprecated and always returns []; select orders with "
            "search_orders(date_field, date_from, date_to)",
            DeprecationWarning,
            stacklevel=2,
        )
        return self._get_json("/api/v1/pegii/orders", **params)["data"]

    def search_orders(
        self,
        date_field: str,
        date_from: str | _dt.date,
        date_to: str | _dt.date,
        *,
        status: str = "A",
        max_results: int = 5000,
    ) -> list[dict[str, Any]]:
        """Find pegII orders by a date range, read **live** from ``sales``. Requires ``ReadOrder``.

        The way a scheduled workflow selects the day's orders. It reads the
        site's ``sales`` table directly, **not** the serialized snapshot
        :meth:`get_order` returns: DB triggers and direct ``UPDATE sales`` paths
        (a delivery actual entered by a trigger, a longhaul trip save) never
        reach the snapshot, so eligibility decided from it can be stale. Re-run
        the search for a pre-send re-check rather than reading the snapshot.

        Args:
            date_field: Which ``sales`` date column to range over. The desktop
                KeyDate meaning does not follow the column name:

                * ``"pack_date"`` / ``"load_date"`` / ``"del_date"`` — the
                  **Planned** pack / load / delivery date.
                * ``"plan_pack"`` / ``"plan_load"`` / ``"plan_del"`` — their
                  **Latest**.
                * ``"del_actual"`` — the actual delivery date.
                * ``"sit_date"`` — the planned SIT **out** date.
                * ``"lng_dis_del_plan"`` — the long-distance **Planned** date
                  (the desktop's "ETA Date"; returned as ``longDistancePlanned``).

                ``del_date``, ``plan_del``, ``sit_date`` and
                ``lng_dis_del_plan`` need a site with ``pegii.orders.search.v2``.
            date_from: Inclusive start, a ``date`` or ``"YYYY-MM-DD"``.
            date_to: Inclusive end, at most 366 days after ``date_from``.
            status: One shipment-status letter (default ``"A"``, active), or
                ``"*"`` for every status.
            max_results: Safety cap. Pages are followed until the site reports
                the last one; more than this many matches raises ``ValueError``
                (narrow the range) rather than silently truncating.

        Returns:
            Every matching order, ordered by order number, each::

                {orderNumber, shipmentStatus,
                 pack, load, delivery,          # {planned, earliest, latest, actual}
                 longDistancePlanned,           # lng_dis_del_plan, the ETA date
                 sitIn, sitOut,                 # {planned, actual}
                 planSit, actSitOut,
                 coordinatorCode, coordinatorName,
                 nationalAccountCode, nationalAccountName,
                 reloCompanyCode, reloCompanyName,
                 moveType,                      # import_export
                 moveTypeLegacy,
                 shipperFirstName, shipperCellPhone,
                 texting,                       # the desktop's own verdict, below
                 shipperZip, shipperState, consigneeZip, consigneeState}

            Dates are ``"YYYY-MM-DD"`` or ``None``. ``longDistancePlanned`` is
            absent (not ``None``) from sites older than
            ``pegii.orders.search.v2`` — read it with ``.get``. ``texting`` is
            ``{status, orderAllows, accountBlocks, parentAccountBlocks}``, where
            ``status`` is ``"Allowed"``, ``"NotApprovedOnOrder"`` or
            ``"BlockedByAccount"`` (an account or parent-account block always
            wins). It is MoveManager's consent rule, not the platform's SMS
            opt-out list — check :meth:`get_sms_opt_out` too.

        Raises:
            ValueError: On an unknown ``date_field`` (before any request), or
                more than ``max_results`` matches.
            PegasusApiError: On 400 ``VALIDATION_ERROR`` (bad date, range over
                366 days, bad status); 403 (manifest lacks ``ReadOrder``); 503
                ``PEGII_CAPABILITY_MISSING`` when the site's pegII API predates
                ``pegii.orders.search.v1`` (or ``v2``, for the four newer
                ``date_field`` values); 502 when the site is unreachable; or
                any other non-2xx.
        """
        if date_field not in ORDER_SEARCH_DATE_FIELDS:
            raise ValueError(
                f"date_field must be one of {', '.join(ORDER_SEARCH_DATE_FIELDS)}; "
                f"got {date_field!r}"
            )
        params: dict[str, Any] = {
            "dateField": date_field,
            "from": _iso_day(date_from),
            "to": _iso_day(date_to),
            "status": status,
            "limit": 500,
        }
        orders: list[dict[str, Any]] = []
        while True:
            body = self._get_json("/api/v1/pegii/orders/search", **params)
            orders.extend(body["data"])
            if len(orders) > max_results:
                raise ValueError(
                    f"search_orders matched more than {max_results} orders; narrow the date "
                    "range or raise max_results"
                )
            next_cursor = (body.get("meta") or {}).get("nextCursor")
            if next_cursor is None:
                return orders
            params["cursor"] = next_cursor

    def get_order(self, order_id: str, *, shape: str | None = None) -> Any:
        """Fetch a single pegII order by id. Requires ``ReadOrder``.

        For use inside workflow activities — the way to re-fetch authoritative
        order state from an ``order.*`` event envelope's pointer payload.

        Args:
            order_id: The order id.
            shape: Pass ``"native"`` to get the RAW serialized pegII payload
                (``{Id, Survey, InvolvedParties, KeyMoveDates, …}``) — the shape a
                partner posts to the ingress — instead of the projected order row.
                Feed it to :meth:`map_from_external` to dry-run a published
                integration's mapping against a real order id, or use
                :meth:`dry_run_integration` to do both in one call. Omit (the
                default) for the projected row ``{id, orderNumber, status,
                customerName, scheduledDate, packingActualDate, createdAt,
                updatedAt}``.

        Returns:
            The projected order row (default), or the native payload object when
            ``shape="native"``.

        Raises:
            PegasusApiError: On 403 (manifest lacks ``ReadOrder``), 404 (no such
                order), or any other non-2xx.
        """
        params = {"shape": shape} if shape is not None else {}
        return self._get_json(f"/api/v1/pegii/orders/{order_id}", **params)["data"]

    def update_order(self, order_id: str, patch: dict[str, Any]) -> Any:
        """Write fields back onto a pegII order. Requires ``WriteOrder``. Billable.

        ``patch`` is a **native-shape fragment**, the same vocabulary
        ``get_order(order_id, shape="native")`` returns, so a workflow reads,
        decides and writes in one vocabulary. Only the fields present are written.
        Omitted fields are left unchanged, never blanked::

            client.update_order(
                "490317",
                {"Survey": {"SerivceStatus": "In Progress", "APIShipmentStatus": "Loaded"}},
            )

        **Writable paths.** The pegII site enforces this allowlist. Values must be
        strings, and are stored verbatim (no trimming, no case change):

        - ``Survey.SerivceStatus``: pegII's own spelling. The desktop's "API
          Service Status", up to 80 characters.
        - ``Survey.APIShipmentStatus``: the desktop's "API Shipment Status", up
          to 50 characters.

        Any other path rejects the **whole** patch with a 400 naming it, and
        nothing is written. That includes ``Survey.ShipmentStatus``, which does
        not exist (the error suggests ``Survey.APIShipmentStatus``), and
        top-level ``ShipmentStatus``, the order's open/closed flag. ``null``, a
        non-string and an over-length value are also 400s. ``""`` blanks a
        field.

        **Idempotent.** Re-sending the values already on the order succeeds,
        changes nothing and is not billed. The HTTP response's
        ``meta.applied`` is then ``false``.

        **Side effects on the order.**

        - The order and its stored native snapshot change together, so a
          following ``get_order(..., shape="native")`` shows the write.
        - The write is recorded in the order's change log, attributed to
          "PEGASUS GENERATED" where the site has that employee.
        - No order-saved event fires, so the write can't re-trigger the
          workflow that made it.

        **Some sites already write these fields.** Check before writing:

        - The site's own database may set the same two fields, e.g. NW's
          built-in Weichert integration updates them on delivery and on
          Weichert's replies.
        - Its next change overwrites yours, and its next partner message
          carries yours.
        - Don't write a field the site already owns unless the tenant has
          switched that integration over to the platform.

        Args:
            order_id: The pegII order number.
            patch: A non-empty native-shape fragment (a dict of dicts of strings).

        Returns:
            The order in **native** shape after the write, exactly as
            ``get_order(order_id, shape="native")`` would return it. Under
            ``--dry-run`` and ``pegasus_workflows.testing``, the call is captured
            and not sent. The result is then a copy of ``patch`` with
            ``"dryRun": True``, so the patched paths still read back.

        Raises:
            ValueError: ``patch`` is not a non-empty dict (raised before any
                request is made).
            PegasusApiError:
                - 400 ``VALIDATION_ERROR`` naming the path, or ``EMPTY_PATCH``.
                - 403 when the manifest lacks ``WriteOrder``.
                - 404 ``ORDER_NOT_FOUND``.
                - 404 ``ORDER_SNAPSHOT_MISSING``: the order was never saved by
                  a current MoveManager desktop. Save it once there, then
                  retry. Nothing was written.
                - 503 ``PEGII_CAPABILITY_MISSING``: the site's pegII API
                  predates the write.
                - 502/503 ``PEGII_SOURCE_*`` when the site is unreachable.
        """
        if not isinstance(patch, dict) or not patch:
            raise ValueError("patch must be a non-empty dict (a native-shape fragment)")
        captured = self._capture_mutation(
            "WriteOrder",
            "update_order",
            {"order_id": order_id, "patch": patch},
            {**patch, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.patch(f"/api/v1/pegii/orders/{order_id}", json=patch)
        _raise_for_status(response)
        return response.json()["data"]

    def add_order_memo(
        self,
        order_id: str,
        memo_type: int,
        subject: str,
        text: str,
        *,
        next_action: str | None = None,
        next_date: str | _dt.date | None = None,
        person_code: int | None = None,
        dedup_key: str | None = None,
    ) -> dict[str, Any]:
        """Add a memo to a pegII order. Requires ``WriteOrderMemo``. Billable.

        MoveManager shows it on the order's memo screen like a memo a user typed,
        and puts it on the "Memos I need to acknowledge" list of ``person_code``
        (default: the order's coordinator) from ``next_date`` (default: today).
        That is how a workflow hands a customer's reply to a person.

        Args:
            order_id: The order (pegII order number, digits).
            memo_type: The memo-type code, 1-7. **The label is the company's**:
                on NW, 4 is "Customer Service" and 5 "Claims"; on QMM, 4 is
                "General". Read this site's labels with :meth:`list_memo_types`.
            subject: The memo's "Re:", up to 150 characters, stored uppercased.
            text: The memo's "Notes:", up to 1000 characters; the desktop shows
                it in full. A site refuses text its memo trigger would treat as
                a rejection (it contains ``"rejected"``) with 400
                ``MEMO_TEXT_TRIGGERS_REJECTION``. Reword it or quote around it.
            next_action: The desktop's "Next Action", up to 100 characters.
            next_date: When it comes due for acknowledging (a ``date`` or
                ``"YYYY-MM-DD"``); defaults to the site's today.
            person_code: A MoveManager employee code to prompt; defaults to the
                order's coordinator.
            dedup_key: Makes it idempotent (up to 190 characters). The same key
                with the same request returns the original memo with
                ``alreadyExists: True``, not billed; with a different request,
                409 ``IDEMPOTENCY_KEY_REUSED``. Use one per logical memo, e.g.
                ``f"pulse-reply-{message_id}"``.

        Returns:
            ``{id, orderId, memoType, subject, text, nextAction, nextDate,
            callDate, callTime, whoCalled, shipper, personCode, acknowledged,
            createdBy, alreadyExists}``. ``id``/``orderId`` are strings;
            ``whoCalled`` is the calling service employee (e.g. "PEGASUS
            GENERATED").

        Raises:
            ValueError: ``memo_type`` outside 1-7 (before any request).
            PegasusApiError: On 400 (``VALIDATION_ERROR``,
                ``MEMO_TEXT_TRIGGERS_REJECTION``, ``UNKNOWN_PERSON``, …); 403
                (manifest lacks ``WriteOrderMemo``); 404 ``ORDER_NOT_FOUND``; 409
                ``IDEMPOTENCY_KEY_REUSED`` or ``IDEMPOTENT_MEMO_DELETED``; 503
                ``PEGII_CAPABILITY_MISSING`` (the site predates
                ``pegii.memos.v1``); or any other non-2xx. Under ``--dry-run`` and
                ``pegasus_workflows.testing`` the memo is captured, not sent.
        """
        if isinstance(memo_type, bool) or not isinstance(memo_type, int) or not 1 <= memo_type <= 7:
            raise ValueError(f"memo_type must be an int from 1 to 7; got {memo_type!r}")
        payload: dict[str, Any] = {"memoType": memo_type, "subject": subject, "text": text}
        due = _iso_day(next_date) if next_date is not None else None
        if next_action is not None:
            payload["nextAction"] = next_action
        if due is not None:
            payload["nextDate"] = due
        if person_code is not None:
            payload["personCode"] = person_code
        if dedup_key is not None:
            payload["dedupKey"] = dedup_key
        captured = self._capture_mutation(
            "WriteOrderMemo",
            "add_order_memo",
            {
                "order_id": order_id,
                "memo_type": memo_type,
                "subject": subject,
                "text": text,
                "next_action": next_action,
                "next_date": due,
                "person_code": person_code,
                "dedup_key": dedup_key,
            },
            {
                "id": "dry-run",
                "orderId": order_id,
                "memoType": memo_type,
                "subject": subject.upper(),
                "text": text,
                "nextAction": next_action,
                "nextDate": due,
                "personCode": person_code,
                "acknowledged": False,
                "alreadyExists": False,
                "dryRun": True,
            },
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(f"/api/v1/pegii/orders/{order_id}/memos", json=payload)
        _raise_for_status(response)
        return response.json()["data"]

    def list_driver_ratings(self) -> list[dict[str, Any]]:
        """Drivers on the Availability screen with their rating. Requires ``ReadDriverRating``.

        Returns:
            ``[{driverId, driverName, agentCode, rating}]``. ``driverId`` is the
            id :meth:`set_driver_ratings` takes; ``rating`` is 0-5 or ``None``.

        Raises:
            PegasusApiError: On 403; 422 ``MSSQL_NOT_CONFIGURED`` (no legacy
                database); 503 ``MSSQL_UNAVAILABLE``; or any other non-2xx.
        """
        return self._get_json("/api/v1/driver-ratings")["data"]

    def set_driver_ratings(self, ratings: Mapping[int, float | None]) -> dict[str, Any]:
        """Set the Availability screen's driver ratings. Requires ``WriteDriverRating``. Billable.

        Changes the rating only; the rest of a driver's planner-maintained row is
        left alone. Idempotent, so a failed call can be retried as is::

            client.set_driver_ratings({75: 4.75, 81: None})

        **Last writer wins.** A planner can edit the rating too, and a screen
        opened before this call sends its older rating back with its next edit.

        Args:
            ratings: ``driverId`` (see :meth:`list_driver_ratings`) to a rating,
                0-5 with at most 2 decimals; ``None`` clears it. 1 to 200 drivers
                per call.

        Returns:
            ``{updated, unchanged, unknownDriver, results: [{driverId, status}]}``.
            ``status`` is ``updated``, ``unchanged`` or ``unknown_driver`` (not an
            active driver; the others still apply). Check ``unknownDriver``: it
            is not an error. Under ``--dry-run`` and
            ``pegasus_workflows.testing`` the call is captured, not sent, and
            every driver reads back ``updated``.

        Raises:
            ValueError: Empty, or more than 200 drivers (before any request).
            PegasusApiError: On 400 ``VALIDATION_ERROR`` (nothing written); 403
                (manifest lacks ``WriteDriverRating``); 422
                ``MSSQL_NOT_CONFIGURED``; 503 ``MSSQL_UNAVAILABLE``; or any other
                non-2xx.
        """
        if not 1 <= len(ratings) <= 200:
            raise ValueError(f"ratings must hold 1 to 200 drivers; got {len(ratings)}")
        items = [{"driverId": driver, "rating": value} for driver, value in ratings.items()]
        captured = self._capture_mutation(
            "WriteDriverRating",
            "set_driver_ratings",
            {"ratings": dict(ratings)},
            {
                "updated": len(items),
                "unchanged": 0,
                "unknownDriver": 0,
                "results": [{"driverId": i["driverId"], "status": "updated"} for i in items],
                "dryRun": True,
            },
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.put("/api/v1/driver-ratings", json={"ratings": items})
        _raise_for_status(response)
        return response.json()["data"]

    def list_memo_types(self) -> dict[str, Any]:
        """This site's order-memo types and their labels. Requires ``ReadOrder``.

        The codes (1-7) are the same everywhere; the labels are what this
        company's MoveManager shows. Pick a ``memo_type`` for
        :meth:`add_order_memo` by label rather than hard-coding a number::

            types = client.list_memo_types()
            code = next(t["code"] for t in types["items"] if t["label"] == "Customer Service")

        Returns:
            ``{company, items: [{code, label}]}``. ``company`` (e.g. ``"NW"``) is
            ``None`` when the site can't tell; the labels are then generic.

        Raises:
            PegasusApiError: On 403, 503 ``PEGII_CAPABILITY_MISSING`` (the site
                predates ``pegii.memos.v1``), or any other non-2xx.
        """
        body = self._get_json("/api/v1/pegii/memo-types")
        return {"company": (body.get("meta") or {}).get("company"), "items": body["data"]}

    def dry_run_integration(self, integration_id: str, order_id: str) -> dict[str, Any]:
        """Dry-run a published integration against a REAL pegII order id.

        Fetches the order's native pegII payload (``get_order(order_id,
        shape="native")``) and normalizes it through the published integration's
        inbound mapping (:meth:`map_from_external`) — no hand-pasting the raw
        payload. This is the "does this real order pass the integration?" check.

        Requires ``ReadOrder`` (for the native fetch); the map step needs no
        manifest action (same open surface as ``/validate``).

        Args:
            integration_id: Integration slug, e.g. ``"demo_partner"``.
            order_id: The pegII order id to fetch and map.

        Returns:
            ``{canonical, valid, issues, degraded}`` — the same result
            :meth:`map_from_external` returns for the hand-pasted payload.
            ``canonical`` is the mapped entity (``null`` only when unmappable);
            ``valid``/``issues`` report the integration's structural + rule gate.

        Raises:
            PegasusApiError: On 403 (manifest lacks ``ReadOrder``), 404 (no such
                order, or unknown integration / no floor), or any other non-2xx.
        """
        native = self.get_order(order_id, shape="native")
        return self.map_from_external(integration_id, native)

    # Tasks are the unit of human work in the moving-ops flow. A workflow reads
    # them, puts a follow-up on someone's list, and closes them out. Reads are
    # gated by ``ReadTask``, ``create_task`` by ``CreateTask``, ``close_task`` by
    # ``CloseTask`` — declared in the workflow manifest ``required_actions``.
    #
    # Two stores, one API (0.68.0). Every task says which (``store``):
    #   * ``"legacy"`` — the order's task list in MoveManager (pegII). Ids are
    #     digits. Needs the site to advertise ``pegii.tasks.v1`` (else 503
    #     ``PEGII_CAPABILITY_MISSING``).
    #   * ``"cloud"`` — the platform's own task store. Ids are UUIDs.
    # A create's ``role`` (the owner) chooses the store, per tenant:
    # get_task_routing() says which store each role uses and what each supports.
    # No role, or a role with no routing entry, is legacy — exactly as before.

    def list_tasks(
        self,
        order_id: str | None = None,
        *,
        task_type: str | None = None,
        status: str | None = None,
        due_before: str | _dt.date | None = None,
        role: str | None = None,
        max_results: int = 1000,
        **params: Any,
    ) -> list[dict[str, Any]]:
        """List tasks: an order's, or one type across orders. Requires ``ReadTask``.

        Two modes:

        * ``order_id`` given — **every** task on that order, from **both**
          stores (MoveManager's own, the ones the cloud created there, then
          cloud-store tasks), in one response. ``task_type``/``status``/
          ``due_before`` filter it.
        * ``task_type`` only — tasks of that type across all orders, from
          **one** store: the one ``role`` routes to (no role: legacy, which
          returns only tasks the cloud created). This is the daily check's
          "open Pulse Follow-Ups due before today". Pages are followed until
          the last one.

        Args:
            order_id: The order (pegII order number, digits).
            task_type: The task type, e.g. ``"Pulse Follow-Up"``
                (case-insensitive). Required when ``order_id`` is not given.
            status: ``"open"`` or ``"closed"`` (omit for both).
            due_before: Only tasks due strictly before this day (a ``date`` or
                ``"YYYY-MM-DD"``). Tasks with no due date never match.
            role: Cross-order mode only: search the store this role's tasks
                use (see :meth:`get_task_routing`). Not allowed with ``order_id``,
                whose list already spans both stores.
            max_results: Safety cap for the cross-order mode. More matches raise
                ``ValueError`` rather than silently truncating.
            **params: Extra query params, passed through.

        Returns:
            Task rows::

                {id, orderId, taskType, title, description, priority, dueDate,
                 assigneeCode, status,          # "open" | "closed"
                 reason,                        # the close reason given through the API
                 createdByApi, active,
                 completedAt, completedBy, actualDate,
                 createdAt, closedAt,
                 store,                         # "legacy" | "cloud"
                 role,                          # the owner; None on legacy
                 assigneeUnresolved,            # None | "NO_DISPATCHER" | "DISPATCHER_NOT_LINKED"
                 outcome,                       # None while open | "done" | "cancelled" (0.71.0+)
                 blockedAt, blockReason,        # cloud: set while Blocked (0.71.0+)
                 definitionKey, definitionVersion,  # cloud: the definition it came from
                 appliesWhen, satisfiedWhen}    # cloud: its task predicates (0.75.0+)

            ``id``/``orderId`` are strings; a legacy id is digits, a cloud id a
            UUID. A MoveManager task reports its legacy code as ``taskType``
            (e.g. ``"PACK"``), its grid text as ``title``, and ``priority: None``.
            For a legacy task ``createdAt`` is set only when the cloud created
            it, ``closedAt`` (UTC) only for a close made through the API, and
            ``completedAt`` is the site-local time MoveManager stamps on any
            completion. ``assigneeCode`` on a cloud task is the employee it was
            assigned from (an ``operations`` task's dispatcher). A cloud task's
            ``appliesWhen`` / ``satisfiedWhen`` are the predicates the platform
            judges it by (a copy taken at create, see :meth:`get_task_facts`);
            a task the platform closed itself has reason ``"auto: satisfied"``
            (``outcome "done"``) or ``"auto: no longer applies"`` (``outcome
            "cancelled"``). An order with no tasks is ``[]``.

        Raises:
            ValueError: When neither ``order_id`` nor ``task_type`` is given, or
                ``role`` comes with ``order_id`` (before any request), or past
                ``max_results``.
            PegasusApiError: On 400 (``UNKNOWN_ROLE``, ``INVALID_CURSOR``, …),
                403 (manifest lacks ``ReadTask``), 404 ``ORDER_NOT_FOUND``, 503
                ``PEGII_CAPABILITY_MISSING``, or any other non-2xx.
        """
        if order_id is None and task_type is None:
            raise ValueError("list_tasks needs order_id, or task_type to search across orders")
        if order_id is not None and role is not None:
            raise ValueError(
                "list_tasks: role chooses the store for the cross-order search; "
                "an order's tasks already come from every store"
            )
        query: dict[str, Any] = dict(params)
        if role is not None:
            query["role"] = role
        if task_type is not None:
            query["taskType"] = task_type
        if status is not None:
            query["status"] = status
        if due_before is not None:
            query["dueBefore"] = _iso_day(due_before)
        if order_id is not None:
            query["orderId"] = order_id
            return self._get_json("/api/v1/pegii/tasks", **query)["data"]

        query.setdefault("limit", 500)
        tasks: list[dict[str, Any]] = []
        while True:
            body = self._get_json("/api/v1/pegii/tasks", **query)
            tasks.extend(body["data"])
            if len(tasks) > max_results:
                raise ValueError(
                    f"list_tasks matched more than {max_results} tasks; narrow the filters "
                    "or raise max_results"
                )
            next_cursor = (body.get("meta") or {}).get("nextCursor")
            if next_cursor is None:
                return tasks
            query["cursor"] = next_cursor

    def get_task(self, task_id: str | int) -> dict[str, Any]:
        """Fetch a single task by id. Requires ``ReadTask``.

        The id names its store: digits are a legacy (MoveManager) task, a UUID
        a cloud task.

        Returns:
            The task row, same shape as :meth:`list_tasks`.

        Raises:
            PegasusApiError: On 403 (manifest lacks ``ReadTask``), 404 (no such
                task), 503 ``PEGII_CAPABILITY_MISSING``, or any other non-2xx.
        """
        return self._get_json(f"/api/v1/pegii/tasks/{task_id}")["data"]

    def register_task_await(
        self, task_id: str | int, *, temporal_workflow_id: str
    ) -> dict[str, Any]:
        """Register that a durable Workflow run is waiting for a task to close (0.69.0+).

        The transport under :func:`pegasus_workflows.await_task` — call that from
        a Workflow instead. Only a durable Workflow's runtime token may call this
        (403 ``AWAIT_CALLER_NOT_WORKFLOW`` otherwise), for an open run of that
        Workflow named by its Temporal workflow id. Requires ``ReadTask``; not
        billable. Idempotent per (run, task). When the task closes, the platform
        signals the run ``pegasus.task_closed`` with the task.

        Returns:
            The task's current state (same shape as :meth:`get_task`) plus
            ``awaiting``: ``False`` when it is already closed (no wait needed).

        Raises:
            PegasusApiError: 403 ``AWAIT_CALLER_NOT_WORKFLOW``; 404
                ``EXECUTION_NOT_OPEN`` / ``TASK_NOT_FOUND``; 409
                ``LEGACY_STORE_NOT_CONFIGURED`` (a legacy id, but the tenant has
                no MoveManager site); 503 ``PEGII_CAPABILITY_MISSING`` (the site
                has no task API) or ``PEGII_SOURCE_UNAVAILABLE`` (the site is
                unreachable); or any other non-2xx.
        """
        with self._client() as client:
            response = client.post(
                f"/api/v1/pegii/tasks/{task_id}/await",
                json={"temporalWorkflowId": temporal_workflow_id},
            )
        _raise_for_status(response)
        return response.json()["data"]

    def get_task_routing(self) -> dict[str, Any]:
        """Which store each role's tasks use for this tenant. Requires ``ReadTask``.

        Ask before relying on a store's behaviour: routing is per tenant and
        changes when a role switches over to the cloud store, with no change
        to your workflow code.

        Returns:
            ::

                {defaultStore: "legacy",
                 rule,                    # how a create picks its store, in words
                 legacyConfigured,        # does the tenant have a MoveManager site at all
                 roles: [{role, store, configured}],   # every valid role
                 stores: {
                   legacy: {idFormat, dueDateRequired: True, acceptsAssigneeCode: True,
                            rejects, assignment},
                   cloud:  {idFormat: "uuid", dueDateRequired: False,
                            acceptsAssigneeCode: False, rejects: ["assigneeCode"],
                            assignment}}}

            ``roles`` lists ``operations`` (resolved per order to the move's
            dispatcher) and the platform's role groups (``coordinator``,
            ``driver``, …). ``assignment`` says, per store, how each role's
            assignee is chosen.

        Raises:
            PegasusApiError: On 403 (manifest lacks ``ReadTask``) or any other non-2xx.
        """
        return self._get_json("/api/v1/pegii/tasks/routing")["data"]

    def create_task(
        self,
        order_id: str,
        task_type: str | None = None,
        title: str | None = None,
        *,
        due_date: str | _dt.date | None = None,
        description: str | None = None,
        priority: str | None = None,
        assignee_code: int | None = None,
        role: str | None = None,
        dedup_key: str | None = None,
        definition: str | None = None,
        satisfied_when: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Put a task on an order. Requires ``CreateTask``. Billable on both stores.

        ``role`` (the owner) chooses the store, per tenant (see
        :meth:`get_task_routing`). With no role, or a role with no routing
        entry, it goes on the order's MoveManager task list, exactly as before:
        the coordinator sees it like a task they added themselves (a
        MoveManager user-defined task), can edit and complete it there, and
        MoveManager never re-dates it. The grid shows the title uppercased and
        cut to 50 characters; the full title is kept and returned. A role
        routed to ``"cloud"`` creates it in the platform's task store instead.

        ``role="operations"`` goes to the **move's dispatcher**: on legacy as
        the ``assignee_code`` (unless you pass one), on cloud to the
        dispatcher's linked Pegasus user. A cloud task whose dispatcher can't
        be found is still created, unassigned, with ``assigneeUnresolved``
        saying why.

        ``definition`` (0.71.0+, cloud only) names a task definition (see
        :meth:`list_task_definitions`): ``task_type``, ``title``, ``role``,
        ``description``, ``priority`` and ``due_date`` default from its latest
        live version (due = today, UTC, plus its ``dueInDays``), and the task
        keeps ``definitionKey`` / ``definitionVersion``. Anything you pass
        explicitly wins. ``create_task(order_id, definition="confirm-oa")`` is
        enough.

        **Predicates** (0.75.0+, cloud only). A definition's ``appliesWhen`` and
        ``satisfiedWhen``, or this call's ``satisfied_when`` (which wins over the
        definition's), are copied onto the task, and the platform re-evaluates
        them about every 15 minutes: ``satisfiedWhen`` true closes the task as
        done (reason ``"auto: satisfied"``); otherwise ``appliesWhen`` false
        cancels it (reason ``"auto: no longer applies"``). A Workflow waiting in
        :func:`pegasus_workflows.await_task` wakes with that ``outcome``. A
        definition whose ``appliesWhen`` is already false for the order refuses
        the create with 409 ``TASK_NOT_APPLICABLE`` (nothing created, not
        billed); when it can't be decided yet (e.g. the order can't be read) the
        task is created and the platform decides later. See
        :meth:`get_task_facts` for the predicate language.

        Args:
            order_id: The order (pegII order number, digits).
            task_type: On legacy, a type the site lets the cloud create —
                ``"Pulse Follow-Up"``, plus ``"Paperwork Submitted"`` (the
                driver app's) on a site advertising ``pegii.tasks.paperwork.v1``
                (anything else is a 400 ``UNKNOWN_TASK_TYPE``). Free text on cloud.
            title: Up to 200 characters.
            due_date: A ``date`` or ``"YYYY-MM-DD"`` (a ``datetime``'s time is
                dropped). **Required on legacy** — a task with no due date would
                never show up in a "due before" check; optional on cloud.
            description: Optional note, up to 1000 characters.
            priority: ``"low"``, ``"normal"`` (the default) or ``"high"``.
            assignee_code: A MoveManager employee code. Legacy only (defaults to
                the order's coordinator, or the dispatcher for ``operations``);
                on a cloud-routed role it is a 400 ``UNSUPPORTED_ON_CLOUD_STORE``.
            role: The owner, which chooses the store: ``"operations"`` (the
                move's dispatcher) or a role group such as ``"coordinator"``.
                :meth:`get_task_routing` lists the valid ones.
            dedup_key: Makes the create idempotent (up to 190 characters). The
                same key with the same request returns the original task with
                ``alreadyExists: True`` — not billed; the same key with a
                different request is a 409 ``IDEMPOTENCY_KEY_REUSED``. Use one
                per logical follow-up, e.g. ``f"pulse-{order_id}-{day}"``. With a
                ``definition``, "the same request" is what you sent, so a retry
                still matches after a new version of the definition (not after
                it is retired, or its role moves to legacy).
            definition: A task definition key (0.71.0+). Makes ``task_type`` and
                ``title`` optional. 404 ``TASK_DEFINITION_NOT_FOUND`` when it is
                unknown or retired; 400 ``UNSUPPORTED_ON_LEGACY_STORE`` when its
                role routes to legacy.
            satisfied_when: A task predicate (0.75.0+, cloud only), e.g.
                ``{"path": "documents.bol", "op": "eq", "value": True}``: the
                platform closes the task as done once it holds. Overrides the
                definition's ``satisfiedWhen``. Part of the request a
                ``dedup_key`` replay compares.

        Returns:
            The task row (see :meth:`list_tasks`, including ``store``, and the
            ``appliesWhen`` / ``satisfiedWhen`` it will be judged by) plus
            ``alreadyExists``.

        Raises:
            ValueError: On a ``priority`` outside the vocabulary, or no
                ``due_date`` and no ``role`` (a role-less task is legacy, which
                needs one) — before any request.
            PegasusApiError: On 400 (``VALIDATION_ERROR``, ``UNKNOWN_ROLE``,
                ``DUE_DATE_REQUIRED`` — the role routes to legacy,
                ``UNSUPPORTED_ON_CLOUD_STORE``, ``UNSUPPORTED_ON_LEGACY_STORE``,
                ``UNKNOWN_TASK_TYPE``, ``UNKNOWN_ASSIGNEE``, ``UNKNOWN_TASK_FACT``
                — a ``satisfied_when`` path outside :meth:`get_task_facts`, …;
                ``satisfied_when`` on a role that routes to legacy is
                ``UNSUPPORTED_ON_LEGACY_STORE``); 403 (manifest lacks
                ``CreateTask``); 404 ``ORDER_NOT_FOUND``; 409
                ``TASK_NOT_APPLICABLE`` (the definition's ``appliesWhen`` is
                false for this order — an expected answer: catch it and move
                on), ``IDEMPOTENCY_KEY_REUSED``, ``IDEMPOTENT_TASK_DELETED`` (the key's
                task was deleted in MoveManager) or ``ASSIGNEE_UNRESOLVED`` (a
                legacy ``operations`` task on an order with no dispatcher — pass
                ``assignee_code``); 503 ``PEGII_CAPABILITY_MISSING`` or
                ``DISPATCHER_UNAVAILABLE``; or any other non-2xx. Under
                ``--dry-run`` and ``pegasus_workflows.testing`` the create is
                captured, not sent.
        """
        if priority is not None and priority not in TASK_PRIORITIES:
            raise ValueError(
                f"priority must be one of {', '.join(TASK_PRIORITIES)}; got {priority!r}"
            )
        if definition is None and (task_type is None or title is None):
            raise ValueError("create_task needs task_type and title, or a definition")
        if satisfied_when is not None and not isinstance(satisfied_when, dict):
            raise ValueError("satisfied_when must be a predicate dict (see get_task_facts)")
        if definition is None and due_date is None and role is None:
            raise ValueError(
                "create_task needs due_date: a task with no role goes on the MoveManager "
                "(legacy) task list, which requires one"
            )
        due = _iso_day(due_date) if due_date is not None else None
        payload: dict[str, Any] = {"orderId": order_id}
        if task_type is not None:
            payload["taskType"] = task_type
        if title is not None:
            payload["title"] = title
        if definition is not None:
            payload["definition"] = definition
        if due is not None:
            payload["dueDate"] = due
        if role is not None:
            payload["role"] = role
        if description is not None:
            payload["description"] = description
        if priority is not None:
            payload["priority"] = priority
        if assignee_code is not None:
            payload["assigneeCode"] = assignee_code
        if dedup_key is not None:
            payload["dedupKey"] = dedup_key
        if satisfied_when is not None:
            payload["satisfiedWhen"] = satisfied_when
        captured = self._capture_mutation(
            "CreateTask",
            "create_task",
            {
                "order_id": order_id,
                "task_type": task_type,
                "title": title,
                "due_date": due,
                "description": description,
                "priority": priority,
                "assignee_code": assignee_code,
                "role": role,
                "dedup_key": dedup_key,
                "definition": definition,
                "satisfied_when": satisfied_when,
            },
            {
                "id": "dry-run",
                "orderId": order_id,
                "taskType": task_type if task_type is not None else definition,
                "title": title,
                "definitionKey": definition,
                "description": description,
                "priority": priority or "normal",
                "dueDate": due,
                "status": "open",
                "createdByApi": True,
                # Which store is decided server-side by the tenant's routing.
                "store": None,
                "role": role,
                # The definition's predicates are resolved server-side.
                "satisfiedWhen": satisfied_when,
                "alreadyExists": False,
                "dryRun": True,
            },
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post("/api/v1/pegii/tasks", json=payload)
        _raise_for_status(response)
        return response.json()["data"]

    def close_task(
        self,
        *,
        task_id: str | int | None = None,
        order_id: str | None = None,
        task_type: str | None = None,
        reason: str | None = None,
    ) -> dict[str, Any]:
        """Complete a task. Requires ``CloseTask``. Billable.

        Closes **any** task in either store — on legacy, one the cloud created
        or one a coordinator added, the way a coordinator completes it in
        MoveManager. Name it one of two ways:

        * ``task_id`` — the task's id (from :meth:`create_task` or
          :meth:`list_tasks`); its shape names the store. Preferred.
        * ``order_id`` + ``task_type`` — the order's one OPEN task of that type,
          looked for in **both** stores. Two or more open matches (in either
          or both) raise :class:`TaskAmbiguous` naming them and close nothing;
          none open but some already closed returns the newest (a cloud one
          first) with ``alreadyClosed: True``; none at all is a 404.

        **Idempotent**: closing a closed task is a success with
        ``alreadyClosed: True`` (not billed), so an activity can retry safely.

        Args:
            task_id: The task's id.
            order_id: The order, with ``task_type``.
            task_type: The type, e.g. ``"Pulse Follow-Up"`` (case-insensitive).
            reason: Optional, up to 1000 characters. Kept with the task; on
                legacy also appended to its note in MoveManager as
                ``Closed by Pegasus: …``.

        Returns:
            The task row (``status == "closed"``) plus ``alreadyClosed``.

        Raises:
            ValueError: Unless exactly one of ``task_id`` or
                (``order_id`` + ``task_type``) is given — before any request.
            TaskAmbiguous: 409 ``TASK_AMBIGUOUS``; ``candidate_ids`` lists the
                open tasks. Nothing was closed. Not billed.
            PegasusApiError: On 403 (manifest lacks ``CloseTask``), 404
                ``TASK_NOT_FOUND`` / ``ORDER_NOT_FOUND`` (nothing created, not
                billed), 503 ``PEGII_CAPABILITY_MISSING``, or any other non-2xx.
                Under ``--dry-run`` and ``pegasus_workflows.testing`` the close
                is captured, not sent, so a miss can't surface there.
        """
        by_id = task_id is not None
        by_type = order_id is not None or task_type is not None
        if by_id == by_type:
            raise ValueError("close_task takes exactly one of task_id, or order_id + task_type")
        if by_type and (order_id is None or task_type is None):
            raise ValueError("close_task needs both order_id and task_type")

        payload: dict[str, Any] = (
            {"taskId": str(task_id)} if by_id else {"orderId": order_id, "taskType": task_type}
        )
        if reason is not None:
            payload["reason"] = reason
        captured = self._capture_mutation(
            "CloseTask",
            "close_task",
            {"task_id": task_id, "order_id": order_id, "task_type": task_type, "reason": reason},
            {
                "id": str(task_id) if by_id else None,
                "orderId": order_id,
                "taskType": task_type,
                "status": "closed",
                "reason": reason,
                "alreadyClosed": False,
                "dryRun": True,
            },
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post("/api/v1/pegii/tasks/close", json=payload)
        _raise_for_task_ambiguous(response)
        _raise_for_status(response)
        return response.json()["data"]

    # -- Task queue 3c: blocking a cloud task, and task definitions ------------

    def block_task(self, task_id: str, reason: str) -> dict[str, Any]:
        """Mark a cloud task Blocked, with a reason (0.71.0+). Requires ``BlockTask``.

        Andon: the task stays ``status: "open"`` (it is still work to do) and
        carries ``blockedAt`` / ``blockReason``. The first block notifies the
        task's assignee, else its owning role (``operations``: the operations
        roles), in their Activity feed; a repeat keeps ``blockedAt``, takes the
        new reason and notifies nobody. Blocking does **not** wake a Workflow
        waiting on the task in :func:`pegasus_workflows.await_task`. Not billed.

        Args:
            task_id: A cloud task's id (a UUID). Legacy (MoveManager) tasks have
                no blocked state.
            reason: Why it can't proceed, 1-500 characters.

        Returns:
            The task (see :meth:`get_task`) plus ``alreadyBlocked`` and
            ``notified`` (how many people were told).

        Raises:
            ValueError: On an empty ``reason`` — before any request.
            PegasusApiError: 400 ``UNSUPPORTED_ON_LEGACY_STORE`` (a digits id);
                404 ``TASK_NOT_FOUND``; 409 ``TASK_CLOSED``; 403 (no
                ``BlockTask``). Under ``--dry-run`` and
                ``pegasus_workflows.testing`` it is captured, not sent.
        """
        if not reason or not reason.strip():
            raise ValueError("block_task needs a reason")
        captured = self._capture_mutation(
            "BlockTask",
            "block_task",
            {"task_id": str(task_id), "reason": reason},
            {
                "id": str(task_id),
                "status": "open",
                "blockReason": reason,
                "alreadyBlocked": False,
                "notified": 0,
                "dryRun": True,
            },
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(f"/api/v1/pegii/tasks/{task_id}/block", json={"reason": reason})
        _raise_for_status(response)
        return response.json()["data"]

    def unblock_task(self, task_id: str) -> dict[str, Any]:
        """Clear a cloud task's Blocked state (0.71.0+). Requires ``BlockTask``.

        Returns:
            The task plus ``wasBlocked`` (``False`` when it wasn't blocked).

        Raises:
            PegasusApiError: 400 ``UNSUPPORTED_ON_LEGACY_STORE``; 404
                ``TASK_NOT_FOUND``; 409 ``TASK_CLOSED``. Captured under dry-run.
        """
        captured = self._capture_mutation(
            "BlockTask",
            "unblock_task",
            {"task_id": str(task_id)},
            {"id": str(task_id), "status": "open", "wasBlocked": True, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(f"/api/v1/pegii/tasks/{task_id}/unblock")
        _raise_for_status(response)
        return response.json()["data"]

    def list_task_definitions(self, *, include_retired: bool = False) -> list[dict[str, Any]]:
        """The tenant's task definitions, latest version of each key (0.71.0+).

        Requires ``ReadTaskDefinition`` (a Workflow's runtime key has it). A task
        definition is a tenant's recurring task as data: ``create_task(order,
        definition=key)`` takes its title, owning role, description, priority
        and due date from it.

        Returns:
            ``[{key, version, title, owningRole, description, priority,
            dueInDays, appliesWhen, satisfiedWhen, retired, retiredAt,
            createdAt, createdByUserId}]``, sorted by key. The predicates are
            ``None`` when unset (0.75.0+). Retired keys only with ``include_retired=True``.
        """
        params = {"includeRetired": "true"} if include_retired else {}
        return self._get_json("/api/v1/pegii/task-definitions", **params)["data"]

    def get_task_definition(self, key: str, *, version: int | None = None) -> dict[str, Any]:
        """One task definition (0.71.0+). Requires ``ReadTaskDefinition``.

        Returns:
            The latest version plus ``versions: [{version, createdAt,
            createdByUserId}]`` (newest first); with ``version``, that version.

        Raises:
            PegasusApiError: 404 ``NOT_FOUND``.
        """
        params = {"version": str(version)} if version is not None else {}
        return self._get_json(f"/api/v1/pegii/task-definitions/{key}", **params)["data"]

    def put_task_definition(
        self,
        key: str,
        *,
        title: str,
        owning_role: str,
        description: str | None = None,
        priority: str | None = None,
        due_in_days: int | None = None,
        applies_when: dict[str, Any] | None = None,
        satisfied_when: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Write a new version of a task definition (0.71.0+).

        Requires ``ManageTaskDefinitions`` (``workflow_developer`` or
        ``tenant_admin``; a Workflow's runtime key does not have it). Versions are
        immutable: different content writes ``version + 1``; the same content as
        the latest live version writes nothing and returns it with
        ``created: False``. Open tasks keep the version they were created from.
        A put on a retired key revives it. Not billed.

        **A put replaces the whole definition.** A field you leave out is
        unset in the new version — including ``applies_when`` and
        ``satisfied_when``: re-send them on every put that should keep them
        (read the current one with :meth:`get_task_definition` first).

        Predicates (0.75.0+) use the language :meth:`get_task_facts` describes.
        Each task made from the definition keeps a copy, so editing them never
        changes open tasks. The platform re-evaluates an open cloud task about
        every 15 minutes: ``satisfied_when`` true closes it as done;
        otherwise ``applies_when`` false cancels it. At create time a false
        ``applies_when`` refuses the task (409 ``TASK_NOT_APPLICABLE``).
        Unknown facts (an order that can't be read, a date not set yet) never
        count as false: nothing happens until the answer is definite.

        Args:
            key: 1-64 lowercase letters, digits, ``-`` or ``_``, starting with a
                letter or digit. Also the ``taskType`` of the tasks it creates.
            title: Up to 200 characters.
            owning_role: ``"operations"`` or a role group, as in
                :meth:`get_task_routing`. A definition is for cloud tasks:
                creating from one whose role routes to legacy is a 400.
            description: Optional, up to 1000 characters.
            priority: ``"low"``, ``"normal"`` (default) or ``"high"``.
            due_in_days: The task is due this many days (0-365) after it is
                created; ``None`` = no due date.
            applies_when: A task predicate: when it becomes false the task is
                cancelled, e.g. ``{"path": "tasks.paperwork.status", "op": "eq",
                "value": "none"}``.
            satisfied_when: A task predicate: when it becomes true the task is
                done, e.g. ``{"path": "documents.bol", "op": "eq", "value": True}``.

        Returns:
            The definition plus ``created``.

        Raises:
            ValueError: On a ``priority`` outside the vocabulary, or a predicate
                that isn't a dict.
            PegasusApiError: 400 ``VALIDATION_ERROR`` (bad shape, wrong value type,
                too big) or ``UNKNOWN_TASK_FACT`` (a path outside
                :meth:`get_task_facts`); 403. Captured under dry-run.
        """
        if priority is not None and priority not in TASK_PRIORITIES:
            raise ValueError(
                f"priority must be one of {', '.join(TASK_PRIORITIES)}; got {priority!r}"
            )
        for name, predicate in (("applies_when", applies_when), ("satisfied_when", satisfied_when)):
            if predicate is not None and not isinstance(predicate, dict):
                raise ValueError(f"{name} must be a predicate dict (see get_task_facts)")
        payload: dict[str, Any] = {"title": title, "owningRole": owning_role}
        if description is not None:
            payload["description"] = description
        if priority is not None:
            payload["priority"] = priority
        if due_in_days is not None:
            payload["dueInDays"] = due_in_days
        if applies_when is not None:
            payload["appliesWhen"] = applies_when
        if satisfied_when is not None:
            payload["satisfiedWhen"] = satisfied_when
        captured = self._capture_mutation(
            "ManageTaskDefinitions",
            "put_task_definition",
            {"key": key, **payload},
            {"key": key, **payload, "version": None, "created": True, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.put(f"/api/v1/pegii/task-definitions/{key}", json=payload)
        _raise_for_status(response)
        return response.json()["data"]

    def get_task_facts(self) -> dict[str, Any]:
        """The task fact catalog: what a task predicate may read (0.75.0+). Public read.

        A **task predicate** is ``{"path", "op", "value"}``, or ``{"all": [...]}``
        / ``{"any": [...]}`` of predicates (depth <= 4, <= 20 rules). It is used
        by a definition's ``applies_when`` / ``satisfied_when``
        (:meth:`put_task_definition`) and by ``create_task(satisfied_when=)``.
        Every ``path`` must match a catalog ``pattern``, and the operators
        allowed depend on the fact's type.

        Evaluation is **three-valued**: a fact whose source is unavailable (no
        MoveManager site, a failed order read) or that has no value (no planned
        date yet) is *unknown*, and so is any rule over it — never false.
        ``all`` is unknown unless a child is false; ``any`` unless a child is
        true. The platform acts only on a definite answer.

        Returns:
            ``{facts: [{pattern, type, source, description, values?, example}],
            operators: {type: [op]}, limits: {maxDepth, maxRules, maxInValues},
            shape, semantics, evaluation}``, read live from the API
            (``GET /api/v1/task-facts``). ``source`` is ``"order"`` (read from
            MoveManager) or ``"cloud"`` (the platform's own records).
        """
        return self._get_json("/api/v1/task-facts")["data"]

    def retire_task_definition(self, key: str) -> dict[str, Any]:
        """Retire every version of a task definition (0.71.0+).

        Requires ``ManageTaskDefinitions``. A retired key can't create new tasks
        (``create_task(definition=...)`` is a 404 ``TASK_DEFINITION_NOT_FOUND``);
        its open tasks are unaffected. Idempotent: ``alreadyRetired: True`` on a
        repeat. A later :meth:`put_task_definition` revives it.

        Returns:
            ``{key, retired: True, alreadyRetired}``.

        Raises:
            PegasusApiError: 404 ``NOT_FOUND``. Captured under dry-run.
        """
        captured = self._capture_mutation(
            "ManageTaskDefinitions",
            "retire_task_definition",
            {"key": key},
            {"key": key, "retired": True, "alreadyRetired": False, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(f"/api/v1/pegii/task-definitions/{key}/retire")
        _raise_for_status(response)
        return response.json()["data"]

    # Salesmen are the sales users / employees pegII hangs off an order (the
    # booking agent, the account owner). A workflow that needs authoritative
    # salesman detail — name, branch, contact, active state — re-fetches it here
    # by the code carried on the order. Reads are gated by ``ReadSalesman``,
    # declared in the workflow manifest ``required_actions``.

    def list_salesmen(self, **params: Any) -> list[dict[str, Any]]:
        """List pegII salesmen visible to the caller. Requires ``ReadSalesman``.

        For use inside workflow activities. Pass through query params such as
        ``active`` (``"true"``/``"false"``) as keyword arguments.

        Reads every salesman in the tenant's default company, live from the
        site's pegII directory (all pages). Fields the directory doesn't carry
        (``avlCode``, ``title``, ``extension``, ``agencyCode``, ``roles``,
        ``startDate``) come back null — fetch one with ``get_salesman`` for
        the full record.

        Returns:
            A list of salesman rows (``{id, avlCode, firstName, lastName, name,
            title, email, extension, branch, agencyCode, roles, employeeType,
            active, startDate, dateTerminated}``).

        Raises:
            PegasusApiError: On 403 (manifest lacks ``ReadSalesman``); 503
                ``PEGII_CAPABILITY_MISSING`` when the site's pegII API build
                predates ``pegii.salesmen.list.v1``; 502 when the site is
                unreachable or rejects the platform's credential; or any other
                non-2xx.
        """
        return self._get_json("/api/v1/pegii/salesmen", **params)["data"]

    def get_salesman(self, salesman_id: str) -> dict[str, Any]:
        """Fetch a single pegII salesman by code. Requires ``ReadSalesman``.

        For use inside workflow activities — the way to re-fetch authoritative
        salesman detail from the salesman code carried on an order.

        Args:
            salesman_id: The salesman code (e.g. ``"213056"``).

        Returns:
            The salesman row.

        Raises:
            PegasusApiError: On 403 (manifest lacks ``ReadSalesman``), 404 (no
                such salesman), or any other non-2xx.
        """
        return self._get_json(f"/api/v1/pegii/salesmen/{salesman_id}")["data"]

    # -- integration-validator config (publish / pull / versions / rollback) --
    #
    # The DB-backed authoring surface for an integration's declarative mapping +
    # rules (apps/api/src/handlers/integration-validation/config.ts). A candidate
    # supplies only the editable surface — ``mapping`` + ``rules`` — plus a golden
    # ``corpus`` the server gates it against. Visibility is derived server-side
    # from the caller's tenant (GLOBAL for the platform tenant, TENANT otherwise);
    # the token must carry the ``PublishIntegrationConfig`` action to mutate.

    def validate_integration_config(
        self,
        integration_id: str,
        *,
        mapping: Any,
        rules: Any,
        corpus: Any,
        floor: str | None = None,
        display_name: str | None = None,
        external_shape: Any | None = None,
        external_mapping: Any | None = None,
        inbound: Any | None = None,
        fetch: Any | None = None,
        required_secrets: list[dict[str, Any]] | None = None,
        required_configs: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """Dry-run the publish gate for a candidate config. No write.

        Runs the deterministic gate (mapping/rule static checks + golden-corpus
        round-trip) server-side and returns the full report. Not flag-gated — a
        usable pre-check anywhere. Inspect ``report["ok"]``.

        Args:
            integration_id: The integration to gate against (e.g. ``"demo_partner"``).
            mapping: The mapping document (editable surface).
            rules: The rule set (editable surface).
            corpus: The golden corpus — a list of ``GateCorpusCase`` objects.
            floor: The type floor this overlay targets (sdk-feedback 0020).
                Required for a NEW partner id with no built-in; omit to inherit a
                built-in id's floor.
            display_name: Human-facing label decoupled from the id (0019).
            external_shape: The partner external output shape, a JSON Schema (0020).
                Omit for an identity external body (external == canonical).
            external_mapping: The canonical → external projection (0020). Omit for
                identity.
            inbound: The ingress ack/validation block (0021) — see the
                ``/api/v1/integrations/inbound-schema`` JSON Schema. Omit for a
                non-ingress integration.
            fetch: The declarative PULL block — capability name → operation; see
                :meth:`get_fetch_schema`. Gate-checked here, so a dry run tells
                you whether the operation names are capabilities the floor
                declares before you publish. Omit for a push-only integration.
            required_secrets: Secret keys this integration reads at runtime, each
                ``{"key", "group"?, "description"?}`` (group defaults to
                ``"global"``). Informational — surfaced in the tenant UI so the
                keys can be provisioned; does not gate the publish. Omit for none.
            required_configs: Config keys this integration reads, same shape as
                ``required_secrets``. Omit for none.

        Returns:
            The ``GateReport``: ``{ok, problems, corpus: {total, passed, failures}}``.

        Raises:
            PegasusApiError: On 404 (unknown integration/floor) or any other non-2xx.
        """
        with self._client() as client:
            response = client.post(
                f"/api/v1/integrations/{integration_id}/config/validate",
                json=_integration_config_body(
                    mapping,
                    rules,
                    corpus,
                    floor,
                    display_name,
                    external_shape,
                    external_mapping,
                    inbound,
                    required_secrets,
                    required_configs,
                    fetch=fetch,
                ),
            )
        _raise_for_status(response)
        return response.json()["data"]

    def publish_integration_config(
        self,
        integration_id: str,
        *,
        mapping: Any,
        rules: Any,
        corpus: Any,
        floor: str | None = None,
        display_name: str | None = None,
        external_shape: Any | None = None,
        external_mapping: Any | None = None,
        inbound: Any | None = None,
        fetch: Any | None = None,
        required_secrets: list[dict[str, Any]] | None = None,
        required_configs: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """Gate then publish a config, creating a new version.

        The server re-runs the gate and writes nothing if it fails (returns 422
        ``GATE_FAILED`` with the report). On success the live registry overlay is
        refreshed so the new config serves immediately.

        Args:
            integration_id: The integration to publish.
            mapping: The mapping document.
            rules: The rule set.
            corpus: The golden corpus the gate runs against.
            floor: The type floor this overlay targets (sdk-feedback 0020).
                Required for a NEW partner id with no built-in; omit to inherit a
                built-in id's floor.
            display_name: Human-facing label decoupled from the id (0019).
            external_shape: The partner external output shape, a JSON Schema (0020).
                Omit for an identity external body (external == canonical).
            external_mapping: The canonical → external projection (0020). Omit for
                identity.
            inbound: The ingress ack/validation block (0021) — { eventType,
                dedupKeyPath (str or list of paths, first present wins),
                validation (requiredPaths, nonEmptyArrayPaths, and oneOf variants
                for a multi-shape partner — 0.22.0+), ackTemplate }; see
                ``/api/v1/integrations/inbound-schema``. This is what makes an
                ingress return the partner's ack envelope (e.g. ADE ``Result{…}``)
                instead of the generic ``{"status":"accepted"}``. Omit for a
                non-ingress integration.
            fetch: The declarative PULL block — the counterpart to ``inbound``,
                which only ever described push. Maps a capability name to one
                operation ``{method, path, query?, body?, headers?,
                secretHeaders?, decode?, recordsPath?, page?}``; see
                :meth:`get_fetch_schema` for the bounded DSL and
                :meth:`get_floor` (``capabilities``) for the legal names. This is
                what lets a NEW source be pulled from config alone instead of
                needing its own workflow. Omit for a push-only integration.
            required_secrets: Secret keys this integration reads at runtime (e.g.
                the ``deliver_to_external`` API key + URL), each ``{"key",
                "group"?, "description"?}`` (group defaults to ``"global"``).
                Informational — surfaced in the tenant UI as a present/missing view
                so the keys can be provisioned; does not gate the publish or the
                runtime read. Omit for none.
            required_configs: Config keys this integration reads, same shape as
                ``required_secrets``. Omit for none.

        Returns:
            The created config row: ``{id, integrationId, version, visibility,
            status, mapping, rules, corpus, floor, displayName, externalShape,
            externalMapping, inbound, fetch, requiredSecrets, requiredConfigs,
            publishedBy, createdAt}``.

        Raises:
            PegasusApiError: On 403 (feature disabled), 404, 422 (gate failed —
                the ``report`` is in the error body), or any other non-2xx.
        """
        captured = self._capture_mutation(
            "PublishIntegrationConfig",
            "publish_integration_config",
            {"integration_id": integration_id},
            {"integrationId": integration_id, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(
                f"/api/v1/integrations/{integration_id}/config",
                json=_integration_config_body(
                    mapping,
                    rules,
                    corpus,
                    floor,
                    display_name,
                    external_shape,
                    external_mapping,
                    inbound,
                    required_secrets,
                    required_configs,
                    fetch=fetch,
                ),
            )
        _raise_for_status(response)
        return response.json()["data"]

    def get_integration_config(self, integration_id: str) -> dict[str, Any]:
        """Fetch the active config for the caller's scope (TENANT ∪ GLOBAL).

        The full projection — including the editable surface (mapping/rules/corpus)
        — so a pulled config can be edited and republished (round-trip).

        Raises:
            PegasusApiError: On 404 (no published config for this scope).
        """
        return self._get_json(f"/api/v1/integrations/{integration_id}/config")["data"]

    def list_integrations(self) -> list[dict[str, Any]]:
        """List the integration ids configured for the caller's tenant.

        Each entry is ``{id, name, description, published, version, visibility}`` —
        so an integration author can discover which ids exist (and whether each has
        a published config) without already knowing them. Requires
        ``ReadIntegrationConfig`` (the ``integration_publisher`` role).
        """
        return self._get_json("/api/v1/integrations/configs")["data"]

    def fork_integration_config(
        self,
        integration_id: str,
        *,
        force: bool = False,
    ) -> dict[str, Any]:
        """Fork the platform GLOBAL config for ``integration_id`` into the caller's scope.

        Copies the active GLOBAL config into a new TENANT-scoped config the caller
        owns (with fork provenance) — the integration-config analog of
        :meth:`fork_workflow`, so a tenant can customize a platform default. Requires
        ``PublishIntegrationConfig`` (the ``integration_publisher`` role).

        With ``force=True`` this is also the **re-sync** path. By default a fork is
        one-shot: a tenant that already owns an overlay gets ``409``, so an overlay
        forked from an old GLOBAL can never pick up upstream fixes except by
        hand-republishing a copy that then tracks nothing. ``force`` re-seeds the
        existing overlay from the **current** GLOBAL as a **new version** — the
        previous versions stay in :meth:`list_integration_config_versions` and remain
        reachable via :meth:`rollback_integration_config`, so a refresh that turns out
        wrong is reversible.

        Choosing between this and :meth:`delete_integration_config`:

        - ``fork(..., force=True)`` — you still want your own overlay, just rebased
          on the latest GLOBAL. History is preserved; you keep diverging from here.
        - ``delete_integration_config(...)`` — you want *no* overlay at all and to
          re-inherit GLOBAL live from now on. The lineage is destroyed.

        The publish gate re-runs against the current floor either way, so neither a
        fork nor a refresh can resurrect a GLOBAL config the contract has outgrown
        (``422``).

        Args:
            integration_id: The integration whose GLOBAL config to fork.
            force: Refresh an overlay this tenant already owns instead of failing
                with ``409``. Harmless when there is no overlay yet — it is then an
                ordinary fork.

        Returns:
            The created (or refreshed) TENANT config (full projection).

        Raises:
            PegasusApiError: 404 (no GLOBAL config to fork), 409 (the tenant already
                has its own config — retry with ``force=True``), 422 (the GLOBAL
                config no longer passes the gate), 400 (the caller is the platform
                tenant that already owns the GLOBAL config), or any other non-2xx.
        """
        captured = self._capture_mutation(
            "PublishIntegrationConfig",
            "fork_integration_config",
            {"integration_id": integration_id, "force": force},
            {"integrationId": integration_id, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(
                f"/api/v1/integrations/{integration_id}/config/fork",
                params={"force": "true"} if force else None,
            )
        _raise_for_status(response)
        return response.json()["data"]

    def delete_integration_config(
        self,
        integration_id: str,
        *,
        force: bool = False,
    ) -> dict[str, Any]:
        """Delete the caller's published config for ``integration_id``.

        The withdrawal path that publish/rollback never had (sdk-feedback 0030 +
        0031). ONE verb, scoped by *who* calls it — you can only ever remove the
        lineage your own tenant owns:

        - **platform tenant** → the **GLOBAL** config. Use this to retire a
          placeholder or renamed id (e.g. ``demo_partner`` after a rename to
          ``weichert``) so it stops being resolved, listed by
          :meth:`list_integrations`, and forkable by tenants.
        - **any other tenant** → your own **TENANT** overlay, after which
          :meth:`get_integration_config` returns the platform **GLOBAL** again —
          the supported way to drop a stale overlay and re-inherit upstream
          instead of hand-republishing a copy that never tracks GLOBAL.

        This is a **hard delete of the entire version lineage** — every version,
        not just the active one. It is irreversible:
        :meth:`list_integration_config_versions` returns nothing afterwards, so
        :meth:`rollback_integration_config` cannot bring it back. A later publish
        for the same scope starts again at ``v1``.

        An integration id that ALSO has a built-in definition in platform code
        keeps resolving to that code baseline after its GLOBAL config is deleted
        (a built-in is code, not configuration) — it stays in
        :meth:`list_integrations` with ``published: False``. An id that exists
        only as configuration (the usual case for a partner authored against a
        floor) disappears completely: ``get``/``map_from_external``/``fork`` all
        return 404.

        Requires ``PublishIntegrationConfig`` (the ``integration_publisher``
        role) and the platform's integration-config publish switch — the same
        gate as :meth:`publish_integration_config`.

        Args:
            integration_id: The integration whose config to delete.
            force: Delete a GLOBAL config even though other tenants still have
                their own overlay for the id. Without it, that case is refused
                with ``409 DEPENDENTS_EXIST`` so a platform cleanup cannot
                silently change what a tenant resolves. ``force`` never touches
                another tenant's rows — it only acknowledges that they exist.

        Returns:
            ``{"integrationId": ..., "visibility": "GLOBAL" | "TENANT",
            "deleted": <versions removed>}``.

        Raises:
            PegasusApiError: On 403 (feature disabled / missing permission), 404
                (the caller owns no config for this id), 409 (dependent tenant
                overlays — retry with ``force=True``), or any other non-2xx.
        """
        captured = self._capture_mutation(
            "PublishIntegrationConfig",
            "delete_integration_config",
            {"integration_id": integration_id, "force": force},
            {"integrationId": integration_id, "deleted": 0, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.delete(
                f"/api/v1/integrations/{integration_id}/config",
                params={"force": "true"} if force else None,
            )
        _raise_for_status(response)
        return response.json()["data"]

    def get_mapping_schema(self) -> dict[str, Any]:
        """The JSON Schema for the ``mapping.json`` DSL (public, live introspection).

        Fetch it to validate a mapping's shape before publishing, rather than
        relying on static docs. Backed by ``GET /api/v1/integrations/mapping-schema``.
        """
        return self._get_json("/api/v1/integrations/mapping-schema")

    def get_inbound_schema(self) -> dict[str, Any]:
        """The JSON Schema for the ingress ``inbound`` block (public, live introspection).

        Covers ``{eventType, dedupKeyPath, validation (requiredPaths,
        nonEmptyArrayPaths, oneOf), ackTemplate}`` — fetch it to validate an
        ``inbound.json`` before publishing. Backed by
        ``GET /api/v1/integrations/inbound-schema``.
        """
        return self._get_json("/api/v1/integrations/inbound-schema")

    def get_fetch_schema(self) -> dict[str, Any]:
        """The JSON Schema for the ``fetch`` declarative-pull block (public, live).

        The PULL counterpart to :meth:`get_inbound_schema`. A ``fetch`` block maps
        a capability name to one operation::

            {"settlements": {"method": "GET", "path": "/settlement/v1/settlement",
                             "query": {"settlementDate": "{{settlementDate}}"},
                             "decode": "jsonString", "page": {"style": "none"}}}

        Operation names must be capabilities the FLOOR declares — read them from
        :meth:`get_floor` (``capabilities``); this schema is floor-neutral and
        cannot tell you which names are legal.

        The DSL is deliberately bounded: ``{{param}}`` and ``{{config:KEY}}``
        substitution only (no arithmetic, conditionals or loops), a closed
        ``page.style`` (``none``/``pageNumber``/``cursor``), a closed ``decode``
        (``none``/``jsonString`` — use ``jsonString`` for a double-encoded body,
        i.e. a JSON string whose content is JSON), and one dot-path
        ``recordsPath``. Anything richer is a bespoke workflow.

        ``{{secret:…}}`` is REFUSED at publish: a credential must never reach a
        URL or query string, where it would land in the partner's access logs.
        Declare it in ``secretHeaders``, which resolves server-side.

        Backed by ``GET /api/v1/integrations/fetch-schema``.
        """
        return self._get_json("/api/v1/integrations/fetch-schema")

    def list_floors(self) -> list[dict[str, Any]]:
        """List the built-in integration floors — the per-type contracts a config builds on.

        A floor is partner-neutral and reused across partners of its type. Each entry
        is the same detail :meth:`get_floor` returns. Use this to discover which floor
        fits your data before authoring a config. Public read.
        """
        return self._get_json("/api/v1/integrations/floors")["data"]

    def get_floor(self, floor_id: str) -> dict[str, Any]:
        """A floor's machine-readable authoring contract (sdk-feedback 0024).

        Returns ``{floor, canonicalFields, requiredCanonicalFields, factCatalog,
        factDocs?, inputFieldRoots?, defaultAction, projection?}``:

        - ``canonicalFields`` — the ONLY legal mapping *targets* (a ``mapping.json``
          may only write these paths; array-element paths are marked ``[]``).
        - ``requiredCanonicalFields`` — the subset a mapping MUST produce. The key
          must be present, but a nullable one may map to ``null``. Every other
          canonical field may be left out of the mapping entirely. On
          ``shipment_status_update``, for example, the six
          ``shipments[].surveyed*`` cost components and ``estimatedTotalCost`` are
          optional, so a partner that sends one total maps only that
          (sdk-feedback 0043).
        - ``projection`` — ``{entityType, localEntityType?}``. ``localEntityType``
          is the local entity kind a cached projection may be correlated to via
          ``put_projection(..., local_entity_type=…, local_entity_id=…)``. When it
          is absent, a correlation comes back ``unsupported``. On
          ``shipment_status_update`` it is ``"order"`` (your pegII order number),
          so ``get_correlated_state`` reads the cache by your id
          (sdk-feedback 0045).
        - ``factCatalog`` — the ONLY legal rule *facts* (name → type). A rule's
          ``fact`` must be one of these; its ``field`` one of ``canonicalFields``.
        - ``factDocs`` — what each fact MEANS (name → one line), when the floor
          documents them. READ THIS before choosing between similarly-named facts:
          a name and type don't say what a count counts. Two count predicates
          AND-ed in one rule are evaluated *independently*, so where two values
          must belong to the same related record a floor publishes a paired fact
          (e.g. ``shipmentsWithLoadDeliveryActual`` vs AND-ing
          ``shipmentsWithLoadActual`` + ``shipmentsWithDeliveryActual``). Counts of
          related records use the "at least one" idiom — forbid with
          ``{"fact": ..., "op": "lte", "value": 0}`` (sdk-feedback 0035).
        - ``inputFieldRoots`` — the legal mapping *source* roots a ``$from`` may
          READ (present only when the floor declares them). A bare entry
          (``"Survey"``) opens a whole native root; a dotted entry
          (``"UnusedFields.survey_received"``) opens ONLY that curated sub-path,
          so a ``$from`` reading an un-listed sibling under an otherwise-closed
          root is rejected by the gate. Read these to know which native fields you
          may map from without hitting the gate blind (sdk-feedback 0028).
          Enforcement covers reads INSIDE ``$each`` too: an element-scope path is
          composed with the array's own ``$from`` and checked in order scope, so
          ``{"$from": ".", "$each": {...}}`` — the order IS the single element —
          has its sub-reads checked like any other. Lean on this: an unresolvable
          ``$from`` yields ``null`` rather than an error, so a typo'd source ships
          a partner body with a field quietly missing and the corpus catches it
          only when a rule happens to be load-bearing on that field. Element-scope
          reads went unchecked before 0.38.0 (sdk-feedback 0042) — re-``validate``
          a config authored against an older gate.

        Author ``mapping.json`` / ``rules.json`` against these so the publish gate
        accepts them — this is how an agent writes a valid config without platform
        source. Raises ``PegasusApiError`` (404) on an unknown floor.
        """
        return self._get_json(f"/api/v1/integrations/floors/{floor_id}")["data"]

    def list_integration_config_versions(self, integration_id: str) -> list[dict[str, Any]]:
        """List the config version history for the caller's scope, newest first.

        Returns:
            A list of compact summaries (no mapping/rules/corpus blobs):
            ``{id, integrationId, version, visibility, status, publishedBy, createdAt}``.
        """
        return self._get_json(f"/api/v1/integrations/{integration_id}/config/versions")["data"]

    def rollback_integration_config(
        self,
        integration_id: str,
        version: int,
    ) -> dict[str, Any]:
        """Re-publish a prior version as a new version.

        The server re-runs the gate against the rolled-back config: one that
        passed when first published may no longer pass if the canonical contract
        has since changed in code, in which case it returns 422. Flag-gated.

        Args:
            integration_id: The integration to roll back.
            version: The existing version number to re-publish.

        Returns:
            The newly-created config row (a fresh version number).

        Raises:
            PegasusApiError: On 403 (feature disabled), 404 (version not found),
                422 (gate failed), or any other non-2xx.
        """
        captured = self._capture_mutation(
            "PublishIntegrationConfig",
            "rollback_integration_config",
            {"integration_id": integration_id, "version": version},
            {"integrationId": integration_id, "version": version, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(
                f"/api/v1/integrations/{integration_id}/config/rollback/{version}",
            )
        _raise_for_status(response)
        return response.json()["data"]

    # -- workflow secrets & configuration -----------------------------------
    #
    # Per-tenant key/value store (apps/api/src/handlers/workflow-secrets-configs.ts).
    # Two namespaces:
    #   - SECRETS: write-once, KMS-encrypted at rest, the plaintext is only ever
    #     returned to the workflow runtime. Manage with a token holding
    #     ``ManageWorkflowSecrets`` (workflow_developer / tenant_admin); read at
    #     runtime with ``ReadWorkflowSecret``.
    #   - CONFIG: plain, editable key/value. Manage with ``ManageWorkflowConfigs``;
    #     read at runtime with ``ReadWorkflowConfig``.
    #
    # A workflow declares the read actions it needs in its manifest
    # ``required_actions`` (e.g. ``["ReadWorkflowSecret", "ReadWorkflowConfig"]``)
    # and reads values inside an activity via :meth:`get_secret` / :meth:`get_config`.

    _SECRETS_CONFIG_BASE = "/api/v1/workflow-secrets-configs"

    def get_secret(self, name: str, *, group: str = "global") -> str:
        """Read a workflow secret value by name (runtime use).

        For use inside workflow activities only (never in workflow code — httpx
        is sandboxed there). Requires the workflow's manifest to declare
        ``required_actions = ["ReadWorkflowSecret"]``.

        Args:
            name: The secret key.
            group: The logical group the secret lives in (default ``"global"``).

        Returns:
            The decrypted secret plaintext.

        Raises:
            PegasusApiError: On 403 (token/manifest lacks ``ReadWorkflowSecret``),
                404 (no such secret in that group), or any other non-2xx.
        """
        return self._get_json(f"{self._SECRETS_CONFIG_BASE}/runtime/secrets/{name}", group=group)[
            "data"
        ]["value"]

    def get_config(self, name: str, *, group: str = "global") -> str:
        """Read a workflow config value by name (runtime use).

        For use inside workflow activities only. Requires the workflow's manifest
        to declare ``required_actions = ["ReadWorkflowConfig"]``.

        Args:
            name: The config key.
            group: The logical group the config lives in (default ``"global"``).

        Returns:
            The config value as a string.

        Raises:
            PegasusApiError: On 403 (token/manifest lacks ``ReadWorkflowConfig``),
                404 (no such config entry in that group), or any other non-2xx.
        """
        return self._get_json(f"{self._SECRETS_CONFIG_BASE}/runtime/configs/{name}", group=group)[
            "data"
        ]["value"]

    def list_secrets(self, *, group: str | None = None) -> list[dict[str, Any]]:
        """List secret metadata (never any value). Requires ``ManageWorkflowSecrets``.

        Args:
            group: List only this group; omit to list every group.

        Returns:
            A list of ``{id, group, key, description, isSecret, createdByUserId,
            createdAt, updatedAt}`` — no secret values are ever returned.
        """
        params = {} if group is None else {"group": group}
        return self._get_json(f"{self._SECRETS_CONFIG_BASE}/secrets", **params)["data"]

    def set_secret(
        self, key: str, value: str, *, group: str = "global", description: str | None = None
    ) -> dict[str, Any]:
        """Publish a secret (write-once). Requires ``ManageWorkflowSecrets``.

        Secrets are write-once: to rotate a value, :meth:`delete_secret` then
        ``set_secret`` again. The returned row carries metadata only — the value
        is never echoed back.

        Prefer organizing related entries under a ``group`` (e.g. ``"billing"``,
        ``"notifications"``) rather than dumping everything in ``"global"`` — the
        same key may exist in different groups.

        Args:
            key: Env-var-style key (``[a-zA-Z_][a-zA-Z0-9_]{0,127}``).
            value: The secret plaintext (stored KMS-encrypted at rest).
            group: Logical group to place the secret in (default ``"global"``).
            description: Optional human note.

        Returns:
            The created secret's metadata.

        Raises:
            PegasusApiError: On 400 (bad key/group), 403 (lacks
                ``ManageWorkflowSecrets``), 409 (a secret with that key already
                exists in the group), or any other non-2xx.
        """
        payload: dict[str, Any] = {"key": key, "value": value, "group": group}
        if description is not None:
            payload["description"] = description
        captured = self._capture_mutation(
            "ManageWorkflowSecrets",
            "set_secret",
            {"key": key, "group": group},
            {"key": key, "group": group, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.post(f"{self._SECRETS_CONFIG_BASE}/secrets", json=payload)
        _raise_for_status(response)
        return response.json()["data"]

    def delete_secret(self, key: str, *, group: str = "global") -> None:
        """Delete a secret by key. Requires ``ManageWorkflowSecrets``.

        Args:
            key: The secret key.
            group: The group the secret lives in (default ``"global"``).

        Raises:
            PegasusApiError: On 403, 404 (no such secret in that group), or any
                other non-2xx.
        """
        if (
            self._capture_mutation(
                "ManageWorkflowSecrets", "delete_secret", {"key": key, "group": group}, None
            )
            is not _NOT_CAPTURED
        ):
            return
        with self._client() as client:
            response = client.delete(
                f"{self._SECRETS_CONFIG_BASE}/secrets/{key}", params={"group": group}
            )
        _raise_for_status(response)

    def list_configs(self, *, group: str | None = None) -> list[dict[str, Any]]:
        """List config entries with their plain values. Requires ``ManageWorkflowConfigs``.

        Args:
            group: List only this group; omit to list every group.

        Returns:
            A list of ``{id, group, key, value, description, isSecret,
            createdByUserId, createdAt, updatedAt}``.
        """
        params = {} if group is None else {"group": group}
        return self._get_json(f"{self._SECRETS_CONFIG_BASE}/configs", **params)["data"]

    def set_config(
        self, key: str, value: str, *, group: str = "global", description: str | None = None
    ) -> dict[str, Any]:
        """Publish a config value (idempotent upsert). Requires ``ManageWorkflowConfigs``.

        Unlike secrets, config is freely editable — calling ``set_config`` again
        with the same key (and group) replaces the value.

        Prefer organizing related entries under a ``group`` (e.g. ``"billing"``,
        ``"notifications"``) rather than dumping everything in ``"global"`` — the
        same key may exist in different groups.

        Args:
            key: Env-var-style key (``[a-zA-Z_][a-zA-Z0-9_]{0,127}``).
            value: The config value.
            group: Logical group to place the config in (default ``"global"``).
            description: Optional human note.

        Returns:
            The created/updated config entry (including its value).

        Raises:
            PegasusApiError: On 400 (bad key/group), 403 (lacks
                ``ManageWorkflowConfigs``), or any other non-2xx.
        """
        payload: dict[str, Any] = {"value": value, "group": group}
        if description is not None:
            payload["description"] = description
        captured = self._capture_mutation(
            "ManageWorkflowConfigs",
            "set_config",
            {"key": key, "value": value, "group": group},
            {"key": key, "value": value, "group": group, "dryRun": True},
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.put(f"{self._SECRETS_CONFIG_BASE}/configs/{key}", json=payload)
        _raise_for_status(response)
        return response.json()["data"]

    def delete_config(self, key: str, *, group: str = "global") -> None:
        """Delete a config entry by key. Requires ``ManageWorkflowConfigs``.

        Args:
            key: The config key.
            group: The group the config lives in (default ``"global"``).

        Raises:
            PegasusApiError: On 403, 404 (no such entry in that group), or any
                other non-2xx.
        """
        if (
            self._capture_mutation(
                "ManageWorkflowConfigs", "delete_config", {"key": key, "group": group}, None
            )
            is not _NOT_CAPTURED
        ):
            return
        with self._client() as client:
            response = client.delete(
                f"{self._SECRETS_CONFIG_BASE}/configs/{key}", params={"group": group}
            )
        _raise_for_status(response)

    # -- declared requirements: which keys are still missing ----------------
    #
    # The other half of `required_secrets` / `required_configs`. Declaring them
    # (in a workflow manifest, or on an integration config) says WHICH keys are
    # read at runtime; these two reads say which of those the tenant has actually
    # provisioned. Presence only — a value is never returned, so any caller who
    # may read the workflow/integration may read this.

    def requirements_summary(self) -> dict[str, Any]:
        """Which declared secret/config keys each visible workflow still needs.

        Resolves every workflow's manifest-declared ``required_secrets`` /
        ``required_configs`` against this tenant's store. Requires
        ``ReadWorkflow``.

        Returns:
            ``{"workflows": [{workflowId, name, version, visibility, current,
            requirements: [{kind, key, group, description, present}],
            missingCount}], "totalMissing": int}``. ``kind`` is ``"SECRET"`` or
            ``"CONFIG"``; ``present`` says whether the tenant has set it.
            Every published version is its own row; ``current`` is true for
            the newest version of each (owner, name) and for any older one an
            enabled trigger of this tenant still runs. ``totalMissing`` counts
            current rows only — a superseded version's keys are not needed.

        Note:
            **Presence only — values are never returned.** Provision what is
            missing with :meth:`set_secret` / :meth:`set_config`.
        """
        return self._get_json("/api/v1/workflows/requirements-summary")["data"]

    def integration_requirements_summary(self) -> dict[str, Any]:
        """Which declared secret/config keys each visible integration still needs.

        The integration twin of :meth:`requirements_summary` — same resolved
        shape, keyed by integration. Requires ``ReadIntegrationConfig``.

        Returns:
            ``{"integrations": [{integrationId, displayName, requirements: [...],
            missingCount}], "totalMissing": int}``.
        """
        return self._get_json("/api/v1/integrations/requirements-summary")["data"]

    # -- integration projections (runtime use) -----------------------------
    #
    # A per-record cache of an external system's last-known state, keyed by
    # (integration, entity_type, key) within the tenant. A workflow mirrors the
    # external system into this cache. ``state`` is an opaque blob in the
    # partner's shape (see put_projection for its one coupling to the validator's
    # ``prior``). For use inside workflow activities only (httpx is sandboxed in
    # workflow code). Requires the workflow manifest to declare
    # ``required_actions = ["ReadIntegrationProjection", "WriteIntegrationProjection"]``.

    _PROJECTIONS_BASE = "/api/v1/integration-projections"

    def get_projection(self, integration: str, entity_type: str, key: str) -> dict[str, Any] | None:
        """Read one cached projection record. Requires ``ReadIntegrationProjection``.

        Args:
            integration: Integration slug, e.g. ``"demo_partner"``.
            entity_type: Logical record type, e.g. ``"order"``.
            key: External record key, e.g. the service order number.

        Returns:
            The projection row ``{integrationId, entityType, entityKey, state,
            version, updatedByUserId, createdAt, updatedAt}``, or ``None`` if no
            record is cached for that key.

        Raises:
            PegasusApiError: On 403 (token/manifest lacks the action) or any
                other non-2xx besides 404.
        """
        with self._client() as client:
            response = client.get(
                f"{self._PROJECTIONS_BASE}/runtime/{integration}/{entity_type}/{key}"
            )
        if response.status_code == 404:
            return None
        _raise_for_status(response)
        return response.json()["data"]

    def list_projections(self, integration: str, entity_type: str) -> list[dict[str, Any]]:
        """List all cached projection records for one entity type.

        Requires ``ReadIntegrationProjection``.

        Args:
            integration: Integration slug, e.g. ``"demo_partner"``.
            entity_type: Logical record type, e.g. ``"order"``.

        Returns:
            A list of projection rows (possibly empty).
        """
        return self._get_json(f"{self._PROJECTIONS_BASE}/runtime/{integration}/{entity_type}")[
            "data"
        ]

    def put_projection(
        self,
        integration: str,
        entity_type: str,
        key: str,
        state: Any,
        local_entity_type: str | None = None,
        local_entity_id: str | None = None,
        fetched_at: str | None = None,
    ) -> dict[str, Any]:
        """Upsert the cached state for one record. Requires ``WriteIntegrationProjection``.

        Idempotent: calling again with the same key replaces the cached state and
        bumps the row's ``version``.

        Optionally CORRELATE the record with a Pegasus entity. A projection is
        keyed by the PARTNER's identifier, so without a correlation you can only
        read the cache back if you already know their key — which you normally
        learn only by fetching, making the cache useless on the read path. Pass
        ``local_entity_type`` + ``local_entity_id`` and the binding is stored
        alongside the state, after which :meth:`get_correlated_state` can resolve
        the cache by YOUR id.

        You supply the local id because the partner's payload does not contain
        it. The floor declares which KIND of entity its records describe, and the
        server validates ``local_entity_type`` against that declaration, so a
        typo cannot bind a settlement to a "vehicle".

        Which kind a floor binds to is published as
        ``get_floor(...)["projection"]["localEntityType"]``. When it is absent,
        the floor has no binding.

        **RECORD THE PROVENANCE.** Pass ``fetched_at`` — when the state was true
        AT THE PARTNER. It is stored separately from the row's ``updatedAt``,
        which only says when the platform last wrote, and the two answer
        different questions: a reader deciding "is this fresh enough to act on"
        needs the first, and would be misled by the second. The natural source is
        a :meth:`fetch_external` response's ``asOf``::

            result = client.fetch_external("atlas_settlement", "settlements",
                                           params={"settlementDate": "2026-11-06"})
            for record in result["records"]:
                client.put_projection("atlas_settlement", "settlement",
                                      record["orderNumber"], record,
                                      fetched_at=result["asOf"])

        It describes THIS write. Omitting it on an overwrite **clears** any
        stored value rather than keeping the old one — ``state`` is replaced
        wholesale, so the previous timestamp no longer describes what is stored.
        A stored ``null`` means UNKNOWN, which a reader must treat as stale; it
        is never a licence to fall back to ``updatedAt``.

        Args:
            integration: Integration slug, e.g. ``"demo_partner"``.
            entity_type: Logical record type, e.g. ``"order"``. **Free-form**: it
                is not checked against the floor's ``projection.entityType``. It
                namespaces your rows, so a second entity type (e.g. an index) is
                legal. Correlations are only resolved for the type you write them
                under.
            key: External record key, e.g. the service order number.
            state: The partner's record as you want to cache it, in the
                PARTNER's own shape. For an outbound integration that is usually
                the external body you sent, or what they acknowledged. **Opaque**:
                the server stores any JSON value as-is and never validates it
                against a schema. It must be JSON-serializable and ≤ 256 KB
                serialized.

                One coupling to know about: when you call the validate endpoint
                without a ``prior``, the platform looks this state up by the
                floor's projection key and runs it through the integration's
                INPUT mapping as ``prior``. If it doesn't fit that mapping, it is
                silently treated as "no prior". No built-in floor's facts read
                ``prior`` today, so this has no effect on validation yet.
            local_entity_type: Pegasus entity kind to bind to, e.g. ``"order"``.
                Must match the floor's declared kind. Must be given together with
                ``local_entity_id``.
            local_entity_id: YOUR id for that entity (e.g. the pegII order
                number). Must be given together with ``local_entity_type``.
            fetched_at: ISO-8601 instant (with offset, e.g.
                ``"2026-11-12T09:30:00Z"``) when this state was true at the
                partner — normally a ``fetch_external`` result's ``asOf``. A date
                without a time is rejected: provenance is an instant, not a day.
                Omit it and the row's provenance is recorded as unknown.

        Returns:
            The created/updated projection row (including its ``state`` and
            ``version``). When a correlation was requested, the row also carries
            a ``"correlation"`` key: an **object**
            ``{"outcome": <str>, "error": <str, optional>}`` describing what
            happened to the BINDING. Compare ``row["correlation"]["outcome"]``,
            not ``row["correlation"]`` itself. The outcomes are:

            - ``created`` / ``unchanged``: the binding is in place.
            - ``rebound``: the partner re-issued its key, and the binding was
              re-pointed.
            - ``conflict``: that key is already bound to a different entity, so
              it was left alone.
            - ``rejected``: wrong ``local_entity_type`` for this floor.
            - ``unsupported``: the integration declares no correlation binding.
            - ``dryRun``: only under ``--dry-run`` or ``pegasus_workflows.testing``.
              A binding was requested and would be attempted, but the real
              outcome is unknowable without the server.

            ``error`` explains a ``rejected`` / ``unsupported`` / ``conflict``.
            When no binding was requested, the key is absent.

            A correlation problem never fails the write: the cached state is the
            durable artifact and the binding is an index into it. **Check
            ``outcome`` if you rely on reading back by local id**, because the
            projection can succeed while the binding did not.

        Raises:
            ValueError: If only one of ``local_entity_type`` / ``local_entity_id``
                is supplied. A half-binding would report success while leaving
                the cache unreachable by local id.
            PegasusApiError: On 400 (bad key/state, or a ``fetched_at`` that is
                not an ISO-8601 instant), 403 (lacks the action), 413 (state too
                large), or any other non-2xx.
        """
        if (local_entity_type is None) != (local_entity_id is None):
            raise ValueError("local_entity_type and local_entity_id must be supplied together")
        payload: dict[str, Any] = {"state": state}
        if local_entity_type is not None and local_entity_id is not None:
            payload["localEntityType"] = local_entity_type
            payload["localEntityId"] = local_entity_id
        if fetched_at is not None:
            payload["fetchedAt"] = fetched_at

        captured = self._capture_mutation(
            "WriteIntegrationProjection",
            "put_projection",
            {
                "integration": integration,
                "entity_type": entity_type,
                "key": key,
                "state": state,
                **(
                    {"local_entity_type": local_entity_type, "local_entity_id": local_entity_id}
                    if local_entity_type is not None
                    else {}
                ),
                **({"fetched_at": fetched_at} if fetched_at is not None else {}),
            },
            {
                "state": state,
                "version": 1,
                # Echo the provenance a real write would store, so an author's
                # freshness check runs in a rehearsal instead of reading None.
                "fetchedAt": fetched_at,
                "dryRun": True,
                # Carry the key whenever a binding was requested, so an author's
                # `correlation` check runs in a rehearsal instead of reading None
                # (sdk-feedback 0045 B).
                **({"correlation": {"outcome": "dryRun"}} if local_entity_type is not None else {}),
            },
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.put(
                f"{self._PROJECTIONS_BASE}/runtime/{integration}/{entity_type}/{key}",
                json=payload,
            )
        _raise_for_status(response)
        body = response.json()
        row: dict[str, Any] = body["data"]
        if "correlation" in body:
            row["correlation"] = body["correlation"]
        return row

    def get_correlated_state(
        self,
        integration: str,
        entity_type: str,
        local_entity_type: str,
        local_entity_id: str,
    ) -> dict[str, Any] | None:
        """Read cached external state by YOUR entity id instead of the partner's key.

        Requires ``ReadIntegrationProjection``. The binding this reads is written
        by :meth:`put_projection` when you pass ``local_entity_type`` +
        ``local_entity_id``.

        Args:
            integration: Integration slug, e.g. ``"atlas_settlement"``.
            entity_type: Logical record type, e.g. ``"settlement"``.
            local_entity_type: Pegasus entity kind, e.g. ``"order"``. Must match
                the floor's declared kind — read it from
                ``get_floor(id)["projection"]["localEntityType"]``.
            local_entity_id: The Pegasus entity's id.

        Returns:
            ``None`` when the entity has no correlation for this integration —
            we have never associated it with a record at the partner, so finding
            one means searching their API, not fetching a known key.

            Otherwise a dict with ``integrationId``, ``entityType``,
            ``localEntityType``, ``localEntityId``, ``entityKey``,
            ``correlatedAt`` and ``projection``.

            **``projection`` may be ``None`` while the rest is populated.** That
            is not an error and is deliberately distinct from the ``None`` above:
            it means the binding outlived its cached state, so you know the
            partner's ``entityKey`` and can fetch it directly. Collapsing the two
            cases would throw that distinction away.

        Raises:
            PegasusApiError: On 403 (token/manifest lacks the action) or any
                other non-2xx besides 404.
        """
        with self._client() as client:
            response = client.get(
                f"{self._PROJECTIONS_BASE}/runtime/{integration}/{entity_type}"
                f"/by-local/{local_entity_type}/{local_entity_id}"
            )
        if response.status_code == 404:
            return None
        _raise_for_status(response)
        return response.json()["data"]

    def delete_projection(self, integration: str, entity_type: str, key: str) -> None:
        """Delete one cached projection record. Requires ``WriteIntegrationProjection``.

        Raises:
            PegasusApiError: On 403, 404 (no such record), or any other non-2xx.
        """
        captured = self._capture_mutation(
            "WriteIntegrationProjection",
            "delete_projection",
            {"integration": integration, "entity_type": entity_type, "key": key},
            None,
        )
        if captured is not _NOT_CAPTURED:
            return
        with self._client() as client:
            response = client.delete(
                f"{self._PROJECTIONS_BASE}/runtime/{integration}/{entity_type}/{key}"
            )
        _raise_for_status(response)

    # -- workflow state (tenant-wide ledgers, claims, reservations) ------------
    #
    # Durable key/value state a workflow keeps for itself, NOT tied to a partner
    # integration (contrast the projection cache above). Namespaces are
    # tenant-wide, so cooperating workflows share one ledger. Writes can be
    # conditional, which is what makes it safe under overlapping runs:
    #
    #   put_workflow_state(..., if_absent=True)       atomic claim
    #   put_workflow_state(..., expected_version=N)   compare-and-set
    #
    # Keys/namespaces match [A-Za-z0-9._:-]{1,256}; build hierarchical keys with
    # ":" (e.g. "pulse:490317:pack") and list them by prefix. Requires the
    # manifest to declare ``required_actions = ["ReadWorkflowState",
    # "WriteWorkflowState"]``.

    _WORKFLOW_STATE_BASE = "/api/v1/workflow-state"

    def get_workflow_state(self, namespace: str, key: str) -> dict[str, Any] | None:
        """Read one workflow-state row. Requires ``ReadWorkflowState``.

        Returns:
            ``{namespace, key, state, version, updatedByUserId, createdAt,
            updatedAt}``, or ``None`` when the key does not exist.

        Raises:
            PegasusApiError: On 400 (bad namespace/key), 403, or any other
                non-2xx besides 404.
        """
        with self._client() as client:
            response = client.get(f"{self._WORKFLOW_STATE_BASE}/{namespace}/{key}")
        if response.status_code == 404:
            return None
        _raise_for_status(response)
        return response.json()["data"]

    def list_workflow_state(
        self,
        namespace: str,
        *,
        prefix: str | None = None,
        updated_since: str | None = None,
        page_size: int = 100,
    ) -> list[dict[str, Any]]:
        """List a namespace, ascending by key, following every page.

        Requires ``ReadWorkflowState``.

        Args:
            namespace: The namespace, e.g. ``"nw_pulse"``.
            prefix: Only keys starting with this, e.g. ``"pulse:490317:"``.
            updated_since: ISO-8601 instant; only rows written at/after it.
            page_size: Rows fetched per request (1–500).

        Returns:
            Every matching row (possibly empty), in key order.
        """
        rows: list[dict[str, Any]] = []
        cursor: str | None = None
        while True:
            params: dict[str, Any] = {"limit": page_size}
            if prefix is not None:
                params["prefix"] = prefix
            if updated_since is not None:
                params["updatedSince"] = updated_since
            if cursor is not None:
                params["cursor"] = cursor
            body = self._get_json(f"{self._WORKFLOW_STATE_BASE}/{namespace}", **params)
            rows.extend(body["data"])
            cursor = body.get("nextCursor")
            if not cursor:
                return rows

    def put_workflow_state(
        self,
        namespace: str,
        key: str,
        state: Any,
        *,
        if_absent: bool = False,
        expected_version: int | None = None,
    ) -> dict[str, Any]:
        """Write a workflow-state row. Requires ``WriteWorkflowState``.

        Three modes:

        - ``if_absent=True`` — **atomic claim**: insert only if the key is free.
          When two overlapping runs claim the same key, exactly one succeeds and
          the other gets :class:`WorkflowStateConflict` (``code="STATE_EXISTS"``,
          ``.current`` = the winner's row). Use it as the lock before a side
          effect you must not repeat (e.g. sending a text).
        - ``expected_version=N`` — **compare-and-set**: write only while the
          stored ``version`` is still ``N``, else :class:`WorkflowStateConflict`
          (``code="STATE_VERSION_CONFLICT"``, ``.current`` = the stored row, or
          ``None`` if the key is gone). Use it to move a claimed record forward
          (pending → sent) or to reclaim a failed one without racing another run.
        - neither — unconditional upsert.

        Every write increments ``version``; pass the returned ``version`` as the
        next ``expected_version``.

        Dry-run: the write is captured, not performed, and is NOT visible to a
        later :meth:`get_workflow_state` in the same run (reads are live). The
        synthetic result reports ``version`` 1 for a create/claim and
        ``expected_version + 1`` for a compare-and-set, so a claim → set flow
        runs end to end.

        Args:
            namespace: The namespace, e.g. ``"nw_pulse"``.
            key: The key, e.g. ``"pulse:490317:pack"``.
            state: Any JSON-serializable value, ≤ 256 KB serialized.
            if_absent: Insert only if the key does not exist.
            expected_version: Write only if the stored version equals this.

        Returns:
            The stored row plus ``created`` (``True`` when the row was inserted).

        Raises:
            ValueError: If both ``if_absent`` and ``expected_version`` are given.
            WorkflowStateConflict: On 409 (the condition did not hold).
            PegasusApiError: On 400, 403, 413 (state too large), or other non-2xx.
        """
        if if_absent and expected_version is not None:
            raise ValueError("if_absent and expected_version are mutually exclusive")
        payload: dict[str, Any] = {"state": state}
        if if_absent:
            payload["ifAbsent"] = True
        if expected_version is not None:
            payload["expectedVersion"] = expected_version

        captured = self._capture_mutation(
            "WriteWorkflowState",
            "put_workflow_state",
            {
                "namespace": namespace,
                "key": key,
                "state": state,
                "if_absent": if_absent,
                "expected_version": expected_version,
            },
            {
                "namespace": namespace,
                "key": key,
                "state": state,
                "version": 1 if expected_version is None else expected_version + 1,
                "created": expected_version is None,
                "dryRun": True,
            },
        )
        if captured is not _NOT_CAPTURED:
            return captured
        with self._client() as client:
            response = client.put(f"{self._WORKFLOW_STATE_BASE}/{namespace}/{key}", json=payload)
        _raise_for_workflow_state_conflict(response)
        _raise_for_status(response)
        body = response.json()
        row: dict[str, Any] = body["data"]
        row["created"] = bool(body.get("created"))
        return row

    def delete_workflow_state(
        self, namespace: str, key: str, *, expected_version: int | None = None
    ) -> None:
        """Delete a workflow-state row. Requires ``WriteWorkflowState``.

        Args:
            namespace: The namespace.
            key: The key.
            expected_version: Delete only while the stored version equals this.

        Raises:
            WorkflowStateConflict: On 409 (``expected_version`` is stale).
            PegasusApiError: On 404 (no such key), 403, or other non-2xx.
        """
        captured = self._capture_mutation(
            "WriteWorkflowState",
            "delete_workflow_state",
            {"namespace": namespace, "key": key, "expected_version": expected_version},
            None,
        )
        if captured is not _NOT_CAPTURED:
            return
        params = {"expectedVersion": expected_version} if expected_version is not None else None
        with self._client() as client:
            response = client.delete(
                f"{self._WORKFLOW_STATE_BASE}/{namespace}/{key}", params=params
            )
        _raise_for_workflow_state_conflict(response)
        _raise_for_status(response)

    # ------------------------------------------------------------------
    # Usage (billable automated actions)
    # ------------------------------------------------------------------

    def get_usage_summary(self, year: int | None = None) -> dict[str, Any]:
        """The tenant's billable automated actions against its plan.

        Requires ``ReadUsage``. A billable action is a successful, first-time,
        outward-reaching mutation by an API client: ``send_sms``,
        ``send_email``, ``mark_text_message_read``, ``close_task``,
        ``deliver_to_external`` and mutating ``call_external`` calls. Reads,
        workflow state, dry runs, non-2xx responses and idempotent replays
        (a retry with the same ``dedup_key``) are free.

        Args:
            year: The term that started in this year. Default: the term in
                effect today (with no plan, the current calendar year).

        Returns:
            ``{plan, termStart, termEnd, pool, usedTermToDate, remaining,
            overageActions, projectedAtTermEnd, asOf, byMonth, byAction,
            byWorkflow}``. ``plan`` and ``pool`` are ``None`` when no plan is
            assigned; ``projectedAtTermEnd`` is a linear ESTIMATE.

        Raises:
            PegasusApiError: On 400 (bad year), 403, or any other non-2xx.
        """
        params = {"year": year} if year is not None else None
        with self._client() as client:
            response = client.get("/api/v1/usage/summary", params=params)
        _raise_for_status(response)
        return response.json()["data"]
