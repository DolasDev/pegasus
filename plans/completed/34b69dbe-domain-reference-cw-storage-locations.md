# Domain reference: commercial warehouse storage locations (A5-CW Round 3)

**Branch:** `docs/commercial-warehouse-inventory` (worktree `C:\_repos\pegasus-commercial-warehouse-inventory`). Same stream as the A5-CW note; PR #1064 is open and not yet merged.
**Goal:** Give movemanager's warehouse workspace P6 a domain reading, anchored in external sources, for **storage locations inside a warehouse**: what a location is, whether locations nest, whether names are unique, what it means for stock to have **no location** ("unlocated"), and whether put-away is a movement.

**Status:** DONE. Committed 34b69dbe and pushed to PR #1064, as the developer instructed 2026-12-17. Decisions: M15 (a) missing location; M16 flat; M17 (a) unique names, local rule; M18 (b) relocation history, owed.

## Why

movemanager's P6 plan (`movemanager/plans/in-progress/warehouse-workspace-p6-locations.md`) hit STOP-AND-ASK.

- [A5-CW] says only that "moving a unit between warehouse locations is an operation on the unit" (§4.1, M4 note).
- It has no point for an **unlocated unit**, a **location hierarchy**, or **location-name uniqueness**.
- The developer chose **extend the reference first** (2026-12-17), and recorded preferred readings to be tested here:
  - unlocated = on hand with no location;
  - flat locations in the UI;
  - unique names (case-insensitive, trimmed).

As in Rounds 1 and 2, **every discrepancy between what the sources say and the pegII design is the developer's decision**. This round reports and recommends; it does not decide.

**Why this belongs on the same branch rather than a new worktree off `origin/main`:** the round extends the A5-CW note itself, which exists only on this branch. A new branch would have to stack on an unmerged PR. If the developer prefers a separate PR, the fallback is to land #1064 first, then branch `docs/cw-storage-locations` off fresh `origin/main`.

## Scope

- **Extend** `docs/domain-reference/analysis/A5-CW-commercial-warehouse-inventory.md`:
  - new §1 findings, one per settled point;
  - new §3 bullets for what the corpus leaves unsettled;
  - new rows **M15** (unlocated stock), **M16** (location hierarchy), **M17** (location identity / name uniqueness), and **M18** (put-away: movement vs attribute) if the sources split on it;
  - a **§4.3** with the options per divergent row, for the developer.
  - The §"For the mapping consumer" section names pegII; model sections do not.
- **New source, only if needed:** `gs1-identification-keys`, for the **GLN** (Global Location Number) and its extension for sub-locations (SGLN in EPCIS). The README says GS1 identification keys are **not yet registered: register them before citing them**. The registry is written with LF line endings (the tests split on `\n- id:`).
- **Symptom index:** re-check the `_WarehouseCommercial` note (`data/legacy-correspondence.json`). Probably no change, since it already points at [A5-CW].
- **Not touched:** the executable spec (`packages/domain-reference`), glossary, catalog, context map. This stays a scoped enrichment, like Rounds 1 and 2.

## Sources, in the README's "Enriching the reference" order

1. **Domain-specific corpus first.**
   - Grep `sources/registry.yaml` and `analysis/` for storage location / vault / warehouse location / bin.
   - [A5-SIT] mentions "the storage location" (lines ~1055, 1167, 1180); check whether it means the facility or a place inside it.
   - `ucc-article-7`: §7-202 lists what a warehouse receipt must state, including the location of the warehouse facility. Does it say anything about positions _inside_ the facility?
2. **Operational patterns: `odoo` and `erpnext`, both** (local captures exist, gitignored, re-fetchable).
   - Odoo: `stock_location.py` (usage, `location_id` parent, `complete_name`, `active`, `barcode`), `stock_warehouse.py` (`lot_stock_id`, input/output/pack locations), `product_strategy.py` (put-away rules), and 1/2/3-step receipt docs (WH/Input → WH/Stock).
   - ERPNext: Warehouse doctype (tree, `is_group`, `parent_warehouse`, `disabled`), whether a Stock Ledger Entry can exist without a warehouse, Putaway Rule, Bin.
3. **Identification: GS1.**
   - `gs1-epcis-cbv` (analyzed already): re-read for `readPoint` vs `bizLocation`, the CBV "sub-site" attributes, and the location of stock that has been received.
   - Register GS1 identification keys for GLN/SGLN if they are needed.
4. **Specialist comparator: `sap-business-objects`** (local pages): plant → storage location → (WM/EWM) storage type → storage bin; the interim storage area for goods receipt (GR area, 902); whether stock in IM exists without a bin.
5. **`stedi-x12-warehouse`** (local 943/944/945/947/846): do any segments carry a location inside the warehouse (for example the N1 warehouse party, or the W19/W20 adjustment segments)? This most likely confirms that the depositor-facing exchange carries **no** bin, which is itself a finding.

**Rules** (from the README):

- Take concepts and patterns, never schemas.
- Read Odoo and ERPNext both before taking a pattern from either.
- Anything only the ERP models supply, and no domain or identification source supports, is marked as such and not dressed up as domain.

## Research questions (neutral: asked of every source)

