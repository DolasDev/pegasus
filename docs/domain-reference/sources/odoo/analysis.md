---
source: src:odoo
analyzed: 2026-12-15
evidence_grade: B
material: |
  All paths relative to docs/domain-reference/sources/odoo/.
  Cited excerpts (committed): captured/odoo-stock-notes.md — every claim below points at a section
  of it (A1…G) and, through it, at file + line in Odoo 17.0.
  Read in substantial part (local/, gitignored; hashes in registry.yaml), Odoo 17.0 addons/stock:
  - models/stock_move.py (fields, write, _action_cancel, _action_done, _create_extra_move, _split,
    _recompute_state, reservation)
  - models/stock_move_line.py (fields, create-on-done, write-on-done, unlink guard, _action_done,
    _synchronize_quant)
  - models/stock_quant.py (StockQuant fields, write guard, _apply_inventory,
    _get_inventory_move_values, _update_available_quantity, _merge_quants, _unlink_zero_quants,
    _get_gather_domain; QuantPackage)
  - models/stock_picking.py (PickingType sequence + create_backorder; Picking fields, _action_done,
    action_cancel, action_toggle_is_locked, _create_backorder, _put_in_pack, _check_entire_pack)
  - wizard/stock_picking_return.py; models/stock_scrap.py; models/stock_lot.py;
    models/stock_location.py (usage); models/stock_warehouse.py (steps)
  - addons/stock_account/models/stock_move.py (_should_exclude_for_valuation only)
  Spot-checked in 18.0: stock_move.py, stock_scrap.py, stock_quant.py.
  Docs 17.0 (local/docs-17.0/): owned_stock, package, receipts_delivery_two_steps,
  receipts_three_steps, delivery_three_steps, count_products, scrap_inventory, reservation_methods,
  sales returns; lots (one passage).
---

# Odoo Inventory (community 17.0) — analysis

> **Scope of this reading.** Captured for the **scoped commercial-warehouse inventory enrichment**
> (`plans/in-progress/domain-reference-commercial-warehouse-inventory.md`), which asks nine neutral
> questions about receiving, on-hand, movement, correction, units, identity, outbound, ownership and
> discrepancies. The rubric has **no commercial-warehouse area**; the rows below score the rubric
> areas the reading bears on, and the **A5 row is scored for generic warehouse-inventory patterns,
> not for storage-in-transit**. Nothing here is HHG. Odoo's registry entry says to read it "for
> OPERATIONAL PATTERNS … cite the behaviour, not the table", and README § "Enriching the reference"
> rule 3 says to read `src:erpnext` before taking a pattern from either; this file does not do that
> comparison (the scoped note does).

## What it is

Odoo is an open-source business application suite from Odoo S.A.; the **Inventory** app is the
`stock` addon. **S1** `reference-model` (it is an application, not a standard — its model is its
implementation). **S2** 3: widely deployed, stable major versions yearly, Inventory model lineage
since OpenERP. **S3** `public`; community edition LGPL-3. **S4 B**: we read the core `stock` model
files substantially (fields, guards and the posting paths) and nine user-documentation pages, but
not the whole module (no views, procurement rules, `stock.rule`, valuation beyond one method,
barcode/quality enterprise apps), so it is not a full read.

**Version.** 17.0, branch head `b9b17fbe` on 2026-12-15 ([notes header]). 17.0 matters: it merged
the move line's reserved and done quantities into one `quantity` field ([notes B1]), so readings of
older versions (`qty_done`, `reserved_uom_qty`) differ. Three 18.0 files were checked: the done-move
cancellation guard is unchanged, and scrap reasons are new in 18.0 ([notes E]).

## Model summary

Four records carry the inventory model, at three grains plus a balance:

- **Transfer** (`stock.picking`) — the document: a reference, a source document string, an operation
  type (receipt / delivery / internal), a computed status, links to its backorder and its return
  ([notes D1]).
