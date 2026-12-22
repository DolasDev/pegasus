"""Tests for ``pegasus_workflows.testing`` — the offline activity harness.

These exercise the real activity bodies (via Temporal's ``ActivityEnvironment``)
against a fake client, proving reads pass through, mutations are captured (never
performed), and the ``if client is None`` stub branch is retired.
"""

from __future__ import annotations

import asyncio
import inspect

import pytest

from pegasus_workflows import PegasusClient, activity
from pegasus_workflows.testing import (
    _HYBRID,
    _IGNORED,
    _MUTATIONS,
    _READS,
    CaptureError,
    FakeClient,
    arun_activity,
    fake_client,
    run_activity,
)

# --- activities under test (mirror the consumer `_runtime_client()` pattern) ---


def _runtime_client() -> PegasusClient | None:
    try:
        return PegasusClient.from_runtime()
    except RuntimeError:
        return None


@activity.defn
async def fetch_and_notify(order_id: str) -> dict:
    """A real read + a real mutation, guarded by the legacy stub branch."""
    client = _runtime_client()
    if client is None:
        return {"stub": True}
    order = client.get_order(order_id)
    client.send_sms(to="+15551234567", body=f"order {order['orderNumber']} saved")
    return {"stub": False, "orderNumber": order["orderNumber"]}


@activity.defn
def close_it(order_id: str) -> dict:
    """A synchronous activity performing a single mutation."""
    client = PegasusClient.from_runtime()
    return client.close_task(order_id=order_id, task_type="date_confirmation")


@activity.defn
async def map_only(integration_id: str, order: dict) -> dict:
    """A benign mapping read — should capture nothing."""
    client = PegasusClient.from_runtime()
    return client.map_to_external(integration_id, order)


# --- reads ---------------------------------------------------------------------


def test_keyed_read_passthrough() -> None:
    client = fake_client(reads={"get_order": {"S-123": {"orderNumber": "S-123"}}})
    assert client.get_order("S-123") == {"orderNumber": "S-123"}
    assert client.captured == []


def test_dry_run_integration_served_as_keyed_read() -> None:
    # Keyed by integration_id (like map_from_external); a read, so nothing captured.
    client = fake_client(
        reads={"dry_run_integration": {"demo_partner": {"canonical": {}, "valid": True}}}
    )
    assert client.dry_run_integration("demo_partner", "490574") == {
        "canonical": {},
        "valid": True,
    }
    assert client.captured == []


def test_whole_value_read_passthrough() -> None:
    rows = [{"orderNumber": 1}, {"orderNumber": 2}]
    client = fake_client(reads={"search_orders": rows})
    assert client.search_orders("plan_pack", "2026-10-20", "2026-10-20") == rows
    assert client.captured == []


@pytest.mark.parametrize("date_field", ["del_date", "plan_del", "sit_date", "lng_dis_del_plan"])
def test_whole_value_read_passthrough_accepts_the_newer_search_date_fields(date_field: str) -> None:
    # sdk-feedback/0050: a fixture serves a search on the 0.63.0 fields without error.
    rows = [{"orderNumber": 1, "delivery": {"planned": "2026-11-10"}}]
    client = fake_client(reads={"search_orders": rows})
    assert client.search_orders(date_field, "2026-11-10", "2026-11-10") == rows
    assert client.captured == []


def test_missing_fixture_raises() -> None:
    client = fake_client()
    with pytest.raises(CaptureError, match="no fixture for read 'get_order'"):
        client.get_order("S-1")


def test_missing_keyed_fixture_raises() -> None:
    client = fake_client(reads={"get_order": {"S-1": {}}})
    with pytest.raises(CaptureError, match="no fixture for get_order"):
        client.get_order("S-999")


def test_get_projection_absent_returns_none() -> None:
    # A missing projection fixture mirrors the real 404 -> None contract.
    client = fake_client()
    assert client.get_projection("demo_partner", "order", "S-1") is None


def test_get_correlated_state_absent_returns_none() -> None:
    # Same contract as get_projection: an entity with no correlation is a
    # legitimate None, so the miss path is exercisable without a fixture.
    client = fake_client()
    assert client.get_correlated_state("atlas_settlement", "settlement", "shipment", "s-1") is None


def test_get_correlated_state_is_keyed_by_local_entity_id() -> None:
    client = fake_client(
        reads={"get_correlated_state": {"ship-7": {"entityKey": "SETT-1", "projection": None}}}
    )
    row = client.get_correlated_state("atlas_settlement", "settlement", "shipment", "ship-7")
    assert row["entityKey"] == "SETT-1"
    # An unstaged local id falls through to the None contract, not an error.
    assert client.get_correlated_state("atlas_settlement", "settlement", "shipment", "x") is None


