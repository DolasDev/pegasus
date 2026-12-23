"""Pegasus Workflows SDK.

Authoring surface for Pegasus workflows. Re-exports the Temporal authoring
primitives (``workflow`` and ``activity``) so workflow authors only ever
import from :mod:`pegasus_workflows`, and adds the :func:`pegasus_workflow`
decorator which stashes ``(name, version)`` metadata used by the CLI's
``package`` step and the ``pegasus-workflows.toml`` manifest.

Example
-------
.. code-block:: python

    from pegasus_workflows import pegasus_workflow, workflow

    @pegasus_workflow(name="send_quote_followup", version="0.1.0")
    class SendQuoteFollowup:
        @workflow.run
        async def run(self, quote_id: str) -> str:
            return f"followed up on {quote_id}"
"""

from __future__ import annotations

from collections.abc import Callable
from typing import TYPE_CHECKING, Any, TypeVar

from temporalio import activity, workflow

if TYPE_CHECKING:
    from .api import (
        PegasusApiError,
        PegasusClient,
        SmsChannelNotConnected,
        TaskAmbiguous,
        TenantMigrating,
        TenantNamespaceProvisioning,
        TenantNamespaceUnavailable,
        WarehouseLayoutInvalid,
        WorkflowInUse,
        WorkflowStateConflict,
        WorkflowVersionStarting,
        WorkflowWorkerStarting,
    )
    from .manifest import Manifest, ManifestError, load_manifest
    from .steps import AutomationStepFailed, run_automation
    from .tasks import TaskAwaitRefused, TaskAwaitTimeout, await_task

__all__ = [
    "activity",
    "workflow",
    "pegasus_workflow",
    "PegasusClient",
    "PegasusApiError",
    "WorkflowStateConflict",
    "SmsChannelNotConnected",
    "WarehouseLayoutInvalid",
    "WorkflowInUse",
    "TenantMigrating",
    "TenantNamespaceProvisioning",
    "TenantNamespaceUnavailable",
    "WorkflowVersionStarting",
    "WorkflowWorkerStarting",
    "TaskAmbiguous",
    "Manifest",
    "ManifestError",
    "load_manifest",
    "WORKFLOW_META_ATTR",
    "run_automation",
    "AutomationStepFailed",
    "await_task",
    "TaskAwaitTimeout",
    "TaskAwaitRefused",
]

# api.py pulls in httpx (and transitively urllib), which Temporal's workflow
# sandbox restricts. Workflow files import the authoring primitives from this
# package, so importing the package must NOT eagerly import api/manifest —
# otherwise httpx lands in the sandboxed workflow module graph and validation
# fails. PegasusClient/Manifest/etc. are therefore exposed lazily and only
# resolved when actually referenced (i.e. inside activities or the CLI).
_LAZY_EXPORTS = {
    "PegasusClient": "api",
    "PegasusApiError": "api",
    "WorkflowStateConflict": "api",
    "SmsChannelNotConnected": "api",
    "WarehouseLayoutInvalid": "api",
    "WorkflowInUse": "api",
    "TenantMigrating": "api",
    "TenantNamespaceProvisioning": "api",
    "TenantNamespaceUnavailable": "api",
    "WorkflowVersionStarting": "api",
    "WorkflowWorkerStarting": "api",
    "TaskAmbiguous": "api",
    "Manifest": "manifest",
    "ManifestError": "manifest",
    "load_manifest": "manifest",
    # Sandbox-safe (Temporal-only imports); lazy only for symmetry.
    "run_automation": "steps",
    "AutomationStepFailed": "steps",
    "await_task": "tasks",
    "TaskAwaitTimeout": "tasks",
    "TaskAwaitRefused": "tasks",
}


def __getattr__(name: str) -> Any:
    """Lazily resolve API/manifest exports (PEP 562 module __getattr__)."""
    module_name = _LAZY_EXPORTS.get(name)
    if module_name is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    import importlib

    module = importlib.import_module(f".{module_name}", __name__)
    return getattr(module, name)


#: Attribute name under which :func:`pegasus_workflow` stores its metadata
#: dict on the decorated class.
WORKFLOW_META_ATTR = "__pegasus_workflow__"

_T = TypeVar("_T")


def pegasus_workflow(
    *, name: str, version: str, description: str | None = None
) -> Callable[[_T], _T]:
    """Mark a class as a Pegasus workflow.

    Wraps :func:`temporalio.workflow.defn` so the class is a valid Temporal
    workflow definition, and records ``(name, version, description)`` on the
    class under :data:`WORKFLOW_META_ATTR`. The CLI reads this metadata for
    introspection; the authoritative manifest still lives in
    ``pegasus-workflows.toml``.

    Args:
        name: Workflow name. Must match ``^[a-z0-9][a-z0-9_-]{0,63}$``.
        version: Semantic version, e.g. ``1.2.3`` or ``1.2.3-beta.1``.
        description: Optional human-readable description.

    Returns:
        A decorator that returns the (Temporal-registered) class unchanged.
    """

    def decorator(cls: _T) -> _T:
        # Register under the PEGASUS name, not the Python class name: the
        # API starts executions with `client.workflow.start(workflow.name,
        # ...)` (apps/api/src/lib/start-workflow-execution.ts), so the
        # Temporal workflow *type* must equal the manifest name or the
        # worker rejects every task with "Workflow class <name> is not
        # registered". (Caught live in the Phase 3 staging smoke — the
        # class-name registration had been latent since Phase 1.)
        defined: Any = workflow.defn(name=name)(cls)  # type: ignore[arg-type]
        setattr(
            defined,
            WORKFLOW_META_ATTR,
            {"name": name, "version": version, "description": description},
        )
        return defined  # type: ignore[return-value]

    return decorator
