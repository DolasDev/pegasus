# Notes: ERPNext stock module — receipt, ledger, balance, cancellation, units, outbound

Read 2026-12-15. ERPNext is **GPL-3**. Per `sources/README.md` these are **notes plus short quoted
excerpts**, not a mirror: no source file is reproduced whole. The raw files read (33 ERPNext files,
3 Frappe framework files) are kept gitignored under `../local/` with a `SHA256SUMS` manifest, so a
reader with this checkout can re-open them; anyone else re-fetches them from the pinned commits.

| Upstream | Pinned commit | Retrieved |
| --- | --- | --- |
| https://github.com/frappe/erpnext (`develop`) | `c3556b30a5f3d3a5f2e913355e2f06546055847c` | 2026-12-15 |
| https://github.com/frappe/frappe (`develop`) | `11016df4d08963307c9fc03a9f2c4eb622e383b5` | 2026-12-15 |
| https://docs.frappe.io/erpnext/user/manual/en/{purchase-receipt, stock-ledger, stock-reconciliation, pick-list, packing-slip, serial-and-batch-bundle, putaway-rule, customer-provided-items} | n/a (web pages) | 2026-12-15 |

Paths below are relative to `erpnext/` at the ERPNext pin (or `frappe/` at the Frappe pin); `:N` is
the line number at that pin. Field facts are quoted from the doctype JSON (`fieldname`, `label`,
`options`, flags). **Docs-page quotes come via a summarising fetch** and are therefore weaker than
the code quotes; every load-bearing claim below is anchored on code.

Not reachable: a "cancel and amend" page under `docs.frappe.io/erpnext/user/manual/en/` (two
guessed slugs returned 404). Cancel/amend is read from the Frappe framework source instead (§4).

---

## 1. Goods received — Purchase Receipt (document) and Purchase Receipt Item (line)

`stock/doctype/purchase_receipt_item/purchase_receipt_item.json` (child table, `istable: 1`):

| fieldname | line | label / flags |
| --- | --- | --- |
| `received_qty` | :224 | "Received Quantity", read_only, no_copy |
| `qty` | :238 | "Accepted Quantity" |
| `rejected_qty` | :250 | "Rejected Quantity" |
| `warehouse` | — | "Accepted Warehouse" |
| `rejected_warehouse` | :519 | "Rejected Warehouse" |
| `purchase_order` / `purchase_order_item` | :556 / :619 | links back to the order line, read_only |
| `serial_and_batch_bundle` / `rejected_serial_and_batch_bundle` | — / :1046 | one bundle per accepted and per rejected quantity |

Invariant, `controllers/buying_controller.py:1367-1378` (`validate_accepted_rejected_qty`):

> `# Check Received Qty = Accepted Qty + Rejected Qty` …
> `"Row #{idx}: Received Qty must be equal to Accepted + Rejected Qty for Item {item_code}."`

and `set_received_qty` (:1361-1364) defaults `received_qty = qty + rejected_qty` when unset.

Posting, `controllers/buying_controller.py:1643-1781` (`update_stock_ledger`): one entry for the
**accepted** quantity into the line's `warehouse` (:1691-1698, `"actual_qty": flt(pr_qty)`), and a
**separate** entry for the rejected quantity into `rejected_warehouse` (:1758-1769,
`"warehouse": d.rejected_warehouse, "actual_qty": get_stock_qty(d, d.rejected_qty)`). Rejected stock
is therefore **on hand, in a different warehouse** — not discarded.

The rejected bundle is flagged: `frappe.db.set_value("Serial and Batch Bundle", new_package,
"is_rejected", 1)` (:396).

Docs (purchase-receipt page, summarised fetch): *"the rejected quantity is still tracked in stock,
but it is kept outside the usable warehouse"*; *"ERPNext posts a Stock Ledger Entry for the accepted
quantity in the accepted warehouse"*; *"Use a Purchase Return when goods must leave the warehouse."*

Document header `stock/doctype/purchase_receipt/purchase_receipt.json`: `is_submittable: 1`;
`is_return` (:287), `return_against` (:296, "Return Against Purchase Receipt"), `status` (:898,
options `Draft / Partly Billed / To Bill / Completed / Return / Return Issued / Cancelled / Closed`),
`amended_from` (:914).