# --- mutations -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("call", "capability"),
    [
        (lambda c: c.send_sms(to="+1555", body="hi"), "SendSms"),
        (lambda c: c.emit_event("order.saved", {"id": 1}), "EmitTenantEvent"),
        (lambda c: c.close_task(order_id="S-1", task_type="t"), "CloseTask"),
        (lambda c: c.close_task(task_id="77"), "CloseTask"),
        (lambda c: c.block_task("6f1c2a9e-1b2c-4d3e-8f90-0123456789ab", "stuck"), "BlockTask"),
        (lambda c: c.unblock_task("6f1c2a9e-1b2c-4d3e-8f90-0123456789ab"), "BlockTask"),
        (
            lambda c: c.put_task_definition("confirm-oa", title="t", owning_role="coordinator"),
            "ManageTaskDefinitions",
        ),
        (lambda c: c.retire_task_definition("confirm-oa"), "ManageTaskDefinitions"),
        (
            lambda c: c.create_task(
                "490317", "Pulse Follow-Up", "Call back", due_date="2026-10-20"
            ),
            "CreateTask",
        ),
        (lambda c: c.update_order("S-1", {"Survey": {"SerivceStatus": "x"}}), "WriteOrder"),
        (lambda c: c.add_order_memo("490317", 4, "Pulse reply", "Thanks"), "WriteOrderMemo"),
        (lambda c: c.set_driver_ratings({75: 4.75}), "WriteDriverRating"),
        (lambda c: c.put_projection("i", "order", "S-1", {"x": 1}), "WriteIntegrationProjection"),
        (lambda c: c.delete_projection("i", "order", "S-1"), "WriteIntegrationProjection"),
        (lambda c: c.set_config("K", "v"), "ManageWorkflowConfigs"),
        (lambda c: c.set_secret("K", "v"), "ManageWorkflowSecrets"),
        (lambda c: c.deliver_to_external("demo_partner", {"x": 1}), "DeliverToExternal"),
    ],
)
def test_mutation_is_captured_not_performed(call, capability) -> None:
    client = fake_client()
    call(client)
    assert len(client.captured) == 1
    assert client.captured[0]["capability"] == capability


def test_capture_records_args_and_synthetic_return() -> None:
    client = fake_client()
    result = client.send_sms(to="+1555", body="hello")
    entry = client.captured[0]
    assert entry["method"] == "send_sms"
    # Unified shape: `args` is a named dict (no separate `kwargs`), regardless of
    # whether the author called positionally or by keyword; return key is
    # `wouldReturn` — identical to the server-side dry-run record (0016).
    assert entry["args"] == {"to": "+1555", "body": "hello"}
    assert "kwargs" not in entry
    assert entry["wouldReturn"] == result
    assert result["data"]["dryRun"] is True


def test_deliver_to_external_capture_shape() -> None:
    client = fake_client()
    result = client.deliver_to_external("demo_partner", {"orderNumber": "S-1"})
    assert result == {"delivered": False, "status": None, "response": None, "dryRun": True}
    entry = client.captured[0]
    assert entry["capability"] == "DeliverToExternal"
    assert entry["args"] == {"integration_id": "demo_partner", "external": {"orderNumber": "S-1"}}


def test_call_external_get_is_a_read_served_from_fixture() -> None:
    client = fake_client(
        reads={"call_external": {"/OM/m1/GetShipmentDetail": {"status": 200, "response": {"a": 1}}}}
    )
    got = client.call_external(
        "sirva_ade_shipment", method="GET", path="/OM/m1/GetShipmentDetail", query={"x": 1}
    )
    assert got == {"status": 200, "response": {"a": 1}}
    assert client.captured == []  # a read captures nothing


def test_call_external_get_without_fixture_raises() -> None:
    client = fake_client()
    with pytest.raises(CaptureError, match="no fixture for read call_external"):
        client.call_external("sirva_ade_shipment", method="GET", path="/x")


def test_call_external_post_is_captured_not_performed() -> None:
    client = fake_client()
    result = client.call_external(
        "sirva_ade_document", method="POST", path="/Imaging/m3/AddDocument", body={"f": 1}
    )
    assert result == {"status": None, "response": None, "ok": False, "dryRun": True}
    entry = client.captured[0]
    assert entry["capability"] == "CallExternal"
    assert entry["args"] == {
        "integration_id": "sirva_ade_document",
        "method": "POST",
        "path": "/Imaging/m3/AddDocument",
    }


def test_call_external_mutating_override_captures_a_get() -> None:
    client = fake_client()
    client.call_external("i", method="GET", path="/weird", mutating=True)
    assert client.captured[0]["capability"] == "CallExternal"


def test_record_side_effect() -> None:
    client = fake_client()
    client.record_side_effect("raw_post", {"url": "https://partner/x"})
    assert client.captured[0]["capability"] == "custom"
    assert client.captured[0]["payload"] == {"url": "https://partner/x"}


