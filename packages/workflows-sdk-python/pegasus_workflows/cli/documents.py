"""``pegasus-workflows documents`` — discover the documents a workflow can generate.

``documents kinds`` lists the platform document kinds and whether each can be
generated yet; ``documents kind NAME`` prints one kind's data contract (JSON
Schema) and a sample payload that renders. Both read the live API
(``GET /api/v1/document-kinds``), so the contract is never older than the API
you point at. Generate from a workflow with ``client.generate_document``, then
ask the customer to sign it with ``client.create_esign_task``.
``documents signing-record ID`` shows a signed record (the id comes from the
``document.signed`` event) with a 5-minute link to the signed copy.
"""

from __future__ import annotations

import json
from typing import Any

import typer

from ..api import PegasusApiError, PegasusClient
from ._auth import base_url_option, profile_option, resolve_credentials, token_option

__all__ = ["documents_app"]

documents_app = typer.Typer(
    name="documents",
    help=(
        "List the document kinds a workflow can generate, with their data contracts, "
        "and read signed records (e-sign)."
    ),
    no_args_is_help=True,
    add_completion=False,
)


def _client(token: str | None, base_url: str | None, profile: str | None) -> PegasusClient:
    token, base_url = resolve_credentials(token, base_url, profile)
    return PegasusClient(base_url=base_url, token=token)


@documents_app.command("kinds")
def documents_kinds_command(
    as_json: bool = typer.Option(False, "--json", help="Print the full response as JSON."),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """List document kinds: name, whether it can be generated yet, and what it is."""
    client = _client(token, base_url, profile)
    try:
        out = client.document_kinds()
    except PegasusApiError as exc:
        typer.secho(f"failed: {exc}", fg=typer.colors.RED, err=True)
        raise typer.Exit(code=1) from exc
    if as_json:
        typer.echo(json.dumps(out, indent=2))
        return
    kinds = out.get("data", [])
    width = max((len(k["kind"]) for k in kinds), default=0)
    for k in kinds:
        state = "ready" if k.get("generatable") else "not yet"
        typer.echo(f"{k['kind']:<{width}}  {state:<7}  {k.get('title', '')}".rstrip())


@documents_app.command("kind")
def documents_kind_command(
    kind: str = typer.Argument(..., help="Document kind, e.g. estimate."),
    sample_only: bool = typer.Option(
        False, "--sample", help="Print only the sample payload (a starting point for your data)."
    ),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """Show one kind: description, its data contract (JSON Schema) and a sample."""
    client = _client(token, base_url, profile)
    try:
        entry: dict[str, Any] = client.document_kind(kind)
    except PegasusApiError as exc:
        if exc.status_code == 404:
            typer.secho(
                f"{kind}: not a document kind (see `documents kinds`)",
                fg=typer.colors.RED,
                err=True,
            )
        else:
            typer.secho(f"failed: {exc}", fg=typer.colors.RED, err=True)
        raise typer.Exit(code=1) from exc
    if sample_only:
        typer.echo(json.dumps(entry.get("sample"), indent=2))
        return
    typer.echo(f"{entry['kind']}  ({'ready' if entry.get('generatable') else 'not yet'})")
    typer.echo(entry.get("description", ""))
    if entry.get("unavailableReason"):
        typer.echo(f"Not yet: {entry['unavailableReason']}")
    typer.echo("Data schema:")
    typer.echo(json.dumps(entry.get("schema"), indent=2))
    typer.echo("Sample:")
    typer.echo(json.dumps(entry.get("sample"), indent=2))


@documents_app.command("signing-record")
def documents_signing_record_command(
    signing_record_id: str = typer.Argument(
        ..., help="The signing record id (payload.signingRecordId of document.signed)."
    ),
    token: str = token_option(),
    base_url: str = base_url_option(),
    profile: str = profile_option(),
) -> None:
    """Show a signed e-sign record (who signed, how, hashes) and a link to the signed copy.

    The signed copy is the original with the customer's values stamped on and a
    completion certificate appended, kept under Object Lock for 3 years. The link
    expires in 5 minutes. Needs ReadSigningRecord (an SDK Admin key has it).
    """
    client = _client(token, base_url, profile)
    try:
        record: dict[str, Any] = client.get_signing_record(signing_record_id)
    except PegasusApiError as exc:
        typer.secho(f"failed: {exc}", fg=typer.colors.RED, err=True)
        raise typer.Exit(code=1) from exc
    typer.echo(json.dumps(record, indent=2))