Submit / cancel, `stock/doctype/purchase_receipt/purchase_receipt.py`: `on_submit` (:379) calls
`self.update_stock_ledger()` (:398) then `make_gl_entries()`, `repost_future_sle_and_gle()`;
`on_cancel` (:404) calls the **same** `update_stock_ledger()` (:414) with `docstatus == 2`.

## 2. Document states — the Frappe `docstatus` (framework, not ERPNext)

`frappe/model/docstatus.py`: `DRAFT = 0`, `SUBMITTED = 1`, `CANCELLED = 2`.

`frappe/model/document.py:1794-1846` (`check_docstatus_transition`), docstring:

> `- Save (0) > Save (0)` / `- Save (0) > Submit (1)` / `- Submit (1) > Submit (1)` /
> `- Submit (1) > Cancel (2)`

and the refusals `"Cannot change docstatus from 0 (Draft) to 2 (Cancelled)"`,
`"Cannot change docstatus from 1 (Submitted) to 0 (Draft)"`, `"Cannot edit cancelled document"`.
`Submit (1) > Submit (1)` is `update_after_submit`, limited to fields flagged `allow_on_submit`
(`frappe/model/document.py:3981-3989`, `_validate_update_after_submit`). None of
`received_qty / qty / rejected_qty / warehouse / rejected_warehouse` carries `allow_on_submit` in
`purchase_receipt_item.json`.

## 3. Ledger and balance — Stock Ledger Entry vs Bin

`stock/doctype/stock_ledger_entry/stock_ledger_entry.json`: `is_submittable: 1` (:356),
`in_create: 1` (:354 — not user-creatable). Fields: `voucher_type` (:116), `voucher_no` (:129),
`voucher_detail_no` (:143), `actual_qty` (:154, label **"Qty Change"**), `qty_after_transaction`
(:194, "Qty After Transaction"), `is_cancelled` (:272), `serial_and_batch_bundle` (:311),
`is_adjustment_entry` (:333), `posting_datetime` (:345); plus `serial_no` / `batch_no` (:63 / :71,
denormalised legacy).

`stock/doctype/stock_ledger_entry/stock_ledger_entry.py:447-450`:

> `msg = _("Individual Stock Ledger Entry cannot be cancelled.")` …
> `msg += "<br>" + _("Please cancel related transaction.")`

Index, :453-454: `add_index("Stock Ledger Entry", ["voucher_no", "voucher_type"])`.

`stock/doctype/bin/bin.json`: `in_create: 1` (:225); read-only `actual_qty` (:75), `reserved_qty`
(:65), `ordered_qty`, `indented_qty` ("Requested Qty"), `planned_qty`, `projected_qty` (:112),
`reserved_stock` (:193), `stock_value`, `valuation_rate`.

`stock/doctype/bin/bin.py:101-109` — projected is a formula:
`projected_qty = actual_qty + ordered_qty + indented_qty + planned_qty - reserved_qty -
reserved_qty_for_production - reserved_qty_for_sub_contract - reserved_qty_for_production_plan`.

Bin is written **from** the ledger. `stock/stock_ledger.py:2729-2741` (`update_bin`, in the
`update_entries_after` reposting engine):

> `"actual_qty": flt(data.qty_after_transaction),`

and `bin.py:255-271` (`update_qty_from_sle`), docstring: *"this recomputes every quantity from the
ledger and open documents"*; comment: *"actual qty is not up to date in case of backdated
transactions or when cancellations are the most recent SLE"* → re-read from the ledger.

Rebuild from the ledger, `stock/stock_balance.py`: `repost()` (:13, docstring `"Repost
everything!"`) and `get_balance_qty_from_sle` (:78-87): latest `qty_after_transaction` of
non-cancelled SLEs ordered by `posting_datetime desc, creation desc`. Back-dated postings trigger
`Repost Item Valuation` documents (`controllers/stock_controller.py:1371`
`create_repost_item_valuation_entry`; status vocabulary `Queued / In Progress / Completed / Skipped
/ Failed / Cancelled`, `stock/doctype/repost_item_valuation/repost_item_valuation.py:84`).

