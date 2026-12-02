"""``pegasus-workflows events`` — discover the events an EVENT trigger can subscribe to.

``events list`` prints every built-in event (Pegasus domain events and pegII
integration events), optionally with the tenant's custom event types;
``events show NAME`` prints one event's description, notes and payload schema.
Both read the live catalog (``GET /api/v1/event-catalog``), so the list is never
older than the API you point at.
"""

from __future__ import annotations

import json
from typing import Any

import typer

from ..api import PegasusApiError, PegasusClient
from ._auth import base_url_option, profile_option, resolve_credentials, token_option

__all__ = ["events_app"]

events_app = typer.Typer(
    name="events",
    help="List the events an EVENT trigger can subscribe to, with their payload schemas.",
    no_args_is_help=True,
    add_completion=False,
)


def _client(token: str | None, base_url: str | None, profile: str | None) -> PegasusClient:
    token, base_url = resolve_credentials(token, base_url, profile)
    return PegasusClient(base_url=base_url, token=token)


@events_app.command("list")
def events_list_command(
    custom: bool = typer.Option(
        False,
        "--custom",
        help="Also list the tenant's custom event types (needs ManageEventTypes).",
    ),
    as_json: bool = typer.Option(False, "--json", help="Print the full entries as JSON."),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """List event types: name, source, and when each fires."""
    client = _client(token, base_url, profile)
    try:
        entries = client.list_event_catalog(include_custom=custom)
    except PegasusApiError as exc:
        typer.secho(f"failed: {exc}", fg=typer.colors.RED, err=True)
        raise typer.Exit(code=1) from exc
    if as_json:
        typer.echo(json.dumps(entries, indent=2))
        return
    width = max((len(e["name"]) for e in entries), default=0)
    for e in entries:
        line = f"{e['name']:<{width}}  {e['source']:<11}  {e.get('description', '')}"
        typer.echo(line.rstrip())


@events_app.command("show")
def events_show_command(
    name: str = typer.Argument(..., help="Event type, e.g. shipment.actual_weight_entered."),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """Show one built-in event: description, opt-in, notes and payload schema."""
    client = _client(token, base_url, profile)
    try:
        entry: dict[str, Any] = client.get_event_catalog_entry(name)
    except PegasusApiError as exc:
        if exc.status_code == 404:
            typer.secho(
                f"{name}: not a built-in event (a custom one? try `events list --custom`)",
                fg=typer.colors.RED,
                err=True,
            )
        else:
            typer.secho(f"failed: {exc}", fg=typer.colors.RED, err=True)
        raise typer.Exit(code=1) from exc
    typer.echo(f"{entry['name']}  ({entry['source']})")
    typer.echo(entry.get("description", ""))
    if entry.get("requires"):
        typer.echo(f"Requires: {entry['requires']}")
    for note in entry.get("notes") or []:
        typer.echo(f"- {note}")
    typer.echo("Payload schema:")
    typer.echo(json.dumps(entry.get("payloadSchema", {}), indent=2))