1. What is a **location inside a warehouse**: what kind of thing (bin, zone, area, dock, staging); how it is identified (code or label vs name).
2. **Hierarchy:** do locations nest? What does nesting _mean_ (containment, inherited attributes, roll-up of balances)? Is it optional?
3. **Identity and naming:** what must be unique (code, name, name within parent)? Can a location be renamed, and does its identity survive the rename?
4. **Stock without a location:** can on-hand stock exist with no location? If not, where does received stock sit before put-away (an input or receiving area, a default stock location)? Is "unlocated" a state any source names?
5. **Put-away and relocation:** is placing or moving stock between locations a **posted movement** (in the ledger, with business date and record time), or an attribute change? Does it need a document?
6. **Location lifecycle:** create, rename, deactivate or archive, delete; what happens to stock in a location that is retired.
7. **Facility vs location:** how sources separate the warehouse (facility, party, GLN) from positions inside it.
8. **Staging and dock:** is a staged or outbound area a location kind?

## Checklist

- [x] 0. Developer approved 2026-12-17: same branch.
- [x] 1. Domain-specific pass: grep the registry and analyses; read [A5-SIT] "storage location" passages and UCC §7-202/§7-204. Notes to scratch.
- [x] 2. Odoo + ERPNext pass over the local captures (re-fetch any missing file at the pinned commits in the registry). Append location notes to `sources/odoo/captured/odoo-stock-notes.md` and the ERPNext captured notes, update their sha256 in the registry.
- [x] 3. GS1 pass: re-read EPCIS/CBV for readPoint/bizLocation/sub-site. Decide whether GLN/SGLN needs the new `gs1-identification-keys` source; if so, fetch, capture notes + short excerpts, and add a registry entry (LF).
- [x] 4. SAP + X12 pass over the local pages.
- [x] 5. Write Round 3 into A5-CW: §1 findings, §3 unsettled bullets, rows M15 to M17 (or M18), and §4.3 options + recommendation per row. Cite every claim as `src:…` with a file:line or section.
- [x] 6. Compare with the developer's preferred readings (unlocated = on hand with no location; flat; unique names) and list each as **agrees / diverges / unsettled**, in §4.3.
- [x] 7. Gates:
  - `npx prettier --check` on the changed files;
  - domain-reference vitest on an **LF worktree** (`git -c core.autocrlf=false worktree add --detach .claude/worktrees/lf-check HEAD`). The CRLF checkout fails about 118 tests spuriously. The LF baseline is 8 pre-existing failures (catalog probe + context map); expect the same 8, plus whatever a registry change touches, then fix.
- [x] 8. Report to the developer: findings and the M15 to M17 decisions. **No commit or push until the developer says so.**
- [x] 9. (34b69dbe) On instruction: commit on this branch and push (this updates PR #1064; auto-merge is already armed). Archive this plan to `plans/completed/<hash>-domain-reference-cw-storage-locations.md`.

## Outcome (2026-12-17)

**Four parallel source passes** (notes in the session scratchpad, not retained):

- domain corpus + UCC;
- Odoo + ERPNext;
- GS1;
- SAP + X12.

**Written:**

- A5-CW §1.12–§1.17;
- a §2 synthesis addition and vocabulary;
- four §3 bullets;
- rows M15–M19 in §4;
- §4.3 with options and recommendations, decisions pending;
- §5 Round 3 evidence gaps.

**Registered:** `src:gs1-identification-keys` (new source, notes-only: `analysis.md` + captured notes, sha256 recorded on LF bytes).

**Registry additions:**

- ERPNext: three Warehouse doctype files, fetched at the pinned commit into the gitignored `local/` and added to `local/SHA256SUMS`;
- SAP: eight Round 3 URLs, marked as summarizer-grade.

**Gates:**

- Prettier clean;
- vitest on an LF worktree: 8 failed / 596 passed. The same 8 pre-existing catalog and context-map failures as the baseline at HEAD; +1 passing test for the new source.

**Symptom index:** unchanged. `_WarehouseCommercial` already points at [A5-CW].

**Recommendations for the developer:**

- **M15 (a):** keep a missing location, framed as information, not an error;
- **M16:** flat;
- **M17 (a):** unique names as an [ORIGINAL] local rule;
- **M18 (b):** relocation history outside the quantity ledger, owed; not needed by P6.

## Risks

- **PR #1064 auto-merge is armed.** Pushing Round 3 updates the PR. If CI goes green, it merges with Round 3 included, which is the intent, but only after the developer has approved the round's content (step 8 before step 9).
- **#1064's CI is failing today for reasons outside this PR:**
  - Docker Hub 429 rate limit (Test);
  - a Docker registry login failure (E2E);
  - an npm audit critical advisory on `@grpc/grpc-js` (Lint, repo-wide).

  Round 3 won't fix those. Landing may still need a re-run, or the audit fixed on `main` separately.

- **ERP bias.** Odoo, ERPNext and SAP all _require_ a location for stock, because their quant or bin model has no slot for "nowhere". That is a design choice of those systems, not necessarily the domain. The note must say which sources are ERPs and keep that separate from domain or identification evidence.
- **This host's CRLF checkout** distorts registry parsing. Write the registry LF and verify on the LF worktree.
- **The archived Round 1 plan** has an uncommitted one-line edit on this worktree (`plans/completed/5fc1dae3-…`, ticking "Commit, PR"). It is not this round's work; leave it alone and mention it to the developer.
