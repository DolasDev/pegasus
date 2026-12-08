"""Document kinds discovery (0.76.0): the CLI (``documents kinds`` / ``documents kind``)
and the MCP resource ``pegasus://reference/document-kinds``. The API's
``GET /api/v1/document-kinds`` is the only source. E-sign (0.77.0): the CLI
``documents signing-record`` and the resource's e-sign paragraph.
"""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
from typer.testing import CliRunner

import pegasus_workflows.cli.documents as docs
import pegasus_workflows.cli.mcp_server as mcp
from pegasus_workflows.api import PegasusClient

runner = CliRunner()
_TOKEN = "vnd_" + "a" * 48

KINDS = {
    "data": [
        {"kind": "estimate", "title": "Written estimate", "description": "d", "generatable": True},
        {
            "kind": "bill-of-lading",
            "title": "Bill of lading",
            "description": "d",
            "generatable": False,
            "unavailableReason": "Arrives with e-signing.",
        },
    ],
    "fieldKinds": ["signature"],
}
ESTIMATE = {
    "kind": "estimate",
    "title": "Written estimate",
    "description": "Binding or non-binding written estimate.",
    "generatable": True,
    "schema": {"type": "object", "required": ["estimate"]},
    "sample": {"estimate": {"totalCents": 100}},
    "fieldKinds": ["signature"],
}


def _handler(request: httpx.Request) -> httpx.Response:
    path = request.url.path
    if path == "/api/v1/document-kinds":
        return httpx.Response(200, json=KINDS)
    if path == "/api/v1/document-kinds/estimate":
        return httpx.Response(200, json={"data": ESTIMATE})
    if path.startswith("/api/v1/document-kinds/"):
        return httpx.Response(404, json={"error": "Unknown document kind", "code": "NOT_FOUND"})
    if path == "/api/v1/signing-records/r1":
        return httpx.Response(
            200, json={"data": {"id": "r1", "signers": ["shipper"], "url": "https://s3/x"}}
        )
    if path.startswith("/api/v1/signing-records/"):
        return httpx.Response(404, json={"error": "No signed record", "code": "NOT_FOUND"})
    raise AssertionError(f"unexpected request {request.method} {path}")


@pytest.fixture
def cli_env(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: ANN001
    def factory(base_url: str, token: str, **_: Any) -> PegasusClient:
        return PegasusClient(
            base_url=base_url, token=token, transport=httpx.MockTransport(_handler)
        )

    monkeypatch.setattr(docs, "PegasusClient", factory)
    monkeypatch.setenv("PEGASUS_CREDENTIALS_FILE", str(tmp_path / "credentials"))
    monkeypatch.delenv("PEGASUS_WORKFLOW_TOKEN", raising=False)
    monkeypatch.delenv("PEGASUS_BASE_URL", raising=False)


@pytest.mark.usefixtures("cli_env")
def test_cli_kinds_lists_each_kind_and_whether_it_is_ready() -> None:
    result = runner.invoke(docs.documents_app, ["kinds", "--token", _TOKEN])
    assert result.exit_code == 0, result.output
    lines = result.output.splitlines()
    assert lines[0].startswith("estimate") and "ready" in lines[0]
    assert lines[1].startswith("bill-of-lading") and "not yet" in lines[1]


@pytest.mark.usefixtures("cli_env")
def test_cli_kind_prints_schema_and_sample() -> None:
    result = runner.invoke(docs.documents_app, ["kind", "estimate", "--token", _TOKEN])
    assert result.exit_code == 0, result.output
    assert "Data schema:" in result.output and '"required"' in result.output
    assert '"totalCents": 100' in result.output


@pytest.mark.usefixtures("cli_env")
def test_cli_kind_sample_only_prints_valid_json() -> None:
    result = runner.invoke(docs.documents_app, ["kind", "estimate", "--sample", "--token", _TOKEN])
    assert result.exit_code == 0, result.output
    assert json.loads(result.output) == ESTIMATE["sample"]


@pytest.mark.usefixtures("cli_env")
def test_cli_unknown_kind_exits_1_with_a_hint() -> None:
    result = runner.invoke(docs.documents_app, ["kind", "invoice", "--token", _TOKEN])
    assert result.exit_code == 1
    assert "not a document kind" in result.output


def test_documents_group_is_registered_on_the_root_cli() -> None:
    from pegasus_workflows.cli import app

    result = runner.invoke(app, ["documents", "--help"])
    assert result.exit_code == 0, result.output
    assert "kinds" in result.output and "kind" in result.output
    assert "signing-record" in result.output


@pytest.mark.usefixtures("cli_env")
def test_cli_signing_record_prints_the_record() -> None:
    result = runner.invoke(docs.documents_app, ["signing-record", "r1", "--token", _TOKEN])
    assert result.exit_code == 0, result.output
    assert json.loads(result.output)["signers"] == ["shipper"]
    missing = runner.invoke(docs.documents_app, ["signing-record", "nope", "--token", _TOKEN])
    assert missing.exit_code == 1


def test_mcp_resource_embeds_the_live_kinds_and_each_contract(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[str] = []

    def fake_fetch(path: str) -> str | None:
        seen.append(path)
        if path == "/api/v1/document-kinds":
            return json.dumps(KINDS)
        if path == "/api/v1/document-kinds/estimate":
            return json.dumps({"data": ESTIMATE})
        if path == "/api/v1/document-kinds/bill-of-lading":
            return json.dumps({"data": {"kind": "bill-of-lading", "schema": None}})
        return None

    monkeypatch.setattr(mcp, "_fetch_public", fake_fetch)
    text = mcp.resource_reference_document_kinds()
    assert seen == [
        "/api/v1/document-kinds",
        "/api/v1/document-kinds/estimate",
        "/api/v1/document-kinds/bill-of-lading",
    ]
    assert "# Document kinds (live)" in text
    assert "## estimate" in text and '"totalCents": 100' in text
    assert "generate_document" in text
    assert "create_esign_task" in text and "document.signed" in text
    assert 'correlation_path="payload.orderRef"' in text


def test_mcp_resource_says_so_when_unreachable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(mcp, "_fetch_public", lambda _path: None)
    text = mcp.resource_reference_document_kinds()
    assert "Unreachable" in text and "document_kinds()" in text
