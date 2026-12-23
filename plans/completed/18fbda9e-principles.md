# Adopt golf's PRINCIPLES.md in Pegasus

**Branch:** `docs/principles` (worktree `../pegasus-principles`)
**Goal:** add golf-with-friends' `PRINCIPLES.md` to the repo root as the governing document, and change the Pegasus rules that clash with it.
**Status:** approved by Steve 2026-12-23.

## Decisions (Steve, 2026-12-23)

| Topic             | Decision                                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text and order    | Golf's wording and ordering, unchanged except for the TDD line below. Flow & Lean stays first.                                                                      |
| IDs               | Every principle gets a stable ID. IDs are never renumbered or reused.                                                                                               |
| Enforcement       | Link principles to the check that enforces them, where one exists.                                                                                                  |
| Loading           | `CLAUDE.md` imports `PRINCIPLES.md` and the three rule files with `@`.                                                                                              |
| Refactoring       | Golf's rule replaces the Scope Control limits on refactoring.                                                                                                       |
| Approvals         | Plan approval covers commit, feature-branch push and PR. The workstream commands still enable auto-merge, unchanged. Any other merge to `main` needs a separate OK. |
| TDD               | Pegasus's rules stay. Add golf's "a bug fix begins with a failing test".                                                                                            |
| Updating a branch | Merge `origin/main` only. No rebase, no force-push.                                                                                                                 |
| Precedence        | Higher principle wins within `PRINCIPLES.md`. A specific Pegasus rule beats a principle; report the clash.                                                          |
| Citations in code | Cite as we go. No bulk retrofit.                                                                                                                                    |

## Why the rule files are imported too

"The specific rule wins" only works if the agent has read the specific rule. `CLAUDE.md` only linked to `engineering-principles.md`, `workflow.md` and `context.md`, so they were not loaded automatically. `DECISIONS.md`, `PATTERNS.md` and `GOTCHAS.md` stay as links.

## Files

| File                                             | Change                                                     |
| ------------------------------------------------ | ---------------------------------------------------------- |
| `PRINCIPLES.md`                                  | New                                                        |
| `CLAUDE.md`                                      | New "Guiding Principles" section; imports                  |
| `AGENTS.md`                                      | Link to `PRINCIPLES.md`                                    |
| `dolas/agents/company/engineering-principles.md` | Bug-fix rule; allow refactors outside the plan's file list |
| `dolas/agents/team/workflow.md`                  | Refactoring, approvals, merge-only                         |
| `dolas/agents/project/context.md`                | Point "stay within scope" at the refactoring rule          |
| `dolas/agents/project/GOTCHAS.md`                | Remove advice to rebase or force-push                      |
| `dolas/agents/project/DECISIONS.md`              | Record these decisions                                     |
| `plans/in-progress/principles.md`                | This plan; moved to `plans/completed/` before the PR       |

The TDD layers and completion gate in `context.md` stay as they are.

## Exact changes

### 1. `PRINCIPLES.md`

Copy golf's file, then make only these changes:

**a. Add an ID to each of the 41 principles**, numbered in their current order. Example: `- **[FLOW-1] Small batches.** Ship the smallest change…`

| Section                        | IDs                |
| ------------------------------ | ------------------ |
| 1. Flow & Lean                 | `FLOW-1`..`FLOW-5` |
| 2. Agile & XP                  | `XP-1`..`XP-5`     |
| 3. Modern Software Engineering | `ENG-1`..`ENG-5`   |
| 4. CI/CD & DevOps              | `CD-1`..`CD-6`     |
| 5. High Reliability & Safety   | `REL-1`..`REL-6`   |
| 6. Security                    | `SEC-1`..`SEC-6`   |
| 7. Quality & Testing           | `QA-1`..`QA-5`     |
| 8. Operating Discipline        | `OP-1`..`OP-3`     |

**b. `QA-3`:** "Write the failing test first when practical." becomes "Write the failing test first."

**c. Append this section:**

> ## Enforced here
>
> IDs are permanent: never renumber or reuse one. Add a row when a check starts enforcing a principle. A principle with no row relies on judgment and review.
>
> | ID      | Enforced by                                                                                 |
> | ------- | ------------------------------------------------------------------------------------------- |
> | `XP-5`  | `.husky/pre-push`: typecheck and tests for affected packages                                |
> | `CD-3`  | `.github/workflows/ci.yml`, run on PRs and again in the merge queue                         |
> | `REL-5` | `.claude/hooks/worktree-branch-guard.js`: keeps the primary checkout on `main`              |
> | `SEC-4` | `ci.yml` "Secret Scanning (Betterleaks)"                                                    |
> | `SEC-5` | `scripts/audit-ci.sh`, `dependency-audit.yml`, `dependency-review.yml`                      |
> | `OP-1`  | `scripts/check-migration-safety.sh` (CI "Migration Safety"); `rollback.yml` is the way back |

The tenant isolation test and coverage thresholds have no row, because no golf principle matches them closely.

Prettier will also turn `*why*` / `*what*` into `_why_` / `_what_`. They render the same, so no ignore entry is needed.

### 2. `CLAUDE.md`

Insert before "Project Overview":

> ## Guiding Principles
>
> @PRINCIPLES.md
>
> `PRINCIPLES.md` governs every action in this repo: design, code, review, tooling and operations. When principles conflict, the higher one wins.
>
> The files in `dolas/agents/` say how we apply them here. Where one gives a specific rule, follow it. If that rule seems to contradict a principle, follow the rule and report the clash so we can fix one of them.
>
> Cite a principle by ID in a code comment, e.g. `(PRINCIPLES SEC-2)`, only when the code would look wrong or unnecessary without the reason. Write the reason too, not just the ID. Do it in files you are already changing; no bulk retrofits.

