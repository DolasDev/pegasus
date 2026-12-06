"""Task queue 3c-2 (0.75.0): task predicates, the fact catalog, and its discovery surfaces."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
from typer.testing import CliRunner

import pegasus_workflows.cli.mcp_server as mcp
from pegasus_workflows.api import PegasusClient
from pegasus_workflows.cli import task_definitions as td

_TOKEN = "vnd_" + "a" * 48
_CLOUD = "6f1c2a9e-1b2c-4d3e-8f90-0123456789ab"
BOL = {"path": "documents.bol", "op": "eq", "value": True}
NO_SIBLING = {"path": "tasks.paperwork.status", "op": "eq", "value": "none"}
CATALOG = {
    "facts": [
        {
            "pattern": "documents.<type>",
            "type": "bool",
            "source": "cloud",
            "description": "The order has an active uploaded document of that type.",
            "example": "documents.bol",
        },
        {
            "pattern": "tasks.<definitionKey>.status",
            "type": "taskStatus",
            "source": "cloud",
            "values": ["none", "open", "blocked", "done", "cancelled"],
            "description": "The newest cloud task on the same order from that definition.",
            "example": "tasks.confirm-oa.status",
        },
    ],
    "operators": {"bool": ["eq", "neq"], "taskStatus": ["eq", "neq", "in", "nin"]},
    "limits": {"maxDepth": 4, "maxRules": 20, "maxInValues": 50},
    "shape": "{path, op, value} | {all: [...]} | {any: [...]}",
    "semantics": "Three-valued.",
    "evaluation": "Cloud tasks only.",
}


def _recording(seen: list[dict], answer: httpx.Response) -> PegasusClient:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(
            {
                "method": request.method,
                "path": request.url.path,
                "auth": request.headers.get("authorization"),
                "body": json.loads(request.content) if request.content else None,
            }
        )
        return answer

    return PegasusClient(
        base_url="http://api.test", token=_TOKEN, transport=httpx.MockTransport(handler)
    )


# -- client ------------------------------------------------------------------


def test_create_task_sends_satisfied_when() -> None:
    seen: list[dict] = []
    client = _recording(seen, httpx.Response(201, json={"data": {"id": _CLOUD}}))
    client.create_task("490317", definition="confirm-oa", satisfied_when=BOL)
    assert seen[0]["body"] == {
        "orderId": "490317",
        "definition": "confirm-oa",
        "satisfiedWhen": BOL,
    }


def test_create_task_without_satisfied_when_sends_no_key() -> None:
    seen: list[dict] = []
    client = _recording(seen, httpx.Response(201, json={"data": {"id": _CLOUD}}))
    client.create_task("490317", definition="confirm-oa")
    assert "satisfiedWhen" not in seen[0]["body"]


def test_create_task_refuses_a_non_dict_predicate_before_any_request() -> None:
    client = PegasusClient(base_url="http://api.test", token=_TOKEN)
    with pytest.raises(ValueError, match="satisfied_when must be a predicate dict"):
        client.create_task("490317", definition="confirm-oa", satisfied_when="documents.bol")  # type: ignore[arg-type]


def test_task_not_applicable_is_a_plain_api_error() -> None:
    from pegasus_workflows.api import PegasusApiError

    refused = httpx.Response(409, json={"error": "does not apply", "code": "TASK_NOT_APPLICABLE"})
    with pytest.raises(PegasusApiError) as exc:
        _recording([], refused).create_task("490317", definition="confirm-oa")
    assert exc.value.status_code == 409
    assert exc.value.code == "TASK_NOT_APPLICABLE"


def test_put_task_definition_sends_both_predicates() -> None:
    seen: list[dict] = []
    client = _recording(seen, httpx.Response(201, json={"data": {"key": "k", "version": 1}}))
    client.put_task_definition(
        "k", title="t", owning_role="coordinator", applies_when=NO_SIBLING, satisfied_when=BOL
    )
    assert seen[0]["body"] == {
        "title": "t",
        "owningRole": "coordinator",
        "appliesWhen": NO_SIBLING,
        "satisfiedWhen": BOL,
    }


def test_put_task_definition_refuses_a_non_dict_predicate() -> None:
    client = PegasusClient(base_url="http://api.test", token=_TOKEN)
    with pytest.raises(ValueError, match="applies_when must be a predicate dict"):
        client.put_task_definition("k", title="t", owning_role="c", applies_when=[BOL])  # type: ignore[arg-type]


def test_get_task_facts_reads_the_public_catalog() -> None:
    seen: list[dict] = []
    client = _recording(seen, httpx.Response(200, json={"data": CATALOG}))
    assert client.get_task_facts() == CATALOG
    assert (seen[0]["method"], seen[0]["path"]) == ("GET", "/api/v1/task-facts")


def test_predicates_ride_the_dry_run_capture() -> None:
    client = PegasusClient(base_url="http://dry-run.invalid", token="dry-run", dry_run=True)
    created = client.create_task("490317", definition="confirm-oa", satisfied_when=BOL)
    client.put_task_definition("k", title="t", owning_role="c", applies_when=NO_SIBLING)
    assert created["satisfiedWhen"] == BOL
    assert client.captured[0]["args"]["satisfied_when"] == BOL
    assert client.captured[1]["args"]["appliesWhen"] == NO_SIBLING


# -- harness -----------------------------------------------------------------


def test_harness_serves_get_task_facts_from_a_fixture() -> None:
    from pegasus_workflows.testing import fake_client

    assert fake_client(reads={"get_task_facts": CATALOG}).get_task_facts() == CATALOG


# -- CLI ---------------------------------------------------------------------

runner = CliRunner()


class _FakeClient:
    last: dict[str, Any] = {}

    def __init__(self, base_url: str, token: str, **_: Any) -> None:
        _FakeClient.last = {}

    def put_task_definition(self, key: str, **kwargs: Any) -> dict[str, Any]:
        _FakeClient.last["put"] = (key, kwargs)
        return {"key": key, "version": 1, "created": True}

    def list_task_definitions(self, *, include_retired: bool = False) -> list[dict[str, Any]]:
        return [
            {
                "key": "bol",
                "version": 1,
                "owningRole": "coordinator",
                "priority": "normal",
                "dueInDays": None,
                "title": "Get the BOL",
                "satisfiedWhen": BOL,
                "appliesWhen": None,
            }
        ]

    def get_task_facts(self) -> dict[str, Any]:
        return CATALOG


@pytest.fixture
def cli(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: ANN001
    _FakeClient.last = {}
    monkeypatch.setattr(td, "PegasusClient", _FakeClient)
    monkeypatch.setenv("PEGASUS_CREDENTIALS_FILE", str(tmp_path / "credentials"))
    monkeypatch.delenv("PEGASUS_WORKFLOW_TOKEN", raising=False)
    monkeypatch.delenv("PEGASUS_BASE_URL", raising=False)


def test_cli_put_parses_inline_and_file_predicates(cli: None, tmp_path) -> None:  # noqa: ANN001
    path = tmp_path / "applies.json"
    path.write_text(json.dumps(NO_SIBLING), encoding="utf-8")
    result = runner.invoke(
        td.task_definitions_app,
        [
            "put",
            "bol",
            "--title",
            "Get the BOL",
            "--role",
            "coordinator",
            "--satisfied-when",
            json.dumps(BOL),
            "--applies-when",
            f"@{path}",
            "--token",
            _TOKEN,
        ],
    )
    assert result.exit_code == 0, result.output
    _key, kwargs = _FakeClient.last["put"]
    assert kwargs["satisfied_when"] == BOL
    assert kwargs["applies_when"] == NO_SIBLING


@pytest.mark.parametrize("raw", ["{not json", "[1, 2]"])
def test_cli_put_rejects_a_bad_predicate_before_any_request(cli: None, raw: str) -> None:
    result = runner.invoke(
        td.task_definitions_app,
        ["put", "bol", "-t", "T", "-r", "coordinator", "--satisfied-when", raw, "--token", _TOKEN],
    )
    assert result.exit_code == 2
    assert "--satisfied-when" in result.output
    assert "put" not in _FakeClient.last


def test_cli_put_help_says_a_put_replaces_the_definition() -> None:
    result = runner.invoke(td.task_definitions_app, ["put", "--help"])
    assert result.exit_code == 0
    assert "replaces the whole definition" in " ".join(result.output.split())


def test_cli_list_marks_definitions_with_predicates(cli: None) -> None:
    result = runner.invoke(td.task_definitions_app, ["list", "--token", _TOKEN])
    assert result.exit_code == 0, result.output
    assert "Get the BOL  [satisfied-when]" in result.output


def test_cli_facts_prints_patterns_types_and_operators(cli: None) -> None:
    result = runner.invoke(td.task_definitions_app, ["facts", "--token", _TOKEN])
    assert result.exit_code == 0, result.output
    assert "documents.<type>" in result.output and "[eq neq]" in result.output
    assert "taskStatus (none | open | blocked | done | cancelled)" in result.output


def test_cli_facts_json(cli: None) -> None:
    result = runner.invoke(td.task_definitions_app, ["facts", "--json", "--token", _TOKEN])
    assert result.exit_code == 0, result.output
    assert json.loads(result.output) == CATALOG


# -- MCP ---------------------------------------------------------------------


def test_mcp_task_facts_resource_embeds_the_live_catalog(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[str] = []

    def fake_fetch(path: str) -> str:
        seen.append(path)
        return json.dumps({"data": CATALOG})

    monkeypatch.setattr(mcp, "_fetch_public", fake_fetch)
    text = mcp.resource_reference_task_facts()
    assert seen == ["/api/v1/task-facts"]
    assert "# Task fact catalog (live)" in text and "documents.<type>" in text


def test_mcp_task_facts_resource_says_so_when_unreachable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(mcp, "_fetch_public", lambda _path: None)
    text = mcp.resource_reference_task_facts()
    assert "Unreachable" in text and "get_task_facts()" in text


def test_mcp_guide_points_at_the_live_catalog_and_names_the_auto_close_reasons() -> None:
    assert "pegasus://reference/task-facts" in mcp.__doc__
    guide = mcp.resource_guide_authoring()
    assert "pegasus://reference/task-facts" in guide
    assert "auto: satisfied" in guide and "auto: no longer applies" in guide
    assert "TASK_NOT_APPLICABLE" in guide
    # No static fact list to drift: the guide names the catalog, not its entries.
    assert "daysUntilPlanned" not in guide
