# Pegasus — Move Management Platform

## Guiding Principles

@PRINCIPLES.md

`PRINCIPLES.md` governs every action in this repo: design, code, review, tooling and operations. When principles conflict, the higher one wins.

The files in `dolas/agents/` say how we apply them here. Where one gives a specific rule, follow it. If that rule seems to contradict a principle, follow the rule and report the clash so we can fix one of them.

@dolas/agents/company/engineering-principles.md

@dolas/agents/team/workflow.md

@dolas/agents/project/context.md

Cite a principle by ID in a code comment, e.g. `(PRINCIPLES SEC-2)`, only when the code would look wrong or unnecessary without the reason. Write the reason too, not just the ID. Do it in files you are already changing; no bulk retrofits.

## Project Overview

Pegasus is a cloud-native move management SaaS platform replacing a legacy VB.NET WinForms desktop application. It modernizes the full lifecycle of a residential/commercial move: lead capture, quoting, crew scheduling, dispatch, inventory tracking, and billing — all as a multi-tenant web application backed by a serverless AWS infrastructure.

## Tech Stack

| Package / App      | Layer                  | Technology                                                                                                                          |
| ------------------ | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| (Root)             | Monorepo orchestration | [Turborepo](https://turbo.build/) + npm workspaces + TypeScript 6 (strict mode)                                                     |
| `packages/domain`  | Domain Model           | Pure TypeScript — entities, value objects, business rules. Zero runtime dependencies.                                               |
| `apps/api`         | API                    | [Hono](https://hono.dev/) on AWS Lambda. [Prisma 7](https://www.prisma.io/) + PostgreSQL ([Neon](https://neon.tech)). Zod 4 & jose. |
| `apps/tenant-web`  | Frontend (Tenant)      | React 19 + Vite 8 SPA, TanStack.                                                                                                    |
| `apps/admin-web`   | Frontend (Admin)       | React 19 + Vite 8 SPA, TanStack.                                                                                                    |
| `apps/company-web` | Public company site    | Hand-written static HTML + CSS. No build, no framework, no JS. Not an npm workspace.                                                |
| `packages/infra`   | Infrastructure         | AWS CDK (TypeScript).                                                                                                               |

## Monorepo Package Map

```
packages/
├── domain/   Pure TypeScript domain model. Zero runtime dependencies. The heart of the system.
├── infra/    AWS CDK stacks that provision Lambda, API Gateway, S3, CloudFront.
├── workflows-sdk-python/  Python SDK + `pegasus-workflows` CLI for authoring/packaging/publishing workflows. Not an npm workspace (no package.json) — invisible to Turbo/tsc.
├── workflows-stdlib/      Curated Python workflow library; dogfoods the SDK and is published under the platform tenant.
apps/
├── api/          Hono HTTP handlers. Calls domain logic, reads/writes via Prisma.
├── tenant-web/   React SPA for tenants. Consumes the API; no direct DB imports.
├── admin-web/    React SPA for platform administration.
└── company-web/  Public marketing site (pegasusmovemanager.com). Flat HTML/CSS, no build step — the
                  source directory IS the deployed artifact. No package.json, so Turbo/tsc ignore it.
```

## Turbo Pipeline & Script Execution

The monorepo uses Turborepo (`turbo.json`) and top-level npm scripts:

- `build`: Topologically sorted (`dependsOn: ["^build"]`). Outputs to `dist/**`.
- `test`: Cache disabled, runs in parallel across all packages (`dependsOn: []`).
- `lint`: Runs in parallel.
- `typecheck`: Topologically sorted (`dependsOn: ["^typecheck"]`).

## Key Commands

### Root Commands

- `npm install` — Install all workspace dependencies.
- `npm run dev` — Start all packages in development mode (parallel).
- `npm test` — Run all testing layers across all packages.
- `npm run typecheck` — Type-check all packages.
- `npm run deploy` — Local/emergency deploy via `packages/infra/deploy.sh`. **CI is the canonical deploy path**: pushes to `main` trigger `.github/workflows/deploy.yml`, which path-filters changes and deploys only the affected components (api / tenant-web / admin-web / company-web). A manual component deploy is available via `workflow_dispatch` from the Actions tab. OIDC role + GitHub environment setup is documented in `plans/todo/aws-oidc-setup.md` (or `plans/completed/` once done).
- `npm run create-admin-user` — Creates an admin user.

### Per-Package Commands

- `apps/api`: `npm run db:generate`, `npm run db:migrate`, `npm run db:seed`, `npm run db:studio`.
- `packages/infra`: `npm run synth` and `npm run deploy` (via AWS CDK).
- `apps/admin-web`: `npm run dev` explicitly starts Vite on port `5174`.

### Parallel Work

One stream = one worktree = one branch. Spin up each parallel feature/fix with `scripts/new-worktree.sh <type> <slug>` (isolated dir + branch off fresh `origin/main` + its own Postgres) and tear it down with `scripts/rm-worktree.sh <slug>`. The primary checkout stays parked on `main` — kept synced, never dirty, never used for feature work. Full rules: `dolas/agents/team/workflow.md` → "Concurrent Work & The Merge Queue".

## Bounded Contexts

### Customer

Manages the people and organizations that request moves.

- **Entities:** `Customer`, `Contact`, `Account`, **Value objects:** `LeadSource`
- **Key rules:** A customer must have at least one primary contact.

### Quoting

Converts a survey into a priced proposal.

- **Entities:** `Quote`, `QuoteLineItem`, `RateTable`, `Rate`
- **Key rules:** Quotes require a line item. Accepted quotes are immutable.

### Dispatch

Owns the operational record of the move itself.

- **Entities:** `Move`, `Stop`, **Value objects:** `MoveStatus`, `StopType`
- **Key rules:** Must have crew member assigned logic. Needs two stops (origin, destination). Strict state machine transitions.

### Inventory

Tracks everything being moved, room by room.

- **Entities:** `InventoryRoom`, `InventoryItem`, **Value objects:** `ItemCondition`
- **Key rules:** Tracks condition at pack and delivery to support claims.

### Billing

Handles money in and money out.

- **Entities:** `Invoice`, `Payment`, **Value objects:** `InvoiceStatus`, `Money`
- **Key rules:** Generated from quotes. Invoices cannot be deleted once payments exist.

### Schedule

Models crew and vehicle availability.

- **Entities:** `CrewMember`, `Vehicle`, `Availability`, **Value objects:** `DateRange`
- **Key rules:** No overlap permitted. Vehicles require validation against last inspection.

## Testing Approach

| Layer                      | Tool                  | Location                  | Notes                                                                 |
| -------------------------- | --------------------- | ------------------------- | --------------------------------------------------------------------- |
| Unit                       | Vitest                | `packages/domain`         | Pure functions, no I/O, no mocks. Co-located with business logic.     |
| Integration (API handlers) | Vitest                | `apps/api`                | Requires Docker local Postgres. Tests skip when `DATABASE_URL` unset. |
| Infrastructure             | CDK + Vitest          | `packages/infra`          | Snapshot and fine-grained assertion tests.                            |
| API acceptance             | Playwright            | `apps/e2e/tests/api/`     | HTTP-level tests against a running API server.                        |
| Browser / E2E              | Playwright + Chromium | `apps/e2e/tests/browser/` | Full browser tests via `@playwright/test`.                            |

### E2E Suite (`apps/e2e`)

- **Run:** `npm run e2e` from `apps/e2e/` (root scripts: `e2e`, `e2e:remote`, `e2e:qa`)
- **Config:** `apps/e2e/playwright.config.ts` — reads `.env.test` for `DATABASE_URL`, `TEST_TENANT_ID`, API base URL, etc.
- **Setup:** `apps/e2e/global-setup.ts` — checks for Postgres via `pg_isready`; starts Docker Compose if needed.
- **Install browsers (once):** `npm run install:browsers` from `apps/e2e/`
- **Docs:** `apps/e2e/README.md` — execution modes, spec layout, tag contract, CI skip-guard floors. Don't enumerate spec files here; the README is the index.

> **Note**: For code patterns, architectural decisions, and other system rules, see the agent files below.

## Claude Code Model Routing

`.claude/settings.json` ships two committed, team-wide model-routing keys — the goal is to get Fable
5's intelligence on hard decisions while keeping fan-out off the expensive model on routine work:

- **`"advisorModel": "fable"`** — the main loop consults Fable 5 at decision points; each seat's main
  model stays on its own default. Gives the team Fable's judgment on hard calls without paying for it
  on every turn. Per-seat requirements are the same as the plan/execute split below (Fable 5 access,
  first-party Anthropic billing, Claude Code ≥ v2.1.170).
- **`"env": { "CLAUDE_CODE_SUBAGENT_MODEL": "sonnet" }`** — every spawned subagent (search, mechanical
  edits) runs on Sonnet, so fan-out never burns the expensive model. Per-session
  opt-out: launch with `CLAUDE_CODE_SUBAGENT_MODEL=inherit claude`.

**Verify it's working:** run `/status` (no errors, main model = your default), then trigger a broad
search and confirm the spawned subagent runs Sonnet, not your main model.

**Optional — plan/execute split:** `scripts/fableplan.sh` (or `scripts/fableplan.ps1` on Windows)
launches a session that plans on Fable and executes on Sonnet. It's _try-and-verify_ — opusplan's
plan-phase switch is unreliable with a custom model override (anthropics/claude-code#16982); confirm
`/status` shows Fable in plan mode, else fall back to manual `/model fable` → `/model sonnet`. This
flow needs **Fable 5 access** (included with Max / Team Premium / Enterprise pay-as-you-go / API —
Pro seats don't have it) on a **first-party Anthropic plan** (not Bedrock / Vertex / Foundry), and
Claude Code **≥ v2.1.170** (`claude update` if you're behind).

> ⚠️ This repo's security work (tenant-runner `/proc` reads, `PR_SET_DUMPABLE`, pentest-adjacent
> units) trips Fable's cyber/bio safety classifiers, which auto-fall-back to Opus — sometimes on the
> first message via CLAUDE.md/git context. That's expected routing, not a bug; `claude --safe-mode`
> confirms whether customizations are the trigger.

## SDK is the external product boundary — keep it discoverable

`packages/workflows-sdk-python` (the `pegasus-workflows` SDK/CLI) is how external
integration/workflow authors — and their AI coding agents — use the platform.
They must be able to discover and use its **full** functionality **without access
to this repo's source**, through four surfaces, all shipped from this repo: the SDK **docs** (its README and
CHANGELOG), the **MCP** server resources/tools (`pegasus://reference/*`), **CLI
`--help`**, and the API's **OpenAPI** spec (`GET /openapi.json`, Swagger UI `/docs`).

**Don't edit a consumer repo's docs.** The workflow-authoring repo
(`~/repos/pegasus-workflows/CLAUDE.md`) is one consumer of the SDK, not a discovery
surface. Its authors and agents pick documentation up from the SDK and its MCP server.
Put what they need in the SDK (README, MCP resources, `--help`), never in that file
(decided 2026-12-03).

So whenever an **integrations or workflows** feature is added or changed — a new
route, floor, rule operator, config field (e.g. the ingress `inbound` block), or
capability — update the SDK to expose it **and** update its discovery surfaces in
turn (README, MCP resources, CLI `--help`, OpenAPI), preferring **live introspection**
(e.g. `GET /integrations/floors/:id` → the floor's canonical fields + fact catalog)
over static docs where the contract is code. A capability in the API that isn't
reachable + discoverable through the SDK is a gap, not a feature.

## Dependency Management

When dependency version conflicts or resolution issues arise, **do not** attempt to make multiple versions of the same dependency coexist (nested `node_modules`, manual copies, overrides hacks, etc.). Instead, plan and execute a code migration to upgrade all usages to the latest stable version of the dependency across the entire codebase. Rewriting code to work with one consistent version is always preferable to fighting npm hoisting, lockfile quirks, or version shims.

## CI/CD Failures

When a pipeline run fails — whether the deploy itself, a CDK synth/diff step, a typecheck/test job, or any pre-deploy gate — **stop the current task and fix the pipeline first** before continuing with whatever feature or bugfix prompted the work. Do not:

- Skip or work around the failure with `--no-verify`, `continue-on-error`, branch-protection bypasses, or "I'll fix it in a follow-up" patches.
- Push another commit on top hoping the next run passes — re-running a flake is fine, but re-pushing without diagnosing repeated failures is not.
- Trigger a different deploy path (e.g. local `cdk deploy`, manual upload, smaller `target=`) just to sidestep the broken automation. That hides the breakage from CI and lets it accumulate.

Why: the pipeline is the contract that lets the team ship safely. A latent failure means the next person to deploy — possibly under time pressure for an unrelated change — inherits a broken release path. Fixing it immediately, while the context is fresh, is always cheaper than the next debugging session.

Acceptable detours: a _targeted_ manual deploy is OK when (a) you've already diagnosed the CI failure and the manual deploy is genuinely independent of the broken path, (b) you have user approval, and (c) you commit the CI fix in the same session. Otherwise, fix CI first.

---

## Agent Files

### Company (universal DolasDev principles)

- **[dolas/agents/company/engineering-principles.md](./dolas/agents/company/engineering-principles.md)** — Plan before code, TDD, non-breaking increments, safety rails, observability standards, output format.

### Team (DolasDev workflow)

- **[dolas/agents/team/workflow.md](./dolas/agents/team/workflow.md)** — Branch discipline, sync protocol, scope control, conflict handling, commits, plan file format, archiving.

### Project (Pegasus-specific)

- **[dolas/agents/project/context.md](./dolas/agents/project/context.md)** — Multi-agent worktree model, task completion gate, TDD layers for this repo.
- **[dolas/agents/project/DECISIONS.md](./dolas/agents/project/DECISIONS.md)** — Architectural and technical decisions with reasoning.
- **[dolas/agents/project/PATTERNS.md](./dolas/agents/project/PATTERNS.md)** — Code patterns, abstractions, and conventions to follow or avoid.
- **[dolas/agents/project/GOTCHAS.md](./dolas/agents/project/GOTCHAS.md)** — Bugs, env issues, and non-obvious things discovered.

> **Agent Instructions:**
> After completing significant work in the repository, update the relevant files above. Before closing any task, confirm whether these files accurately reflect what was learned or added so nothing is lost.