- **Stock move** (`stock.move`) — one product's movement from a source location to a destination
  location, with a **demand** (`product_uom_qty`, "planned to be moved") and a **quantity** that is
  the sum of its lines ([notes A1]). It owns the lifecycle state ([notes A2]).
- **Move line** (`stock.move.line`) — the detailed operation: quantity at a specific lot, source
  package, destination package and owner ([notes B1]). It has no state; it shows its move's.
- **Quant** (`stock.quant`) — the stored on-hand balance per `(product, location, lot, package,
  owner)`, with a separate `reserved_quantity` ([notes C1], [notes B2]).

Around them: **package** (`stock.quant.package`, a physical container; it holds quants, and its
location and owner are _computed_ from them — [notes C7]); **lot/serial** (`stock.lot`, unique per
product within a company — [notes D4]); **location** with a `usage` that makes vendors, customers,
inventory loss and scrap into locations, so every change of on-hand is a move between two
locations ([notes D5], [notes D3]).

```
Transfer (picking) 1──* Stock move (demand, quantity, state) 1──* Move line (qty, lot, pkg→result_pkg, owner)
                                                                       │ on done
                                                                       ▼
                                   Quant (product, location, lot, package, owner) : quantity, reserved_quantity
```

## Vocabulary

| Term (as the source spells it) | Definition / meaning | Area | Cite |
| --- | --- | --- | --- |
| Transfer (`stock.picking`) | the operation document; state computed from its moves | A6 | [notes D1] |
| Operation type (`code`) | Receipt / Delivery / Internal Transfer; owns the reference sequence and the backorder policy | A5 | [notes D1] |
| Source Document (`origin`) | free-text "Reference of the document" that caused the transfer | A9 | [notes D1] |
| Demand (`product_uom_qty`) | "quantity of product that is planned to be moved" | A5 | [notes A1] |
| Quantity (move) | sum of the move lines' quantities; compared with demand at validation | A5 | [notes A1] |
| Quantity (move line) | reserved quantity while open, done quantity once done (17.0) | A5 | [notes B1] |
| Picked | "just indicative, it doesn't validate or generate any product moves" | A5 | [notes A3] |
| Quant | stored quantity and reserved quantity per product/location/lot/package/owner | A5 | [notes C1], [notes C5] |
| Package | "a physical container holding one or more products"; Source vs Destination package on a line | A5 | [notes F2], [notes B1], [notes C7] |
| Lot/Serial | named group or unit of one product; name unique per product per company | A5, A9 | [notes D4] |
| Owner | "the owner of the quant"; on a line "products will be taken from this owner" | A8 | [notes C1], [notes B1] |
| Assign Owner (picking) | "When validating the transfer, the products will be assigned to this owner" | A8 | [notes D1] |
| Backorder | new transfer holding the not-done moves of a validated one | A5 | [notes D1] |
| Return (Reverse Transfer) | new transfer whose moves point at the returned move by `origin_returned_move_id` | A5 | [notes D2], [notes F7] |
| Inventory adjustment | counted vs on-hand; applied as a done move to/from the "Inventory Loss" location | A5 | [notes C4], [notes F5] |
| Scrap | done move to a scrap location, optionally tied to a transfer | A5 | [notes D3], [notes F6] |
| Consignment | stock received and stored but owned by the vendor | A8 | [notes F1] |

## Lifecycles & events

**Move.** `draft` (New) → `confirmed` (Waiting Availability) / `waiting` (Waiting Another Move) →
`partially_available` → `assigned` (Available) → `done`; `cancel` from any non-done state ([notes A2]).
The middle states are _derived_ from reservation (`quantity` vs demand) and chaining, not set by
users ([notes A2] on `_recompute_state`). `done` and `cancel` are terminal: a done move cannot be
cancelled — _"Create a return in order to reverse the moves which took place"_ — or unreserved,
split, or have its UoM changed; a cancelled move cannot be changed ([notes A7], [notes A8]).
Scrapped done moves are the one exception to the cancellation guard ([notes A7]).