Below the first import, add `@dolas/agents/company/engineering-principles.md`, `@dolas/agents/team/workflow.md` and `@dolas/agents/project/context.md`.

### 3. `AGENTS.md`

Add as the first entry under "Agent Files":

> - [PRINCIPLES.md](./PRINCIPLES.md) — Governs every action in this repo. Read it first. Precedence rules are in `CLAUDE.md`.

### 4. `engineering-principles.md`

Add after the numbered list in "Test-Driven Development":

> **A bug fix begins with a failing test** that reproduces the bug. Confirm it fails because of the bug, then fix the code.

In "Mandatory Pre-Implementation Phase", extend item 3 (files to be modified and created): "Refactors may go beyond this list; see Scope Control in `workflow.md`."

### 5. `workflow.md`

**Branch Discipline**, replacing the "Never run `git checkout`…" and "Do NOT push…" bullets:

> - Never run `git checkout`, `git switch` or `git rebase`, and never force-push.
> - To stay current or resolve conflicts, run `git fetch && git merge origin/main` on your own feature branch. This is the only permitted `git merge`. If it conflicts, stop and show the developer, as in "Sync Before Coding".
> - Push only your own feature branch, once the plan is approved. Never push to `main`.

**Scope Control**, replacing the "Refactor code unrelated to the task…" bullet with this paragraph above the list:

> **Refactor continuously.** Leave code cleaner than you found it; refactor under green tests, never alongside behavior changes, so give each refactor its own commit. A refactor may touch files outside the plan, including shared utilities, types and interfaces, and may rename symbols globally. List these refactors in the PR. The limits below on other worktrees, dependencies and lock files, formatting-only changes and architectural changes still apply, and so does hot-file coordination.

In the list, add "except when refactoring" to the global-rename and shared-utilities bullets. Also start the section with "Apart from refactoring (below), you may ONLY modify files…", and change the last line to "If you discover a necessary **behavior** change outside scope: **stop, report it, and request instruction.**"

**Commits**, replacing the "Do not commit or push until…" paragraph:

> **Plan approval covers committing, pushing the feature branch and opening the PR.** Run the full test suite before opening the PR.
>
> **Merging:** `/workstream-start` and `/workstream-finish` enable auto-merge as part of landing the work, with no further approval. Any other merge to `main` needs the developer's explicit approval, because merging deploys. A direct request to merge or ship the work counts.

**Hot-file coordination:** `git rebase origin/main` becomes `git merge origin/main`.

**Landing work:** step 3 stays, with a pointer to the merging rule under "Commits". The closing paragraph becomes:

> **Changes reach `main` only through the merge queue.** Never run `git push origin main`. Use `gh pr merge --auto`, which is a GitHub API call rather than a git push.

### 6. Workstream commands

No change. Both keep enabling auto-merge (Steve, 2026-12-23).

### 7. `context.md` and `GOTCHAS.md`

- **`context.md` "Operating Context":** "stay within scope" becomes "stay within scope (refactoring follows Scope Control in `workflow.md`)".
- **`GOTCHAS.md`, coverage entries** (two places say to rebase onto `main` before re-measuring): change to merging `origin/main`.
- **`GOTCHAS.md`, secret-scan entries** (two places say to amend and force-push, because a new commit leaves the flagged one in the branch history): change to putting the cleaned-up work on a new branch from `origin/main` and opening a replacement PR. This follows from the no-force-push rule. A real leaked secret must still be rotated.

### 8. `DECISIONS.md`

Add "PRINCIPLES.md governs; specific rules win (Steve, 2026-12-23)" with the decisions above and their reasons.

## Checklist

This is a docs-only change, so there is no behavior to write tests for first.

- [x] Steve approves this plan
- [x] `/workstream-start docs principles ~/.claude/plans/pegasus-principles.md`
- [x] Add `PRINCIPLES.md`
- [x] Update `CLAUDE.md` and `AGENTS.md`
- [x] Update `engineering-principles.md` and `workflow.md`
- [x] Update `context.md` and `GOTCHAS.md`
- [x] Add the `DECISIONS.md` entry
- [x] Run the checks below
- [x] Archive the plan, commit, push, open the PR, enable auto-merge
- [ ] After merge, update the two agent memories that say to rebase: `project_merge_queue_runbook.md` and `feedback_batch_worker_stops_at_review.md`

## Checks

1. Diff `PRINCIPLES.md` against golf's: only the changes in section 1 and Prettier's emphasis marks appear.
2. 41 unique IDs, and every path in "Enforced here" exists.
3. Search the repo for leftover instructions to rebase, force-push, limit refactoring or wait before committing. The merge queue's own rebasing is fine.
4. In a fresh session, ask for the text of `OP-2` without letting it open files. A correct answer proves the import loads.
5. `npm test` passes (first full run hit a 30 s hook timeout in `lambda-live-alias.test.ts` under load; it passes alone, and the API suite was rerun in full), as the completion gate requires. E2E does not apply: no API, UI or auth change.

## Risks

- **Wider refactors:** agents may now refactor outside the plan, so parallel worktrees are more likely to conflict. Hot-file coordination and green tests limit this.
- **Speed ranks above security** in golf's order. Our specific security rules still win under the precedence rule.
- **The personal `/ship` skill** merges without a second question. That fits, because asking to ship is the approval. It is outside the repo and is not changed.
- **Company and team files** are labelled as shared across projects, but the only copies under `~/repos` are Pegasus worktrees, so nothing else changes.
- **Open worktrees** keep the old rules until they merge `origin/main`.
- **Rollback:** revert the one PR. No code or infrastructure changes.
