"""Task queue 3c-1 (0.71.0): create_task(definition=), block/unblock, task definitions."""

from __future__ import annotations

import json

import httpx
import pytest

from pegasus_workflows.api import PegasusApiError, PegasusClient

_TOKEN = "vnd_" + "a" * 48
_CLOUD = "6f1c2a9e-1b2c-4d3e-8f90-0123456789ab"


def _client_recording(seen: list[dict], answer: httpx.Response) -> PegasusClient:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(
            {
                "method": request.method,
                "path": request.url.path,
                "query": dict(request.url.params),
                "body": json.loads(request.content) if request.content else None,
            }
        )
        return answer

    return PegasusClient(
        base_url="http://api.test", token=_TOKEN, transport=httpx.MockTransport(handler)
    )


def test_create_task_from_a_definition_sends_only_the_definition() -> None:
    seen: list[dict] = []
    client = _client_recording(
        seen, httpx.Response(201, json={"data": {"id": _CLOUD, "definitionVersion": 1}})
    )

    task = client.create_task("490317", definition="confirm-oa", dedup_key="oa:490317")

    assert task["definitionVersion"] == 1
    assert seen[0]["body"] == {
        "orderId": "490317",
        "definition": "confirm-oa",
        "dedupKey": "oa:490317",
    }


def test_create_task_without_a_definition_still_needs_type_and_title() -> None:
    client = PegasusClient(base_url="http://api.test", token=_TOKEN)
    with pytest.raises(ValueError, match="task_type and title, or a definition"):
        client.create_task("490317", role="coordinator")
    with pytest.raises(ValueError, match="task_type and title"):
        client.create_task("490317", "Pulse Follow-Up", role="coordinator")


def test_explicit_fields_ride_along_with_a_definition() -> None:
    seen: list[dict] = []
    client = _client_recording(seen, httpx.Response(201, json={"data": {"id": _CLOUD}}))
    client.create_task("490317", title="Rush", definition="confirm-oa", priority="low")
    assert seen[0]["body"] == {
        "orderId": "490317",
        "title": "Rush",
        "definition": "confirm-oa",
        "priority": "low",
    }


def test_block_and_unblock_post_to_the_task() -> None:
    seen: list[dict] = []
    client = _client_recording(
        seen, httpx.Response(200, json={"data": {"id": _CLOUD, "alreadyBlocked": False}})
    )

    client.block_task(_CLOUD, "Customer unreachable")
    client.unblock_task(_CLOUD)

    assert [(s["method"], s["path"], s["body"]) for s in seen] == [
        ("POST", f"/api/v1/pegii/tasks/{_CLOUD}/block", {"reason": "Customer unreachable"}),
        ("POST", f"/api/v1/pegii/tasks/{_CLOUD}/unblock", None),
    ]


def test_block_task_needs_a_reason_before_any_request() -> None:
    client = PegasusClient(base_url="http://api.test", token=_TOKEN)
    with pytest.raises(ValueError, match="reason"):
        client.block_task(_CLOUD, "  ")


@pytest.mark.parametrize(
    ("status", "code"),
    [(400, "UNSUPPORTED_ON_LEGACY_STORE"), (404, "TASK_NOT_FOUND"), (409, "TASK_CLOSED")],
)
def test_block_task_raises_the_api_error(status: int, code: str) -> None:
    client = _client_recording([], httpx.Response(status, json={"error": "no", "code": code}))
    with pytest.raises(PegasusApiError) as caught:
        client.block_task("4242", "stuck")
    assert (caught.value.status_code, caught.value.code) == (status, code)


def test_definition_reads() -> None:
    seen: list[dict] = []
    client = _client_recording(seen, httpx.Response(200, json={"data": [{"key": "confirm-oa"}]}))

    assert client.list_task_definitions() == [{"key": "confirm-oa"}]
    client.list_task_definitions(include_retired=True)
    client.get_task_definition("confirm-oa")
    client.get_task_definition("confirm-oa", version=2)

    assert [(s["path"], s["query"]) for s in seen] == [
        ("/api/v1/pegii/task-definitions", {}),
        ("/api/v1/pegii/task-definitions", {"includeRetired": "true"}),
        ("/api/v1/pegii/task-definitions/confirm-oa", {}),
        ("/api/v1/pegii/task-definitions/confirm-oa", {"version": "2"}),
    ]


def test_put_task_definition_sends_camel_case_and_only_what_was_given() -> None:
    seen: list[dict] = []
    client = _client_recording(
        seen,
        httpx.Response(201, json={"data": {"key": "confirm-oa", "version": 1, "created": True}}),
    )

    out = client.put_task_definition(
        "confirm-oa", title="Confirm OA services", owning_role="coordinator", due_in_days=2
    )

    assert out["created"] is True
    assert (seen[0]["method"], seen[0]["path"], seen[0]["body"]) == (
        "PUT",
        "/api/v1/pegii/task-definitions/confirm-oa",
        {"title": "Confirm OA services", "owningRole": "coordinator", "dueInDays": 2},
    )


