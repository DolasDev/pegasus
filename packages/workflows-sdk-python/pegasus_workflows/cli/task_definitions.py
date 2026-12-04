"""``pegasus-workflows task-definitions`` — a tenant's recurring tasks, as data (0.71.0+).

A task definition names a task the tenant does again and again: its title, the
role that owns it, a description, a priority and a due date (``dueInDays``
after the task is created). A Workflow then creates one with
``client.create_task(order_id, definition="confirm-oa")`` and the task keeps the
(key, version) it came from.

- ``task-definitions put confirm-oa --title "Confirm OA services" --role coordinator``
  ``--due-in-days 2`` writes a new version (needs ``ManageTaskDefinitions``: ``workflow_developer``
  or ``tenant_admin``). The same content again writes nothing.
- ``task-definitions list`` / ``get confirm-oa`` read them (``ReadTaskDefinition``).
- ``task-definitions retire confirm-oa`` stops new tasks from it; open ones are
  unaffected, and a later ``put`` revives it.
- ``task-definitions facts`` lists what a predicate may read (0.75.0+): put
  ``--satisfied-when '{"path": "documents.bol", "op": "eq", "value": true}'``
  and the platform closes each open task as done once it holds;
  ``--applies-when`` false cancels it. ``@file.json`` reads the JSON from a file.

A ``put`` replaces the whole definition: an option you leave out (a predicate
too) is unset in the new version.

Definitions are for cloud tasks: their owning role must route to the cloud
store (``get_task_routing``), else creating from one is a 400.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import typer

from ..api import PegasusApiError, PegasusClient
from ._auth import base_url_option, profile_option, resolve_credentials, token_option

__all__ = ["task_definitions_app"]

task_definitions_app = typer.Typer(
    name="task-definitions",
    help="Write, list and retire the tenant's task definitions (create_task(definition=...)).",
    no_args_is_help=True,
    add_completion=False,
)


def _client(token: str | None, base_url: str | None, profile: str | None) -> PegasusClient:
    token, base_url = resolve_credentials(token, base_url, profile)
    return PegasusClient(base_url=base_url, token=token)


def _fail(exc: PegasusApiError) -> None:
    typer.secho(f"failed: {exc}", fg=typer.colors.RED, err=True)
    raise typer.Exit(code=1) from exc


def _line(row: dict) -> str:
    due = row.get("dueInDays")
    due_text = f"due +{due}d" if due is not None else "no due date"
    retired = "  [retired]" if row.get("retired") else ""
    predicates = [
        label
        for label, field in (("applies-when", "appliesWhen"), ("satisfied-when", "satisfiedWhen"))
        if row.get(field) is not None
    ]
    pred_text = f"  [{', '.join(predicates)}]" if predicates else ""
    return (
        f"{row.get('key')}  v{row.get('version')}  {row.get('owningRole')}  "
        f"{row.get('priority')}  {due_text}  {row.get('title')}{retired}{pred_text}"
    )


def _predicate(raw: str | None, option: str) -> dict[str, Any] | None:
    """Parse a predicate option: inline JSON, or ``@path`` to a JSON file."""
    if raw is None:
        return None
    try:
        text = Path(raw[1:]).read_text(encoding="utf-8") if raw.startswith("@") else raw
        value = json.loads(text)
    except (OSError, json.JSONDecodeError) as exc:
        typer.secho(f"{option}: not valid JSON ({exc})", fg=typer.colors.RED, err=True)
        raise typer.Exit(code=2) from exc
    if not isinstance(value, dict):
        typer.secho(f"{option}: must be a JSON object", fg=typer.colors.RED, err=True)
        raise typer.Exit(code=2)
    return value


@task_definitions_app.command("put")
def task_definitions_put_command(
    key: str = typer.Argument(
        ..., help="1-64 lowercase letters, digits, - or _; also the taskType."
    ),
    title: str = typer.Option(..., "--title", "-t", help="Up to 200 characters."),
    role: str = typer.Option(
        ..., "--role", "-r", help="The owning role: operations or a role group (coordinator, ...)."
    ),
    description: str | None = typer.Option(
        None, "--description", "-d", help="Up to 1000 characters."
    ),
    priority: str | None = typer.Option(None, "--priority", "-p", help="low | normal | high."),
    due_in_days: int | None = typer.Option(
        None, "--due-in-days", help="Due this many days (0-365) after the task is created."
    ),
    applies_when: str | None = typer.Option(
        None,
        "--applies-when",
        help="A task predicate (JSON, or @file.json): when it turns false, open tasks "
        "are cancelled, and a create is refused (409 TASK_NOT_APPLICABLE). "
        "See `task-definitions facts`.",
    ),
    satisfied_when: str | None = typer.Option(
        None,
        "--satisfied-when",
        help="A task predicate (JSON, or @file.json): when it turns true, open tasks "
        "are closed as done. See `task-definitions facts`.",
    ),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """Write a new version of a task definition (needs ManageTaskDefinitions).

    A put replaces the whole definition: an option you leave out, a predicate
    included, is unset in the new version. The same content writes nothing.
    """
    applies = _predicate(applies_when, "--applies-when")
    satisfied = _predicate(satisfied_when, "--satisfied-when")
    client = _client(token, base_url, profile)
    try:
        row = client.put_task_definition(
            key,
            title=title,
            owning_role=role,
            description=description,
            priority=priority,
            due_in_days=due_in_days,
            applies_when=applies,
            satisfied_when=satisfied,
        )
    except ValueError as exc:
        typer.secho(str(exc), fg=typer.colors.RED, err=True)
        raise typer.Exit(code=2) from exc
    except PegasusApiError as exc:
        _fail(exc)
        return
    verb = "wrote" if row.get("created") else "unchanged:"
    typer.secho(f"{verb} {row.get('key')} v{row.get('version')}", fg=typer.colors.GREEN)


@task_definitions_app.command("list")
def task_definitions_list_command(
    include_retired: bool = typer.Option(
        False, "--include-retired", help="Also list retired keys."
    ),
    as_json: bool = typer.Option(False, "--json", help="Print the rows as JSON."),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """List the latest version of each task definition."""
    client = _client(token, base_url, profile)
    try:
        rows = client.list_task_definitions(include_retired=include_retired)
    except PegasusApiError as exc:
        _fail(exc)
        return
    if as_json:
        typer.echo(json.dumps(rows, indent=2))
        return
    if not rows:
        typer.echo("no task definitions")
        return
    for row in rows:
        typer.echo(_line(row))


@task_definitions_app.command("get")
def task_definitions_get_command(
    key: str = typer.Argument(..., help="The definition key."),
    version: int | None = typer.Option(
        None, "--version", "-v", help="One version (default: latest)."
    ),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """Print one task definition as JSON (the latest, with its version list)."""
    client = _client(token, base_url, profile)
    try:
        row = client.get_task_definition(key, version=version)
    except PegasusApiError as exc:
        _fail(exc)
        return
    typer.echo(json.dumps(row, indent=2))


@task_definitions_app.command("retire")
def task_definitions_retire_command(
    key: str = typer.Argument(..., help="The definition key."),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """Retire every version: no new tasks from it; open tasks are unaffected."""
    client = _client(token, base_url, profile)
    try:
        row = client.retire_task_definition(key)
    except PegasusApiError as exc:
        _fail(exc)
        return
    note = " (already retired)" if row.get("alreadyRetired") else ""
    typer.secho(f"retired {key}{note}", fg=typer.colors.GREEN)


@task_definitions_app.command("facts")
def task_definitions_facts_command(
    as_json: bool = typer.Option(False, "--json", help="Print the whole catalog as JSON."),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """List the facts a task predicate (--applies-when / --satisfied-when) may read."""
    client = _client(token, base_url, profile)
    try:
        catalog = client.get_task_facts()
    except PegasusApiError as exc:
        _fail(exc)
        return
    if as_json:
        typer.echo(json.dumps(catalog, indent=2))
        return
    facts = catalog.get("facts") or []
    operators = catalog.get("operators") or {}
    width = max((len(f["pattern"]) for f in facts), default=0)
    for f in facts:
        ops = " ".join(operators.get(f["type"], []))
        values = f" ({' | '.join(f['values'])})" if f.get("values") else ""
        typer.echo(f"{f['pattern']:<{width}}  {f['type']}{values}  [{ops}]  {f['source']}")
        typer.echo(f"{'':<{width}}  {f.get('description', '')}")
    typer.echo("")
    typer.echo(f"Shape: {catalog.get('shape', '')}")
    typer.echo(catalog.get("semantics", ""))
    typer.echo(catalog.get("evaluation", ""))
