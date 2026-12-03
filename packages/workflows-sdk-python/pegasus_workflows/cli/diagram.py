"""``pegasus-workflows diagram`` — emit a prompt for your coding agent to draw the
Mermaid diagram of an Automation or durable Workflow.

Business users visualize a published Automation or Workflow (in the Pegasus
tenant UI) to confirm it matches their business rules. The source of that
visualization is a Mermaid flowchart embedded in the bundle as
``<source_dir>/workflow.mmd``. For a durable Workflow (``kind = "workflow"``) the
prompt adds :data:`WORKFLOW_DIAGRAM_CONVENTIONS`: a fixed shape and label
vocabulary for timers, waits, signals, events, steps and tasks. It is a
convention, not something the platform checks.

What's *required* to publish is only that the file exists — its contents can be
hand-written or produced by any tool. This command doesn't call any LLM itself:
it assembles a ready-to-use prompt (the Python source plus the exact
output path and formatting rules) and prints it, so you generate the diagram with
**whatever coding agent you already use** (Claude Code, Cursor, Copilot, …) on
your own subscription. Point your agent at the output, or pipe/paste it, and save
the result to ``<source_dir>/workflow.mmd``. The file is the source of truth —
edit it freely afterward. Because it lives under ``source_dir`` it is packaged
into the bundle and pinned (via ``artifactSha256``) to the exact published version.
"""

from __future__ import annotations

from pathlib import Path

import typer

from ..manifest import (
    DIAGRAM_FILENAME,
    KIND_AUTOMATION,
    KIND_WORKFLOW,
    ManifestError,
    kind_label,
    load_manifest,
)

__all__ = [
    "WORKFLOW_DIAGRAM_CONVENTIONS",
    "diagram_command",
    "build_diagram_prompt",
    "gather_source",
]

#: Files under ``source_dir`` whose contents go into the prompt.
_SOURCE_SUFFIX = ".py"

_INSTRUCTIONS = (
    "Convert this Pegasus {noun}'s Python source into a Mermaid flowchart that a "
    "non-technical business user can read to confirm the {noun} matches their "
    "business rules. Represent the real control flow: each activity the {noun} "
    "calls is a node; branches (if/else), loops, and waits are edges and decision "
    "diamonds. Do not invent steps that are not in the code. Keep node labels short "
    "and business-meaningful. Write ONLY the Mermaid `flowchart TD` (no prose, no "
    "Markdown code fences, no explanation)"
)

#: Shape and label rules for a durable Workflow's diagram (``kind = "workflow"``).
#: The one source for this legend: the ``diagram`` prompt, the MCP authoring guide
#: and the MCP manifest reference all embed it verbatim. Labels carry the meaning
#: on their own (the tenant UI shows no legend); shapes reinforce it. A
#: convention only: nothing checks a published diagram against it.
WORKFLOW_DIAGRAM_CONVENTIONS = """\
Durable Workflow diagram conventions. A durable Workflow can wait for days on
timers, signals, events and tasks. Draw each construct with the shape and label
below, so a business user can see what the Workflow waits for and what happens
when each wait ends. Draw every wait (timer, signal, event, task) as its own
node with the shape below, not as a plain edge; decisions stay diamonds. Write
labels that make sense on their own, because the viewer shows no legend:

- Start and finish: circles, e.g. `S(("Start"))` and `F(("Done"))`.
- Activity or other action: rectangle, e.g. `A["Send quote email"]`.
- Decision (if/else, loop test): diamond, e.g. `D{"Quote accepted?"}`.
- Timer (`workflow.sleep`): hexagon labeled `Wait <duration>`,
  e.g. `T{{"Wait 3 days"}}`.
- Wait on a signal or condition (`workflow.wait_condition`): stadium labeled
  `Wait for signal: <name>`, or `Wait until: <condition in business words>`,
  e.g. `W(["Wait for signal: approve"])`.
- Wait on an event routed to this running instance (an EVENT trigger that
  delivers to it as a signal): stadium labeled `Wait for event: <event type>`,
  e.g. `E(["Wait for event: pegii.shipment.opened"])`. The event type is set on
  the trigger, not in the code: use this form only when the code names the type
  (e.g. it checks the event's type field); otherwise draw
  `Wait for signal: <name>`. Never guess an event type.
- Step that runs a published Automation (`run_automation`): subroutine labeled
  `Run Automation: <name>`, e.g. `R[["Run Automation: price_order"]]`.
- Wait for a task to close (`await_task`): parallelogram labeled
  `Wait for task: <what the task is>`, e.g. `K[/"Wait for task: confirm move date"/]`.
- Label every edge out of a wait with what ended it: `signal: <name>`,
  `event: <type>`, `task closed`, or `timeout: <duration>` when the wait has a
  timeout, e.g. `W -->|"timeout: 3 days"| X`.
- A signal that only records data, with no wait resuming on it: a flag node
  labeled `Signal: <name>` with a dotted edge into the step that later uses the
  data, e.g. `N>"Signal: note"] -.-> A`.
- Things done in parallel (`asyncio.gather`): fan out from one node to each
  branch, then join the branches into one node labeled `When all are done`.
- Do not draw queries (`@workflow.query`): they read state and never change
  the flow.
- Syntax: quote every label as above, use short letters-and-digits node ids, and
  never use `end` (lowercase) as a node id, because it is a Mermaid keyword.
"""