Docs (stock-ledger page): entries are generated by *Sales Invoice and Purchase Invoice (when Update
Stock is checked), Delivery Note, Purchase Receipt, Stock Entry, and Stock Reconciliation*.

## 4. Corrections — cancel, amend, return

**Cancel posts a reversal and flags both.** `stock/stock_ledger.py:250-300` (`make_sl_entries`):

> `cancelled = sl_entries[0].get("is_cancelled")` … `if cancelled:` `validate_cancellation(...)`
> `set_as_cancel(sl_entries[0].get("voucher_type"), sl_entries[0].get("voucher_no"))` …
> `for sle in sl_entries:` `if cancelled:` `sle["actual_qty"] = -flt(sle.get("actual_qty"))`

`set_as_cancel` (:419-427) is an UPDATE: `.set(sle.is_cancelled, 1)` on every entry of the voucher.
The new rows are built by `stock/services/stock_ledger_service.py:80-99` (`get_sl_entries`) with
`"is_cancelled": 1 if self.doc.docstatus == 2 else 0`, so the **reversing rows are themselves
`is_cancelled = 1`**. Every balance query filters `is_cancelled == 0` (e.g. `stock_ledger.py:2752`,
`2781`, `2826`; `stock_balance.py:81`). Nothing is deleted.

`validate_cancellation` (:390-416): cancel is refused while a valuation repost of the voucher is
`In Progress` — *"Cannot cancel the transaction. Reposting of item valuation on submission is not
completed yet."*

**Amend** (framework), `frappe/model/naming.py:181-182, 584-598`: a new document with
`amended_from` = original name; name = original's prefix plus an incremented `-N` suffix (default
rule; a per-doctype "Default Naming" rule may override, :591). `amended_from` is a field on every
submittable stock voucher (e.g. `purchase_receipt.json:914`, `pick_list.json`, `packing_slip.json`,
`stock_entry.json`). Only a cancelled document can be amended — `frappe/model/document.py:1212-1217`
(`validate_amended_from`): *"{0} cannot be amended because it is not cancelled. Please cancel the
document before creating an amendment."* The cancelled original stays as record.

**Returns** are a new voucher of the same doctype: `controllers/sales_and_purchase_return.py:845`
`make_return_doc` sets `doc.is_return = 1`, `doc.return_against = source.name`; `validate_return`
(:39) validates against the original (party match :170-178, original must be submitted :184,
returned qty vs original rows `validate_returned_items` :222). Buying returns post negative
quantities via the same `update_stock_ledger` (`buying_controller.py:1659-1661` — the
`is_return`/`docstatus` matrix); selling mirrors it at `controllers/selling_controller.py:903-916`.

## 5. Units — batch, serial, bundle; no handling unit

- `Batch` (`stock/doctype/batch/batch.json`): `batch_id`, `batch_qty` (read_only), `expiry_date`,
  `manufacturing_date`, `reference_doctype` / `reference_name` ("Source Document").
- `Serial No` (`serial_no.json:264`): `status` options `Active / Inactive / Consumed / Delivered /
  Expired`; `warehouse`, `batch_no` read_only (derived).
- `Serial and Batch Bundle` (`serial_and_batch_bundle.json`): submittable; `voucher_type` (:106),
  `voucher_no` (:114), `is_cancelled` (:123), `type_of_transaction` (:189, `Inward / Outward /
  Maintenance / Asset Repair`), `is_rejected` (:198), `voucher_detail_no` (:209); child
  `Serial and Batch Entry` with `batch_no` (:48) and **`qty` (:58)** per batch — so one movement
  line can take part of a batch, or parts of several. Docs: *"You must create a separate Serial and
  Batch Bundle for each stock transaction"*; it *"cannot be used in multiple stock transactions."*
