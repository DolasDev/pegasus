---
source: src:erpnext
analyzed: 2026-12-15
evidence_grade: B
material: |
  Source code read (raw.githubusercontent.com), ERPNext develop @ c3556b30a5f3d3a5f2e913355e2f06546055847c,
  retrieved 2026-12-15, under erpnext/:
    stock/doctype/stock_ledger_entry/{stock_ledger_entry.json, stock_ledger_entry.py}
    stock/stock_ledger.py (make_sl_entries, set_as_cancel, make_entry, update_entries_after.update_bin,
      the Stock Reconciliation "assert" branch)
    stock/services/stock_ledger_service.py (get_sl_entries, repost_future_sle_and_gle)
    stock/doctype/bin/{bin.json, bin.py}; stock/stock_balance.py
    controllers/{stock_controller.py, buying_controller.py, selling_controller.py,
      sales_and_purchase_return.py}
    stock/doctype/purchase_receipt/{purchase_receipt.json, .py}; purchase_receipt_item.json
    stock/doctype/delivery_note/delivery_note.py; delivery_note_item.json
    stock/doctype/stock_entry/{stock_entry.json, .py}; stock_entry_type.json
    stock/doctype/stock_reconciliation/stock_reconciliation.py
    stock/doctype/pick_list/{pick_list.json, .py}; stock/doctype/packing_slip/{packing_slip.json, .py}
    stock/doctype/{batch, serial_no, serial_and_batch_bundle, serial_and_batch_entry,
      inventory_dimension, item, stock_reservation_entry}/*.json
    stock/doctype/repost_item_valuation/repost_item_valuation.py; putaway_rule.py
    the stock/doctype/ directory listing (for the absence of any handling-unit doctype)
  Frappe framework develop @ 11016df4d08963307c9fc03a9f2c4eb622e383b5, retrieved 2026-12-15:
    frappe/model/{docstatus.py, document.py (check_docstatus_transition, validate_amended_from,
      _validate_update_after_submit), naming.py (_set_amended_name)}
  Docs (docs.frappe.io/erpnext/user/manual/en/, summarising fetch, 2026-12-15): purchase-receipt,
    stock-ledger, stock-reconciliation, pick-list, packing-slip, serial-and-batch-bundle,
    putaway-rule, customer-provided-items.
  Notes + short excerpts: captured/erpnext-stock-ledger-notes.md. Raw files: local/ (gitignored),
    with local/SHA256SUMS.
  NOT read: Purchase Order / Sales Order doctypes beyond the link fields on receipt/delivery lines;
    Sales/Purchase Invoice with update_stock; Stock Reservation Entry logic; Landed Cost Voucher;
    Subcontracting Order/Receipt; the accounting (GL) side; the "cancel and amend" docs page
    (404 at two slugs; read from framework source instead).
---

# ERPNext (stock module) — analysis

> **Scope of this reading.** Done for the scoped **commercial-warehouse inventory** enrichment
> (`plans/in-progress/domain-reference-commercial-warehouse-inventory.md`), asking that plan's nine
> neutral research questions. ERPNext is a generic ERP; nothing in it is household-goods specific.
> The rubric has no commercial-warehouse area, so the scores below are on the existing rows that
> apply (**A5**, **A6**, **A9**) and must be read as **generic-inventory patterns**, not HHG
> evidence. Per README § "Enriching the reference": take a concept or pattern and justify it; do not
> adopt ERPNext's doctypes, entity boundaries or the Frappe `docstatus` machine.

## What it is

ERPNext (Frappe Technologies, GPL-3) is a full open-source ERP built on the Frappe framework; its
stock module is a perpetual-inventory ledger used in production by a large installed base (S1
`reference-model` — strictly an application; S2 = 2, widely deployed, open, one vendor's design;
S3 `public`). Our reading is the **source code** of the stock module at a pinned commit — the
posting path from receipt and delivery vouchers into the Stock Ledger Entry table, the balance
table (Bin), cancellation, returns, reconciliation, units — plus the framework's document-state
machine, plus eight user-manual pages read through a summarising fetch. **Grade B**: the code for
the questions asked was read directly and line-cited, but the module is far larger than what was
read (orders, invoices-with-stock, reservations, subcontracting and accounting were not).

## Model summary

Every stock-affecting business document is a **voucher** (Purchase Receipt, Delivery Note, Stock
Entry, Stock Reconciliation, invoices with *Update Stock*). Vouchers have a header and item lines
and follow the framework's Draft → Submitted → Cancelled life. **Only submission posts**: on submit
the voucher writes immutable **Stock Ledger Entries** (SLE), one per line × warehouse touched, each
carrying a signed `actual_qty` ("Qty Change"), the running `qty_after_transaction`, posting
date/time, and a back-reference `voucher_type / voucher_no / voucher_detail_no`. A **Bin** per
item × warehouse stores current `actual_qty` plus order-driven figures (ordered, reserved,
requested, planned) and a computed `projected_qty`; its actual quantity is *derived from* the
ledger and can be rebuilt from it. Serial/batch identity rides on a per-line **Serial and Batch
Bundle** (serial/batch numbers with a qty each). Picking (Pick List) and packing (Packing Slip) are
pre-posting documents that move no stock; the Delivery Note posts the outbound.

```
Purchase Order ─line→ Purchase Receipt (voucher) ─submit→ SLE(+accepted, warehouse)
                                         │                SLE(+rejected, rejected_warehouse)
                                         └─ Serial and Batch Bundle (per line, Inward)
Sales Order ─→ Pick List (no posting) ─→ Delivery Note (voucher) ─submit→ SLE(−qty, warehouse)
                                          ↑ Packing Slip(s) only while DN is Draft
SLE (immutable, voucher-referenced) ──derives──→ Bin.actual_qty   (rebuildable: stock_balance.repost)
Stock Reconciliation ─submit→ SLE(actual_qty 0, qty_after_transaction = counted)  — an assertion
```

## Vocabulary

| Term (as the source spells it) | Definition / meaning | Area | Cite |
| --- | --- | --- | --- |
| Voucher (`voucher_type`, `voucher_no`, `voucher_detail_no`) | Posting document and line an SLE came from; polymorphic back-reference | A9, A6 | `stock_ledger_entry.json:116,129,143` |
| Stock Ledger Entry | Immutable per-movement record; not user-creatable, not individually cancellable | A5 | `stock_ledger_entry.json:354,356`; `.py:447-450` |
| `actual_qty` ("Qty Change") | Signed quantity delta of one movement | A5 | `stock_ledger_entry.json:154` |
| `qty_after_transaction` | Running balance per item × warehouse after this entry | A5 | `stock_ledger_entry.json:194` |
| `is_cancelled` | Set on original **and** reversing entries on voucher cancel; balance queries exclude both | A5, A6 | `stock_ledger.py:250-300, 419-427`; `stock_ledger_service.py:99` |
| Bin | Stored per item × warehouse balance + order-driven quantities; derived from the ledger | A5 | `bin.json`; `stock_ledger.py:2729-2741` |
| `projected_qty` | actual + ordered + requested + planned − reserved (− production/subcontract reservations) | A5 | `bin.py:101-109` |
| Received / Accepted / Rejected Quantity | Receipt-line quantities; received = accepted + rejected | A5, A6 | `purchase_receipt_item.json:224,238,250`; `buying_controller.py:1367-1378` |
| Accepted / Rejected Warehouse | Where each part of a received line is posted | A5 | `purchase_receipt_item.json:519`; `buying_controller.py:1758-1769` |
| `docstatus` 0/1/2 | Framework document state Draft / Submitted / Cancelled | A6 | `frappe/model/docstatus.py`; `document.py:1794-1846` |
| `amended_from` | Link from an amendment to the cancelled original | A6, A9 | `frappe/model/naming.py:584-598`; `document.py:1212-1217` |
| `is_return` / `return_against` | A return is a new voucher of the same type linked to the original | A6, A9 | `purchase_receipt.json:287,296`; `sales_and_purchase_return.py:845` |
| Serial and Batch Bundle | Per-line record of serial/batch numbers with a qty each; one bundle per transaction | A5 | `serial_and_batch_bundle.json:106-209`; `serial_and_batch_entry.json:48,58` |
| Batch | Lot with expiry/manufacture dates and source document | A5 | `batch.json` |
| Pick List (`purpose`: Delivery / Material Transfer / …) | Instruction of what to take from where; no stock posting | A5 | `pick_list.json:113,190`; grep of `pick_list.py` |
| Packing Slip (From/To Package No.) | Package listing attached to a **draft** Delivery Note | A6 | `packing_slip.json:46,77,91`; `packing_slip.py:89-93` |
| Stock Reconciliation (`Opening Stock` / `Stock Reconciliation` / `Adjustment Entry`) | Sets the counted balance via an asserting SLE | A5 | `stock_reconciliation.py:74, 1175-1192`; `stock_ledger.py:1671-1684` |
| Is Customer Provided Item; `Receive from Customer` | Item-master flag + Stock Entry purpose for customer-supplied stock | A5, A8 | `item.json:658`; `stock_entry.json:154`; `stock_entry.py:183-184` |
| Inventory Dimension | User-defined extra dimension copied onto the SLE | A5 | `inventory_dimension.json:98` |
| Repost Item Valuation | Queued job that recomputes later SLEs/Bin after a back-dated or cancelled posting | A5 | `stock_controller.py:1371`; `repost_item_valuation.py:84` |

## Lifecycles & events

**Document lifecycle (framework).** `Save (0) > Save (0)`, `Save (0) > Submit (1)`,
`Submit (1) > Submit (1)` (only `allow_on_submit` fields), `Submit (1) > Cancel (2)`; 0 → 2 and
1 → 0 refused; a cancelled document cannot be edited (`frappe/model/document.py:1794-1846`).
Correction of a submitted voucher is **cancel, then amend**: a new document with `amended_from`,
named `<original>-N` by default, allowed only from a cancelled original (`naming.py:584-598`,
`document.py:1212-1217`). Receipt-line quantities are not `allow_on_submit`, so they cannot
change after submit.

**Business status** is separate and derived: Purchase Receipt `Draft / Partly Billed / To Bill /
Completed / Return / Return Issued / Cancelled / Closed` (`purchase_receipt.json:898`); Pick List
`Draft / Open / Partly Delivered / Partially Transferred / Completed / Cancelled`
(`pick_list.json:190`); Serial No `Active / Inactive / Consumed / Delivered / Expired`
(`serial_no.json:264`).

**Posting event.** The only event that changes on-hand is *voucher submitted* (and its mirror
*voucher cancelled*): `purchase_receipt.py:379-400 / 404-416`, `delivery_note.py:546-581 / 584-604`.
Drafts, Pick Lists and Packing Slips post nothing.

**Reversal.** Cancel re-runs the voucher's posting routine with `docstatus = 2`; the engine flags
every existing SLE of the voucher `is_cancelled = 1` (UPDATE, no delete) and appends reversing SLEs
(negated `actual_qty`) also flagged `is_cancelled = 1` (`stock_ledger.py:250-300, 419-427`;
`stock_ledger_service.py:80-99`). Cancel is refused while a valuation repost of the voucher is in
progress (`stock_ledger.py:390-416`); a Packing Slip cannot be cancelled once its Delivery Note is
submitted (`packing_slip.py:79-84`).

**Return** is a new movement, not a reversal: a new voucher with `is_return = 1`,
`return_against = <original>`, posting negative quantities, validated against the original's
submitted lines and party (`sales_and_purchase_return.py:39, 170-184, 222, 845`).

**Adjustment.** Stock Reconciliation posts an SLE with `actual_qty` 0 and `qty_after_transaction`
= counted quantity; the engine *asserts* it as the new balance (`stock_ledger.py:1671-1684`,
comment `# assert`) — the only voucher that sets a balance rather than a delta.

## Time, identity, evidence

- **Time.** SLE carries `posting_date`, `posting_time`, `posting_datetime` (business time) apart
  from row `creation` (system time); ordering is `posting_datetime, creation`
  (`stock_balance.py:78-87`). Back-dating is allowed (subject to `check_stock_frozen_date`,
  `stock_ledger_entry.py:367, 470-489`) and triggers a repost of later entries
  (`stock_ledger_service.py:219-260`). No planned-vs-actual time on movements.
- **Identity.** Every SLE keys back to `voucher_type + voucher_no + voucher_detail_no`; receipt
  lines link to `purchase_order` / `purchase_order_item`; delivery lines to `against_sales_order` /
  `so_detail` / `pick_list_item` (`delivery_note_item.json:645,665,817`); batches to their source
  document; bundles to voucher and line. Supplier's reference is free-text `supplier_delivery_note`.
  No owner/depositor reference on any stock record.
- **Evidence / corrections.** Ledger rows are immutable and never deleted; the posting document
  is the evidence of the movement; corrections are cancel (flag + reversing rows), amend (new
  linked document), return (new linked movement) or reconciliation (asserted count). Actor is the
  framework's `owner` / `modified_by` (set by `set_as_cancel`, `stock_ledger.py:424-425`).

## Scores

Scored for a **scoped commercial-warehouse inventory enrichment** — generic inventory patterns, not
household goods. **C4 is 0 on every row by construction**: ERPNext has no HHG concept.

| Area | C1 | C2 | C3 | C4 | C5 | C6 | C7 | C8 | Cite / notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A5 Storage-in-transit (read as: warehouse inventory) | 2 | 3 | 3 | 0 | 2 | 2 | 3 | 2 | C1=2: receipt, ledger + balance, putaway rule, pick, deliver, reconcile, batch/serial present; **no handling unit / pallet / LPN** (stock/doctype listing), **no owner dimension** on SLE or Bin, no storage duration, no SIT, no warehouse-as-stop. C2=3: received/accepted/rejected with stated invariant (`buying_controller.py:1367-1378`); "Qty Change" vs "Qty After Transaction" (`stock_ledger_entry.json:154,194`); actual/reserved/projected with formula (`bin.py:101-109`). C3=3: draft/submit/cancel with refused transitions (`frappe/model/document.py:1794-1846`), only submit posts, reversal semantics in code (`stock_ledger.py:250-300`). C5=2: posting vs creation time, back-dating + repost; no planned vs actual. C6=2: voucher + line back-reference on every movement, order-line links; no external/owner references. C7=3: immutable ledger, cancel-with-reversal, amend and return linkage, asserted count (`stock_ledger.py:419-427, 1671-1684`). C8=2: Inventory Dimension adds SLE columns (`inventory_dimension.json:98`); user-extensible `Stock Entry Type` over a fixed `purpose` list. |
| A6 Documents & evidence | 2 | 2 | 3 | 0 | 1 | 2 | 3 | 1 | Documents as the cause of ledger facts: every SLE names its voucher and line; Packing Slip tied to a draft Delivery Note (`packing_slip.py:89-93`). C3=3: document state machine, amend-only-from-cancelled (`document.py:1212-1217`). C7=3: cancelled documents retained; amendments and returns link to originals. C1/C2=2: no BOL, no POD, no warehouse receipt as document of title; attachment/evidence model not read. |
| A9 Identity & cross-references | 2 | 2 | n/a | 0 | n/a | 2 | 2 | 1 | `voucher_type/voucher_no/voucher_detail_no` on SLE and bundle; receipt-line → order-line; delivery-line → order-line and pick-line (`delivery_note_item.json:645,665,817`); `amended_from`, `return_against`. C6=2: thorough typed internal correlation, but every identifier is ERPNext-minted; external party reference is one free-text `supplier_delivery_note`; no scheme/authority notion. |

A1, A2, A3, A4, A7, A8 not scored: order, invoice, delivery-trip and party doctypes were not read
this round.

## Strengths worth adopting

Each is a **pattern**, justified on its own, not a schema:

1. **Movement ledger as truth, balance as a derived cache.** On-hand is a projection of immutable
   movements; the stored balance is written from the ledger and rebuildable from it
   (`stock_ledger.py:2729-2741`, `stock_balance.py:13-87`).
2. **Posting is a single explicit event on a completed document.** Drafts, pick instructions and
   packing lists change nothing (`purchase_receipt.py:398`, `delivery_note.py:579`; zero ledger
   references in `pick_list.py` / `packing_slip.py`).
3. **Corrections never edit a posted movement.** Reversal is by compensating entries; original and
   reversal both remain, linked by voucher (`stock_ledger.py:250-300, 419-427`). An amendment is a
   new document pointing at the cancelled one.
4. **A return is a new movement against the original, not a reversal of it** — keeps *"this never
   happened"* (cancel) apart from *"this happened, then the goods went back"* (return).
5. **Received = accepted + rejected, and rejected stock is still stock**, posted to a separate
   location rather than dropped (`buying_controller.py:1367-1378, 1758-1769`).
6. **A count is an assertion, not a delta** (`stock_ledger.py:1671-1684`).
7. **Every movement carries its originating document and line** — correlation by back-reference,
   not a separate link table.

## Weaknesses / traps

**Application choices, not domain facts** — do not carry these into the model:

- **The Frappe `docstatus` 0/1/2 machine is a framework convenience** applied to every submittable
  doctype. "Submitted" conflates *completed*, *posted* and *locked*. Take "posting happens on one
  explicit event", not the enum.
- **"Cancel then amend" is a UI/audit convention**; amend naming (`-1`, `-2`) is cosmetic. The
  domain fact is only that a correction links to what it corrects.
- **Flagging the reversing rows `is_cancelled = 1` as well as the originals** is a query shortcut;
  a ledger reader cannot tell reversed from reversing without the voucher. Do not copy — a reversal
  should be a first-class movement.
- **Bin mixes physical on-hand with commercial projections** (ordered, requested, planned,
  reserved): ERP planning figures, not a warehouse-for-hire's balance.
- **Valuation is fused into the ledger** (rates, stock queue, stock value, valuation reposting) —
  irrelevant to a bailee who does not own the goods.
- **Warehouse is the only location grain** (nested group warehouses; Putaway Rule per
  item × warehouse). No slot location, **no handling unit / pallet / LPN / SSCC**, no package
  identity on the ledger; Packing Slip package numbers are a printed range. Their absence is not a
  domain fact that handling units are unnecessary — ERPNext is a goods-owner's ERP, not a WMS.
- **Ownership is absent from the ledger.** Customer-provided stock is an item-master flag plus two
  Stock Entry purposes valued at zero (`item.json:658`, `stock_entry.py:183-184, 1040-1041`); no
  depositor/owner on SLE or Bin. ERPNext assumes the company owns what it stocks — the opposite of
  third-party warehousing. **Not evidence for the bailment model.**
- **Item-master centricity.** Every quantity is per item code; consigned goods without an item
  master (cartons of unknown contents) have no natural place.
- Docs-page quotes came through a summarising fetch; load-bearing claims rely on code.

## Out-of-v1 material

- A10 (inventory & condition): Quality Inspection doctypes exist (not read); received/accepted/
  rejected is an inspection outcome at receipt.
- Delivery Trip / Delivery Stop / Shipment / Shipment Parcel doctypes exist under `stock/doctype/`
  (not read) — possible A3 comparators later.

## Open questions

1. Is "rejected but held" (on hand in a rejected location) the right reading for a 3PL's
   over/short/damaged at receipt, or does a bailee record exceptions against the depositor's
   advice? ERPNext has no owner's advance-ship notice. Compare `src:stedi-x12-warehouse` (943/944)
   and `src:ucc-article-7`.
2. Reversal as a flagged pair (ERPNext) or a plain opposite movement (SAP storno)? Compare
   `src:sap-business-objects` and `src:odoo`.
3. Handling-unit identity and partial removal from a unit: ERPNext supplies only batch-with-qty
   (`serial_and_batch_entry.json:58`); settle from GS1 (SSCC/aggregation), Odoo packages, or SAP HU
   management.
4. Depositor ownership as a ledger dimension: absent here; settle from UCC Article 7 and the X12
   warehouse sets.