**Reservation vs done.** Reservation writes only `quant.reserved_quantity`; on-hand `quantity`
changes only when a move line is done (`_synchronize_quant`: unreserve at source, decrement source
quant, increment destination quant — [notes B2]). Receipts from a vendor location do not reserve
(reservation methods are not offered on receipt operation types — [notes F8]).

**Validation** ([notes A9]). Lines with no quantity, or not picked, are dropped; if the quantity
exceeds demand an **extra move** is created; if it is short, the move is **split** and the remainder
goes to a **backorder** transfer, unless the operation type says _Never_, in which case "remaining
products are cancelled" ([notes D1]). Only then are lines posted and the moves set `done`.

**Transfer.** `draft` / `waiting` / `confirmed` (Waiting) / `assigned` (Ready) / `done` / `cancel`,
_computed_ from its moves ([notes D1]). Separately, `is_locked` (default True) gates editing: "When
the picking is done this allows changing the done quantities" — and toggling it does nothing else
([notes D1]).

**Correction paths, three of them, and they are not alike.**

1. **Return** — a new transfer, draft then confirmed and reserved, whose moves reverse source and
   destination and link to the original by `origin_returned_move_id` / `return_id`; only done
   transfers can be returned and only what is "not fully returned yet" ([notes D2], [notes F7]). A
   compensating record: history is kept.
2. **Unlock and edit** — on an unlocked done transfer, changing a done line's quantity, location,
   lot, package or owner **un-posts and re-posts the quants** and overwrites the line; the only trace
   is a chatter message on the transfer ([notes B3]). Lines can be added in `done` state and post at
   creation ([notes B5]) but not deleted ([notes B4]). An in-place rewrite: history is not kept.
3. **Inventory adjustment** — a counted quantity on a quant, applied by a stock manager, becomes a
   done move between the location and the Inventory-Loss location, carrying the quant's lot, package
   and owner ([notes C4]). A compensating record, with a free-text "Inventory Reason" that defaults
   to the date ([notes F5]).

## Time, identity, evidence