- Item flags (`item.json`): `has_batch_no` (:472), `has_serial_no` (:530).
- **No pallet / LPN / SSCC / handling-unit doctype** in `stock/doctype/` (directory listed at the
  pin). The nearest things: `Packing Slip` case numbers (§7), `shipment_parcel` (carrier parcels),
  `packed_item` (a sales kit, not a container), and `Inventory Dimension`
  (`inventory_dimension.json`, `target_fieldname` :98 "Target Fieldname (Stock Ledger Entry)") — a
  generic mechanism that adds a user-defined dimension column to the SLE.
- Putaway Rule docs: *"The rule is unique to each Item-Warehouse combination"*; there is no bin/slot
  below `Warehouse` other than nested (group) warehouses.

## 6. Identity / links

SLE carries `voucher_type` + `voucher_no` + `voucher_detail_no` (the source line's row name) — a
polymorphic back-reference to the posting document and line. Receipt line → order line:
`purchase_order` + `purchase_order_item`. Delivery line → order line / pick:
`delivery_note_item.json` `against_sales_order` (:645), `so_detail` (:665), `pick_list_item`
(:817). Batch → creating document: `reference_doctype` / `reference_name`.

## 7. Outbound — Sales Order, Pick List, Packing Slip, Delivery Note

- **Pick List** (`pick_list.json`): submittable; `purpose` (:113) `Material Transfer for Manufacture /
  Material Transfer / Delivery`; `status` (:190) `Draft / Open / Partly Delivered / Partially
  Transferred / Completed / Cancelled`; `locations` (:89, "Item Locations"). **`pick_list.py` contains
  no `make_sl_entries` and no reference to `Stock Ledger Entry`** (grep count 0) — picking moves no
  stock. It reserves against other picks (`get_qty_held_by_other_picks` :246, `validate_free_stock_qty`
  :270). Docs: *"After submitting the Pick List, a Delivery Note can be created based on the
  Warehouses from which the Items were picked."*
- **Packing Slip** (`packing_slip.json`): submittable; `delivery_note` (:46), `from_case_no` (:77)
  / `to_case_no` (:91) "From/To Package No.". `packing_slip.py:89-93`: *"A Packing Slip can only be
  created for a Draft Delivery Note."*; :79-84 refuses cancel once the Delivery Note is submitted.
  No SLE posting (grep count 0).
- **Delivery Note** posts stock on submit: `delivery_note.py:546` `on_submit` → `update_stock_ledger()`
  (:579); `on_cancel` (:584) → same (:598). Selling `update_stock_ledger` at
  `selling_controller.py:887-918`.

## 8. Third-party-owned stock

- `Item.is_customer_provided_item` (`item.json:658`, "Is Customer Provided Item") — an **item-master
  flag**, not a per-unit owner.
- `Stock Entry.purpose` (`stock_entry.json:154`) includes `Receive from Customer` and
  `Return Raw Material to Customer` (`stock_entry.py:183-184, 263-264` — mapped to the
  Material-Receipt and source-only behaviour classes). Customer-provided rows may post at zero
  valuation (`stock_entry.py:1040-1041`, `allow_zero_valuation … or … is_customer_provided_item`).
- Docs (customer-provided-items): used *"when someone subcontracts the manufacturing process to you
  and supplies the raw materials"*; received through a Stock Entry rather than buying, because
  buying would mean *"making Customer as a Supplier at the same time."*
- **Neither `Stock Ledger Entry` nor `Bin` has a customer / owner / depositor field** (grep of both
  JSONs for `customer`: no match). Ownership is not a ledger dimension.

## 9. Adjustments — Stock Reconciliation

`stock/doctype/stock_reconciliation/stock_reconciliation.py:74`: `purpose` `Opening Stock / Stock
Reconciliation / Adjustment Entry`. The SLE it posts (:1175-1192) has `"actual_qty": 0` and
`data.qty_after_transaction = flt(row.qty …)` — **it asserts the counted balance**, it does not post
a delta. The ledger engine honours the assertion: `stock_ledger.py:1671-1684`, comment `# assert`,
`self.wh_data.qty_after_transaction = sle.qty_after_transaction` (and *"an adjustment entry counted
nothing, so it must not assert a balance"*). Docs: *"On submission, the stock is set to the new
quantity and valuation rate."*; *"Quantity Difference and Amount Difference are calculated on
saving."*
