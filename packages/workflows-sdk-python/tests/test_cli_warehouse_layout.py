"""Tests for ``pegasus-workflows warehouse-layout`` and its MCP tools."""

from __future__ import annotations

import csv
import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from typer.testing import CliRunner

import pegasus_workflows.cli.mcp_server as ms
import pegasus_workflows.cli.warehouse_layout as wl
from pegasus_workflows.api import PegasusApiError, WarehouseLayoutInvalid
from pegasus_workflows.cli import app

runner = CliRunner()
_SVG = "<svg><title>Entrepôt 倉庫</title></svg>"
_ISSUE = {"code": "DUPLICATE_POSITION_NAME", "message": "A-1 is used twice."}
_WARNING = {"code": "POSITIONS_WITHOUT_LOCATION", "message": "2 position(s) have no location"}
_REPORT = {"positions": 4, "zones": 1, "linked": 3, "warnings": [_WARNING]}


class _Fake:
    """Stands in for PegasusClient. ``replies`` overrides a method's result, or raises it."""

    replies: dict[str, Any] = {}
    calls: list[tuple] = []

    def __init__(self, base_url: str, token: str, **_: Any) -> None:
        pass

    def _reply(self, name: str, default: Any, *args: Any) -> Any:
        _Fake.calls.append((name, *args))
        reply = _Fake.replies.get(name, default)
        if isinstance(reply, Exception):
            raise reply
        return dict(reply) if isinstance(reply, dict) else reply

    def list_warehouse_locations(self, *, company: str | None = None) -> Any:
        rows = [{"id": 1, "code": "LOC-1", "name": "Allée 1, é", "onHandUnits": 7}]
        return self._reply("locations", rows, company)

    def preview_warehouse_layout(self, layout: Any) -> Any:
        drawn = {"svg": _SVG, "positions": 4, "zones": 1, "errors": [], "warnings": []}
        return self._reply("preview", drawn, layout)

    def validate_warehouse_layout(self, key: str, layout: Any, *, company: str | None) -> Any:
        ok = {"valid": True, "company": "MAIN", "report": _REPORT}
        return self._reply("validate", ok, key, layout, company)

    def publish_warehouse_layout(self, key: str, layout: Any, *, company: str | None) -> Any:
        return self._reply("publish", {"version": 3, "report": _REPORT}, key, layout, company)

    def list_warehouse_layouts(self) -> Any:
        return self._reply("list", [{"key": "main", "version": 3, "title": "North"}])

    def get_warehouse_layout(self, key: str) -> Any:
        return self._reply("get", {"version": 3, "definition": {"title": "倉庫"}}, key)

    def list_warehouse_layout_versions(self, key: str) -> Any:
        rows = [{"version": 3, "status": "PUBLISHED", "createdAt": "2026-12-22"}]
        return self._reply("versions", rows, key)

    def rollback_warehouse_layout(self, key: str, version: int) -> Any:
        return self._reply("rollback", {"version": 4}, key, version)


