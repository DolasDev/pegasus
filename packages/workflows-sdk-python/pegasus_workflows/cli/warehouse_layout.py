"""``pegasus-workflows warehouse-layout``: draw a warehouse map and publish it.

A layout file describes a commercial warehouse: racks, floor zones, held space, doors and
walls. Published, it shows in the Pegasus web app at ``/warehouse`` with live MoveManager
stock. Position names must match MoveManager location names; publishing never creates or
renames a location.

The working directory holds ``layout.json`` (you edit it), ``locations.csv`` (the real
location names, for reference) and ``preview.svg`` (drawn by ``preview``). The loop is
``init`` -> edit -> ``preview`` -> ``validate`` -> ``publish``.

Auth is a ``vnd_`` API key holding ``PublishWarehouseLayout`` and ``ReadWarehouseMap``
(the ``sdk_admin``, ``workflow_developer`` or ``tenant_admin`` role).
"""

from __future__ import annotations

import csv
import json
import time
import webbrowser
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import typer

from ..api import PegasusApiError, PegasusClient, WarehouseLayoutInvalid
from ._auth import base_url_option, profile_option, resolve_credentials, token_option

__all__ = ["warehouse_layout_app", "STARTER_LAYOUT"]

LAYOUT_FILE = "layout.json"
LOCATIONS_FILE = "locations.csv"
PREVIEW_FILE = "preview.svg"

#: An invented warehouse that shows each part of the format once.
STARTER_LAYOUT: dict[str, Any] = {
    "formatVersion": 1,
    "title": "Example warehouse",
    "units": "ft",
    "racks": [
        {
            "id": "A",
            "name": "{rack}-{n:2}",
            "access": "right",
            "runs": [{"start": [10, 10], "dir": "right", "bay": [8, 4], "levels": [3, 3, 3, 3]}],
        },
        {
            "id": "B",
            "name": "{rack}-{n:2}",
            "access": "left",
            "runs": [{"start": [10, 26], "dir": "right", "bay": [8, 4], "levels": [3, 3, 2, 2]}],
        },
    ],
    "zones": [{"location": "Staging East", "rect": [50, 10, 14, 20]}],
    "holds": [{"rack": "B", "level": 1, "label": "Reserved", "kind": "other"}],
    "features": [
        {"kind": "wall", "at": [0, 0], "to": [70, 0]},
        {"kind": "door", "at": [0, 20], "label": "Dock 1"},
    ],
}

warehouse_layout_app = typer.Typer(
    name="warehouse-layout",
    help="Draw a warehouse map from a layout file and publish it to the web app.",
    no_args_is_help=True,
    add_completion=False,
)


def _client(token: str | None, base_url: str | None, profile: str | None) -> PegasusClient:
    token, base_url = resolve_credentials(token, base_url, profile)
    return PegasusClient(base_url=base_url, token=token)


def _error(text: str) -> None:
    typer.secho(text, fg=typer.colors.RED, err=True)


def _print_issues(errors: list[dict[str, Any]], warnings: list[dict[str, Any]]) -> None:
    for issue in errors:
        _error(f"  error {issue.get('code')}: {issue.get('message')}")
    for issue in warnings:
        typer.secho(
            f"  warning {issue.get('code')}: {issue.get('message')}",
            fg=typer.colors.YELLOW,
            err=True,
        )


def _show_error(exc: PegasusApiError) -> None:
    _error(f"error: {exc.message or exc}")
    if isinstance(exc, WarehouseLayoutInvalid):
        _print_issues(exc.errors, exc.warnings)
    elif exc.code == "COMPANY_MISMATCH":
        _error(
            "  A warehouse keeps the company of its first version. "
            "Pass that company's code with --company."
        )
    elif (exc.code or "").startswith("PEGII_"):  # the API reached for the site and failed
        _error("  This step needs the company's MoveManager site to answer. Nothing was saved.")


def _fail(exc: PegasusApiError) -> None:
    _show_error(exc)
    raise typer.Exit(code=1) from exc


def _load_layout(directory: Path) -> dict[str, Any]:
    """Read ``layout.json``, or raise ``ValueError`` saying what is wrong with it."""
    path = directory / LAYOUT_FILE
    if not path.is_file():
        raise ValueError(f"{path} not found. `warehouse-layout init` writes a starter.")
    try:
        layout = json.loads(path.read_text(encoding="utf-8"))
    except ValueError as exc:  # bad JSON or bad UTF-8
        raise ValueError(f"{path} is not valid JSON: {exc}") from exc
    if not isinstance(layout, dict):
        raise ValueError(f"{path} must hold a JSON object.")
    return layout


def _load_or_exit(directory: Path) -> dict[str, Any]:
    try:
        return _load_layout(directory)
    except ValueError as exc:
        _error(f"error: {exc}")
        raise typer.Exit(code=1) from exc


