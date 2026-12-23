# Domain reference — commercial warehouse inventory (scoped enrichment)

**Branch:** `docs/commercial-warehouse-inventory` (worktree `../pegasus-commercial-warehouse-inventory`, off `origin/main` 17f3e5b9)
**Goal:** give the movemanager commercial-warehouse ledger redesign a domain reading anchored in external sources, as a scoped enrichment note in the A13-IOA mould.

## Why

movemanager (pegII) is replacing its per-transaction handling-unit link tables with an inventory
movement ledger (receipt posts on close; released shipment posts; reversals post compensating
entries). The symptom index records `_WarehouseCommercial/` as having **no reference concept**
("Project" has none; A5 readings are analogies only). [A5 §3.4] puts permanent storage — a
different bailment — at the edge of the model; commercial (3PL / public) warehousing sits past that
edge. Under movemanager's CLAUDE.md that is a STOP; the developer chose **extend the reference first**
(2026-12-15), and to be consulted on every discrepancy between the reference and the pegII design.

## Scope

- One analysis note: `docs/domain-reference/analysis/A5-CW-commercial-warehouse-inventory.md`
  (scoped enrichment; does NOT touch the executable spec, glossary, catalog or context map).
- Sources: per README "Enriching the reference" order — domain-specific first.
- §"For the mapping consumer" section names pegII, model sections do not.

## Checklist

- [x] Worktree + branch
- [x] Source captures + `analysis.md` (parallel; agents could not write analysis.md, saved from their output):
  - [x] `stedi-x12-warehouse` (NEW) — X12 940/943/944/945/947 warehouse transaction sets
  - [x] `ucc-article-7` (NEW) — UCC Article 7 warehouse receipts (bailment, delivery, lien)
  - [x] `erpnext` (candidate → analyzed) — stock ledger, receipt/delivery, cancellation
  - [x] `odoo` (candidate → analyzed) — stock.move / quant / picking / package / lot
  - [x] `sap-business-objects` (candidate → analyzed) — material document, movement types, storno, HU mgmt
  - [x] `gs1-epcis-cbv` (already analyzed) — re-read for SSCC/aggregation, receiving/shipping bizSteps, corrections
- [x] Registry entries (merged by hand; registry written LF — tests split on `\n- id:`)
- [x] Write the scoped note `analysis/A5-CW-commercial-warehouse-inventory.md`
- [x] Symptom index: `_WarehouseCommercial` note → [A5-CW] (data/legacy-correspondence.json, regenerated)
- [x] Discrepancy list vs pegII design (note §4, M1–M13); developer decisions recorded in §4.1 (2026-12-15)
- [x] Gates: domain-reference vitest 594/603 — the 9 failures (catalog/context-map/glossary staleness) are PRE-EXISTING on this CRLF Windows checkout (same 9 with changes stashed); prettier clean on the new note
- [x] Round 2 (2026-12-16): weight on hand. Raised by movemanager Lots-grid change (plans/in-progress/lots-grid-on-hand-and-hu-tab-rename.md there). Added §1.11 (on-hand weight falls as goods leave), §3 bullet (derived vs recorded is unsettled), M14 row + §4.2 (two options). Same six sources re-read; no new source registered
- [x] M14 decided 2026-12-16: (a) derive (recorded in §4.2 + M14 row)
- [ ] Commit, PR (only when developer asks to land)

## Research questions (neutral — asked of every source)

1. Record of goods received: document vs line; what quantity a line carries; mutable after receipt?
2. Movement/posting: planned/draft vs done/posted; when on-hand changes.
3. On-hand: derived from movement history, stored balance, or both (+reconciliation).
4. Corrections/reversals: edit vs cancel vs compensating document; link to original.
5. Units: lot/batch vs handling unit/package/pallet/LPN/SSCC; partial removal from a unit.
6. Identity: receipt numbers, depositor/owner refs, customer order refs, unit ids.
7. Outbound: shipping order (request) vs shipment advice (confirmation); staging/picking vs shipped.
8. Third-party ownership (depositor / 3PL / consignment).
9. Over / short / damaged at receipt; inventory adjustments.
10. Weight: carried on movements, balances, or derived from quantity; how a partial removal's weight is known.

## Risks

- Sources are ERP/3PL generic: README rule — take concepts/patterns, never schemas. HHG semantics
  not involved (commercial freight), so generic sources are legitimately primary here; say so.
- Rubric has no commercial-warehouse area; README lists "warehouse operations" as context-map-only
  but the rubric table has no row for it — record the discrepancy, do not add an area.