@pytest.fixture(autouse=True)
def opened(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    _Fake.replies, _Fake.calls = {}, []
    monkeypatch.setattr(wl, "PegasusClient", _Fake)
    monkeypatch.setattr(ms, "PegasusClient", _Fake)
    monkeypatch.setenv("PEGASUS_CREDENTIALS_FILE", str(tmp_path / "credentials"))
    monkeypatch.setenv("PEGASUS_WORKFLOW_TOKEN", "vnd_" + "a" * 48)
    monkeypatch.delenv("PEGASUS_BASE_URL", raising=False)
    urls: list[str] = []
    monkeypatch.setattr(wl.webbrowser, "open", urls.append)
    return urls


@pytest.fixture
def work(tmp_path: Path) -> Path:
    directory = tmp_path / "map"
    directory.mkdir()
    (directory / "layout.json").write_text('{"title": "倉庫"}', encoding="utf-8")
    return directory


def _run(*args: Any) -> Any:
    return runner.invoke(app, ["warehouse-layout", *map(str, args)])


def test_init_writes_the_starter_and_the_location_names(tmp_path: Path) -> None:
    out = tmp_path / "new"
    result = _run("init", "-d", out, "--company", "EAST")
    assert result.exit_code == 0, result.output
    assert json.loads((out / "layout.json").read_text(encoding="utf-8")) == wl.STARTER_LAYOUT
    with (out / "locations.csv").open(encoding="utf-8", newline="") as fh:
        rows = list(csv.reader(fh))
    assert rows == [["name", "code", "onHandUnits"], ["Allée 1, é", "LOC-1", "7"]]
    assert _Fake.calls == [("locations", "EAST")]


def test_init_still_writes_the_starter_when_the_site_is_down(tmp_path: Path) -> None:
    _Fake.replies["locations"] = PegasusApiError(503, "PEGII_API_NOT_CONFIGURED", "No site.")
    result = _run("init", "-d", tmp_path / "new")
    assert result.exit_code == 0, result.output
    assert (tmp_path / "new" / "layout.json").is_file()
    assert not (tmp_path / "new" / "locations.csv").exists()
    assert "No site." in result.output


@pytest.mark.parametrize("args", [("init",), ("pull", "main")])
def test_an_existing_layout_is_kept_unless_forced(work: Path, args: tuple) -> None:
    before = (work / "layout.json").read_bytes()
    assert _run(*args, "-d", work).exit_code == 1
    assert (work / "layout.json").read_bytes() == before
    assert _run(*args, "-d", work, "--force").exit_code == 0


def test_locations_prints_or_writes_csv(tmp_path: Path) -> None:
    assert "Allée 1, é\tLOC-1\t7" in _run("locations").output
    target = tmp_path / "out" / "l.csv"
    assert _run("locations", "--csv", target).exit_code == 0
    assert b"\r\r\n" not in target.read_bytes()


def test_preview_draws_and_opens(work: Path, opened: list[str]) -> None:
    result = _run("preview", "-d", work)
    assert result.exit_code == 0, result.output
    assert (work / "preview.svg").read_bytes().decode("utf-8") == _SVG
    assert opened == [(work / "preview.svg").resolve().as_uri()]
    assert _run("preview", "-d", work, "--no-open").exit_code == 0
    assert len(opened) == 1


def test_preview_with_errors_still_draws_but_fails(work: Path) -> None:
    _Fake.replies["preview"] = {
        "svg": _SVG,
        "positions": 4,
        "zones": 0,
        "errors": [_ISSUE],
        "warnings": [],
    }
    result = _run("preview", "-d", work, "--no-open")
    assert result.exit_code == 1
    assert (work / "preview.svg").is_file()
    assert "A-1 is used twice." in result.output


def test_watch_redraws_only_on_change_and_survives_bad_input(
    work: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    layout = work / "layout.json"
    ticks = 0

    def sleep(_: float) -> None:
        nonlocal ticks
        ticks += 1
        if ticks == 2:
            layout.write_text("{ half saved", encoding="utf-8")
        elif ticks == 3:
            layout.write_text('{"title": "fixed, and longer"}', encoding="utf-8")
        elif ticks == 4:
            layout.write_text('{"title": "offline"}', encoding="utf-8")
            _Fake.replies["preview"] = httpx.ConnectError("no network")
        elif ticks > 4:
            raise KeyboardInterrupt

    # Each look sees a new time exactly when the file was written, whatever the clock's grain.
    monkeypatch.setattr(wl, "_mtime", lambda p: hash(p.read_bytes()))
    monkeypatch.setattr(wl.time, "sleep", sleep)
    result = _run("preview", "-d", work, "--watch", "--no-open")
    assert result.exit_code == 0, result.output
    # first draw, the fix, the offline try; not the unchanged tick or the broken JSON
    assert [c[0] for c in _Fake.calls] == ["preview"] * 3
    assert "not valid JSON" in result.output
    assert "could not reach Pegasus" in result.output


def test_validate_and_publish_report_the_matching(work: Path) -> None:
    checked = _run("validate", "main", "-d", work, "--company", "EAST")
    assert checked.exit_code == 0, checked.output
    published = _run("publish", "main", "-d", work)
    assert published.exit_code == 0, published.output
    assert "published main v3" in published.output
    for result in (checked, published):
        assert "3 of 5 names linked" in result.output
        assert _WARNING["message"] in result.output
    layout = {"title": "倉庫"}
    assert _Fake.calls == [
        ("validate", "main", layout, "EAST"),
        ("publish", "main", layout, None),
    ]


def test_an_invalid_layout_lists_its_errors(work: Path) -> None:
    _Fake.replies["validate"] = {"valid": False, "errors": [_ISSUE], "warnings": []}
    _Fake.replies["publish"] = WarehouseLayoutInvalid(400, "INVALID_LAYOUT", "bad", None, [_ISSUE])
    for command in ("validate", "publish"):
        result = _run(command, "main", "-d", work)
        assert result.exit_code == 1
        assert "A-1 is used twice." in result.output


def test_company_mismatch_says_what_to_do(work: Path) -> None:
    _Fake.replies["publish"] = PegasusApiError(409, "COMPANY_MISMATCH", "Another company.")
    result = _run("publish", "main", "-d", work)
    assert result.exit_code == 1
    assert "--company" in result.output


def test_a_site_that_is_down_is_explained(work: Path) -> None:
    down = PegasusApiError(503, "PEGII_SOURCE_UNAVAILABLE", "Source not configured.")
    _Fake.replies.update(publish=down, locations=down)
    for args in (("publish", "main", "-d", work), ("locations",)):
        result = _run(*args)
        assert result.exit_code == 1
        assert "MoveManager site" in result.output


@pytest.mark.parametrize("text", [None, "{ nope", "[]"])
def test_an_unreadable_layout_never_reaches_the_api(work: Path, text: str | None) -> None:
    path = work / "layout.json"
    path.unlink() if text is None else path.write_text(text, encoding="utf-8")
    for args in (("validate", "main"), ("publish", "main"), ("preview", "--no-open")):
        assert _run(*args, "-d", work).exit_code == 1
    assert _Fake.calls == []


def test_pull_list_versions_and_rollback(tmp_path: Path) -> None:
    assert _run("pull", "main", "-d", tmp_path / "p").exit_code == 0
    pulled = (tmp_path / "p" / "layout.json").read_bytes().decode("utf-8")
    assert json.loads(pulled) == {"title": "倉庫"}
    assert "main\tv3\tNorth" in _run("list").output
    assert "v3\tPUBLISHED" in _run("versions", "main").output
    assert "live now as v4" in _run("rollback", "main", 2).output
    assert _Fake.calls[-1] == ("rollback", "main", 2)


# -- MCP -----------------------------------------------------------------------


def test_mcp_preview_writes_the_svg(work: Path) -> None:
    out = ms.tool_preview_warehouse_layout(str(work))
    assert out["ok"] is True
    assert "svg" not in out
    assert Path(out["svg_path"]).read_text(encoding="utf-8") == _SVG


def test_mcp_tools_report_failures(work: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _Fake.replies["preview"] = WarehouseLayoutInvalid(400, "INVALID_LAYOUT", "bad", None, [_ISSUE])
    out = ms.tool_preview_warehouse_layout(str(work))
    assert out["ok"] is False
    assert out["errors"] == [_ISSUE]

    _Fake.replies["validate"] = {"valid": False, "errors": [_ISSUE], "warnings": []}
    assert ms.tool_validate_warehouse_layout("main", str(work))["ok"] is False

    assert ms.tool_validate_warehouse_layout("main", str(work), profile="nope")["ok"] is False
    monkeypatch.delenv("PEGASUS_WORKFLOW_TOKEN")
    assert "no credentials" in ms.tool_validate_warehouse_layout("main", str(work))["error"]
    assert "not found" in ms.tool_preview_warehouse_layout(str(work / "gone"))["error"]


def test_mcp_validate_passes_the_company(work: Path) -> None:
    out = ms.tool_validate_warehouse_layout("main", str(work), company="EAST")
    assert out == {"ok": True, "result": {"valid": True, "company": "MAIN", "report": _REPORT}}
    assert _Fake.calls == [("validate", "main", {"title": "倉庫"}, "EAST")]


def test_mcp_docs(monkeypatch: pytest.MonkeyPatch) -> None:
    guide = ms.resource_guide_warehouse_layout()
    assert json.dumps(wl.STARTER_LAYOUT, indent=2) in guide
    monkeypatch.setattr(ms, "_fetch_public", lambda path: f"FETCHED {path}")
    live = ms.resource_reference_warehouse_layout()
    assert "FETCHED /api/v1/warehouse-layouts/schema" in live
    monkeypatch.setattr(ms, "_fetch_public", lambda _: None)
    assert "get_warehouse_layout_schema" in ms.resource_reference_warehouse_layout()