**Time.** A move's `date` is "Scheduled date until move is done, then date of actual move
processing" — one field overwritten at completion ([notes A9]: `write({'state': 'done', 'date':
now})`). `date_deadline` carries the promise from the SO/PO; the transfer has `scheduled_date` and
`date_done`; the quant has `in_date`, the oldest incoming date across merged quantities, used for
removal ordering ([notes C5]). No time zone, no window, no estimated-vs-actual pair.

**Identity.** Transfer `name` comes from the operation type's sequence, prefixed `<warehouse
code>/<sequence code>/` and padded to 5, unique per company ([notes D1]). `origin` is a free-text
string — not a typed reference ([notes D1]); returns set it to "Return of <name>" ([notes D2]).
Package `name` comes from a sequence and is checked for SSCC validity (`valid_sscc`) ([notes C7]).
Lot `name` from a sequence or entered, unique per product per company, with a separate `ref` for the
manufacturer's number ([notes D4]). Scrap orders have their own sequence ([notes D3]). Owners are
partners — no owner-scoped reference on any record read.

**Evidence and provenance.** Transfers carry a signature image and a chatter log; every done move
line is a row in the Moves History report ([notes F5]). Returns and backorders are linked records.
The gap is path 2 above: an unlocked edit changes a done record and leaves only a chatter note.

## Scores

Scored for the scoped commercial-warehouse inventory enrichment; the A5 row reads "storage" as
generic warehouse inventory (receipt, on-hand, movement, release), not as SIT. Not scored against
any HHG question. A1–A4, A7 and A10–A13 are not scored: the reading did not cover sales/purchase
order lifecycles, trips, execution events or charges.

| Area | C1 | C2 | C3 | C4 | C5 | C6 | C7 | C8 | Cite / notes |
| ---- | -- | -- | -- | -- | -- | -- | -- | -- | ------------ |
| A5 | 2 | 2 | 3 | 0 | 1 | 2 | 2 | 2 | C1: receipt, putaway steps, on-hand, reservation, packages, lots, owner, adjustment, scrap, return, multi-step outbound [notes A–F]; no stay/duration/storage period and no warehouse-receipt-as-bailment document, so not 3. C2: demand vs quantity, reserved vs on-hand, source vs destination package defined in help text [notes A1, B1, C1]; docked for the overloaded line `quantity` and move `date` [notes B1, A9]. C3: explicit states, derived transitions, terminal guards with stated remedies, manager-only adjustment [notes A2, A7, A8, A9, C4]. C4: generic. C5: one scheduled-then-actual `date`, `in_date` [notes A9, C5]. C6: sequenced transfer/package/lot/scrap ids, SSCC check, but `origin` untyped [notes D1, C7, D4]. C7: returns and adjustments compensate with links; unlocked edits rewrite in place [notes D2, C4, B3]. C8: `*_properties` fields and module inheritance; no versioned vocabulary [notes D1, D4]. |
| A6 | 1 | 1 | 2 | 0 | 1 | 2 | 1 | 1 | Transfer as the operation document with origin, signature, backorder/return links; state computed from lines [notes D1, D2]. No document-as-evidence model; chatter is the audit trail [notes B3]. |
| A8 | 1 | 2 | 0 | 0 | n/a | 1 | 1 | 0 | Owner on quant / line / picking, distinct from the "Receive From" partner, excluded from valuation [notes C1, B1, D1, D7, F1]. One role (owner) only; no depositor/warehouseman roles; no lifecycle. |
| A9 | 1 | 1 | n/a | 0 | n/a | 2 | 1 | 1 | Sequenced transfer names unique per company; package names with SSCC validity; lot name + manufacturer `ref`; `origin` free text; backorder/return as links [notes D1, C7, D4, D2]. No typed external references. |

## Strengths worth adopting

Concepts and patterns, each with the reason it is worth taking — not Odoo's records.

1. **Demand and done quantity on the same line, compared at completion.** A movement records what was
   planned and what happened; over → an additional movement, short → the remainder stays open as a
   separate pending record ([notes A1], [notes A9]). The pattern answers question 9 without a
   discrepancy flag: the difference _is_ the discrepancy.
2. **On-hand changes only when a movement is done; reservation is a separate quantity.** [notes B2].
   A planned or reserved movement never touches the balance.
3. **A done movement is not cancelled; it is reversed by a new linked movement.** [notes A7],
   [notes D2]. The cancellation guard's message states the rule outright.
4. **Every change of on-hand is a movement between two locations, including the ones that are not
   places** — vendor, customer, inventory loss, scrap ([notes D5], [notes C4], [notes D3]). This
   makes adjustments and scrap reversible and auditable the same way as receipts, and means on-hand
   is never written directly ([notes C3]).
5. **The balance is keyed by everything that distinguishes stock**: product, location, lot,
   container and owner ([notes C5]). A movement line carries the same keys, with _source_ and
   _destination_ container separate ([notes B1]) — so packing, unpacking and partial removal are all
   ordinary movements whose lines differ only in which container they name.
6. **Ownership is a dimension of the stock, not of the location or the warehouse** ([notes C1],
   [notes F1]) and it excludes owned stock from the holder's valuation ([notes D7]) — the bailment
   distinction in operational form.
7. **Container identity is checkable** (SSCC validity on the package name) ([notes C7]).

## Weaknesses / traps

### Odoo application choices — do not adopt

- **Edit-in-place of done movements.** Unlocking a done transfer lets a user change quantity,
  location, lot, package or owner of a posted line; quants are un-posted and re-posted and the line
  overwritten, with only a chatter note ([notes B3], [notes D1]). That contradicts Strength 3 inside
  the same system. It is a convenience feature, not evidence that the domain permits silent
  correction.
- **Quants are a maintained balance with no recompute from history** in the files read; concurrency
  is handled by creating duplicate quants and merging them in a job ([notes C5]). That is a
  performance choice of a PostgreSQL ORM, not a statement that a stored balance is authoritative.
  Neither the code nor the docs read says which of moves or quants is the source of truth.
- **Overloaded fields.** One line `quantity` for reserved-then-done ([notes B1]); one move `date` for
  scheduled-then-actual ([notes A9]). Copying either loses the planned value once the actual exists.
- **State computed upward** (transfer state from moves, line state from move) and the middle move
  states derived from reservation ([notes A2], [notes D1]) — an implementation of a reservation
  engine, not a domain lifecycle. The domain states that matter are _planned_, _done_, _cancelled_.
- **Package location and owner are computed**, and the package splits only in the sense that
  quantity leaves it: a partial removal is a line with `package_id` set and no `result_package_id`
  ([notes B2], [notes C7]). The container never has its own lifecycle (no "opened", "emptied",
  "closed" record); an emptied package simply has no quants. And the "and/or other packages"
  docstring has no field behind it in 17.0 ([notes C7]) — no nesting.
- **`origin` is free text**, so the link from a transfer to the order or advice that caused it is
  untyped ([notes D1]).
- **Discrepancy reasons are thin and version-dependent.** Adjustment reason is a free-text name that
  defaults to the date ([notes F5]); scrap reasons exist only from 18.0 ([notes E]); there is no
  over/short/damaged code at receipt at all — damage at receipt is handled by scrapping from the
  receipt ([notes F6]) or by a quality step that is a location ([notes F3]).
- **Consignment is configured by convention** — "Receive From and Assign Owner fields must match"
  ([notes F1]) — and reservation does not filter by owner unless one is requested ([notes C6]), so
  a non-owned quantity can be reserved for an ordinary delivery. Our reading of the code; not stated
  in the docs.

### Domain facts the source witnesses (usable, with their grade)

- Goods held for a third party remain that party's, and are excluded from the holder's inventory
  valuation ([notes F1], [notes D7]).
- Counts drift from records "due to damages, human errors, theft, or other factors" and the gap is
  reconciled by an adjustment, not by overwriting the record ([notes F5]).
- Multi-step receiving (input → quality → stock) and shipping (pick → pack → output → ship) exist,
  and goods in input or quality "are not available for further processing" until moved into stock
  ([notes F3], [notes F4]).
- A package is "a physical container holding one or more products", used to move, store and ship
  in bulk ([notes F2]).

## Out-of-v1 material

- Inventory valuation (FIFO/AVCO, `stock_account`) — only the owner exclusion was read ([notes D7]);
  A12/A7 territory if ever needed.
- Removal strategies (FIFO/LIFO/FEFO/closest/least packages) and putaway rules — `product_strategy.py`
  was fetched but not read.
- Cycle counts (`count_products.html` "Plan inventory counts", location `cyclic_inventory_frequency`)
  — noted, not read in depth.

## Open questions

1. Is a stored balance or the movement history authoritative? Odoo keeps both and never says;
   `src:erpnext` (stock ledger + bin) and `src:sap-business-objects` (material documents + stock
   tables) must be read before the note takes a side.
2. Is in-place correction of a posted movement ever a domain allowance (e.g. a receipt corrected the
   same day before any downstream use), or always an application convenience? Odoo does both; the
   warehouse-receipt sources (`src:ucc-article-7`, X12 944/947) should decide.
3. Does a container (pallet/LPN) need its own lifecycle, or is "a key on the balance" enough? Odoo
   says the latter; GS1 SSCC aggregation events (`src:gs1-epcis-cbv`) say otherwise.
4. Should over/short/damaged at receipt be a typed reason on the receipt line rather than a derived
   difference plus a later scrap? Odoo gives no reason code; X12 944 does.
