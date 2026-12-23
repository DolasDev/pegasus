---
name: dolas-team-workflow
description: DolasDev team engineering workflow. Governs branch discipline, sync protocol, scope control, conflict handling, commits, plan file format, and plan archiving across all team projects.
---

# DolasDev Team Workflow

These rules govern how the engineering team operates across projects. They are **mandatory**.

## Branch Discipline

- Work ONLY within the current working directory and its branch.
- Never run `git checkout`, `git switch` or `git rebase`, and never force-push.
- To stay current or resolve conflicts, run `git fetch && git merge origin/main` on your own feature branch. This is the only permitted `git merge`. If it conflicts, stop and show the developer, as in "Sync Before Coding".
- Never remove or prune worktrees. Never modify git configuration.
- Push only your own feature branch, once the plan is approved. Never push to `main`.

**At session start**, identify the current branch (`git branch --show-current`), state it at the top of your plan file, and confirm all changes will remain on this branch.

## Sync Before Coding

**Before writing any code**, always run:

```
git fetch
git pull
```

If `git pull` results in merge conflicts, **stop immediately**. Do not attempt to write any code. Present the conflicting files and conflict markers to the developer, explain the nature of each conflict, and assist in resolving them interactively. Only proceed with implementation after the working tree is clean and all conflicts are resolved.

## Scope Control

Apart from refactoring (below), you may ONLY modify files explicitly listed in the approved plan or inside directories assigned for this task.

**Refactor continuously.** Leave code cleaner than you found it; refactor under green tests, never alongside behavior changes, so give each refactor its own commit. A refactor may touch files outside the plan, including shared utilities, types and interfaces, and may rename symbols globally. List these refactors in the PR. The limits below on other worktrees, dependencies and lock files, formatting-only changes and architectural changes still apply, and so does hot-file coordination.

You MUST NOT:

- Rename global symbols outside scope, except when refactoring.
- Introduce architectural changes unless explicitly requested.
- Apply formatting-only changes to unrelated files.
- Update dependencies or lock files (`package-lock.json`, etc.) unless explicitly instructed.
- Except when refactoring, modify shared utilities, types, or interfaces without noting it in the plan and getting explicit approval.
- Modify files outside the current worktree.

If you discover a necessary **behavior** change outside scope: **stop, report it, and request instruction.**

## Conflict Handling

Stop and seek clarification when:

- Task is unclear → clarify before writing a plan.
- Required files are missing → report and pause.
- Architecture appears inconsistent → ask before fixing.
- Overlapping responsibility detected with another subsystem → stop and ask.
- Change requires cross-branch coordination → stop immediately.
- Solution requires modifying shared infrastructure outside scope → stop.

## Commits

Every commit must be focused and atomic — one logical change, no debug artifacts, no temp files. Commit messages must state what changed and why.

**Plan approval covers committing, pushing the feature branch and opening the PR.** Run the full test suite before opening the PR.

**Merging:** `/workstream-start` and `/workstream-finish` enable auto-merge as part of landing the work, with no further approval. Any other merge to `main` needs the developer's explicit approval, because merging deploys. A direct request to merge or ship the work counts.

## Plan File

Each agent works from a plan file in `plans/in-progress/`. Check for an existing file before creating one. Use a short, descriptive kebab-case name (e.g. `plans/in-progress/add-rbac-middleware.md`).

Every plan file must contain:

- Current branch name and one-line goal
- Ordered checklist: `[ ]` pending · `[x]` done · `[~]` in progress
- All files to be modified and created, plus identified side effects or risks
- Enough context that any agent can resume without re-reading the codebase

**Write and get the plan approved before implementing.** Update it after every completed subtask — it is the source of truth for progress.

**Checkpoint before clearing context.** Run `/keep-going` (`.claude/skills/keep-going/`) before `/clear`: it brings the plan file current — a `## Resume here` section with the exact next action, uncommitted work, in-flight PR/CI state, decisions and dead ends — and prints the plan path plus a paste-ready resume prompt for the fresh session.

## Concurrent Work & The Merge Queue

When multiple sessions run in parallel, each works in its own worktree on its own branch (see `scripts/new-worktree.sh`). Sessions never share a working directory and never coordinate directly — the merge queue is the coordination point.

### Isolation — one stream, one worktree (mandatory)