def gather_source(source_dir: Path) -> str:
    """Concatenate every ``.py`` file under *source_dir*, with path headers."""
    parts: list[str] = []
    for file in sorted(source_dir.rglob(f"*{_SOURCE_SUFFIX}")):
        if not file.is_file() or "__pycache__" in file.parts:
            continue
        rel = file.relative_to(source_dir)
        parts.append(f"# ===== {rel} =====\n{file.read_text(encoding='utf-8')}")
    return "\n\n".join(parts)


def build_diagram_prompt(
    workflow_name: str,
    out_path: str,
    source_text: str,
    *,
    kind: str = KIND_AUTOMATION,
) -> str:
    """Build the copy-pasteable / agent-actionable prompt for one Automation or
    durable Workflow.

    *kind* is the manifest's ``kind``. A durable Workflow's prompt names it a
    Workflow and adds :data:`WORKFLOW_DIAGRAM_CONVENTIONS`; an Automation's
    prompt is unchanged.
    """
    noun = kind_label(kind)
    conventions = f"{WORKFLOW_DIAGRAM_CONVENTIONS}\n" if kind == KIND_WORKFLOW else ""
    return (
        f"# {noun}: {workflow_name}\n"
        f"# Save the diagram to: {out_path}\n\n"
        f"{_INSTRUCTIONS.format(noun=noun)}, then save it to `{out_path}`.\n\n"
        f"{conventions}"
        f"{noun} name: {workflow_name}\n\n"
        "Python source:\n\n"
        f"{source_text}\n"
    )


def diagram_command(
    project_dir: Path = typer.Option(
        Path("."),
        "--project-dir",
        "-C",
        help="Project directory containing pegasus-workflows.toml.",
        exists=True,
        file_okay=False,
        dir_okay=True,
    ),
    workflow: str = typer.Option(
        None,
        "--workflow",
        "-w",
        help="Only emit the prompt for this Automation or Workflow (default: all).",
    ),
    out: Path = typer.Option(
        None,
        "--out",
        "-o",
        help="Write the prompt(s) to this file instead of stdout.",
    ),
) -> None:
    """Print a prompt for your coding agent to write each ``workflow.mmd``.

    This command never calls an LLM — bring your own coding agent. Feed the output
    to whatever agent you use and save its Mermaid output to the path it names.
    For a durable Workflow (kind = "workflow") the prompt adds the shape and label
    conventions for timers, waits, signals, events, steps and tasks.
    """
    project_dir = project_dir.resolve()
    try:
        manifests = load_manifest(project_dir)
    except ManifestError as exc:
        typer.secho(f"manifest error: {exc}", fg=typer.colors.RED, err=True)
        raise typer.Exit(code=1) from exc

    if workflow:
        manifests = [m for m in manifests if m.name == workflow]
        if not manifests:
            typer.secho(
                f"no Automation or Workflow named {workflow!r} in this project",
                fg=typer.colors.RED,
                err=True,
            )
            raise typer.Exit(code=1)

    prompts: list[str] = []
    failures = 0
    for manifest in manifests:
        source_dir = project_dir / manifest.source_dir
        if not source_dir.is_dir():
            typer.secho(
                f"failed {manifest.kind_label} {manifest.name}: "
                f"source_dir '{manifest.source_dir}' not found",
                fg=typer.colors.RED,
                err=True,
            )
            failures += 1
            continue
        out_path = f"{manifest.source_dir}/{DIAGRAM_FILENAME}"
        if (source_dir / DIAGRAM_FILENAME).is_file():
            typer.secho(
                f"note {manifest.kind_label} {manifest.name}: {out_path} already exists"
                " — saving overwrites it",
                fg=typer.colors.YELLOW,
                err=True,
            )
        prompts.append(
            build_diagram_prompt(
                manifest.name, out_path, gather_source(source_dir), kind=manifest.kind
            )
        )

    if failures:
        raise typer.Exit(code=1)

    separator = "\n\n" + ("=" * 78) + "\n\n"
    rendered = separator.join(prompts)
    if out is not None:
        out.write_text(rendered + "\n", encoding="utf-8")
        typer.secho(
            f"wrote {len(prompts)} diagram prompt(s) to {out}"
            " — feed it to your coding agent",
            fg=typer.colors.GREEN,
            err=True,
        )
    else:
        typer.echo(rendered)
