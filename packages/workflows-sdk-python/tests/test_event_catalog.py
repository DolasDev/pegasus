"""Event catalog (0.72.0): the live list of events an EVENT trigger can subscribe to.

Read through the SDK (``list_event_catalog`` / ``get_event_catalog_entry``), the
CLI (``events list`` / ``events show``) and the MCP resource
``pegasus://reference/events``. The API's ``GET /api/v1/event-catalog`` is the
only source; nothing here keeps its own copy of the event list.
"""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
from typer.testing import CliRunner

import pegasus_workflows.cli.events as ev
import pegasus_workflows.cli.mcp_server as mcp
from pegasus_workflows.api import PegasusApiError, PegasusClient

runner = CliRunner()
_TOKEN = "vnd_" + "a" * 48

WEIGHT = {
    "name": "shipment.actual_weight_entered",
    "source": "domain",
    "description": "A driver saved a shipment's actual weight in the mobile app.",
    "requires": "Settings -> App -> Operations -> Driver weights",
    "notes": ["Fires on every save."],
    "payloadSchema": {"type": "object", "properties": {"orderNum": {"type": "integer"}}},
}
PEGII = {
    "name": "pegii.shipment.opened",
    "source": "integration",
    "description": "A shipment was opened in pegII.",
    "payloadSchema": {"type": "object"},
}


def _handler(custom: httpx.Response | None = None) -> Any:
    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/api/v1/event-catalog":
            return httpx.Response(200, json={"data": [PEGII, WEIGHT]})
        if path == f"/api/v1/event-catalog/{WEIGHT['name']}":
            return httpx.Response(200, json={"data": WEIGHT})
        if path.startswith("/api/v1/event-catalog/"):
            return httpx.Response(404, json={"error": "Unknown event type", "code": "NOT_FOUND"})
        if path == "/api/v1/event-types" and custom is not None:
            return custom
        raise AssertionError(f"unexpected request {request.method} {path}")

    return handler


def _client(custom: httpx.Response | None = None) -> PegasusClient:
    return PegasusClient(
        base_url="http://api.test", token=_TOKEN, transport=httpx.MockTransport(_handler(custom))
    )


# -- SDK ---------------------------------------------------------------------


def test_list_event_catalog_returns_the_api_entries_without_custom_by_default() -> None:
    assert _client().list_event_catalog() == [PEGII, WEIGHT]


def test_include_custom_appends_custom_types_tagged_custom() -> None:
    custom = httpx.Response(
        200,
        json={
            "data": [
                {"name": "billing.due", "description": "Due", "payloadSchema": {"type": "object"}},
                {"name": "x.off", "enabled": False},
            ]
        },
    )
    entries = _client(custom).list_event_catalog(include_custom=True)
    assert [e["name"] for e in entries] == [PEGII["name"], WEIGHT["name"], "billing.due", "x.off"]
    assert entries[2] == {
        "name": "billing.due",
        "source": "custom",
        "description": "Due",
        "payloadSchema": {"type": "object"},
    }
    # A custom type with no schema still gets an object schema; a disabled one says so.
    assert entries[3]["payloadSchema"] == {"type": "object"}
    assert entries[3]["source"] == "custom"
    assert "Disabled" in entries[3]["notes"][0]


def test_include_custom_treats_custom_events_switched_off_as_none() -> None:
    off = httpx.Response(404, json={"error": "Custom events are not enabled", "code": "NOT_FOUND"})
    assert _client(off).list_event_catalog(include_custom=True) == [PEGII, WEIGHT]


def test_include_custom_raises_when_the_caller_lacks_the_permission() -> None:
    denied = httpx.Response(403, json={"error": "Forbidden", "code": "FORBIDDEN"})
    with pytest.raises(PegasusApiError) as exc:
        _client(denied).list_event_catalog(include_custom=True)
    assert exc.value.status_code == 403


def test_get_event_catalog_entry() -> None:
    assert _client().get_event_catalog_entry(WEIGHT["name"]) == WEIGHT
    with pytest.raises(PegasusApiError) as exc:
        _client().get_event_catalog_entry("no.such_event")
    assert exc.value.status_code == 404


# -- CLI ---------------------------------------------------------------------


@pytest.fixture
def cli_env(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: ANN001
    def factory(base_url: str, token: str, **_: Any) -> PegasusClient:
        return PegasusClient(
            base_url=base_url, token=token, transport=httpx.MockTransport(_handler())
        )

    monkeypatch.setattr(ev, "PegasusClient", factory)
    monkeypatch.setenv("PEGASUS_CREDENTIALS_FILE", str(tmp_path / "credentials"))
    monkeypatch.delenv("PEGASUS_WORKFLOW_TOKEN", raising=False)
    monkeypatch.delenv("PEGASUS_BASE_URL", raising=False)


@pytest.mark.usefixtures("cli_env")
def test_cli_list_prints_name_source_and_description() -> None:
    result = runner.invoke(ev.events_app, ["list", "--token", _TOKEN])
    assert result.exit_code == 0, result.output
    lines = result.output.splitlines()
    assert lines[0].startswith("pegii.shipment.opened")
    assert "integration" in lines[0]
    assert "shipment.actual_weight_entered" in lines[1] and "domain" in lines[1]


@pytest.mark.usefixtures("cli_env")
def test_cli_list_json_prints_full_entries() -> None:
    result = runner.invoke(ev.events_app, ["list", "--json", "--token", _TOKEN])
    assert result.exit_code == 0, result.output
    assert json.loads(result.output) == [PEGII, WEIGHT]


@pytest.mark.usefixtures("cli_env")
def test_cli_show_prints_requires_notes_and_schema() -> None:
    result = runner.invoke(ev.events_app, ["show", WEIGHT["name"], "--token", _TOKEN])
    assert result.exit_code == 0, result.output
    assert "Requires: Settings -> App -> Operations -> Driver weights" in result.output
    assert "- Fires on every save." in result.output
    assert '"orderNum"' in result.output


@pytest.mark.usefixtures("cli_env")
def test_cli_show_unknown_event_exits_1_with_a_hint() -> None:
    result = runner.invoke(ev.events_app, ["show", "no.such_event", "--token", _TOKEN])
    assert result.exit_code == 1
    assert "not a built-in event" in result.output


def test_events_group_is_registered_on_the_root_cli() -> None:
    from pegasus_workflows.cli import app

    result = runner.invoke(app, ["events", "--help"])
    assert result.exit_code == 0, result.output
    assert "list" in result.output and "show" in result.output


# -- MCP ---------------------------------------------------------------------


def test_mcp_events_resource_embeds_the_live_catalog(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[str] = []

    def fake_fetch(path: str) -> str:
        seen.append(path)
        return json.dumps({"data": [WEIGHT]})

    monkeypatch.setattr(mcp, "_fetch_public", fake_fetch)
    text = mcp.resource_reference_events()
    assert seen == ["/api/v1/event-catalog"]
    assert "# Event catalog (live)" in text
    assert "shipment.actual_weight_entered" in text


def test_mcp_events_resource_says_so_when_unreachable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(mcp, "_fetch_public", lambda _path: None)
    text = mcp.resource_reference_events()
    assert "Unreachable" in text and "list_event_catalog()" in text


def test_input_contract_guide_points_at_the_catalog_instead_of_listing_events() -> None:
    guide = mcp.resource_guide_input_contract()
    assert "pegasus://reference/events" in guide
    # No hand-kept list to drift: individual event names beyond the envelope example
    # and the two snapshot carriers are not repeated here.
    for name in ("move.status_changed", "invoice.paid", "trip.accepted", "pegii.sale.saved"):
        assert name not in guide
