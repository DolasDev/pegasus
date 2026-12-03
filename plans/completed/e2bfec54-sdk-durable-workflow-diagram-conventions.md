# SDK: diagram conventions for durable Workflows

Branch: `feat/sdk-durable-workflow-diagram-conventions`
Goal: when a manifest is `kind = "workflow"`, the diagram prompt (CLI `diagram` + MCP
`diagram_prompt`) asks for a fixed Mermaid shape/label vocabulary for durable-only
constructs (timers, waits, signals, routed events, steps, tasks, parallel waits), and
every diagram-facing message names the right kind (Automation vs Workflow).

Approved in chat 2026-12-03 as "option 2" (option 1 = publish-time Mermaid validation,
option 3 = code-derived diagrams: both deferred). Convention only: no enforcement.

## Decisions

- Labels carry the meaning (`Wait for signal: approve`), shapes reinforce it; the tenant
  UI shows no legend (follow-up, not built here).
- Queries are NOT drawn: they read state and never change control flow.
- Legend defined once (`WORKFLOW_DIAGRAM_CONVENTIONS` in `cli/diagram.py`) and reused by
  the prompt and the MCP reference text.
- Automation prompt text unchanged; `build_diagram_prompt` gains a
  keyword `kind` defaulting to automation.
- No API/OpenAPI change (manifest contract untouched).

## Checklist

- [x] Tests first: Workflow prompt carries the conventions + says "Workflow"; Automation
      prompt doesn't; MCP `diagram_prompt` passes kind; missing-diagram error names kind
- [x] `cli/diagram.py`: conventions constant, kind-aware prompt + command messages/help
- [x] `cli/package.py`: kind-aware missing-diagram message
- [x] `cli/mcp_server.py`: `tool_diagram_prompt` passes kind; reference text + remedy wording
- [x] Validate an example diagram with the repo's mermaid 11 (strict)
- [x] README: quickstart note, diagram section, Durable Workflows bullet
- [x] ~~Authoring repo CLAUDE.md~~ dropped: Steve's policy (2026-12-03) is SDK/MCP docs only, never
      the authoring repo; root CLAUDE.md discoverability rule rewritten to match
- [x] SDK bump 0.72.0 → 0.73.0 (all bump sites) + CHANGELOG if present
- [x] pytest + ruff as CI runs them (SDK 751 pass, stdlib 11 pass; CI has no mypy step)
- [ ] Post-merge (owed): tag `sdk-python-v0.73.0` to publish

## Notes

- Example using every shape renders under mermaid 11.17.2 `securityLevel: 'strict'`
  (Playwright Chromium); lowercase `end` as a node id confirmed to be a parse error.
- No `workflows-stdlib` durable Workflow exists, so no dogfood diagram to update.
  `init` / `scaffold_workflow` don't take a kind, so starter diagrams are unchanged.
- No API/OpenAPI change: the manifest contract is untouched.
- Authoring repo `CLAUDE.md` is stale on `diagram`, but by policy it is not ours to edit.
- `ruff format` drift in manifest.py and Prettier drift in README.md predate this change
  (CI checks neither); only the new README section was Prettier-formatted.
