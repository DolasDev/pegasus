# Remove the GSD (get-shit-done) framework

**Branch:** `chore/remove-gsd`
**Goal:** Remove the unused, vendored GSD framework from all 8 AI-tool directories and replace its status line.

Approved by Steve 2026-12-22. Last used for milestone v1.0 (2026-03-31); superseded by `plans/` + `workstream-*`.

## Checklist

- [x] Delete GSD files from `.agent .claude .codex .cursor .gemini .github .opencode .windsurf`
- [x] Delete tool config files that only served GSD
- [x] Unhook GSD from `.claude/settings.json`; replace the status line
- [x] Delete `.planning/` (history stays in git)
- [x] Drop the GSD mentions in `CLAUDE.md` and `.gitignore`
- [x] Verify: no dangling references, kept files intact, hooks and status line run

## Must stay

- `.claude/commands/workstream-*.md`, `.claude/skills/keep-going`, `.claude/hooks/worktree-branch-guard.js`
- `.github/workflows`, `.github/actions`, `dependabot.yml`, `deploy-manifest.json`
- `.betterleaksignore` GSD fingerprints (pinned to an old commit still in history)
- "GSD p.N" citations in `docs/domain-reference` (a SIRVA document, unrelated)

## Risks

- Open worktrees keep their GSD copy until they take `main`.

## Outcome

- Status line: `claude-hud` 0.23.0, installed per user. The GSD script also showed the wrong context figure (54% when Claude Code reported 45%).
- `npm test`, typecheck and lint pass. E2E not run: no API or UI change.
- Nothing was moved out of `.planning/`: its codebase notes were stale and its SSO permission finding is fixed.