def test_ignored_method_raises() -> None:
    client = fake_client()
    with pytest.raises(AttributeError, match="does not support 'run_workflow'"):
        client.run_workflow("wf-1")


def test_is_dry_run_true() -> None:
    assert fake_client().is_dry_run is True


# --- run_activity (real body via ActivityEnvironment) --------------------------


def test_run_activity_runs_real_body_not_stub() -> None:
    client = fake_client(reads={"get_order": {"S-9": {"orderNumber": "S-9"}}})
    result = run_activity(fetch_and_notify, "S-9", client=client)
    # The real body ran — not the `if client is None` stub branch.
    assert result == {"stub": False, "orderNumber": "S-9"}
    # The mutation was captured, not performed.
    assert [c["capability"] for c in client.captured] == ["SendSms"]
    assert client.captured[0]["args"]["body"] == "order S-9 saved"


def test_run_activity_sync_activity() -> None:
    client = fake_client()
    result = run_activity(close_it, "S-1", client=client)
    assert result["status"] == "closed"
    assert client.captured[0]["capability"] == "CloseTask"


def test_run_activity_benign_read_captures_nothing() -> None:
    client = fake_client(reads={"map_to_external": {"demo_partner": {"external": {"a": 1}}}})
    body = run_activity(map_only, "demo_partner", {"orderNumber": "S-1"}, client=client)
    assert body == {"external": {"a": 1}}
    assert client.captured == []


def test_from_runtime_restored_after_run() -> None:
    # The patch is scoped to the call; outside it, from_runtime behaves normally.
    run_activity(close_it, "S-1", client=fake_client())
    with pytest.raises(RuntimeError):
        PegasusClient.from_runtime()


def test_arun_activity_coroutine() -> None:
    # arun_activity is the awaitable variant; drive it directly (the SDK test
    # suite has no pytest-asyncio plugin) to cover the async path.
    client = fake_client(reads={"get_order": {"S-2": {"orderNumber": "S-2"}}})
    result = asyncio.run(arun_activity(fetch_and_notify, "S-2", client=client))
    assert result["orderNumber"] == "S-2"


# --- anti-drift: every PegasusClient runtime method must be classified ---------


def test_classification_covers_every_client_method() -> None:
    # from_runtime (constructor) and record_side_effect (dry-run helper) are not
    # HTTP read/mutation methods, so they are not part of the classification.
    _NON_HTTP = {"from_runtime", "record_side_effect"}
    public = {
        name
        for name, member in inspect.getmembers(PegasusClient, callable)
        if not name.startswith("_") and name not in _NON_HTTP
    }
    classified = set(_READS) | set(_MUTATIONS) | set(_IGNORED) | set(_HYBRID)
    missing = public - classified
    stale = classified - public
    assert not missing, f"PegasusClient methods not classified in testing harness: {missing}"
    assert not stale, f"testing harness classifies non-existent methods: {stale}"


def test_fake_client_is_fakeclient_instance() -> None:
    assert isinstance(fake_client(), FakeClient)


# --- 0016 parity: offline record == server-side dry-run record ------------------

