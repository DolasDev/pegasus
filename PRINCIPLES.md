# Engineering Principles

These principles govern **every** action taken in this repository — design, code,
review, tooling, and operations. When principles conflict, prefer the one higher in
this list. When in doubt, optimize for **reversibility, safety, and the next
engineer** (often your future self).

---

## 1. Flow & Lean (TPS / Lean / Kanban)

- **[FLOW-1] Small batches.** Ship the smallest change that delivers value. Prefer many
  thin, independently-deployable increments over one large drop.
- **[FLOW-2] Limit work in progress.** Finish before starting. Half-done work is inventory,
  not progress.
- **[FLOW-3] Eliminate waste.** Remove anything that doesn't add value: dead code, redundant
  abstractions, manual steps that should be automated, meetings that should be docs.
- **[FLOW-4] Stop the line (Andon).** When something is broken, fix it before adding more.
  A red build is everyone's top priority.
- **[FLOW-5] Optimize the whole, not the part.** Local cleverness that slows the system is a
  net loss. Measure end-to-end lead time, not keystrokes.

## 2. Agile & XP (Extreme Programming)

- **[XP-1] Working software over documentation**, but documentation that prevents rework
  earns its keep.
- **[XP-2] YAGNI.** Build for today's known requirement, not an imagined future. Delete
  speculative generality.
- **[XP-3] Simple design.** Passes tests, reveals intent, no duplication, fewest elements.
- **[XP-4] Refactor continuously.** Leave code cleaner than you found it; refactor under
  green tests, never alongside behavior changes.
- **[XP-5] Fast feedback.** Tighten every loop — compile, test, review, deploy — so
  mistakes surface in minutes, not days.

## 3. Modern Software Engineering

- **[ENG-1] Manage complexity** as the primary job: high cohesion, low coupling, clear
  boundaries, separation of concerns.
- **[ENG-2] Design for testability.** If it's hard to test, the design is wrong. Inject
  dependencies; isolate I/O at the edges.
- **[ENG-3] Make the change easy, then make the easy change.** Refactor first if needed.
- **[ENG-4] Code is read far more than written.** Match surrounding style; name for the
  reader; comment the _why_, not the _what_.
- **[ENG-5] Decisions are records.** Capture non-obvious architectural choices (ADRs) so
  rationale outlives memory.

## 4. CI/CD & DevOps

- **[CD-1] Trunk-based, always releasable.** `main` is always green and deployable.
  Short-lived branches, integrate daily.
- **[CD-2] Automate everything reproducible.** Build, test, lint, security scan, deploy —
  no manual gates that a script could enforce.
- **[CD-3] Pipeline as the source of truth.** If it didn't pass CI, it isn't done.
- **[CD-4] Deploy small, deploy often.** Decouple deploy from release via feature flags;
  progressive delivery (canary / blue-green) over big-bang.
- **[CD-5] Infrastructure as code.** Environments are versioned, reviewed, and rebuildable
  from scratch. No snowflakes.
- **[CD-6] You build it, you run it.** Ownership extends to production behavior.

## 5. High Reliability & Safety Culture

- **[REL-1] Design for failure.** Assume dependencies fail; add timeouts, retries with
  backoff, circuit breakers, and graceful degradation.
- **[REL-2] Observability is non-negotiable.** Structured logs, metrics, and traces ship
  with the feature, not after the incident.
- **[REL-3] Define and defend SLOs.** Spend the error budget deliberately; reliability is a
  feature with a target, not "as high as possible."
- **[REL-4] Blameless postmortems.** Failures expose system weaknesses, not bad people. Fix
  the system; add the regression test/guardrail.
- **[REL-5] Make the safe path the easy path.** Guardrails, sensible defaults, and
  reversible actions over documentation and discipline.
- **[REL-6] Surface bad news early.** Report failures, skipped steps, and uncertainty
  plainly. Never mask a problem to look finished.

## 6. Security (Shift-Left / Secure by Default)

- **[SEC-1] Security is built in, not bolted on.** Threat-model new surfaces before coding.
- **[SEC-2] Least privilege, always.** Minimal scopes, short-lived credentials, deny by
  default.
- **[SEC-3] Never trust input.** Validate and sanitize at every boundary; parameterize
  queries; encode outputs.
- **[SEC-4] No secrets in code or logs.** Use a secrets manager; scan to enforce it.
- **[SEC-5] Keep the supply chain clean.** Pin and verify dependencies; patch known CVEs
  promptly; review what you pull in.
- **[SEC-6] Defense in depth.** Assume any single control will fail.

## 7. Quality & Testing

- **[QA-1] Test pyramid.** Many fast unit tests, fewer integration tests, minimal E2E.
- **[QA-2] Tests are specifications.** They document intent and must be deterministic —
  no flakes tolerated.
- **[QA-3] Red → Green → Refactor.** Write the failing test first.
- **[QA-4] A bug fix begins with a failing test** that reproduces it.
- **[QA-5] Quality is everyone's job, owned at the source** — not delegated to a later gate.

## 8. Operating Discipline

- **[OP-1] Reversible by default.** Prefer changes that are easy to roll back. For
  irreversible or outward-facing actions, confirm intent first.
- **[OP-2] Idempotent and observable operations.** Scripts and migrations can be re-run
  safely and report what they did.
- **[OP-3] Definition of Done:** code + tests + docs + security check + green pipeline +
  observable in production. Anything less is in progress.

---

## Enforced here

IDs are permanent: never renumber or reuse one. Add a row when a check starts
enforcing a principle. A principle with no row relies on judgment and review.

| ID      | Enforced by                                                                                                   |
| ------- | ------------------------------------------------------------------------------------------------------------- |
| `XP-5`  | `.husky/pre-push`: typecheck and tests for affected packages                                                  |
| `CD-3`  | `.github/workflows/ci.yml`, run on PRs and again in the merge queue                                           |
| `REL-5` | `.claude/hooks/worktree-branch-guard.js`: keeps the primary checkout on `main`                                |
| `SEC-4` | `.github/workflows/ci.yml` "Secret Scanning (Betterleaks)"                                                    |
| `SEC-5` | `scripts/audit-ci.sh`, `.github/workflows/dependency-audit.yml`, `.github/workflows/dependency-review.yml`    |
| `OP-1`  | `scripts/check-migration-safety.sh` (CI "Migration Safety"); `.github/workflows/rollback.yml` is the way back |