def _write_layout(path: Path, layout: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(layout, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def _refuse_overwrite(path: Path, force: bool) -> None:
    if path.exists() and not force:
        _error(f"error: {path} already exists. Pass --force to replace it.")
        raise typer.Exit(code=1)


def _write_locations(path: Path, rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.writer(fh)
        writer.writerow(["name", "code", "onHandUnits"])
        writer.writerows([r.get("name"), r.get("code"), r.get("onHandUnits")] for r in rows)


def _dir_option() -> Any:
    return typer.Option(Path("."), "--dir", "-d", help=f"Working directory holding {LAYOUT_FILE}.")


def _company_option() -> Any:
    return typer.Option(
        None, "--company", help="Company code. Default: the tenant's default company."
    )


def _key_argument() -> Any:
    return typer.Argument(..., help="Warehouse key: a lowercase slug you choose (e.g. main).")


@warehouse_layout_app.command("init")
def init_command(
    directory: Path = _dir_option(),
    company: str = _company_option(),
    force: bool = typer.Option(False, "--force", help=f"Replace an existing {LAYOUT_FILE}."),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """Write a starter layout.json, and locations.csv with your real location names.

    If the MoveManager site can't be reached, the starter is still written. Run
    `warehouse-layout locations --csv locations.csv` later for the names.
    """
    client = _client(token, base_url, profile)
    layout_path = directory / LAYOUT_FILE
    _refuse_overwrite(layout_path, force)
    _write_layout(layout_path, STARTER_LAYOUT)
    typer.secho(f"wrote {layout_path}", fg=typer.colors.GREEN)
    try:
        rows = client.list_warehouse_locations(company=company)
    except PegasusApiError as exc:
        typer.secho(
            f"no {LOCATIONS_FILE}: {exc.message or exc}\n"
            f"  Get the names later: warehouse-layout locations --csv {LOCATIONS_FILE}",
            fg=typer.colors.YELLOW,
            err=True,
        )
        return
    _write_locations(directory / LOCATIONS_FILE, rows)
    typer.secho(
        f"wrote {directory / LOCATIONS_FILE} ({len(rows)} locations)", fg=typer.colors.GREEN
    )


@warehouse_layout_app.command("locations")
def locations_command(
    company: str = _company_option(),
    csv_path: Path = typer.Option(None, "--csv", help="Write a CSV file instead of printing."),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """List the company's MoveManager locations: name, code and units on hand."""
    client = _client(token, base_url, profile)
    try:
        rows = client.list_warehouse_locations(company=company)
    except PegasusApiError as exc:
        _fail(exc)
    if csv_path is not None:
        _write_locations(csv_path, rows)
        typer.secho(f"wrote {csv_path} ({len(rows)} locations)", fg=typer.colors.GREEN)
        return
    if not rows:
        typer.echo("(no locations)")
    for row in rows:
        typer.echo(f"{row.get('name')}\t{row.get('code')}\t{row.get('onHandUnits')}")


def _draw(client: PegasusClient, directory: Path, out: Path) -> bool:
    """Draw layout.json to *out*. True when it was drawn and has no errors."""
    try:
        result = client.preview_warehouse_layout(_load_layout(directory))
    except ValueError as exc:
        _error(f"error: {exc}")
        return False
    except PegasusApiError as exc:
        _show_error(exc)
        return False
    except httpx.HTTPError as exc:  # a dropped connection must not end --watch
        _error(f"error: could not reach Pegasus: {exc}")
        return False
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(result["svg"], encoding="utf-8")
    errors = result.get("errors") or []
    typer.secho(
        f"drew {out}: {result.get('positions')} rack positions, {result.get('zones')} zones",
        fg=typer.colors.RED if errors else typer.colors.GREEN,
    )
    _print_issues(errors, result.get("warnings") or [])
    return not errors


def _mtime(path: Path) -> int | None:
    try:
        return path.stat().st_mtime_ns
    except OSError:
        return None  # an editor may replace the file while saving


def _watch(
    path: Path, last: int | None, redraw: Callable[[], Any], sleep: Callable[[float], None]
) -> None:
    """Call *redraw* each time *path* changes from *last*, until Ctrl-C."""
    try:
        while True:
            sleep(0.5)
            now = _mtime(path)
            if now is not None and now != last:
                last = now
                redraw()
    except KeyboardInterrupt:
        typer.echo("stopped")


@warehouse_layout_app.command("preview")
def preview_command(
    directory: Path = _dir_option(),
    out: Path = typer.Option(None, "--out", "-o", help=f"SVG file. Default: DIR/{PREVIEW_FILE}."),
    watch: bool = typer.Option(False, "--watch", help="Redraw whenever layout.json is saved."),
    open_browser: bool = typer.Option(True, "--open/--no-open", help="Open the drawing."),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """Draw layout.json as an SVG and open it. Publishes nothing.

    Pegasus does the drawing, so this needs an API key but not the MoveManager site.
    Check the picture against the building: names are checked for you, but nothing can
    tell that a rack is drawn in the wrong place. Exits non-zero if the layout has errors.
    """
    client = _client(token, base_url, profile)
    target = out or directory / PREVIEW_FILE
    layout_path = directory / LAYOUT_FILE
    seen = _mtime(layout_path)
    ok = _draw(client, directory, target)
    if open_browser and target.is_file():
        webbrowser.open(target.resolve().as_uri())
    if watch:
        typer.echo(f"watching {layout_path}: reload the drawing after each save. Ctrl-C stops.")
        _watch(layout_path, seen, lambda: _draw(client, directory, target), time.sleep)
        return
    if not ok:
        raise typer.Exit(code=1)


def _print_report(report: dict[str, Any]) -> None:
    total = (report.get("positions") or 0) + (report.get("zones") or 0)
    typer.echo(f"{report.get('linked')} of {total} names linked to MoveManager locations")
    _print_issues([], report.get("warnings") or [])


@warehouse_layout_app.command("validate")
def validate_command(
    key: str = _key_argument(),
    directory: Path = _dir_option(),
    company: str = _company_option(),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """Check layout.json and match its names to MoveManager. Writes nothing.

    Needs the MoveManager site to be reachable. Exits non-zero if the layout has errors;
    warnings (such as a position with no location) don't block publishing.
    """
    layout = _load_or_exit(directory)
    client = _client(token, base_url, profile)
    try:
        result = client.validate_warehouse_layout(key, layout, company=company)
    except PegasusApiError as exc:
        _fail(exc)
    if not result.get("valid"):
        _error("invalid:")
        _print_issues(result.get("errors") or [], result.get("warnings") or [])
        raise typer.Exit(code=1)
    typer.secho(f"valid for company {result.get('company')}", fg=typer.colors.GREEN)
    _print_report(result.get("report") or {})


@warehouse_layout_app.command("publish")
def publish_command(
    key: str = _key_argument(),
    directory: Path = _dir_option(),
    company: str = _company_option(),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """Publish layout.json as a new version. Staff see it at once; `rollback` undoes it.

    Needs the MoveManager site to be reachable; if it isn't, nothing is saved.
    """
    layout = _load_or_exit(directory)
    client = _client(token, base_url, profile)
    try:
        row = client.publish_warehouse_layout(key, layout, company=company)
    except PegasusApiError as exc:
        _fail(exc)
    typer.secho(f"published {key} v{row.get('version')}, live now", fg=typer.colors.GREEN)
    _print_report(row.get("report") or {})


@warehouse_layout_app.command("list")
def list_command(
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """List the tenant's published warehouses."""
    client = _client(token, base_url, profile)
    try:
        rows = client.list_warehouse_layouts()
    except PegasusApiError as exc:
        _fail(exc)
    if not rows:
        typer.echo("(no published warehouses)")
    for row in rows:
        typer.echo(f"{row.get('key')}\tv{row.get('version')}\t{row.get('title')}")


@warehouse_layout_app.command("pull")
def pull_command(
    key: str = _key_argument(),
    directory: Path = _dir_option(),
    force: bool = typer.Option(False, "--force", help=f"Replace an existing {LAYOUT_FILE}."),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """Fetch the live version and write its layout.json."""
    client = _client(token, base_url, profile)
    path = directory / LAYOUT_FILE
    _refuse_overwrite(path, force)
    try:
        row = client.get_warehouse_layout(key)
    except PegasusApiError as exc:
        _fail(exc)
    _write_layout(path, row.get("definition"))
    typer.secho(f"pulled {key} v{row.get('version')} to {path}", fg=typer.colors.GREEN)


@warehouse_layout_app.command("versions")
def versions_command(
    key: str = _key_argument(),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """List a warehouse's versions, newest first."""
    client = _client(token, base_url, profile)
    try:
        rows = client.list_warehouse_layout_versions(key)
    except PegasusApiError as exc:
        _fail(exc)
    if not rows:
        typer.echo("(no versions)")
    for row in rows:
        typer.echo(f"v{row.get('version')}\t{row.get('status')}\t{row.get('createdAt')}")


@warehouse_layout_app.command("rollback")
def rollback_command(
    key: str = _key_argument(),
    version: int = typer.Argument(..., help="Older version to publish again."),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """Publish an older version again, as a new version. Works while the site is down."""
    client = _client(token, base_url, profile)
    try:
        row = client.rollback_warehouse_layout(key, version)
    except PegasusApiError as exc:
        _fail(exc)
    typer.secho(
        f"rolled back {key} to v{version}, live now as v{row.get('version')}",
        fg=typer.colors.GREEN,
    )