The cause of tangled work on this repo is multiplexing several features through a **single checkout** by hopping branches. `git checkout` silently carries an uncommitted working tree across branches when it doesn't textually collide, so two features bleed into one tree. The rules below prevent that.

- **One stream = one worktree = one branch = one DB.** Spin up every feature/fix with `scripts/new-worktree.sh <type> <slug>` (isolated dir, branch off fresh `origin/main`, own Postgres + `.env` + deps). Never run two streams in one checkout.
- **The primary checkout stays parked on `main`.** Keep it synced (`git fetch && git pull --ff-only`), **never dirty, never used for feature work** — it's the clean launch/reference point. All feature work lives in named worktrees.
- **Always branch from fresh `origin/main`** (the script does this after a fetch). Never branch off a stale local `main`.
- **Never `git checkout`/`switch` to another feature with a dirty tree.** If a switch is truly unavoidable, commit or stash first. This single rule prevents the entire class of tree-bleed tangles. (Agents are already forbidden from `checkout`/`switch` outright — see Branch Discipline.)
- **Branch naming `<type>/<slug>`**, type ∈ {`feat`,`fix`,`chore`,`docs`}. The worktree dir + DB container use the flat `<slug>`.
- **Hot-file coordination.** Merge-magnet files — `apps/api/src/authz/cedar.schema.json`, `authz/actions.ts`, persona `*.cedar`, `apps/tenant-web/src/router.tsx`, `AppShell.tsx`, `apps/api/prisma/schema.prisma` — collide _semantically_ (test breaks) even when git merges cleanly. When two active streams must both touch one: serialize — land one, then `git fetch && git merge origin/main` the other before continuing.
- **Tear down on merge.** `scripts/rm-worktree.sh <slug>` removes the worktree, its branch, and its DB. Then prune dangling branches and keep `main` synced.

### Landing work — canonical path

1. **Review the diff first.** `/workstream-finish` step 4 reviews the branch diff
   against the repo's documented rules, and runs `/security-review` when it
   touches authz, middleware, migrations, infra, workflows, the tenant runner,
   or a `.cedar` policy. (`/code-review` is **user**-invocable only — the step
   asks you to run it when a diff warrants a heavier pass; it cannot run it
   itself.) Every finding is then either fixed on the branch or written down under a
   `## Review` section in the PR body. Skipped only for a docs/plans-only diff
   or a pure revert — and the skip is stated in the PR body. On a solo repo the
   required checks are all deterministic, so this is the only thing that reads
   the diff for intent; it is a self-review, not an independent one, and says so.
2. Open a PR for the branch: `gh pr create`.
3. Enable auto-merge: `gh pr merge --auto --squash` (or `--merge`/`--rebase` per project convention). This enqueues the PR. See "Merging" under Commits for when this needs approval.
4. GitHub's native **merge queue** rebases each PR against the current tip of `main`, runs the required-check matrix, and merges serially. Multiple enqueued PRs are processed in order — no manual cross-session coordination needed. Note: rapid queue merges can still trigger the deploy-cancellation race described in project memory (`feedback_rapid_main_pushes_cancel_deploy.md`); if several PRs merge in quick succession, check `gh run list --workflow deploy.yml` and re-dispatch if a run was cancelled.
5. "Merged" means the queue finished, not the instant `--auto` was set. The PR page shows queue position.

**Changes reach `main` only through the merge queue.** Never run `git push origin main`, except in the break-glass case below. Use `gh pr merge --auto`, which is a GitHub API call rather than a git push.

### Direct push to `main` — break-glass only

Pushing directly to `main` (the old batch-merge-locally protocol) bypasses the queue and can cancel a neighbor's already-running deploy job (`deploy.yml` concurrency cancels a pending run when a new push races it). Use it only when:

- The merge queue itself is broken and a fix must land immediately, **and**
- The developer has explicitly approved the direct push.

When in doubt, use the queue.

## Archiving Completed Plans

After developer approval and commit, move the plan file from `plans/in-progress/` to `plans/completed/`:

```
plans/completed/<short-hash>-<slug>.md   # git rev-parse --short HEAD
plans/completed/<YYYY-MM-DDTHHMM>-<slug>.md  # if no commit yet
```

The archived file is a permanent record — do not edit it. An empty `plans/in-progress/` means no work is in flight.
