"""Customer-portal client methods: request shape, errors, dry-run capture."""

from __future__ import annotations

import json

import httpx
import pytest

from pegasus_workflows.api import PegasusApiError, PegasusClient


def _client_with(handler) -> PegasusClient:
    return PegasusClient(
        base_url="http://api.test", token="t", transport=httpx.MockTransport(handler)
    )


def test_ensure_portal_link_puts_the_order_and_contact() -> None:
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["path"] = request.url.path
        captured["body"] = json.loads(request.content)
        return httpx.Response(
            201, json={"data": {"url": "https://t/portal/cpl_x", "created": True}}
        )

    out = _client_with(handler).ensure_portal_link(
        "9100", name="Jane", email="jane@example.com", phone="+14045551212", channel="sms"
    )
    assert out == {"url": "https://t/portal/cpl_x", "created": True}
    assert captured == {
        "method": "PUT",
        "path": "/api/v1/portal/links",
        "body": {
            "orderRef": "9100",
            "contact": {"name": "Jane", "email": "jane@example.com", "phone": "+14045551212"},
            "channel": "sms",
        },
    }


def test_ensure_portal_link_omits_a_missing_phone_and_defaults_to_email() -> None:
    bodies: list = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(200, json={"data": {}})

    _client_with(handler).ensure_portal_link("9100", name="Jane", email="jane@example.com")
    assert bodies == [
        {
            "orderRef": "9100",
            "contact": {"name": "Jane", "email": "jane@example.com"},
            "channel": "email",
        }
    ]


def test_get_and_revoke_portal_link() -> None:
    seen: list = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.url.path))
        return httpx.Response(200, json={"data": {"orderRef": "9100"}})

    client = _client_with(handler)
    assert client.get_portal_link("9100") == {"orderRef": "9100"}
    assert client.revoke_portal_link("9100") == {"orderRef": "9100"}
    assert seen == [
        ("GET", "/api/v1/portal/links/9100"),
        ("POST", "/api/v1/portal/links/9100/revoke"),
    ]


def test_ensure_portal_link_raises_the_api_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": "nope", "code": "VALIDATION_ERROR"})

    with pytest.raises(PegasusApiError) as exc_info:
        _client_with(handler).ensure_portal_link("bad ref", name="J", email="j@x.y")
    assert (exc_info.value.status_code, exc_info.value.code) == (400, "VALIDATION_ERROR")


def test_portal_mutations_are_captured_under_dry_run() -> None:
    client = PegasusClient(base_url="http://dry-run.invalid", token="dry-run", dry_run=True)
    out = client.ensure_portal_link("9100", name="Jane", email="jane@example.com")
    assert out["dryRun"] is True
    client.revoke_portal_link("9100")
    assert [c["capability"] for c in client.captured] == ["ManagePortalLink", "ManagePortalLink"]