# A representative call per mutation, exercised against BOTH the offline fake and
# a real dry-run PegasusClient. The two capture records must be byte-for-byte
# equal — the guarantee that an offline `client.captured` assertion describes the
# real web-UI dry-run trace. Fails loudly if either shape drifts.
_MUTATION_CALLS = [
    lambda c: c.send_sms(to="+15551234567", body="hi"),
    lambda c: c.send_email("a@nwmovers.test", "s", "b", dedup_key="k"),
    lambda c: c.notify("t", "b", to_roles="driver", order_num=4242, dedup_key="k"),
    lambda c: c.record_sms_opt_out("+15551234567"),
    lambda c: c.mark_text_message_read("m-1"),
    lambda c: c.emit_event("order.saved", {"id": 1}),
    lambda c: c.close_task(order_id="S-1", task_type="date_confirmation", reason="done"),
    lambda c: c.close_task(task_id=77, reason="done"),
    lambda c: c.create_task("490317", definition="confirm-oa"),
    lambda c: c.block_task("6f1c2a9e-1b2c-4d3e-8f90-0123456789ab", "stuck"),
    lambda c: c.unblock_task("6f1c2a9e-1b2c-4d3e-8f90-0123456789ab"),
    lambda c: c.put_task_definition("confirm-oa", title="t", owning_role="coordinator"),
    lambda c: c.retire_task_definition("confirm-oa"),
    lambda c: c.create_task(
        "490317",
        "Pulse Follow-Up",
        "Call back",
        due_date="2026-10-20",
        priority="high",
        dedup_key="pulse-490317-2026-10-16",
    ),
    lambda c: c.create_task(
        "490317",
        "Confirm Actuals",
        "Confirm actuals with PVO",
        role="operations",
        dedup_key="actuals-490317",
    ),
    lambda c: c.update_order("S-1", {"Survey": {"SerivceStatus": "In Progress"}}),
    lambda c: c.set_driver_ratings({75: 4.75, 81: None}),
    lambda c: c.add_order_memo(
        "490317",
        4,
        "Pulse reply",
        "Thanks",
        next_action="Call back",
        next_date="2026-10-20",
        person_code=8121,
        dedup_key="pulse-reply-4455",
    ),
    lambda c: c.put_projection("demo_partner", "order", "S-1", {"x": 1}),
    lambda c: c.delete_projection("demo_partner", "order", "S-1"),
    lambda c: c.put_workflow_state("nw_pulse", "pulse:1:pack", {"s": "pending"}, if_absent=True),
    lambda c: c.delete_workflow_state("nw_pulse", "pulse:1:pack", expected_version=2),
    lambda c: c.publish_integration_config("demo_partner", mapping={}, rules={}, corpus=[]),
    lambda c: c.rollback_integration_config("demo_partner", version=2),
    lambda c: c.fork_integration_config("demo_partner"),
    lambda c: c.delete_integration_config("demo_partner"),
    lambda c: c.set_secret("K", "v"),
    lambda c: c.delete_secret("K"),
    lambda c: c.set_config("K", "v"),
    lambda c: c.delete_config("K"),
    lambda c: c.deliver_to_external("demo_partner", {"orderNumber": "S-1"}),
    lambda c: c.put_blob(b"bytes", "application/pdf"),
    lambda c: c.publish_feedback_form("post-move-csat", title="CSAT", definition={"questions": []}),
    lambda c: c.rollback_feedback_form("post-move-csat", 2),
    lambda c: c.publish_warehouse_layout("main", {"formatVersion": 1}),
    lambda c: c.rollback_warehouse_layout("main", 2),
    lambda c: c.create_feedback_request("post-move-csat", subject_type="move", subject_id="1"),
    lambda c: c.ensure_portal_link("9100", name="Jane", email="jane@example.com"),
    lambda c: c.revoke_portal_link("9100"),
    lambda c: c.generate_document("estimate", {"a": 1}, subject_ref="9100", request_key="k1"),
    lambda c: c.create_esign_task("9100", "d1", title="Sign it"),
]


@pytest.mark.parametrize("call", _MUTATION_CALLS)
def test_offline_record_matches_server_side_dry_run(call) -> None:
    fake = fake_client()
    real = PegasusClient(base_url="http://dry-run.invalid", token="dry-run", dry_run=True)
    call(fake)
    call(real)
    assert fake.captured[-1] == real.captured[-1]
    # And it is the canonical shape — named `args` dict, `wouldReturn`, no `kwargs`.
    entry = fake.captured[-1]
    assert set(entry) == {"method", "capability", "args", "wouldReturn"}
    assert isinstance(entry["args"], dict)


def _dry_client() -> PegasusClient:
    return PegasusClient(base_url="http://dry-run.invalid", token="dry-run", dry_run=True)


@pytest.mark.parametrize("make", [fake_client, _dry_client], ids=["offline", "dry_run"])
def test_put_projection_rehearsal_reports_a_requested_correlation(make) -> None:
    # sdk-feedback 0045 B: the docstring tells authors to check `correlation`
    # when they rely on reading back by local id. If the synthetic result left
    # the key out, that check could never fire in the one rehearsal meant to
    # catch a missing binding before production.
    row = make().put_projection(
        "weichert", "order", "O-1", {"x": 1}, local_entity_type="order", local_entity_id="490317"
    )
    assert row["correlation"] == {"outcome": "dryRun"}


@pytest.mark.parametrize("make", [fake_client, _dry_client], ids=["offline", "dry_run"])
def test_put_projection_rehearsal_omits_correlation_when_none_requested(make) -> None:
    # …and leaves the key out when no binding was asked for, like the server, so
    # `row.get("correlation")` tells the two cases apart offline.
    row = make().put_projection("weichert", "order", "O-1", {"x": 1})
    assert "correlation" not in row


def test_every_mutation_has_a_parity_call() -> None:
    # Keep the parity matrix exhaustive: one call per classified mutation.
    covered = {c(_MethodRecorder()) for c in _MUTATION_CALLS}
    assert covered == set(_MUTATIONS), (
        f"parity matrix out of sync with _MUTATIONS: "
        f"missing={set(_MUTATIONS) - covered}, extra={covered - set(_MUTATIONS)}"
    )


class _MethodRecorder:
    """Records which method name a parity lambda invokes (no execution)."""

    def __getattr__(self, name: str):
        def _record(*_a, **_k) -> str:
            return name

        return _record