def test_put_task_definition_refuses_an_unknown_priority() -> None:
    client = PegasusClient(base_url="http://api.test", token=_TOKEN)
    with pytest.raises(ValueError, match="priority must be one of"):
        client.put_task_definition("k", title="t", owning_role="coordinator", priority="urgent")


def test_retire_posts() -> None:
    seen: list[dict] = []
    client = _client_recording(
        seen, httpx.Response(200, json={"data": {"key": "k", "retired": True}})
    )
    client.retire_task_definition("k")
    assert (seen[0]["method"], seen[0]["path"]) == (
        "POST",
        "/api/v1/pegii/task-definitions/k/retire",
    )


def test_3c_mutations_are_captured_under_dry_run() -> None:
    client = PegasusClient(base_url="http://dry-run.invalid", token="dry-run", dry_run=True)

    created = client.create_task("490317", definition="confirm-oa")
    client.block_task(_CLOUD, "stuck")
    client.unblock_task(_CLOUD)
    client.put_task_definition("confirm-oa", title="t", owning_role="coordinator")
    client.retire_task_definition("confirm-oa")

    assert created["taskType"] == "confirm-oa" and created["definitionKey"] == "confirm-oa"
    assert [c["capability"] for c in client.captured] == [
        "CreateTask",
        "BlockTask",
        "BlockTask",
        "ManageTaskDefinitions",
        "ManageTaskDefinitions",
    ]


# -- CLI ---------------------------------------------------------------------

from typing import Any  # noqa: E402

from typer.testing import CliRunner  # noqa: E402

from pegasus_workflows.cli import task_definitions as td  # noqa: E402

runner = CliRunner()


class _FakeClient:
    last: dict[str, Any] = {}

    def __init__(self, base_url: str, token: str, **_: Any) -> None:
        _FakeClient.last = {}

    def put_task_definition(self, key: str, **kwargs: Any) -> dict[str, Any]:
        _FakeClient.last["put"] = (key, kwargs)
        return {"key": key, "version": 3, "created": True}

    def list_task_definitions(self, *, include_retired: bool = False) -> list[dict[str, Any]]:
        _FakeClient.last["list"] = include_retired
        return [
            {
                "key": "confirm-oa",
                "version": 2,
                "owningRole": "coordinator",
                "priority": "high",
                "dueInDays": 2,
                "title": "Confirm OA services",
                "retired": False,
            }
        ]

    def retire_task_definition(self, key: str) -> dict[str, Any]:
        _FakeClient.last["retire"] = key
        return {"key": key, "retired": True, "alreadyRetired": True}


@pytest.fixture
def cli(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: ANN001
    _FakeClient.last = {}
    monkeypatch.setattr(td, "PegasusClient", _FakeClient)
    monkeypatch.setenv("PEGASUS_CREDENTIALS_FILE", str(tmp_path / "credentials"))
    monkeypatch.delenv("PEGASUS_WORKFLOW_TOKEN", raising=False)
    monkeypatch.delenv("PEGASUS_BASE_URL", raising=False)


def test_cli_put_maps_options_to_the_call(cli: None) -> None:
    result = runner.invoke(
        td.task_definitions_app,
        [
            "put",
            "confirm-oa",
            "--title",
            "Confirm OA services",
            "--role",
            "coordinator",
            "--due-in-days",
            "2",
            "--token",
            _TOKEN,
        ],
    )
    assert result.exit_code == 0, result.output
    assert _FakeClient.last["put"] == (
        "confirm-oa",
        {
            "title": "Confirm OA services",
            "owning_role": "coordinator",
            "description": None,
            "priority": None,
            "due_in_days": 2,
            "applies_when": None,
            "satisfied_when": None,
        },
    )
    assert "wrote confirm-oa v3" in result.output


def test_cli_list_prints_one_line_per_definition(cli: None) -> None:
    result = runner.invoke(
        td.task_definitions_app, ["list", "--include-retired", "--token", _TOKEN]
    )
    assert result.exit_code == 0, result.output
    assert _FakeClient.last["list"] is True
    assert "confirm-oa  v2  coordinator  high  due +2d  Confirm OA services" in result.output


def test_cli_retire_reports_a_repeat(cli: None) -> None:
    result = runner.invoke(td.task_definitions_app, ["retire", "confirm-oa", "--token", _TOKEN])
    assert result.exit_code == 0, result.output
    assert "retired confirm-oa (already retired)" in result.output
