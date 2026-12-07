"""Document generation client methods: request shape, errors, dry-run capture."""

from __future__ import annotations

import json

import httpx
import pytest

from pegasus_workflows.api import PegasusApiError, PegasusClient


def _client_with(handler) -> PegasusClient:
    return PegasusClient(
        base_url="http://api.test", token="t", transport=httpx.MockTransport(handler)
    )


def test_generate_document_posts_kind_data_and_keys() -> None:
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["path"] = request.url.path
        captured["body"] = json.loads(request.content)
        return httpx.Response(201, json={"data": {"id": "d1", "created": True}})

    out = _client_with(handler).generate_document(
        "estimate", {"x": 1}, subject_ref="NW-1", request_key="exec-1:estimate"
    )
    assert out == {"id": "d1", "created": True}
    assert captured == {
        "method": "POST",
        "path": "/api/v1/generated-documents",
        "body": {
            "kind": "estimate",
            "data": {"x": 1},
            "subjectRef": "NW-1",
            "requestKey": "exec-1:estimate",
        },
    }


def test_generate_document_omits_unset_options() -> None:
    bodies: list = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(201, json={"data": {}})

    _client_with(handler).generate_document("rights-receipt", {"y": 2})
    assert bodies == [{"kind": "rights-receipt", "data": {"y": 2}}]


def test_generate_document_raises_with_the_issues() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            422,
            json={
                "error": "data does not match",
                "code": "DATA_INVALID",
                "issues": [{"path": "estimate.totalCents", "message": "must equal"}],
            },
        )

    with pytest.raises(PegasusApiError) as err:
        _client_with(handler).generate_document("estimate", {})
    assert err.value.status_code == 422
    assert err.value.code == "DATA_INVALID"


def test_kinds_and_read_paths() -> None:
    seen: list = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.url.path))
        return httpx.Response(200, json={"data": {"kind": "estimate"}, "fieldKinds": []})

    client = _client_with(handler)
    assert client.document_kinds()["fieldKinds"] == []
    assert client.document_kind("estimate") == {"kind": "estimate"}
    assert client.get_generated_document("d1") == {"kind": "estimate"}
    assert seen == [
        ("GET", "/api/v1/document-kinds"),
        ("GET", "/api/v1/document-kinds/estimate"),
        ("GET", "/api/v1/generated-documents/d1"),
    ]


def test_generate_document_is_captured_under_dry_run() -> None:
    client = PegasusClient(base_url="http://dry-run.invalid", token="t", dry_run=True)
    out = client.generate_document("estimate", {"a": 1}, request_key="k")
    assert out["dryRun"] is True
    assert client.captured[-1]["capability"] == "GenerateDocument"
    assert client.captured[-1]["args"] == {
        "kind": "estimate",
        "data": {"a": 1},
        "subject_ref": None,
        "request_key": "k",
    }


def test_create_esign_task_posts_to_the_order_link() -> None:
    captured: list = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append((request.method, request.url.path, json.loads(request.content)))
        return httpx.Response(201, json={"data": {"id": "t1", "kind": "esign", "created": True}})

    client = _client_with(handler)
    assert client.create_esign_task("NW-1", "d1")["id"] == "t1"
    client.create_esign_task("NW-1", "d1", title="Sign your BOL", due_at="2026-12-10T17:00:00Z")
    assert captured == [
        ("POST", "/api/v1/portal/links/NW-1/esign-tasks", {"documentId": "d1"}),
        (
            "POST",
            "/api/v1/portal/links/NW-1/esign-tasks",
            {"documentId": "d1", "title": "Sign your BOL", "dueAt": "2026-12-10T17:00:00Z"},
        ),
    ]


def test_create_esign_task_raises_bol_too_late() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            409,
            json={
                "error": "A bill of lading must be signed at least 3 days before loading",
                "code": "BOL_TOO_LATE",
                "loadDate": "2026-12-09",
                "daysBeforeLoad": 2,
            },
        )

    with pytest.raises(PegasusApiError) as err:
        _client_with(handler).create_esign_task("NW-1", "d1")
    assert err.value.status_code == 409
    assert err.value.code == "BOL_TOO_LATE"


def test_get_signing_record_path() -> None:
    seen: list = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.url.path))
        return httpx.Response(200, json={"data": {"id": "r1", "signers": ["shipper"]}})

    assert _client_with(handler).get_signing_record("r1")["signers"] == ["shipper"]
    assert seen == [("GET", "/api/v1/signing-records/r1")]


def test_create_esign_task_is_captured_under_dry_run() -> None:
    client = PegasusClient(base_url="http://dry-run.invalid", token="t", dry_run=True)
    out = client.create_esign_task("NW-1", "d1")
    assert out["dryRun"] is True
    assert client.captured[-1]["capability"] == "ManagePortalLink"
    assert client.captured[-1]["args"] == {
        "order_ref": "NW-1",
        "document_id": "d1",
        "title": None,
        "due_at": None,
    }
